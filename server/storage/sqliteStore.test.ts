import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { VideoDataset, VideoMeta } from '../../src/types'
import { createEchoLabApp } from '../index'
import {
  buildFfmpegDubMuxArgs,
  buildYtDlpMediaArgs,
  cleanupStagedMediaDownloads,
  findLocalMediaForVideo,
  parseYtDlpProgressLine,
  promoteStagedMediaDownload,
} from '../utils/localMedia'
import { SqliteStore } from './sqliteStore'

const tmpDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echolab-sqlite-test-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeSampleVideo(id = 'vidTest12345'): { meta: VideoMeta; dataset: VideoDataset } {
  const meta: VideoMeta = {
    id,
    youtubeId: id,
    title: 'Distributed Caching Trade-offs',
    speakers: 'Alex, Maya',
    accent: 'US English',
    durationTs: '02:00',
    sliceCount: 1,
    segmentCount: 2,
    expressionCount: 1,
    tags: ['Distributed Systems'],
    recommendedStartSlice: 0,
  }
  const dataset: VideoDataset = {
    id,
    youtubeId: id,
    title: meta.title,
    speakers: meta.speakers,
    accent: meta.accent,
    durationSec: 120,
    durationTs: '02:00',
    segmentCount: 2,
    sliceCount: 1,
    expressionCount: 1,
    slices: [
      {
        id: 'slice-01',
        index: 0,
        chapter: 'Intro',
        start: 0,
        end: 120,
        startTs: '00:00',
        endTs: '02:00',
        durationSec: 120,
        segmentIds: ['seg-1', 'seg-2'],
      },
    ],
    segments: [
      {
        id: 'seg-1',
        chapter: 'Intro',
        speaker: 'Alex',
        start: 0,
        end: 5,
        ts: '00:00',
        text: 'Let us look under the hood.',
        expressions: ['under the hood'],
      },
      {
        id: 'seg-2',
        chapter: 'Intro',
        speaker: 'Maya',
        start: 5,
        end: 10,
        ts: '00:05',
        text: 'Every cache has a trade-off.',
        expressions: [],
      },
    ],
    expressions: [
      {
        term: 'under the hood',
        category: 'idiom',
        zh: '底层原理',
        en: 'internally',
        count: 1,
        occurrences: [
          {
            segId: 'seg-1',
            ts: '00:00',
            start: 0,
            speaker: 'Alex',
            chapter: 'Intro',
            text: 'Let us look under the hood.',
          },
        ],
      },
    ],
  }
  return { meta, dataset }
}

