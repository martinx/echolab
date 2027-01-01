import fs from 'node:fs'
import path from 'node:path'
import type { LocalMediaInfo } from '../../src/types'

const SAFE_ID_RE = /^[A-Za-z0-9_-]{2,64}$/

const MEDIA_EXT_MAP: Record<string, { mimeType: string; kind: 'audio' | 'video' }> = {
  '.mp4': { mimeType: 'video/mp4', kind: 'video' },
  '.mov': { mimeType: 'video/quicktime', kind: 'video' },
  '.mkv': { mimeType: 'video/x-matroska', kind: 'video' },
  '.webm': { mimeType: 'video/webm', kind: 'video' },
  '.m4a': { mimeType: 'audio/mp4', kind: 'audio' },
  '.mp3': { mimeType: 'audio/mpeg', kind: 'audio' },
  '.ogg': { mimeType: 'audio/ogg', kind: 'audio' },
  '.opus': { mimeType: 'audio/ogg', kind: 'audio' },
  '.wav': { mimeType: 'audio/wav', kind: 'audio' },
  '.aac': { mimeType: 'audio/aac', kind: 'audio' },
  '.flac': { mimeType: 'audio/flac', kind: 'audio' },
}

export function getMediaDir(rootDir: string): string {
  return path.resolve(rootDir, 'data', 'media')
}

export interface MediaCacheProgress {
  videoId: string
  mediaType: 'audio' | 'video'
  status: 'starting' | 'downloading' | 'merging' | 'done' | 'error'
  percent: number
  streamIndex: number
  downloaded?: string
  total?: string
  speed?: string
  eta?: string
  phaseLabel: string
  error?: string
  needsAuth?: boolean
  localMedia?: LocalMediaInfo | null
  updatedAt: number
}

export function isValidMediaVideoId(videoId: string): boolean {
  return SAFE_ID_RE.test(videoId)
}

/**
 * Build resilient yt-dlp arguments for caching local offline audio or 720p MP4 video.
 * - Passes `--remote-components ejs:github` alongside `--js-runtimes` so yt-dlp 2026+
 *   can solve YouTube's JS n-challenge (otherwise YouTube hides all audio/video formats).
 * - Passes `--newline --progress --progress-template` for real-time structured download progress.
 * - Prioritizes `[language^=en]` audio tracks so multi-language AI-dubbed videos
 *   always cache the original English audio instead of a higher-bitrate dubbed track.
 * - Prioritizes H.264 (`avc1`) MP4 for instant universal browser/Safari/QuickTime playback.
 */
export function buildYtDlpMediaArgs(opts: {
  mediaType: 'audio' | 'video'
  outputTemplate: string
  youtubeId: string
  viaUvx?: boolean
  proxy?: string
  cookiesFile?: string
  cookiesBrowser?: string
  jsRuntime?: string | null
}): string[] {
  const baseArgs = opts.viaUvx ? ['yt-dlp'] : []
  const formatSelector =
    opts.mediaType === 'video'
      ? 'bestvideo[height<=720][vcodec^=avc1][ext=mp4]+bestaudio[language^=en][ext=m4a]/bestvideo[height<=720][ext=mp4]+bestaudio[language^=en][ext=m4a]/bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio[language^=en]/best[height<=720][ext=mp4]/best[ext=mp4]/best'
      : 'bestaudio[language^=en][ext=m4a]/bestaudio[language^=en][ext=webm]/bestaudio[language^=en]/bestaudio[ext=m4a]/bestaudio[ext=mp3]/bestaudio[ext=webm]/bestaudio/best'

  const args = [
    ...baseArgs,
    '-f',
    formatSelector,
    ...(opts.mediaType === 'video' ? ['--merge-output-format', 'mp4'] : []),
    '--no-playlist',
    '--no-warnings',
    '--newline',
    '--progress',
    '--progress-template',
    'download:ECHOLAB_DL|%(progress._percent_str)s|%(progress._downloaded_bytes_str)s|%(progress._total_bytes_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '-o',
    opts.outputTemplate,
  ]
  if (opts.proxy && opts.proxy.trim()) {
    args.push('--proxy', opts.proxy.trim())
  }
  if (opts.cookiesFile && opts.cookiesFile.trim()) {
    args.push('--cookies', opts.cookiesFile.trim())
  } else if (
    opts.cookiesBrowser &&
    opts.cookiesBrowser !== 'none' &&
    opts.cookiesBrowser !== 'auto'
  ) {
    args.push('--cookies-from-browser', opts.cookiesBrowser.trim())
  }
  if (opts.jsRuntime) {
    args.push('--js-runtimes', opts.jsRuntime, '--remote-components', 'ejs:github')
  }
  args.push(`https://www.youtube.com/watch?v=${opts.youtubeId}`)
  return args
}

