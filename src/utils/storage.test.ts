import { afterEach, describe, expect, it } from 'bun:test'
import type { VideoDataset, VideoMeta } from '../types'
import {
  DEFAULT_SETTINGS,
  loadPlaybackPrefs,
  resolveNextActiveVideoAfterDelete,
  sanitizeSettingsForBackup,
  saveCustomVideo,
  savePlaybackPrefs,
  saveWordbook,
  validateBackupPayload,
} from './storage'

const origLocalStorage = globalThis.localStorage

function installMockStorage(failOnCallNumber?: number) {
  const store = new Map<string, string>()
  let setCalls = 0
  const mock = {
    get length() {
      return store.size
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null
    },
    getItem(k: string) {
      return store.get(k) ?? null
    },
    setItem(k: string, v: string) {
      setCalls++
      if (failOnCallNumber && setCalls === failOnCallNumber) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      store.set(k, v)
    },
    removeItem(k: string) {
      store.delete(k)
    },
    clear() {
      store.clear()
    },
  }
  ;(globalThis as unknown as { localStorage: Storage }).localStorage = mock as unknown as Storage
  return store
}

afterEach(() => {
  ;(globalThis as unknown as { localStorage: Storage }).localStorage = origLocalStorage
})

describe('storage durability & backup sanitization (P0-02, P0-03)', () => {
  it('strips API keys, cookie paths, and proxy credentials from exported backups', () => {
    const dirty = {
      ...DEFAULT_SETTINGS,
      aiApiKey: 'sk-secret-ai-key',
      ttsOpenAiApiKey: 'sk-secret-tts-key',
      importCookiesFile: '/Users/secret/youtube-cookies.txt',
      importProxy: 'http://user:pass@127.0.0.1:7890',
      aiBaseUrl: 'https://user:token@api.example.com/v1',
    }
    const clean = sanitizeSettingsForBackup(dirty)
    expect('aiApiKey' in clean).toBe(false)
    expect('ttsOpenAiApiKey' in clean).toBe(false)
    expect('importCookiesFile' in clean).toBe(false)
    expect('importProxy' in clean).toBe(false)
    expect(clean.aiBaseUrl).toBe('https://api.example.com/v1')
    expect(clean.defaultPlaybackRate).toBe(DEFAULT_SETTINGS.defaultPlaybackRate)
  })

  it('rejects malformed backup JSON and strips unknown secret fields on restore', () => {
    expect(validateBackupPayload(null).ok).toBe(false)
    expect(validateBackupPayload({ version: 99 }).ok).toBe(false)
    expect(validateBackupPayload({ wordbook: 'not-an-array' }).ok).toBe(false)

    const okRes = validateBackupPayload({
      version: 1,
      settings: { defaultPlaybackRate: 1.0, aiApiKey: 'should-be-dropped' },
      wordbook: [{ term: 'harness', zh: '框架' }],
    })
    expect(okRes.ok).toBe(true)
    expect(okRes.data?.settings?.defaultPlaybackRate).toBe(1.0)
    expect('aiApiKey' in (okRes.data?.settings || {})).toBe(false)
    expect(okRes.data?.wordbook?.length).toBe(1)
  })

  it('fails closed and rolls back on localStorage QuotaExceededError (P0-03)', () => {
    // Fail on the 2nd setItem call (metadata write after dataset write)
    const store = installMockStorage(2)
    const meta: VideoMeta = {
      id: 'AbCdEfGhIjK',
      youtubeId: 'AbCdEfGhIjK',
      title: 'Test Video',
      speakers: 'Host',
      accent: 'US English',
      durationTs: '01:00',
      sliceCount: 1,
      segmentCount: 1,
      expressionCount: 0,
      tags: ['Test'],
    }
    const ds: VideoDataset = {
      ...meta,
      durationSec: 60,
      slices: [],
      segments: [],
      expressions: [],
    }

    const res = saveCustomVideo(meta, ds)
    expect(res.ok).toBe(false)
    expect(res.quotaExceeded).toBe(true)
    expect(res.videos).toEqual([])
    // Verify dataset key was rolled back cleanly (no orphan data)
    expect(store.has('echolab_custom_video_data_v1_AbCdEfGhIjK')).toBe(false)

    // Also verify saveWordbook surfaces QuotaExceededError instead of swallowing it
    installMockStorage(1)
    const wbRes = saveWordbook([])
    expect(wbRes.ok).toBe(false)
    expect(wbRes.quotaExceeded).toBe(true)
  })

  it('resolveNextActiveVideoAfterDelete switches cleanly only when active video is removed', () => {
    const v1: VideoMeta = {
      id: 'vidA',
      youtubeId: 'vidA',
      title: 'A',
      speakers: 'S',
      accent: 'US',
      durationTs: '01:00',
      sliceCount: 1,
      segmentCount: 1,
      expressionCount: 0,
      tags: [],
    }
    const v2: VideoMeta = { ...v1, id: 'vidB', youtubeId: 'vidB', title: 'B' }
    // Deleting non-active video preserves current active video
    expect(resolveNextActiveVideoAfterDelete([v1], 'vidA', 'vidB')).toBe('vidA')
    // Deleting active video falls back to next remaining video
    expect(resolveNextActiveVideoAfterDelete([v2], 'vidA', 'vidA')).toBe('vidB')
    // Deleting last video returns empty string
    expect(resolveNextActiveVideoAfterDelete([], 'vidA', 'vidA')).toBe('')
  })

  it('persists loopMode (sentence/slice/off), blindMode, and playbackRate (default 1x) cleanly across page reloads', () => {
    installMockStorage()
    expect(loadPlaybackPrefs(DEFAULT_SETTINGS)).toEqual({
      loopMode: 'sentence',
      blindMode: false,
      playbackRate: 1,
    })

    savePlaybackPrefs({ loopMode: 'slice', blindMode: true, playbackRate: 0.75 })
    expect(loadPlaybackPrefs(DEFAULT_SETTINGS)).toEqual({
      loopMode: 'slice',
      blindMode: true,
      playbackRate: 0.75,
    })

    savePlaybackPrefs({ loopMode: 'off', blindMode: false, playbackRate: 1.25 })
    expect(loadPlaybackPrefs(DEFAULT_SETTINGS)).toEqual({
      loopMode: 'off',
      blindMode: false,
      playbackRate: 1.25,
    })
  })
})
