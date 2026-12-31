import type { AppSettings, CustomWordGroup, VideoDataset, VideoMeta, WordbookEntry } from '../types'

import { resolveSupportedPlaybackRate } from './playbackRate'

const WORDBOOK_KEY = 'echolab_wordbook_v1'
const WORD_GROUPS_KEY = 'echolab_word_groups_v1'
const SETTINGS_KEY = 'echolab_settings_v1'
const PROGRESS_KEY = 'echolab_completed_slices_v1'
const CUSTOM_VIDEOS_META_KEY = 'echolab_custom_videos_meta_v1'
const CUSTOM_VIDEO_DATA_PREFIX = 'echolab_custom_video_data_v1_'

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
  defaultPlaybackRate: 0.75,
  defaultLoopSentence: true,
  defaultBlindMode: false,
  abPauseMs: 450,
  speechLang: 'en-US',
  autoDictionaryLookup: true,
  quickClickAddsToWordbook: false,
  importProxy: '',
  importCookiesBrowser: 'none',
  importCookiesFile: '',
  targetSliceSeconds: 120,
  aiEnabled: true,
  aiProvider: 'ollama',
  aiBaseUrl: 'http://127.0.0.1:11434/v1',
  aiModel: 'qwen3.5:9b',
  aiApiKey: '',
  aiAutoMineSlice: true,
  aiLanguageMode: 'bilingual',
  ttsEngine: 'edge-neural',
  ttsVoice: 'en-US-AndrewMultilingualNeural',
  ttsRate: '+0%',
  ttsOpenAiBaseUrl: 'http://127.0.0.1:8880/v1',
  ttsOpenAiModel: 'kokoro',
  ttsOpenAiVoice: 'af_heart',
  ttsOpenAiApiKey: '',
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

export function saveWordGroups(groups: CustomWordGroup[]): void {
  try {
    localStorage.setItem(WORD_GROUPS_KEY, JSON.stringify(groups))
  } catch {
    // ignore
  }
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return DEFAULT_SETTINGS
    const parsed = JSON.parse(raw)
    const merged = { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) }
    return {
      ...merged,
      defaultPlaybackRate: resolveSupportedPlaybackRate(merged.defaultPlaybackRate),
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // ignore
  }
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

export function saveWordbook(entries: WordbookEntry[]): void {
  try {
    localStorage.setItem(WORDBOOK_KEY, JSON.stringify(entries))
  } catch {
    // ignore
  }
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

export function saveCompletedSlices(map: Record<string, boolean>): void {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map))
  } catch {
    // ignore
  }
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

export function saveCustomVideo(meta: VideoMeta, dataset: VideoDataset): VideoMeta[] {
  const existing = loadCustomVideosMeta().filter((v) => v.id !== meta.id)
  const next = [{ ...meta, isCustom: true }, ...existing]
  try {
    localStorage.setItem(CUSTOM_VIDEOS_META_KEY, JSON.stringify(next))
    localStorage.setItem(CUSTOM_VIDEO_DATA_PREFIX + meta.id, JSON.stringify(dataset))
  } catch {
    // ignore
  }
  return next
}

export function loadCustomVideoDataset(videoId: string): VideoDataset | null {
  try {
    const raw = localStorage.getItem(CUSTOM_VIDEO_DATA_PREFIX + videoId)
    return raw ? (JSON.parse(raw) as VideoDataset) : null
  } catch {
    return null
  }
}

export function deleteCustomVideo(videoId: string): VideoMeta[] {
  const next = loadCustomVideosMeta().filter((v) => v.id !== videoId)
  try {
    localStorage.setItem(CUSTOM_VIDEOS_META_KEY, JSON.stringify(next))
    localStorage.removeItem(CUSTOM_VIDEO_DATA_PREFIX + videoId)
  } catch {
    // ignore
  }
  return next
}
