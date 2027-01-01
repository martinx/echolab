import type { AppSettings, CustomWordGroup, VideoDataset, VideoMeta, WordbookEntry } from '../types'
import type { LoopMode, PlaybackPrefs } from './playbackLoop'
import { resolveSupportedPlaybackRate } from './playbackRate'

const WORDBOOK_KEY = 'echolab_wordbook_v1'
const WORD_GROUPS_KEY = 'echolab_word_groups_v1'
const SETTINGS_KEY = 'echolab_settings_v1'
const PLAYBACK_PREFS_KEY = 'echolab_playback_prefs_v1'
const PROGRESS_KEY = 'echolab_completed_slices_v1'
const CUSTOM_VIDEOS_META_KEY = 'echolab_custom_videos_meta_v1'
const CUSTOM_VIDEO_DATA_PREFIX = 'echolab_custom_video_data_v1_'

export interface StorageWriteResult {
  ok: boolean
  error?: string
  quotaExceeded?: boolean
}

export interface CustomVideoWriteResult extends StorageWriteResult {
  videos: VideoMeta[]
}

export interface SanitizedBackupPayload {
  exportedAt: string
  version: number
  settings: Partial<AppSettings>
  wordGroups: CustomWordGroup[]
  wordbook: WordbookEntry[]
  completedSlices: Record<string, boolean>
}

export const GROUP_COLORS = [
  '#f59e0b',
  '#38bdf8',
  '#f43f5e',
  '#10b981',
  '#a78bfa',
  '#fb7185',
  '#22d3ee',
  '#84cc16',
]

export const DEFAULT_WORD_GROUPS: CustomWordGroup[] = [
  { id: 'idioms', label: '习语 / 口语表达', color: '#f59e0b' },
  { id: 'engineering', label: '工程高频词', color: '#38bdf8' },
  { id: 'listening_traps', label: '易听糊 / 连读', color: '#f43f5e' },
  { id: 'mastered', label: '已掌握', color: '#10b981', isMastered: true },
]

export const DEFAULT_SETTINGS: AppSettings = {
  defaultPlaybackRate: 1,
  slowSpeechRate: 0.75,
  defaultLoopSentence: true,
  defaultBlindMode: false,
  abPauseMs: 450,
  speechLang: 'en-US',
  autoDictionaryLookup: true,
  quickClickAddsToWordbook: false,
  importProxy: '',
  importCookiesBrowser: 'auto',
  importCookiesFile: '',
  targetSliceSeconds: 120,
  aiEnabled: true,
  aiAssistantName: '小回声',
  aiProvider: 'ollama',
  aiBaseUrl: 'http://127.0.0.1:11434/v1',
  aiModel: 'qwen3.5:9b',
  aiApiKey: '',
  aiAutoMineSlice: true,
  aiAutoPreload: true,
  aiPreloadWindowSlices: 5,
  aiLanguageMode: 'bilingual',
  ttsEngine: 'edge-neural',
  ttsVoice: 'en-US-AndrewNeural',
  ttsRate: '+0%',
  ttsOpenAiBaseUrl: 'http://127.0.0.1:8880/v1',
  ttsOpenAiModel: 'kokoro',
  ttsOpenAiVoice: 'af_heart',
  ttsOpenAiApiKey: '',
  strictLocalMode: false,
}

/** Explicit allowlist of non-sensitive settings safe to include in exported JSON backups. */
const EXPORTABLE_SETTING_KEYS: Array<keyof AppSettings> = [
  'defaultPlaybackRate',
  'slowSpeechRate',
  'defaultLoopSentence',
  'defaultBlindMode',
  'abPauseMs',
  'speechLang',
  'autoDictionaryLookup',
  'quickClickAddsToWordbook',
  'targetSliceSeconds',
  'aiEnabled',
  'aiAssistantName',
  'aiProvider',
  'aiBaseUrl',
  'aiModel',
  'aiAutoMineSlice',
  'aiAutoPreload',
  'aiPreloadWindowSlices',
  'aiLanguageMode',
  'ttsEngine',
  'ttsVoice',
  'ttsRate',
  'ttsOpenAiBaseUrl',
  'ttsOpenAiModel',
  'ttsOpenAiVoice',
  'strictLocalMode',
]

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { name?: string; code?: number; message?: string }
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014 ||
    /quota/i.test(String(e.message || ''))
  )
}

