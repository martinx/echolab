import type {
  AiBundleSummary,
  AiDiscoveredExpression,
  AiProfilePayload,
  AiSentenceAnalysis,
  AiTermAnalysis,
  AppSettings,
  EchoLabOfflinePack,
  VideoAiBundle,
  VideoDataset,
  VideoMeta,
} from '../types'
import { hashTextContent } from './aiClient'

export interface AiProfileMeta {
  profileKey: string
  provider: string
  model: string
  languageMode: 'bilingual' | 'english'
  sliceSeconds: number
}

/**
 * Deterministic profile key isolating every combination of:
 * provider + endpoint host + model + languageMode + sliceSeconds.
 * Switching model or sliceSeconds creates a separate partition; prior models stay intact.
 */
export function makeAiProfileMeta(
  settings: Pick<
    AppSettings,
    'aiProvider' | 'aiBaseUrl' | 'aiModel' | 'aiLanguageMode' | 'targetSliceSeconds'
  >
): AiProfileMeta {
  const provider = settings.aiProvider || 'ollama'
  const safeBase = (settings.aiBaseUrl || 'http://127.0.0.1:11434/v1')
    .trim()
    .replace(/:\/\/[^/@]+@/, '://')
    .replace(/\/+$/, '')
    .toLowerCase()
  const model = (settings.aiModel || 'qwen3.5:9b').trim()
  const languageMode = settings.aiLanguageMode === 'english' ? 'english' : 'bilingual'
  const sliceSeconds = Math.max(30, Math.min(1800, Math.round(settings.targetSliceSeconds || 120)))
  const profileKey = `${provider}@${hashTextContent(safeBase)}::${model.toLowerCase()}::${languageMode}::${sliceSeconds}s`
  return { profileKey, provider, model, languageMode, sliceSeconds }
}

export function makeTermBundleItemKey(segId: string, term: string): string {
  return `${segId || 'global'}::${term.trim().toLowerCase()}`
}

/**
 * Interactive GPU priority coordination:
 * Whenever the user clicks a manual AI action (term deep-dive, sentence spotlight, retell),
 * the background preloader immediately pauses & yields Ollama GPU until the interactive request finishes.
 * Uses unique token slots with an automatic TTL safety lease so an HMR reload or dropped stream
 * can NEVER permanently wedge the background preloader in "waiting for foreground AI".
 */
const activeInteractiveSlots = new Map<symbol, ReturnType<typeof setTimeout>>()
const interactiveListeners = new Set<(busy: boolean) => void>()

export function isInteractiveAiBusy(): boolean {
  return activeInteractiveSlots.size > 0
}

export function subscribeInteractiveAiBusy(fn: (busy: boolean) => void): () => void {
  interactiveListeners.add(fn)
  return () => interactiveListeners.delete(fn)
}

/**
 * Wait until all foreground interactive AI requests finish, or until `isCancelled()` returns true.
 * Guarantees zero listener leaks across every resolution path.
 */
export function waitForInteractiveAiIdle(
  isCancelled: () => boolean,
  cooldownMs = 800
): Promise<void> {
  if (isCancelled() || !isInteractiveAiBusy()) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let settled = false
    let cooldownTimer: ReturnType<typeof setTimeout> | null = null
    let pollTimer: ReturnType<typeof setInterval> | null = null

    const finish = () => {
      if (settled) return
      settled = true
      unsub()
      if (pollTimer) clearInterval(pollTimer)
      if (cooldownTimer) clearTimeout(cooldownTimer)
      resolve()
    }

    const unsub = subscribeInteractiveAiBusy((busy) => {
      if (!busy && !settled) {
        if (cooldownTimer) clearTimeout(cooldownTimer)
        if (cooldownMs <= 0) {
          finish()
        } else {
          cooldownTimer = setTimeout(() => {
            if (!isInteractiveAiBusy() || isCancelled()) {
              finish()
            }
          }, cooldownMs)
        }
      } else if (busy && cooldownTimer) {
        clearTimeout(cooldownTimer)
        cooldownTimer = null
      }
    })

    // Safety poll in case isCancelled() flips while idle waiting
    pollTimer = setInterval(() => {
      if (isCancelled() || !isInteractiveAiBusy()) {
        if (isCancelled()) {
          finish()
        } else if (!cooldownTimer) {
          if (cooldownMs <= 0) {
            finish()
          } else {
            cooldownTimer = setTimeout(() => {
              if (!isInteractiveAiBusy() || isCancelled()) finish()
            }, cooldownMs)
          }
        }
      }
    }, 300)
  })
}

export interface OfflinePackExportStatus {
  ready: boolean
  completedModels: string[]
  bestSlicesMined: number
  expectedSlices: number
}

/**
 * An offline course pack (.echolab-pack.json) is only exportable once at least one AI profile
 * has finished 100% of the video's slices — preventing partial/half-baked exports.
 */
