import type { Segment } from '../types'

/**
 * Find the transcript segment corresponding to playback time `sec`.
 * At exact boundaries (e.g., seg1 ends at 12 and seg2 starts at 12), prefers the newly starting segment.
 */
export function findSegmentAtTime(segments: Segment[], sec: number): Segment | null {
  if (!segments.length || !Number.isFinite(sec) || sec < 0) return null

  // Binary search for the rightmost segment with start <= sec + 0.05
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
    // Before first segment starts
    return segments[0]
  }

  return segments[candidateIdx]
}