function cleanMetricField(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const s = raw.trim()
  if (!s || s === 'NA' || s === 'N/A' || s === 'Unknown' || s.startsWith('~NA')) return undefined
  return s
}

/**
 * Parse a single stdout/stderr line from yt-dlp into structured progress updates.
 * For 720p video downloads (2 streams: video then audio), maps stream 1 to 0-72%,
 * stream 2 to 72-95%, and ffmpeg merge to 97% so the progress bar moves monotonically.
 */
export function parseYtDlpProgressLine(
  rawLine: string,
  mediaType: 'audio' | 'video',
  currentStreamIndex: number
): Partial<MediaCacheProgress> | null {
  const line = rawLine.trim()
  if (!line) return null

  if (/^\[download\]\s+Destination:/i.test(line)) {
    const nextStream = currentStreamIndex + 1
    const isSecondStream = mediaType === 'video' && nextStream >= 2
    return {
      status: 'downloading',
      streamIndex: nextStream,
      phaseLabel:
        mediaType === 'video'
          ? isSecondStream
            ? '正在下载英文原声音轨...'
            : '正在下载 720p 视频流...'
          : '正在下载英文原声音频...',
    }
  }

  if (/^\[(?:Merger|Fixup|ffmpeg|ExtractAudio)\]/i.test(line)) {
    return {
      status: 'merging',
      percent: 97,
      phaseLabel: mediaType === 'video' ? '正在合并音视频 (ffmpeg)...' : '正在封装音频文件...',
      speed: undefined,
      eta: undefined,
    }
  }

  if (/^\[youtube\]/i.test(line)) {
    return {
      status: 'starting',
      phaseLabel: '正在解析 YouTube 高速流地址...',
    }
  }

  // Structured template: ECHOLAB_DL| 42.3%| 22.10MiB| 52.19MiB| 3.45MiB/s|00:08
  if (line.startsWith('ECHOLAB_DL|')) {
    const parts = line.split('|')
    const pctRaw = (parts[1] || '').replace('%', '').trim()
    const streamPct = Number.parseFloat(pctRaw)
    if (!Number.isFinite(streamPct)) return null
    const clamped = Math.max(0, Math.min(100, streamPct))
    const effStream = Math.max(1, currentStreamIndex)
    const overallPct =
      mediaType === 'video'
        ? effStream >= 2
          ? Math.round((72 + clamped * 0.23) * 10) / 10
          : Math.round(clamped * 0.72 * 10) / 10
        : Math.round(clamped * 0.98 * 10) / 10

    const phasePrefix =
      mediaType === 'video'
        ? effStream >= 2
          ? '下载英文音轨'
          : '下载视频流'
        : '下载英文音频'

    return {
      status: 'downloading',
      streamIndex: effStream,
      percent: overallPct,
      downloaded: cleanMetricField(parts[2]),
      total: cleanMetricField(parts[3]),
      speed: cleanMetricField(parts[4]),
      eta: cleanMetricField(parts[5]),
      phaseLabel: `${phasePrefix} ${clamped.toFixed(1)}%`,
    }
  }

  // Standard fallback: [download]  42.3% of   52.19MiB at    3.45MiB/s ETA 00:08
  const stdMatch =
    /^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*([^\s]+)(?:\s+at\s+([^\s]+))?(?:\s+ETA\s+([^\s]+))?/i.exec(
      line
    )
  if (stdMatch) {
    const streamPct = Math.max(0, Math.min(100, Number.parseFloat(stdMatch[1])))
    const effStream = Math.max(1, currentStreamIndex)
    const overallPct =
      mediaType === 'video'
        ? effStream >= 2
          ? Math.round((72 + streamPct * 0.23) * 10) / 10
          : Math.round(streamPct * 0.72 * 10) / 10
        : Math.round(streamPct * 0.98 * 10) / 10

    const phasePrefix =
      mediaType === 'video'
        ? effStream >= 2
          ? '下载英文音轨'
          : '下载视频流'
        : '下载英文音频'

    return {
      status: 'downloading',
      streamIndex: effStream,
      percent: overallPct,
      total: cleanMetricField(stdMatch[2]),
      speed: cleanMetricField(stdMatch[3]),
      eta: cleanMetricField(stdMatch[4]),
      phaseLabel: `${phasePrefix} ${streamPct.toFixed(1)}%`,
    }
  }

  return null
}