describe('SqliteStore multi-model AI isolation, offline packs & HTTP API', () => {
  test('isolates AI profiles across models & slice durations and preserves Model 1 when Model 2 is regenerated', () => {
    const store = new SqliteStore(':memory:')
    const { meta, dataset } = makeSampleVideo()
    store.upsertVideo(meta, dataset)

    const prof1 = {
      profileKey: 'ollama@1::qwen3.5:9b::bilingual::120s',
      provider: 'ollama',
      model: 'qwen3.5:9b',
      languageMode: 'bilingual' as const,
      sliceSeconds: 120,
    }
    const prof2 = {
      profileKey: 'ollama@1::gemma3:12b::english::300s',
      provider: 'ollama',
      model: 'gemma3:12b',
      languageMode: 'english' as const,
      sliceSeconds: 300,
    }

    store.upsertAiItem({
      videoId: meta.id,
      profile: prof1,
      itemType: 'term',
      itemKey: 'seg-1::under the hood',
      payload: {
        term: 'under the hood',
        contextMeaningZh: 'Model 1 meaning',
        coreMetaphorBridge: 'Engine hood',
        nuanceAndUsage: 'Tech idiom',
        sentenceIdioms: [],
        nativeAlternatives: [],
        generatedAt: 1,
        model: 'qwen3.5:9b',
      },
    })
    store.upsertAiItem({
      videoId: meta.id,
      profile: prof2,
      itemType: 'term',
      itemKey: 'seg-1::under the hood',
      payload: {
        term: 'under the hood',
        contextMeaningZh: 'Model 2 meaning',
        coreMetaphorBridge: 'Internal mechanism',
        nuanceAndUsage: 'Casual engineering English',
        sentenceIdioms: [],
        nativeAlternatives: [],
        generatedAt: 2,
        model: 'gemma3:12b',
      },
    })

    // Both profiles coexist without overwriting each other
    const bundleBefore = store.getVideoAiBundle(meta.id)
    expect(Object.keys(bundleBefore.profiles)).toHaveLength(2)
    expect(bundleBefore.profiles[prof1.profileKey].termAnalyses['seg-1::under the hood'].contextMeaningZh).toBe(
      'Model 1 meaning'
    )
    expect(bundleBefore.profiles[prof2.profileKey].termAnalyses['seg-1::under the hood'].contextMeaningZh).toBe(
      'Model 2 meaning'
    )

    // Deleting / regenerating Model 2 leaves Model 1 completely untouched
    expect(store.deleteAiProfile(meta.id, prof2.profileKey)).toBe(true)
    const bundleAfter = store.getVideoAiBundle(meta.id)
    expect(Object.keys(bundleAfter.profiles)).toEqual([prof1.profileKey])
    expect(bundleAfter.profiles[prof1.profileKey].termAnalyses['seg-1::under the hood'].contextMeaningZh).toBe(
      'Model 1 meaning'
    )
    store.close()
  })

  test('exports and imports a self-contained .echolab-pack.json cleanly into a fresh SQLite DB', () => {
    const src = new SqliteStore(':memory:')
    const { meta, dataset } = makeSampleVideo('vidExport999')
    src.upsertVideo(meta, dataset)
    src.upsertAiItem({
      videoId: meta.id,
      profile: {
        profileKey: 'ollama@1::qwen3.5:9b::bilingual::120s',
        provider: 'ollama',
        model: 'qwen3.5:9b',
        languageMode: 'bilingual',
        sliceSeconds: 120,
      },
      itemType: 'slice_idioms',
      itemKey: 'slice-01',
      payload: [{ term: 'run into', category: 'phrasal', zh: '遇到', en: 'encounter' }],
    })

    const pack = src.exportOfflinePack(meta.id)
    expect(pack).not.toBeNull()
    expect(pack?.format).toBe('echolab-offline-pack')
    src.close()

    // Import into a completely empty fresh database (simulating an offline user with zero AI)
    const dst = new SqliteStore(':memory:')
    const importedMeta = dst.importOfflinePack(pack!)
    expect(importedMeta.id).toBe('vidExport999')
    expect(importedMeta.aiBundles).toHaveLength(1)
    expect(importedMeta.aiBundles?.[0].slicesMined).toBe(1)

    const importedBundle = dst.getVideoAiBundle('vidExport999')
    expect(
      importedBundle.profiles['ollama@1::qwen3.5:9b::bilingual::120s'].sliceIdioms['slice-01'][0].term
    ).toBe('run into')
    dst.close()
  })

  test('buildYtDlpMediaArgs enables EJS challenge solver and prefers English original audio & H.264 MP4', () => {
    const audioArgs = buildYtDlpMediaArgs({
      mediaType: 'audio',
      outputTemplate: '/tmp/owfR2IAV-dk.%(ext)s',
      youtubeId: 'owfR2IAV-dk',
      viaUvx: true,
      cookiesFile: '/tmp/youtube-cookies.txt',
      jsRuntime: 'node:/opt/homebrew/bin/node',
    })
    expect(audioArgs[0]).toBe('yt-dlp')
    const fIdx = audioArgs.indexOf('-f')
    expect(audioArgs[fIdx + 1]).toContain('bestaudio[language^=en][ext=m4a]')
    expect(audioArgs).toContain('--remote-components')
    expect(audioArgs[audioArgs.indexOf('--remote-components') + 1]).toBe('ejs:github')
    expect(audioArgs).toContain('--js-runtimes')

    const videoArgs = buildYtDlpMediaArgs({
      mediaType: 'video',
      outputTemplate: '/tmp/owfR2IAV-dk.%(ext)s',
      youtubeId: 'owfR2IAV-dk',
      jsRuntime: 'bun:/Users/martin/.bun/bin/bun',
    })
    const vfIdx = videoArgs.indexOf('-f')
    expect(videoArgs[vfIdx + 1]).toContain('bestvideo[height<=720][vcodec^=avc1][ext=mp4]+bestaudio[language^=en][ext=m4a]')
    expect(videoArgs).toContain('--merge-output-format')
    expect(videoArgs).toContain('ejs:github')
    expect(videoArgs).toContain('--progress-template')
  })

  test('parseYtDlpProgressLine parses structured template, standard lines, 2-stream video progress, and ffmpeg merge', () => {
    // 1. Audio structured progress template
    const audioP = parseYtDlpProgressLine(
      'ECHOLAB_DL| 50.0%| 26.10MiB| 52.20MiB| 4.10MiB/s|00:06',
      'audio',
      1
    )
    expect(audioP?.status).toBe('downloading')
    expect(audioP?.percent).toBe(49)
    expect(audioP?.downloaded).toBe('26.10MiB')
    expect(audioP?.total).toBe('52.20MiB')
    expect(audioP?.speed).toBe('4.10MiB/s')
    expect(audioP?.eta).toBe('00:06')

    // 2. Video 2-stream monotonic progression (stream 1 = 0..72%, stream 2 = 72..95%, merge = 97%)
    const d1 = parseYtDlpProgressLine('[download] Destination: data/media/vid.f136.mp4', 'video', 0)
    expect(d1?.streamIndex).toBe(1)
    const v50 = parseYtDlpProgressLine(
      '[download]  50.0% of  123.00MiB at    6.00MiB/s ETA 00:10',
      'video',
      1
    )
    expect(v50?.percent).toBe(36)

    const d2 = parseYtDlpProgressLine('[download] Destination: data/media/vid.f140.m4a', 'video', 1)
    expect(d2?.streamIndex).toBe(2)
    const a50 = parseYtDlpProgressLine('ECHOLAB_DL| 50.0%| 26.0MiB| 52.0MiB| 5.0MiB/s|00:05', 'video', 2)
    expect(a50?.percent).toBe(83.5)

    const merge = parseYtDlpProgressLine('[Merger] Merging formats into "data/media/vid.mp4"', 'video', 2)
    expect(merge?.status).toBe('merging')
    expect(merge?.percent).toBe(97)
  })

  test('non-destructive staged media upgrade preserves existing offline audio on cancel and swaps atomically on success', () => {
    const tmp = makeTempDir()
    const mediaDir = path.join(tmp, 'data', 'media')
    fs.mkdirSync(mediaDir, { recursive: true })
    // Existing working offline audio
    fs.writeFileSync(path.join(mediaDir, 'vidUpgrade1.m4a'), 'existing-audio-bytes')
    // In-progress staged video download
    fs.writeFileSync(path.join(mediaDir, 'vidUpgrade1.dl-1000.mp4.part'), 'partial')
    // Live lookup must ignore .dl- staging files and keep serving the live .m4a
    expect(findLocalMediaForVideo(tmp, 'vidUpgrade1')?.info.kind).toBe('audio')

    // Cancelling cleans up ONLY staging files and leaves live .m4a intact
    expect(cleanupStagedMediaDownloads(tmp, 'vidUpgrade1', 'dl-1000')).toBe(1)
    expect(findLocalMediaForVideo(tmp, 'vidUpgrade1')?.info.kind).toBe('audio')

    // Completed staged video promotes cleanly, replacing old .m4a with new .mp4
    fs.writeFileSync(path.join(mediaDir, 'vidUpgrade1.dl-2000.mp4'), 'completed-720p-video-bytes')
    const promoted = promoteStagedMediaDownload(tmp, 'vidUpgrade1', 'dl-2000', 'video')
    expect(promoted?.info.kind).toBe('video')
    expect(promoted?.info.filename).toBe('vidUpgrade1.mp4')
    expect(fs.existsSync(path.join(mediaDir, 'vidUpgrade1.m4a'))).toBe(false)
  })

  test('buildFfmpegDubMuxArgs trims accurately and applies setpts when recorded at non-1x speed', () => {
    const args1x = buildFfmpegDubMuxArgs({
      sourceVideoPath: '/tmp/vid.mp4',
      dubAudioPath: '/tmp/dub.webm',
      outputMp4Path: '/tmp/out.mp4',
      startSec: 12.5,
      durationSec: 6.2,
      playbackRate: 1,
    })
    expect(args1x).toContain('-ss')
    expect(args1x[args1x.indexOf('-ss') + 1]).toBe('12.500')
    expect(args1x).not.toContain('-vf')
    expect(args1x).toContain('libx264')

    const argsSlow = buildFfmpegDubMuxArgs({
      sourceVideoPath: '/tmp/vid.mp4',
      dubAudioPath: '/tmp/dub.webm',
      outputMp4Path: '/tmp/out.mp4',
      startSec: 12.5,
      durationSec: 6.0,
      playbackRate: 0.75,
    })
    expect(argsSlow).toContain('-vf')
    expect(argsSlow[argsSlow.indexOf('-vf') + 1]).toBe('setpts=1.3333*PTS')
  })

  test('syncFromPublicDataDir migrates built-in MIT demo-welcome.json + demo-welcome.ai.json', () => {
    const store = new SqliteStore(':memory:')
    const publicDataDir = path.resolve(process.cwd(), 'public/data')
    const synced = store.syncFromPublicDataDir(publicDataDir)
    expect(synced.importedVideos).toBeGreaterThanOrEqual(1)
    expect(synced.importedProfiles).toBeGreaterThanOrEqual(1)

    const demoBundle = store.getVideoAiBundle('demo-welcome')
    const keys = Object.keys(demoBundle.profiles)
    expect(keys.length).toBeGreaterThanOrEqual(1)
    const firstProf = demoBundle.profiles[keys[0]]
    expect(firstProf.summary.termsAnalyzed).toBeGreaterThanOrEqual(4)
    store.close()
  })

  test('HTTP server routes enforce delete guards (400/404), AI item persistence, and pack export', async () => {
    const tmp = makeTempDir()
    fs.mkdirSync(path.join(tmp, 'extension'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'extension', 'manifest.json'), '{"manifest_version":3,"version":"1.0.0"}')
    fs.writeFileSync(path.join(tmp, 'extension', 'popup.js'), 'console.log("ok")')
    const store = new SqliteStore(path.join(tmp, 'test.db'))
    const { meta, dataset } = makeSampleVideo('vidHttpTest1')
    store.upsertVideo(meta, dataset)
    const app = createEchoLabApp({
      rootDir: tmp,
      store,
      dbPathLabel: 'test.db',
      enableTtsDaemon: false,
      serveStaticDist: false,
    })

    try {
      // 1. Health reports sqlite storage engine
      const healthRes = await app.handleRequest(new Request('http://127.0.0.1/api/health'))
      expect(healthRes.status).toBe(200)
      const health = (await healthRes.json()) as { storage?: { engine?: string; videoCount?: number } }
      expect(health.storage?.engine).toBe('sqlite')
      expect(health.storage?.videoCount).toBe(1)

      // 2. Delete guards reject traversal (400), demo-welcome (400), unknown id (404)
      const rTrav = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: '../evil' }),
        })
      )
      expect(rTrav.status).toBe(400)

      const rDemo = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'demo-welcome' }),
        })
      )
      expect(rDemo.status).toBe(400)

      const rMissing = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'doesNotExist99' }),
        })
      )
      expect(rMissing.status).toBe(404)

      // 3. Persist AI item via HTTP and verify export-pack contains it
      const upsertRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/ai-item', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            profile: {
              profileKey: 'ollama@1::qwen3.5:9b::bilingual::120s',
              provider: 'ollama',
              model: 'qwen3.5:9b',
              languageMode: 'bilingual',
              sliceSeconds: 120,
            },
            itemType: 'slice_idioms',
            itemKey: 'slice-01',
            payload: [{ term: 'under the hood', category: 'idiom', zh: '底层', en: 'internally' }],
          }),
        })
      )
      expect(upsertRes.status).toBe(200)

      const packRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/export-pack')
      )
      expect(packRes.status).toBe(200)
      const exported = (await packRes.json()) as { format?: string; aiProfiles?: Record<string, unknown> }
      expect(exported.format).toBe('echolab-offline-pack')
      expect(Object.keys(exported.aiProfiles || {})).toEqual(['ollama@1::qwen3.5:9b::bilingual::120s'])

      // 3b. Partial offline pack export guard: 2-slice video with only 1 mined slice MUST return 409 Conflict
      const partialSample = makeSampleVideo('vidPartial99')
      partialSample.meta.sliceCount = 2
      partialSample.dataset.slices.push({
        id: 'slice-02',
        index: 1,
        chapter: 'Part 2',
        start: 120,
        end: 200,
        startTs: '02:00',
        endTs: '03:20',
        segmentIds: ['s1'],
        preview: 'Part 2',
      })
      store.upsertVideo(partialSample.meta, partialSample.dataset)
      store.upsertAiItem({
        videoId: 'vidPartial99',
        profile: {
          profileKey: 'ollama@1::qwen3.5:9b::bilingual::120s',
          provider: 'ollama',
          model: 'qwen3.5:9b',
          languageMode: 'bilingual',
          sliceSeconds: 120,
        },
        itemType: 'slice_idioms',
        itemKey: 'slice-01',
        payload: [],
      })
      const partialExportRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidPartial99/export-pack')
      )
      expect(partialExportRes.status).toBe(409)

      // Once slice-02 is also mined, export succeeds (200)
      store.upsertAiItem({
        videoId: 'vidPartial99',
        profile: {
          profileKey: 'ollama@1::qwen3.5:9b::bilingual::120s',
          provider: 'ollama',
          model: 'qwen3.5:9b',
          languageMode: 'bilingual',
          sliceSeconds: 120,
        },
        itemType: 'slice_idioms',
        itemKey: 'slice-02',
        payload: [],
      })
      const completeExportRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidPartial99/export-pack')
      )
      expect(completeExportRes.status).toBe(200)

      // 4. Direct Chrome Extension transcript import (/api/import-transcript) + CORS preflight
      const optRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/import-transcript', {
          method: 'OPTIONS',
          headers: { Origin: 'chrome-extension://abcdefghijklmnop' },
        })
      )
      expect(optRes.status).toBe(204)
      expect(optRes.headers.get('access-control-allow-origin')).toBe(
        'chrome-extension://abcdefghijklmnop'
      )

      const extRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/import-transcript', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'chrome-extension://abcdefghijklmnop',
          },
          body: JSON.stringify({
            youtubeId: 'owfR2IAV-dk',
            title: 'Dario Amodei Interview',
            speakers: 'TIME',
            channel: 'TIME',
            channelUrl: 'https://www.youtube.com/@TIME',
            publishDate: '2026-12-10',
            category: 'News & Politics',
            viewCount: 1280000,
            durationSec: 3371,
            captionType: 'manual-en',
            captionLanguage: 'en',
            description: 'Extended conversation on AI safety and scaling.',
            tags: ['Anthropic', 'Dario Amodei', 'AI'],
            chapters: [
              { title: 'Opening', startSec: 0 },
              { title: 'Scaling Laws', startSec: 5 },
            ],
            cues: [
              { start: 0, end: 4.5, text: 'Let us see how AI scales under the hood.' },
              { start: 4.5, end: 9.2, text: 'Every model design comes with a trade-off.' },
            ],
          }),
        })
      )
      expect(extRes.status).toBe(200)
      const extData = (await extRes.json()) as {
        ok?: boolean
        meta?: {
          id: string
          durationTs: string
          expressionCount: number
          sourceMeta?: {
            channel?: string
            publishDate?: string
            category?: string
            viewCount?: number
            captionType?: string
            chapterCount?: number
            importedVia?: string
          }
        }
      }
      expect(extData.ok).toBe(true)
      expect(extData.meta?.id).toBe('owfR2IAV-dk')
      expect(extData.meta?.durationTs).toBe('56:11')
      expect(extData.meta?.expressionCount).toBeGreaterThanOrEqual(2)
      expect(extData.meta?.sourceMeta?.channel).toBe('TIME')
      expect(extData.meta?.sourceMeta?.publishDate).toBe('2026-12-10')
      expect(extData.meta?.sourceMeta?.category).toBe('News & Politics')
      expect(extData.meta?.sourceMeta?.captionType).toBe('manual-en')
      expect(extData.meta?.sourceMeta?.chapterCount).toBe(2)
      expect(extData.meta?.sourceMeta?.importedVia).toBe('chrome-extension')
      const persistedList = store.listVideos()
      const persistedMeta = persistedList.find((v) => v.id === 'owfR2IAV-dk')
      expect(persistedMeta?.sourceMeta?.publishDate).toBe('2026-12-10')
      expect(persistedMeta?.sourceMeta?.viewCount).toBe(1280000)
      expect(store.getVideoDataset('owfR2IAV-dk')?.segments.length).toBeGreaterThanOrEqual(1)
      expect(store.getVideoDataset('owfR2IAV-dk')?.sourceMeta?.category).toBe('News & Politics')

      // 5. Companion extension ZIP download endpoint (/api/extension/download)
      const dlRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/extension/download')
      )
      expect(dlRes.status).toBe(200)
      expect(dlRes.headers.get('content-type')).toBe('application/zip')
      const zipBuf = new Uint8Array(await dlRes.arrayBuffer())
      expect(zipBuf[0]).toBe(0x50)
      expect(zipBuf[1]).toBe(0x4b)
      expect(zipBuf[2]).toBe(0x03)
      expect(zipBuf[3]).toBe(0x04)
      const zipText = new TextDecoder('latin1').decode(zipBuf)
      expect(zipText).toContain('echolab-companion/manifest.json')
      expect(zipText).toContain('echolab-companion/popup.js')

      // 6. Local offline media upload, HTTP 206 Range streaming, 416 guard, catalog exposure & DELETE cleanup
      const sampleBytes = new TextEncoder().encode('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ')
      const form = new FormData()
      form.append('file', new File([sampleBytes], 'offline-lesson.m4a', { type: 'audio/mp4' }))
      const upRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/media/upload', {
          method: 'POST',
          body: form,
        })
      )
      expect(upRes.status).toBe(200)
      const upJson = (await upRes.json()) as {
        ok?: boolean
        localMedia?: { kind?: string; sizeBytes?: number; mimeType?: string }
      }
      expect(upJson.ok).toBe(true)
      expect(upJson.localMedia?.kind).toBe('audio')
      expect(upJson.localMedia?.sizeBytes).toBe(sampleBytes.byteLength)

      // Catalog /data/videos.json automatically exposes localMedia metadata
      const catRes = await app.handleRequest(new Request('http://127.0.0.1/data/videos.json'))
      const catJson = (await catRes.json()) as {
        videos: Array<{ id: string; localMedia?: { kind?: string } | null }>
      }
      expect(catJson.videos.find((v) => v.id === 'vidHttpTest1')?.localMedia?.kind).toBe('audio')

      // HTTP 206 Partial Content byte-range streaming
      const rangeRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/media', {
          headers: { Range: 'bytes=10-15' },
        })
      )
      expect(rangeRes.status).toBe(206)
      expect(rangeRes.headers.get('content-range')).toBe(`bytes 10-15/${sampleBytes.byteLength}`)
      expect(await rangeRes.text()).toBe('ABCDEF')

      // Invalid byte range returns 416 Range Not Satisfiable
      const badRangeRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/media', {
          headers: { Range: 'bytes=9999-10050' },
        })
      )
      expect(badRangeRes.status).toBe(416)

      // Delete media endpoint removes the local file cleanly
      const delMediaRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/media', { method: 'DELETE' })
      )
      expect(delMediaRes.status).toBe(200)
      const afterDelMedia = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/media')
      )
      expect(afterDelMedia.status).toBe(404)

      // Media progress & cancel endpoints work cleanly when idle
      const progAllRes = await app.handleRequest(new Request('http://127.0.0.1/api/media/progress'))
      expect(progAllRes.status).toBe(200)
      const progOneRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/media/progress')
      )
      expect(progOneRes.status).toBe(200)
      expect(((await progOneRes.json()) as { progress: unknown }).progress).toBeNull()
      const cancelIdleRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/media/cancel', { method: 'POST' })
      )
      expect(cancelIdleRes.status).toBe(200)

      // Export dubbed MP4 rejects cleanly when video is missing (404) or lacks offline video file (400)
      const dubMissingVid = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/doesNotExist99/media/export-dub', { method: 'POST' })
      )
      expect(dubMissingVid.status).toBe(404)
      const dubNoLocalVideo = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/vidHttpTest1/media/export-dub', { method: 'POST' })
      )
      expect(dubNoLocalVideo.status).toBe(400)

      // 6b. Local YouTube cookies upload guard, status & delete cleanup
      const badCookieForm = new FormData()
      badCookieForm.append('file', new File(['not a cookie file'], 'random.txt', { type: 'text/plain' }))
      const badCookieRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/settings/upload-cookies', {
          method: 'POST',
          body: badCookieForm,
        })
      )
      expect(badCookieRes.status).toBe(400)

      const goodCookieText =
        '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t2147483647\tSID\tdummy_token_value\n'
      const goodCookieForm = new FormData()
      goodCookieForm.append(
        'file',
        new File([goodCookieText], 'www.youtube.com_cookies.txt', { type: 'text/plain' })
      )
      const goodCookieRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/settings/upload-cookies', {
          method: 'POST',
          body: goodCookieForm,
        })
      )
      expect(goodCookieRes.status).toBe(200)
      const stRes = await app.handleRequest(new Request('http://127.0.0.1/api/settings/cookies-status'))
      const stJson = (await stRes.json()) as { configured?: boolean }
      expect(stJson.configured).toBe(true)

      // 6c. Companion Extension direct JSON cookie sync + CORS headers (OPTIONS, POST, GET, 400 error)
      const extOrigin = 'chrome-extension://hfelfahdalkblfcpkkgpcgoceanankjl'
      const preflightRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/settings/upload-cookies', {
          method: 'OPTIONS',
          headers: { Origin: extOrigin },
        })
      )
      expect(preflightRes.status).toBe(204)
      expect(preflightRes.headers.get('access-control-allow-origin')).toBe(extOrigin)

      const extBadRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/settings/upload-cookies', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: extOrigin },
          body: JSON.stringify({ content: 'invalid' }),
        })
      )
      expect(extBadRes.status).toBe(400)
      expect(extBadRes.headers.get('access-control-allow-origin')).toBe(extOrigin)

      const extOkRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/settings/upload-cookies', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: extOrigin },
          body: JSON.stringify({ content: goodCookieText }),
        })
      )
      expect(extOkRes.status).toBe(200)
      expect(extOkRes.headers.get('access-control-allow-origin')).toBe(extOrigin)

      const extStatusRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/settings/cookies-status', {
          headers: { Origin: extOrigin },
        })
      )
      expect(extStatusRes.status).toBe(200)
      expect(extStatusRes.headers.get('access-control-allow-origin')).toBe(extOrigin)

      const delCookieRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/settings/cookies', { method: 'DELETE' })
      )
      expect(delCookieRes.status).toBe(200)
      const stAfter = (await (
        await app.handleRequest(new Request('http://127.0.0.1/api/settings/cookies-status'))
      ).json()) as { configured?: boolean }
      expect(stAfter.configured).toBe(false)

      // 6b. Interactive Tutor Threads & Study Notes persistence (/api/tutor/threads & /api/notes)
      const saveThreadRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/tutor/threads', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            videoId: 'vidHttpTest1',
            anchorKey: 'seg:s0000',
            segId: 's0000',
            segTs: '00:00',
            term: 'under the hood',
            title: '00:00 · 连读追问',
            messages: [
              { id: 'u1', role: 'user', content: '这里怎么连读？', createdAt: 1000 },
              {
                id: 'a1',
                role: 'assistant',
                content: '[[under the hood]] 中 the 弱读为 /ðə/。',
                model: 'qwen3.5:9b',
                createdAt: 1001,
              },
            ],
          }),
        })
      )
      expect(saveThreadRes.status).toBe(200)
      const listThreadsRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/tutor/threads?videoId=vidHttpTest1')
      )
      expect(listThreadsRes.status).toBe(200)
      const threadsJson = (await listThreadsRes.json()) as {
        ok?: boolean
        threads?: Array<{ id: string; anchorKey: string; messages: unknown[] }>
      }
      expect(threadsJson.ok).toBe(true)
      expect(threadsJson.threads?.length).toBe(1)
      expect(threadsJson.threads?.[0].messages.length).toBe(2)

      const delThreadRes = await app.handleRequest(
        new Request(`http://127.0.0.1/api/tutor/threads/${threadsJson.threads![0].id}`, {
          method: 'DELETE',
        })
      )
      expect(delThreadRes.status).toBe(200)
      expect(store.listTutorThreads('vidHttpTest1').length).toBe(0)

      const saveNoteRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            videoId: 'vidHttpTest1',
            videoTitle: 'HTTP API Test',
            segId: 's0000',
            segTs: '00:00',
            term: 'under the hood',
            quote: 'Let us look under the hood.',
            question: '怎么连读？',
            content: '[[under the hood]] 连读拆解',
            tag: '连读发音',
            model: 'qwen3.5:9b',
          }),
        })
      )
      expect(saveNoteRes.status).toBe(200)
      const listNotesRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/notes?videoId=vidHttpTest1')
      )
      const notesJson = (await listNotesRes.json()) as {
        ok?: boolean
        notes?: Array<{ id: string; tag: string; content: string }>
      }
      expect(notesJson.ok).toBe(true)
      expect(notesJson.notes?.length).toBe(1)
      expect(notesJson.notes?.[0].tag).toBe('连读发音')

      const delNoteRes = await app.handleRequest(
        new Request(`http://127.0.0.1/api/notes/${notesJson.notes![0].id}`, {
          method: 'DELETE',
        })
      )
      expect(delNoteRes.status).toBe(200)
      expect(store.listStudyNotes('vidHttpTest1').length).toBe(0)

      // 6c. Native Free Dialogue sessions persistence (/api/dialogue/sessions)
      const saveDlgRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/dialogue/sessions', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: 'dlg_http_1',
            videoId: 'vidHttpTest1',
            videoTitle: 'HTTP API Test',
            mode: 'free',
            scope: 'video',
            title: '开放互聊 · HTTP API Test',
            turns: [
              {
                id: 'a1',
                role: 'assistant',
                contentEn: 'What stood out to you about looking under the hood?',
                createdAt: 2000,
              },
              {
                id: 'u1',
                role: 'user',
                contentEn: 'Looking under the hood helps teams spot bottlenecks early.',
                createdAt: 2001,
                usedTargetTerms: ['under the hood'],
              },
            ],
          }),
        })
      )
      expect(saveDlgRes.status).toBe(200)

      // Update the same session with summary & verify upsert preserves ID
      const updateDlgRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/dialogue/sessions', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: 'dlg_http_1',
            videoId: 'vidHttpTest1',
            videoTitle: 'HTTP API Test',
            mode: 'free',
            scope: 'video',
            title: '开放互聊 · HTTP API Test (已复盘)',
            turns: [
              {
                id: 'a1',
                role: 'assistant',
                contentEn: 'What stood out to you about looking under the hood?',
                createdAt: 2000,
              },
              {
                id: 'u1',
                role: 'user',
                contentEn: 'Looking under the hood helps teams spot bottlenecks early.',
                createdAt: 2001,
                usedTargetTerms: ['under the hood'],
              },
            ],
            summary: {
              overallScore: 88,
              strengths: ['自然运用了 under the hood'],
              recurringWeaknesses: ['可以补充具体案例'],
              nextStepPlan: ['跟读 Native Upgrade'],
              model: 'qwen3.5:9b',
              generatedAt: 2002,
            },
          }),
        })
      )
      expect(updateDlgRes.status).toBe(200)

      const listDlgRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/dialogue/sessions?videoId=vidHttpTest1')
      )
      expect(listDlgRes.status).toBe(200)
      const dlgJson = (await listDlgRes.json()) as {
        ok?: boolean
        sessions?: Array<{
          id: string
          title: string
          turns: unknown[]
          summary?: { overallScore: number }
        }>
      }
      expect(dlgJson.ok).toBe(true)
      expect(dlgJson.sessions?.length).toBe(1)
      expect(dlgJson.sessions?.[0].id).toBe('dlg_http_1')
      expect(dlgJson.sessions?.[0].turns.length).toBe(2)
      expect(dlgJson.sessions?.[0].summary?.overallScore).toBe(88)

      const delDlgRes = await app.handleRequest(
        new Request('http://127.0.0.1/api/dialogue/sessions/dlg_http_1', {
          method: 'DELETE',
        })
      )
      expect(delDlgRes.status).toBe(200)
      expect(store.listDialogueSessions('vidHttpTest1').length).toBe(0)

      // 7. Delete video cascades cleanly
      const delOk = await app.handleRequest(
        new Request('http://127.0.0.1/api/videos/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'vidHttpTest1' }),
        })
      )
      expect(delOk.status).toBe(200)
      expect(store.listVideos().some((v) => v.id === 'vidHttpTest1')).toBe(false)
    } finally {
      app.shutdown()
    }
  })
})