export function getVideoOfflinePackExportStatus(v: Pick<VideoMeta, 'sliceCount' | 'aiBundles'>): OfflinePackExportStatus {
  const baseSlices = Math.max(1, Number(v.sliceCount || 0))
  const bundles = v.aiBundles || []
  if (bundles.length === 0) {
    return {
      ready: false,
      completedModels: [],
      bestSlicesMined: 0,
      expectedSlices: baseSlices,
    }
  }

  const completedModels: string[] = []
  let bestSlicesMined = 0
  let bestExpected = baseSlices
  let bestRatio = -1

  for (const b of bundles) {
    const expected =
      b.sliceSeconds && b.sliceSeconds !== 120
        ? Math.max(1, Math.round((baseSlices * 120) / b.sliceSeconds))
        : baseSlices
    const mined = Math.max(0, Number(b.slicesMined || 0))
    if (mined >= expected) {
      completedModels.push(b.model)
    }
    const ratio = expected > 0 ? mined / expected : 0
    if (ratio > bestRatio) {
      bestRatio = ratio
      bestSlicesMined = mined
      bestExpected = expected
    }
  }

  return {
    ready: completedModels.length > 0,
    completedModels,
    bestSlicesMined,
    expectedSlices: bestExpected,
  }
}

export function acquireInteractiveAiSlot(maxHoldMs = 75_000): () => void {
  const token = Symbol('interactive-ai-slot')
  const wasIdle = activeInteractiveSlots.size === 0

  const release = () => {
    const timer = activeInteractiveSlots.get(token)
    if (!timer) return
    clearTimeout(timer)
    activeInteractiveSlots.delete(token)
    if (activeInteractiveSlots.size === 0) {
      interactiveListeners.forEach((fn) => fn(false))
    }
  }

  const safetyTimer = setTimeout(release, Math.max(50, maxHoldMs))
  activeInteractiveSlots.set(token, safetyTimer)
  if (wasIdle) {
    interactiveListeners.forEach((fn) => fn(true))
  }
  return release
}

/**
 * Resolve an item from the video's SQLite AI bundle.
 * - Strict isolation when `allowOfflineFallback === false`: ONLY returns exact match for `profileKey`
 *   so switching Model 1 -> Model 2 triggers fresh generation for Model 2 without reusing Model 1.
 * - Offline / zero-AI fallback when `allowOfflineFallback === true` (e.g. AI disabled, offline pack,
 *   or built-in MIT Demo): falls back gracefully to any precomputed profile bundled with the video!
 */
export function resolveTermFromBundle(
  bundle: VideoAiBundle | null,
  profileKey: string,
  segId: string,
  term: string,
  allowOfflineFallback: boolean
): { value: AiTermAnalysis; isOfflineFallback: boolean; sourceModel: string } | null {
  if (!bundle) return null
  const exactKey = makeTermBundleItemKey(segId, term)
  const termLow = term.trim().toLowerCase()

  const findInProfile = (prof?: AiProfilePayload): AiTermAnalysis | null => {
    if (!prof) return null
    if (prof.termAnalyses[exactKey]) return prof.termAnalyses[exactKey]
    // Fallback to same term from another occurrence within the same profile if exact segId wasn't stored
    const suffix = `::${termLow}`
    for (const [k, v] of Object.entries(prof.termAnalyses)) {
      if (k.endsWith(suffix)) return v
    }
    return null
  }

  const exactProf = bundle.profiles[profileKey]
  const exactHit = findInProfile(exactProf)
  if (exactHit) {
    return {
      value: exactHit,
      isOfflineFallback: false,
      sourceModel: exactProf.summary.model || exactHit.model,
    }
  }

  if (!allowOfflineFallback) return null

  const sorted = Object.values(bundle.profiles).sort(
    (a, b) => (b.summary.updatedAt || 0) - (a.summary.updatedAt || 0)
  )
  for (const prof of sorted) {
    const hit = findInProfile(prof)
    if (hit) {
      return {
        value: hit,
        isOfflineFallback: true,
        sourceModel: prof.summary.model || hit.model,
      }
    }
  }
  return null
}

export function resolveSentenceFromBundle(
  bundle: VideoAiBundle | null,
  profileKey: string,
  segId: string,
  allowOfflineFallback: boolean
): { value: AiSentenceAnalysis; isOfflineFallback: boolean; sourceModel: string } | null {
  if (!bundle || !segId) return null
  const exactProf = bundle.profiles[profileKey]
  if (exactProf?.sentenceAnalyses[segId]) {
    const val = exactProf.sentenceAnalyses[segId]
    return {
      value: val,
      isOfflineFallback: false,
      sourceModel: exactProf.summary.model || val.model,
    }
  }
  if (!allowOfflineFallback) return null
  const sorted = Object.values(bundle.profiles).sort(
    (a, b) => (b.summary.updatedAt || 0) - (a.summary.updatedAt || 0)
  )
  for (const prof of sorted) {
    if (prof.sentenceAnalyses[segId]) {
      const val = prof.sentenceAnalyses[segId]
      return {
        value: val,
        isOfflineFallback: true,
        sourceModel: prof.summary.model || val.model,
      }
    }
  }
  return null
}