export function detectMediaExtAndKind(
  filename: string,
  mimeHint?: string
): { ext: string; mimeType: string; kind: 'audio' | 'video' } | null {
  const lower = filename.trim().toLowerCase()
  const ext = path.extname(lower)
  const known = MEDIA_EXT_MAP[ext]
  if (known) {
    // Allow .webm audio files uploaded with audio/webm MIME to be recognized as audio
    if (ext === '.webm' && (mimeHint?.toLowerCase().startsWith('audio/') || lower.endsWith('.audio.webm'))) {
      return { ext: '.webm', mimeType: 'audio/webm', kind: 'audio' }
    }
    return { ext, ...known }
  }
  const hint = (mimeHint || '').toLowerCase()
  if (hint.includes('video/mp4')) return { ext: '.mp4', mimeType: 'video/mp4', kind: 'video' }
  if (hint.includes('video/webm')) return { ext: '.webm', mimeType: 'video/webm', kind: 'video' }
  if (hint.includes('audio/mp4') || hint.includes('audio/m4a') || hint.includes('audio/x-m4a')) {
    return { ext: '.m4a', mimeType: 'audio/mp4', kind: 'audio' }
  }
  if (hint.includes('audio/mpeg')) return { ext: '.mp3', mimeType: 'audio/mpeg', kind: 'audio' }
  if (hint.includes('audio/wav')) return { ext: '.wav', mimeType: 'audio/wav', kind: 'audio' }
  if (hint.includes('audio/ogg')) return { ext: '.ogg', mimeType: 'audio/ogg', kind: 'audio' }
  if (hint.includes('audio/webm')) return { ext: '.webm', mimeType: 'audio/webm', kind: 'audio' }
  return null
}

/**
 * Find the locally stored offline audio or video file for `videoId` inside `data/media/`.
 */
export function findLocalMediaForVideo(
  rootDir: string,
  videoId: string
): { filePath: string; info: LocalMediaInfo } | null {
  if (!isValidMediaVideoId(videoId)) return null
  const dir = getMediaDir(rootDir)
  if (!fs.existsSync(dir)) return null

  let entries: string[]
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return null
  }

  const prefix = `${videoId}.`
  const match = entries.find((name) => {
    if (!name.startsWith(prefix)) return false
    if (name.includes('.dl-')) return false
    if (name.endsWith('.part') || name.endsWith('.tmp')) return false
    const ext = path.extname(name).toLowerCase()
    return ext in MEDIA_EXT_MAP
  })
  if (!match) return null

  const filePath = path.resolve(dir, match)
  if (!filePath.startsWith(dir + path.sep)) return null
  let stat: fs.Stats
  try {
    stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size <= 0) return null
  } catch {
    return null
  }

  const ext = path.extname(match).toLowerCase()
  const meta = MEDIA_EXT_MAP[ext]
  const isAudioWebm = ext === '.webm' && match.toLowerCase().includes('.audio.')
  const kind: 'audio' | 'video' = isAudioWebm ? 'audio' : meta.kind
  const mimeType = isAudioWebm ? 'audio/webm' : meta.mimeType

  return {
    filePath,
    info: {
      kind,
      filename: match,
      mimeType,
      sizeBytes: stat.size,
      url: `/api/videos/${encodeURIComponent(videoId)}/media?v=${Math.floor(stat.mtimeMs)}`,
    },
  }
}

export function deleteLocalMediaForVideo(
  rootDir: string,
  videoId: string,
  opts?: { preserveStagePrefix?: string }
): boolean {
  if (!isValidMediaVideoId(videoId)) return false
  const dir = getMediaDir(rootDir)
  if (!fs.existsSync(dir)) return false
  let removed = false
  const prefix = `${videoId}.`
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue
    if (opts?.preserveStagePrefix && name.startsWith(opts.preserveStagePrefix)) continue
    const target = path.resolve(dir, name)
    if (!target.startsWith(dir + path.sep)) continue
    try {
      fs.unlinkSync(target)
      removed = true
    } catch {
      // ignore
    }
  }
  return removed
}

/**
 * Remove only temporary staging files (`${videoId}.dl-...`) without touching
 * any existing live offline audio/video file for `videoId`.
 */
export function cleanupStagedMediaDownloads(
  rootDir: string,
  videoId: string,
  stageTag?: string
): number {
  if (!isValidMediaVideoId(videoId)) return 0
  const dir = getMediaDir(rootDir)
  if (!fs.existsSync(dir)) return 0
  const prefix = stageTag ? `${videoId}.${stageTag}.` : `${videoId}.dl-`
  let removed = 0
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue
    const target = path.resolve(dir, name)
    if (!target.startsWith(dir + path.sep)) continue
    try {
      fs.unlinkSync(target)
      removed += 1
    } catch {
      // ignore
    }
  }
  return removed
}