function safeSetItem(key: string, value: string): StorageWriteResult {
  try {
    localStorage.setItem(key, value)
    return { ok: true }
  } catch (err) {
    const quotaExceeded = isQuotaError(err)
    return {
      ok: false,
      quotaExceeded,
      error: quotaExceeded
        ? '浏览器本地存储空间已满（localStorage 配额不足），请立即导出备份 JSON 并清理不常用的本地手动导入视频。'
        : `本地存储写入失败：${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

/**
 * Strip all secrets and machine-local sensitive fields from settings before exporting backups.
 * Never exports API keys, cookie file paths, or proxies containing credentials.
 */
export function sanitizeSettingsForBackup(settings: AppSettings): Partial<AppSettings> {
  const safe: Partial<AppSettings> = {}
  for (const key of EXPORTABLE_SETTING_KEYS) {
    const val = settings[key]
    if (key === 'aiBaseUrl' || key === 'ttsOpenAiBaseUrl') {
      // Strip embedded URL credentials if any (e.g. https://user:pass@host)
      const str = String(val || '')
      ;(safe as Record<string, unknown>)[key] = str.replace(/:\/\/[^/@]+@/, '://')
    } else {
      ;(safe as Record<string, unknown>)[key] = val
    }
  }
  return safe
}

export function validateBackupPayload(raw: unknown): {
  ok: boolean
  error?: string
  data?: {
    settings?: Partial<AppSettings>
    wordGroups?: CustomWordGroup[]
    wordbook?: WordbookEntry[]
    completedSlices?: Record<string, boolean>
  }
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '备份文件内容不是有效的 JSON 对象。' }
  }
  const obj = raw as Record<string, unknown>
  if (obj.version !== undefined && (typeof obj.version !== 'number' || obj.version > 2)) {
    return { ok: false, error: `不支持的备份版本号：${String(obj.version)}` }
  }

  let settings: Partial<AppSettings> | undefined
  if (obj.settings !== undefined) {
    if (!obj.settings || typeof obj.settings !== 'object' || Array.isArray(obj.settings)) {
      return { ok: false, error: '备份中的 settings 字段格式无效。' }
    }
    const rawSettings = obj.settings as Record<string, unknown>
    settings = {}
    for (const key of EXPORTABLE_SETTING_KEYS) {
      if (key in rawSettings && typeof rawSettings[key] === typeof DEFAULT_SETTINGS[key]) {
        ;(settings as Record<string, unknown>)[key] = rawSettings[key]
      }
    }
  }

  let wordGroups: CustomWordGroup[] | undefined
  if (obj.wordGroups !== undefined) {
    if (!Array.isArray(obj.wordGroups) || obj.wordGroups.length > 200) {
      return { ok: false, error: '备份中的 wordGroups 必须是数组且不超过 200 项。' }
    }
    wordGroups = obj.wordGroups
      .filter(
        (g): g is CustomWordGroup =>
          Boolean(g && typeof g === 'object' && typeof (g as CustomWordGroup).id === 'string' && typeof (g as CustomWordGroup).label === 'string')
      )
      .map((g) => ({
        id: g.id.slice(0, 64),
        label: g.label.slice(0, 64),
        color: typeof g.color === 'string' ? g.color : GROUP_COLORS[0],
        isMastered: Boolean(g.isMastered),
      }))
  }

  let wordbook: WordbookEntry[] | undefined
  if (obj.wordbook !== undefined) {
    if (!Array.isArray(obj.wordbook) || obj.wordbook.length > 10000) {
      return { ok: false, error: '备份中的 wordbook 必须是数组且不超过 10,000 项。' }
    }
    wordbook = obj.wordbook
      .filter((w) => Boolean(w && typeof w === 'object' && typeof (w as WordbookEntry).term === 'string'))
      .map((w) => normalizeWordbookEntry(w as Partial<WordbookEntry>))
  }

  let completedSlices: Record<string, boolean> | undefined
  if (obj.completedSlices !== undefined) {
    if (!obj.completedSlices || typeof obj.completedSlices !== 'object' || Array.isArray(obj.completedSlices)) {
      return { ok: false, error: '备份中的 completedSlices 格式无效。' }
    }
    completedSlices = {}
    for (const [k, v] of Object.entries(obj.completedSlices as Record<string, unknown>)) {
      if (typeof v === 'boolean') completedSlices[k] = v
    }
  }

  if (!settings && !wordGroups && !wordbook && !completedSlices) {
    return { ok: false, error: '备份文件中未包含可恢复的 EchoLab 学习数据。' }
  }

  return { ok: true, data: { settings, wordGroups, wordbook, completedSlices } }
}

export function estimateStorageUsageKB(): number {
  try {
    let bytes = 0
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith('echolab_')) continue
      const v = localStorage.getItem(k) || ''
      bytes += (k.length + v.length) * 2
    }
    return Math.round(bytes / 1024)
  } catch {
    return 0
  }
}

export function loadWordGroups(): CustomWordGroup[] {
  try {
    const raw = localStorage.getItem(WORD_GROUPS_KEY)
    if (!raw) return DEFAULT_WORD_GROUPS
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_WORD_GROUPS
  } catch {
    return DEFAULT_WORD_GROUPS
  }
}

export function saveWordGroups(groups: CustomWordGroup[]): StorageWriteResult {
  return safeSetItem(WORD_GROUPS_KEY, JSON.stringify(groups))
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return DEFAULT_SETTINGS
    const parsed = JSON.parse(raw)
    const merged = { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) }
    return {
      ...merged,
      // Auto-upgrade legacy unconfigured 'none' default to self-healing 'auto' mode
      importCookiesBrowser:
        merged.importCookiesBrowser === 'none' ? 'auto' : merged.importCookiesBrowser,
      defaultPlaybackRate: resolveSupportedPlaybackRate(merged.defaultPlaybackRate),
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

export function saveSettings(settings: AppSettings): StorageWriteResult {
  return safeSetItem(SETTINGS_KEY, JSON.stringify(settings))
}

export function getAiAssistantLabel(settings?: Pick<AppSettings, 'aiAssistantName'> | null): string {
  const custom = (settings?.aiAssistantName || '').trim()
  return custom || '小回声'
}

export function loadPlaybackPrefs(fallbackSettings?: AppSettings): PlaybackPrefs {
  const base = fallbackSettings ?? loadSettings()
  const fallback: PlaybackPrefs = {
    loopMode: base.defaultLoopSentence ? 'sentence' : 'off',
    blindMode: Boolean(base.defaultBlindMode),
    playbackRate: 1,
  }
  try {
    const raw = localStorage.getItem(PLAYBACK_PREFS_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<{
      loopMode: string
      blindMode: unknown
      playbackRate: unknown
    }>
    const loopMode: LoopMode =
      parsed.loopMode === 'sentence' || parsed.loopMode === 'slice' || parsed.loopMode === 'off'
        ? parsed.loopMode
        : fallback.loopMode
    const blindMode = typeof parsed.blindMode === 'boolean' ? parsed.blindMode : fallback.blindMode
    const playbackRate =
      typeof parsed.playbackRate === 'number' && Number.isFinite(parsed.playbackRate)
        ? resolveSupportedPlaybackRate(parsed.playbackRate)
        : 1
    return { loopMode, blindMode, playbackRate }
  } catch {
    return fallback
  }
}

export function savePlaybackPrefs(prefs: PlaybackPrefs): StorageWriteResult {
  return safeSetItem(PLAYBACK_PREFS_KEY, JSON.stringify(prefs))
}

export function normalizeWordbookEntry(raw: Partial<WordbookEntry>): WordbookEntry {
  const now = Date.now()
  return {
    id: raw.id || `wb-${now}-${Math.random().toString(36).slice(2, 6)}`,
    term: raw.term || '',
    group: raw.group || 'listening_traps',
    phonetic: raw.phonetic || '',
    audioUrl: raw.audioUrl || '',
    zh: raw.zh || '',
    en: raw.en || '',
    contexts: Array.isArray(raw.contexts) ? raw.contexts : [],
    addedAt: raw.addedAt || now,
    reviewCount: typeof raw.reviewCount === 'number' ? raw.reviewCount : 0,
    intervalDays: typeof raw.intervalDays === 'number' ? raw.intervalDays : 0,
    nextReviewAt: typeof raw.nextReviewAt === 'number' ? raw.nextReviewAt : now,
  }
}

export function loadWordbook(): WordbookEntry[] {
  try {
    const raw = localStorage.getItem(WORDBOOK_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(normalizeWordbookEntry) : []
  } catch {
    return []
  }
}

export function saveWordbook(entries: WordbookEntry[]): StorageWriteResult {
  return safeSetItem(WORDBOOK_KEY, JSON.stringify(entries))
}

export type ReviewRating = 'again' | 'hard' | 'good' | 'mastered'

export function applySrsRating(
  entry: WordbookEntry,
  rating: ReviewRating,
  now = Date.now(),
  masteredGroupId = 'mastered',
  fallbackGroupId = 'listening_traps'
): WordbookEntry {
  const DAY = 24 * 60 * 60 * 1000
  if (rating === 'again') {
    return {
      ...entry,
      reviewCount: entry.reviewCount + 1,
      intervalDays: 0,
      nextReviewAt: now + 60 * 1000,
      group: entry.group === masteredGroupId ? fallbackGroupId : entry.group,
    }
  }
  if (rating === 'hard') {
    return {
      ...entry,
      reviewCount: entry.reviewCount + 1,
      intervalDays: 1,
      nextReviewAt: now + 1 * DAY,
    }
  }
  if (rating === 'good') {
    const nextDays = entry.intervalDays <= 1 ? 3 : Math.min(21, Math.round(entry.intervalDays * 2.2))
    return {
      ...entry,
      reviewCount: entry.reviewCount + 1,
      intervalDays: nextDays,
      nextReviewAt: now + nextDays * DAY,
    }
  }
  return {
    ...entry,
    group: masteredGroupId,
    reviewCount: entry.reviewCount + 1,
    intervalDays: 30,
    nextReviewAt: now + 30 * DAY,
  }
}

export function loadCompletedSlices(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveCompletedSlices(map: Record<string, boolean>): StorageWriteResult {
  return safeSetItem(PROGRESS_KEY, JSON.stringify(map))
}

export function loadCustomVideosMeta(): VideoMeta[] {
  try {
    const raw = localStorage.getItem(CUSTOM_VIDEOS_META_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Transactional custom video save (P0-03):
 * Writes the large dataset body FIRST, then updates metadata catalog.
 * If either write fails (e.g., QuotaExceededError), rolls back cleanly and returns `{ ok: false }`.
 */
export function saveCustomVideo(meta: VideoMeta, dataset: VideoDataset): CustomVideoWriteResult {
  const prev = loadCustomVideosMeta()
  const dataKey = CUSTOM_VIDEO_DATA_PREFIX + meta.id
  const prevDatasetRaw = (() => {
    try {
      return localStorage.getItem(dataKey)
    } catch {
      return null
    }
  })()

  // Step 1: Write large dataset first
  const dataWrite = safeSetItem(dataKey, JSON.stringify(dataset))
  if (!dataWrite.ok) {
    return { ...dataWrite, videos: prev }
  }

  // Step 2: Update metadata list
  const next = [{ ...meta, isCustom: true }, ...prev.filter((v) => v.id !== meta.id)]
  const metaWrite = safeSetItem(CUSTOM_VIDEOS_META_KEY, JSON.stringify(next))
  if (!metaWrite.ok) {
    // Roll back dataset write so storage never ends up half-written
    try {
      if (prevDatasetRaw === null) localStorage.removeItem(dataKey)
      else localStorage.setItem(dataKey, prevDatasetRaw)
    } catch {
      // best effort rollback
    }
    return { ...metaWrite, videos: prev }
  }

  return { ok: true, videos: next }
}

export function loadCustomVideoDataset(videoId: string): VideoDataset | null {
  try {
    const raw = localStorage.getItem(CUSTOM_VIDEO_DATA_PREFIX + videoId)
    return raw ? (JSON.parse(raw) as VideoDataset) : null
  } catch {
    return null
  }
}

export function deleteCustomVideo(videoId: string): CustomVideoWriteResult {
  const prev = loadCustomVideosMeta()
  const next = prev.filter((v) => v.id !== videoId)
  const res = safeSetItem(CUSTOM_VIDEOS_META_KEY, JSON.stringify(next))
  if (!res.ok) {
    return { ...res, videos: prev }
  }
  try {
    localStorage.removeItem(CUSTOM_VIDEO_DATA_PREFIX + videoId)
  } catch {
    // ignore
  }
  return { ok: true, videos: next }
}

/**
 * Determine the next active video ID after deleting a video from the library.
 * Keeps the current video if another video was deleted; otherwise picks the first remaining video.
 */
export function resolveNextActiveVideoAfterDelete(
  remaining: VideoMeta[],
  currentActiveId: string,
  deletedId: string
): string {
  if (currentActiveId !== deletedId) return currentActiveId
  return remaining[0]?.id || ''
}