export function resolveSliceIdiomsFromBundle(
  bundle: VideoAiBundle | null,
  profileKey: string,
  sliceId: string,
  allowOfflineFallback: boolean
): { value: AiDiscoveredExpression[]; isOfflineFallback: boolean; sourceModel: string } | null {
  if (!bundle || !sliceId) return null
  const exactProf = bundle.profiles[profileKey]
  if (exactProf && sliceId in exactProf.sliceIdioms) {
    return {
      value: exactProf.sliceIdioms[sliceId],
      isOfflineFallback: false,
      sourceModel: exactProf.summary.model,
    }
  }
  if (!allowOfflineFallback) return null
  const sorted = Object.values(bundle.profiles).sort(
    (a, b) => (b.summary.updatedAt || 0) - (a.summary.updatedAt || 0)
  )
  for (const prof of sorted) {
    if (sliceId in prof.sliceIdioms) {
      return {
        value: prof.sliceIdioms[sliceId],
        isOfflineFallback: true,
        sourceModel: prof.summary.model,
      }
    }
  }
  return null
}

export async function fetchVideoAiBundle(
  videoId: string,
  signal?: AbortSignal
): Promise<VideoAiBundle | null> {
  try {
    const res = await fetch(`/api/videos/${encodeURIComponent(videoId)}/ai-bundle`, { signal })
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; bundle?: VideoAiBundle }
    return data.ok && data.bundle ? data.bundle : null
  } catch {
    return null
  }
}

export async function saveVideoAiItem(params: {
  videoId: string
  profile: AiProfileMeta
  itemType: 'slice_idioms' | 'term' | 'sentence'
  itemKey: string
  contentHash?: string
  payload: AiDiscoveredExpression[] | AiTermAnalysis | AiSentenceAnalysis
}): Promise<AiBundleSummary | null> {
  try {
    const res = await fetch(`/api/videos/${encodeURIComponent(params.videoId)}/ai-item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: params.profile,
        itemType: params.itemType,
        itemKey: params.itemKey,
        contentHash: params.contentHash || '',
        payload: params.payload,
      }),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; summary?: AiBundleSummary }
    return data.ok && data.summary ? data.summary : null
  } catch {
    return null
  }
}

export async function deleteVideoAiProfile(
  videoId: string,
  profileKey: string
): Promise<{ ok: boolean; summaries?: AiBundleSummary[] }> {
  try {
    const res = await fetch(`/api/videos/${encodeURIComponent(videoId)}/ai-profile/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileKey }),
    })
    const data = (await res.json()) as { ok?: boolean; summaries?: AiBundleSummary[] }
    return { ok: Boolean(res.ok && data.ok), summaries: data.summaries }
  } catch {
    return { ok: false }
  }
}

export async function importOfflineCoursePack(
  pack: EchoLabOfflinePack
): Promise<{ ok: boolean; meta?: VideoMeta; dataset?: VideoDataset; error?: string }> {
  try {
    const res = await fetch('/api/videos/import-pack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pack),
    })
    const data = (await res.json()) as {
      ok?: boolean
      meta?: VideoMeta
      dataset?: VideoDataset
      error?: string
    }
    if (!res.ok || !data.ok || !data.meta || !data.dataset) {
      return { ok: false, error: data.error || `导入失败 (HTTP ${res.status})` }
    }
    return { ok: true, meta: data.meta, dataset: data.dataset }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Format remaining background AI preheat ETA cleanly in Chinese (e.g. `约剩 3分12秒`, `约剩 42秒`).
 */
export function formatPreloadEta(remainingCalls: number, avgCallMs: number): string {
  if (remainingCalls <= 0 || !Number.isFinite(avgCallMs) || avgCallMs <= 0) return ''
  const totalSec = Math.max(1, Math.round((remainingCalls * avgCallMs) / 1000))
  if (totalSec < 60) return `约剩 ${totalSec}秒`
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60)
    const remMins = mins % 60
    return `约剩 ${hrs}小时${remMins}分`
  }
  return secs >= 5 ? `约剩 ${mins}分${secs}秒` : `约剩 ${mins}分钟`
}

/**
 * Two-tier background AI budget:
 * - Immediate learning window (`sliceOrderIdx < 2`, i.e., current slice + next 1 slice) gets full
 *   deep-dive preheating (idioms + lead sentence + top 2 terms) for instant 0ms opens.
 * - Remaining slices in full-video mode run 1-call fast idiom scanning (`slice_idioms` only),
 *   cutting full 40-slice preheat from ~200 LLM calls (~30 min) down to ~44 calls (~4-5 min)!
 */
export function shouldDeepDiveSliceInBackground(
  sliceOrderIdx: number,
  isFullVideoMode: boolean
): boolean {
  return sliceOrderIdx < (isFullVideoMode ? 2 : 3)
}
