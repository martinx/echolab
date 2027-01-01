import type { Segment, Slice } from '../types'

export type LoopMode = 'off' | 'sentence' | 'slice'

export interface ActiveLoopRange {
  start: number
  end: number
  mode: 'sentence' | 'slice'
}

export interface OneShotPlaybackRange {
  start: number
  end: number
  mode: 'sentence' | 'slice' | 'ab'
}

export interface PlaybackPrefs {
  loopMode: LoopMode
  blindMode: boolean
  playbackRate: number
}

/**
 * Compute the live loop range from the currently selected loop mode, active sentence, and active slice.
 */
export function resolveActiveLoopRange(
  loopMode: LoopMode,
  activeSegment: Pick<Segment, 'start' | 'end'> | null,
  activeSlice: Pick<Slice, 'start' | 'end'> | null
): ActiveLoopRange | null {
  if (loopMode === 'sentence' && activeSegment) {
    return {
      start: Math.max(0, activeSegment.start),
      end: Math.max(activeSegment.start + 0.25, activeSegment.end),
      mode: 'sentence',
    }
  }
  if (loopMode === 'slice' && activeSlice) {
    return {
      start: Math.max(0, activeSlice.start),
      end: Math.max(activeSlice.start + 0.5, activeSlice.end),
      mode: 'slice',
    }
  }
  return null
}

/**
 * When the user presses Play (YouTube native button or Spacebar) while a loop mode is selected,
 * snap into the loop start if the playhead is outside or already past the end of the selected range.
 */
export function shouldSnapToLoopStartOnPlay(
  currentTime: number,
  activeLoopRange: ActiveLoopRange | null
): boolean {
  if (!activeLoopRange) return false
  return currentTime < activeLoopRange.start - 0.5 || currentTime >= activeLoopRange.end - 0.1
}

export type LoopTickAction =
  | { kind: 'none'; reportTime: number }
  | { kind: 'clear_one_shot'; reportTime: number }
  | { kind: 'end_one_shot'; reportTime: number }
  | { kind: 'seek_loop'; seekTo: number; reportTime: number }

/**
 * Pure per-tick playback range evaluator shared by both YouTube iframe and local HTML5 media players.
 *
 * Key guarantees:
 * 1. Respects `seekGraceUntilMs` so slow YouTube `seekTo()` updates never prematurely clear a range.
 * 2. Enforces `activeLoopRange` even if playback started via YouTube's native Play button or Spacebar.
 * 3. Wraps back to `start` BEFORE reporting time when crossing `end` so sentence highlights never flicker.
 */
export function evaluatePlaybackTick(params: {
  currentTime: number
  isPlaying: boolean
  nowMs: number
  seekGraceUntilMs: number
  oneShotRange: OneShotPlaybackRange | null
  activeLoopRange: ActiveLoopRange | null
}): LoopTickAction {
  const { currentTime, isPlaying, nowMs, seekGraceUntilMs, oneShotRange, activeLoopRange } = params
  if (!isPlaying) {
    return { kind: 'none', reportTime: currentTime }
  }

  const inSeekGrace = nowMs < seekGraceUntilMs

  // 1. One-shot range (e.g., AB compare playback or Play Full Slice while in single-sentence mode)
  if (oneShotRange) {
    if (!inSeekGrace && (currentTime < oneShotRange.start - 1.5 || currentTime > oneShotRange.end + 2.5)) {
      return { kind: 'clear_one_shot', reportTime: currentTime }
    }
    if (!inSeekGrace && currentTime >= oneShotRange.end - 0.05) {
      // Keep reportTime strictly inside the finished range so adjacent next sentence (start === end)
      // never gets falsely selected when a single-sentence recording or AB clip ends.
      const insideEnd = Math.max(oneShotRange.start, oneShotRange.end - 0.08)
      return { kind: 'end_one_shot', reportTime: insideEnd }
    }
    return { kind: 'none', reportTime: currentTime }
  }

  // 2. Persistent active loop range (single sentence or whole slice)
  if (activeLoopRange) {
    if (inSeekGrace) {
      // While seek is settling, never fire a false wrap or jump back to stale pre-seek timestamps
      return { kind: 'none', reportTime: activeLoopRange.start }
    }
    // Natural end crossing (generous +2.5s window covers 1.5x speed and brief background tab throttles)
    if (currentTime >= activeLoopRange.end - 0.05 && currentTime <= activeLoopRange.end + 2.5) {
      return {
        kind: 'seek_loop',
        seekTo: activeLoopRange.start,
        reportTime: activeLoopRange.start,
      }
    }
  }

  return { kind: 'none', reportTime: currentTime }
}
