import { describe, expect, test } from 'bun:test'
import {
  evaluatePlaybackTick,
  resolveActiveLoopRange,
  shouldSnapToLoopStartOnPlay,
} from './playbackLoop'

describe('playbackLoop engine (single-sentence loop, slice loop, seek grace & refresh)', () => {
  const seg = { start: 25.2, end: 29.8 }
  const slice = { start: 12.0, end: 132.0 }

  test('resolves exact loop ranges for off, sentence, and slice modes', () => {
    expect(resolveActiveLoopRange('off', seg, slice)).toBeNull()
    expect(resolveActiveLoopRange('sentence', seg, slice)).toEqual({
      start: 25.2,
      end: 29.8,
      mode: 'sentence',
    })
    expect(resolveActiveLoopRange('slice', seg, slice)).toEqual({
      start: 12.0,
      end: 132.0,
      mode: 'slice',
    })
  })

  test('does NOT wipe loop during YouTube seekTo grace window when getCurrentTime still reports old position', () => {
    // User clicked sentence [25.2, 29.8] while video was previously at 8.1s; 100ms later YT still returns 8.1s
    const activeLoop = resolveActiveLoopRange('sentence', seg, slice)
    const tick = evaluatePlaybackTick({
      currentTime: 8.1,
      isPlaying: true,
      nowMs: 1100,
      seekGraceUntilMs: 2000,
      oneShotRange: null,
      activeLoopRange: activeLoop,
    })
    expect(tick.kind).toBe('none')
    expect(tick.reportTime).toBe(25.2)

    // Same protection for one-shot AB / full-slice playback during seek grace
    const oneShotTick = evaluatePlaybackTick({
      currentTime: 8.1,
      isPlaying: true,
      nowMs: 1100,
      seekGraceUntilMs: 2000,
      oneShotRange: { start: 25.2, end: 29.8, mode: 'ab' },
      activeLoopRange: activeLoop,
    })
    expect(oneShotTick.kind).toBe('none')
  })

  test('loops single sentence seamlessly when crossing end (even at 1.5x or via native YouTube Play)', () => {
    const activeLoop = resolveActiveLoopRange('sentence', seg, slice)
    // Inside sentence -> normal playback
    expect(
      evaluatePlaybackTick({
        currentTime: 27.4,
        isPlaying: true,
        nowMs: 5000,
        seekGraceUntilMs: 2000,
        oneShotRange: null,
        activeLoopRange: activeLoop,
      }).kind
    ).toBe('none')

    // Reached end (29.8s) -> loops back to 25.2s BEFORE reporting time
    const wrap = evaluatePlaybackTick({
      currentTime: 29.82,
      isPlaying: true,
      nowMs: 5000,
      seekGraceUntilMs: 2000,
      oneShotRange: null,
      activeLoopRange: activeLoop,
    })
    expect(wrap).toEqual({
      kind: 'seek_loop',
      seekTo: 25.2,
      reportTime: 25.2,
    })
  })

  test('loops entire slice when crossing slice end while allowing sentences inside slice to advance', () => {
    const sliceLoop = resolveActiveLoopRange('slice', seg, slice)
    // Mid-slice -> does NOT seek back early even when crossing a sentence boundary (29.9s)
    expect(
      evaluatePlaybackTick({
        currentTime: 29.9,
        isPlaying: true,
        nowMs: 5000,
        seekGraceUntilMs: 2000,
        oneShotRange: null,
        activeLoopRange: sliceLoop,
      }).kind
    ).toBe('none')

    // End of slice (132.0s) -> loops back to slice start (12.0s)
    expect(
      evaluatePlaybackTick({
        currentTime: 132.05,
        isPlaying: true,
        nowMs: 5000,
        seekGraceUntilMs: 2000,
        oneShotRange: null,
        activeLoopRange: sliceLoop,
      })
    ).toEqual({
      kind: 'seek_loop',
      seekTo: 12.0,
      reportTime: 12.0,
    })
  })

  test('allows deliberate far manual scrub outside loop without fighting the user', () => {
    const activeLoop = resolveActiveLoopRange('sentence', seg, slice)
    // User manually dragged timeline to 95.0s -> reports 95.0s so App syncs activeSegment to 95.0s
    const scrub = evaluatePlaybackTick({
      currentTime: 95.0,
      isPlaying: true,
      nowMs: 5000,
      seekGraceUntilMs: 2000,
      oneShotRange: null,
      activeLoopRange: activeLoop,
    })
    expect(scrub).toEqual({ kind: 'none', reportTime: 95.0 })
  })

  test('snaps playhead into selected sentence or slice when pressing Play after refresh', () => {
    const activeLoop = resolveActiveLoopRange('sentence', seg, slice)
    expect(shouldSnapToLoopStartOnPlay(0, activeLoop)).toBe(true)
    expect(shouldSnapToLoopStartOnPlay(29.8, activeLoop)).toBe(true)
    expect(shouldSnapToLoopStartOnPlay(26.5, activeLoop)).toBe(false)
    expect(shouldSnapToLoopStartOnPlay(0, null)).toBe(false)
  })

  test('end_one_shot reports a timestamp strictly inside the finished sentence so highlight never jumps to sentence #2', () => {
    // Sentence #1 is [0.079, 4.149]; Sentence #2 starts at 4.149.
    // Ending single-sentence dubbing at t=4.16 must report < 4.149 so activeSegId stays on Sentence #1!
    const res = evaluatePlaybackTick({
      currentTime: 4.16,
      isPlaying: true,
      nowMs: 5000,
      seekGraceUntilMs: 2000,
      oneShotRange: { start: 0.079, end: 4.149, mode: 'ab' },
      activeLoopRange: null,
    })
    expect(res.kind).toBe('end_one_shot')
    expect(res.reportTime).toBeLessThan(4.149)
    expect(res.reportTime).toBeGreaterThanOrEqual(0.079)
  })
})