/**
 * Promote a completed staged yt-dlp download (`${videoId}.${stageTag}.<ext>`)
 * into the live media slot, replacing any older cached media ONLY after the new
 * file is verified on disk (so failed/cancelled upgrades never lose existing audio).
 */
export function promoteStagedMediaDownload(
  rootDir: string,
  videoId: string,
  stageTag: string,
  mediaType: 'audio' | 'video'
): { filePath: string; info: LocalMediaInfo } | null {
  if (!isValidMediaVideoId(videoId)) return null
  const dir = getMediaDir(rootDir)
  if (!fs.existsSync(dir)) return null

  const stagePrefix = `${videoId}.${stageTag}.`
  const match = fs.readdirSync(dir).find((name) => {
    if (!name.startsWith(stagePrefix)) return false
    if (name.endsWith('.part') || name.endsWith('.tmp')) return false
    const ext = path.extname(name).toLowerCase()
    return ext in MEDIA_EXT_MAP
  })
  if (!match) return null

  const stagedPath = path.resolve(dir, match)
  if (!stagedPath.startsWith(dir + path.sep)) return null
  try {
    const st = fs.statSync(stagedPath)
    if (!st.isFile() || st.size <= 0) return null
  } catch {
    return null
  }

  const ext = path.extname(match).toLowerCase()
  const finalName =
    mediaType === 'audio' && ext === '.webm' ? `${videoId}.audio.webm` : `${videoId}${ext}`
  const finalPath = path.resolve(dir, finalName)

  // Delete older live media (and any stale staging files) while preserving our completed file
  deleteLocalMediaForVideo(rootDir, videoId, { preserveStagePrefix: stagePrefix })
  fs.renameSync(stagedPath, finalPath)
  cleanupStagedMediaDownloads(rootDir, videoId, stageTag)
  return findLocalMediaForVideo(rootDir, videoId)
}

/**
 * Build frame-accurate ffmpeg arguments to mux a user's dubbed voice recording
 * onto a trimmed segment of the locally cached offline video (.mp4).
 * When recorded at a non-1x speed (e.g., 0.75x), applies `setpts` so video pacing
 * matches the user's exact recorded voice speed.
 */
export function buildFfmpegDubMuxArgs(opts: {
  sourceVideoPath: string
  dubAudioPath: string
  outputMp4Path: string
  startSec: number
  durationSec: number
  playbackRate?: number
}): string[] {
  const start = Math.max(0, Number.isFinite(opts.startSec) ? opts.startSec : 0)
  const duration = Math.max(0.5, Math.min(600, Number.isFinite(opts.durationSec) ? opts.durationSec : 5))
  const rate =
    opts.playbackRate && Number.isFinite(opts.playbackRate)
      ? Math.max(0.5, Math.min(2.0, opts.playbackRate))
      : 1

  const args: string[] = [
    '-y',
    '-ss',
    start.toFixed(3),
    '-t',
    duration.toFixed(3),
    '-i',
    opts.sourceVideoPath,
    '-i',
    opts.dubAudioPath,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
  ]
  if (Math.abs(rate - 1) > 0.01) {
    args.push('-vf', `setpts=${(1 / rate).toFixed(4)}*PTS`)
  }
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '22',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-shortest',
    opts.outputMp4Path
  )
  return args
}

/**
 * Serves a local audio/video file with full RFC 7233 HTTP 206 Range streaming
 * so browser `<video>` / `<audio>` seeking and millisecond loops work smoothly.
 */
export function buildMediaRangeResponse(
  filePath: string,
  mimeType: string,
  rangeHeader: string | null
): Response {
  const stat = fs.statSync(filePath)
  const total = stat.size
  const baseHeaders: Record<string, string> = {
    'Content-Type': mimeType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
  }

  if (!rangeHeader) {
    return new Response(Bun.file(filePath), {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(total),
      },
    })
  }

  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!m) {
    return new Response('Invalid Range header', {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    })
  }

  let start = m[1] ? Number.parseInt(m[1], 10) : 0
  let end = m[2] ? Number.parseInt(m[2], 10) : total - 1
  if (!m[1] && m[2]) {
    // Suffix byte range: bytes=-500
    const suffix = Number.parseInt(m[2], 10)
    start = Math.max(0, total - suffix)
    end = total - 1
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    })
  }
  end = Math.min(end, total - 1)
  const chunkLength = end - start + 1

  return new Response(Bun.file(filePath).slice(start, end + 1), {
    status: 206,
    headers: {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(chunkLength),
    },
  })
}
