import type { Segment } from '../types'

const CONTENT_WORD_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'of', 'in', 'on', 'at', 'to', 'for', 'with',
  'by', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its', 'this',
  'that', 'these', 'those', 'i', 'you', 'he', 'she', 'we', 'they', 'me', 'him', 'her', 'us',
  'them', 'my', 'your', 'his', 'our', 'their', 'so', 'just', 'like', 'very', 'really',
  'actually', 'basically', 'well', 'yeah', 'yes', 'no', 'not', 'then', 'than', 'more', 'most',
  'some', 'any', 'all', 'one', 'two', 'have', 'has', 'had', 'do', 'does', 'did', 'will',
  'would', 'can', 'could', 'should', 'must', 'may', 'might', 'there', 'here', 'when', 'where',
  'what', 'which', 'who', 'whom', 'whose', 'how', 'why', 'about', 'into', 'out', 'up', 'down',
  'over', 'under', 'again', 'also', 'even', 'only', 'much', 'many', 'such', 'other', 'another',
  'each', 'every', 'both', 'few', 'own', 'same', 'too', 'now', 'still', 'back', 'going',
  'know', 'think', 'mean', 'want', 'need', 'make', 'made', 'take', 'took', 'get', 'got',
  'see', 'saw', 'say', 'said', 'said', 'look', 'come', 'came', 'good', 'great', 'thing',
  'things', 'people', 'time', 'way', 'kind', 'sort', 'lot', 'because', 'through', 'while',
  'after', 'before', 'between', 'during', 'without', 'within', 'around', 'being', 'doing',
  'having', 'don', 'doesn', 'didn', 'won', 'wouldn', 'couldn', 'shouldn', 'isn', 'aren',
  'wasn', 'weren', 'haven', 'hasn', 'hadn', 've', 're', 'll', 'let', 'us', 'our', 'its',
])

/**
 * Find the transcript segment corresponding to playback media time `sec`.
 * Media time from YouTube's `getCurrentTime()` is invariant to playback speed (0.5x–1.5x).
 * At exact boundaries (e.g., seg1 ends at 12 and seg2 starts at 12), prefers the newly starting segment.
 */
export function findSegmentAtTime(segments: Segment[], sec: number): Segment | null {
  if (!segments.length || !Number.isFinite(sec) || sec < 0) return null

  const probe = sec + 0.05
  let lo = 0
  let hi = segments.length - 1
  let candidateIdx = -1

  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (segments[mid].start <= probe) {
      candidateIdx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }

  if (candidateIdx === -1) {
    return segments[0]
  }

  return segments[candidateIdx]
}

/**
 * Decide whether a player time tick should trigger subtitle auto-follow sync.
 * Works identically across 0.5x, 0.75x, 1.0x, 1.25x, and 1.5x playback speeds:
 * - While playing: sync on every tick regardless of tiny per-tick delta at 0.5x/0.75x.
 * - While paused: sync only when the user dragged the timeline scrubber (>= 0.4s jump).
 */
export function shouldSyncSubtitleAtTime(params: {
  sec: number
  prevSec: number
  isPlaying: boolean
  nowMs: number
  seekGuardUntilMs: number
}): boolean {
  if (params.nowMs < params.seekGuardUntilMs) return false
  if (params.prevSec < 0) return false
  const delta = Math.abs(params.sec - params.prevSec)
  if (params.isPlaying) {
    return delta > 0.01
  }
  return delta >= 0.4
}

/**
 * Extract high-value content words from a sentence for the Mode 1 "Sentence Spotlight" card.
 * Filters out stopwords and short function words, sorting richer/longer vocabulary first while
 * preserving clean readability.
 */
export function extractSentenceKeyWords(text: string, limit = 8): string[] {
  const matches = text.match(/[A-Za-z][A-Za-z'-]{2,}/g) || []
  const seen = new Set<string>()
  const scored: Array<{ word: string; idx: number; score: number }> = []

  matches.forEach((raw, idx) => {
    const cleaned = raw.replace(/^['-]+|['-]+$/g, '')
    const low = cleaned.toLowerCase()
    if (cleaned.length < 4 || seen.has(low) || CONTENT_WORD_STOPWORDS.has(low)) return
    seen.add(low)
    const bonus = (cleaned.includes('-') ? 3 : 0) + (cleaned.length >= 7 ? 2 : 0)
    scored.push({ word: cleaned, idx, score: cleaned.length + bonus })
  })

  return scored
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, limit)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => x.word)
}
