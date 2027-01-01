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
 */
let interactiveCount = 0
const interactiveListeners = new Set<(busy: boolean) => void>()

export function isInteractiveAiBusy(): boolean {
  return interactiveCount > 0
}

export function subscribeInteractiveAiBusy(fn: (busy: boolean) => void): () => void {
  interactiveListeners.add(fn)
  return () => interactiveListeners.delete(fn)
}

export function acquireInteractiveAiSlot(): () => void {
  interactiveCount += 1
  if (interactiveCount === 1) {
    interactiveListeners.forEach((fn) => fn(true))
  }
  let released = false
  return () => {
    if (released) return
    released = true
    interactiveCount = Math.max(0, interactiveCount - 1)
    if (interactiveCount === 0) {
      interactiveListeners.forEach((fn) => fn(false))
    }
  }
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
