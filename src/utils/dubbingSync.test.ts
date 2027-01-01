import { describe, expect, test } from 'bun:test'
import {
  computeDubAudioPlaybackRate,
  computeDubCountdownState,
  computeExpectedDubAudioTime,
  formatDubExportFilename,
  resolveDubRange,
  shouldResyncDubAudio,
} from './dubbingSync'

describe('dubbingSync (video-synced voiceover alignment & export helpers)', () => {
  const seg = { id: 's0010', start: 25.0, end: 30.5, ts: '00:25' }
  const slice = { id: 'slice-01', start: 12.0, end: 132.0, startTs: '00:12', endTs: '02:12' }

  test('resolves distinct range & storage key for sentence vs whole-slice dubbing', () => {
    const sentRange = resolveDubRange('sentence', seg, slice)
    expect(sentRange).toEqual({
      start: 25.0,
      end: 30.5,
      scope: 'sentence',
      key: 'seg:s0010',
      label: '本句 00:25',
    })

    const sliceRange = resolveDubRange('slice', seg, slice)
    expect(sliceRange).toEqual({
      start: 12.0,
      end: 132.0,
      scope: 'slice',
      key: 'slice:slice-01',
      label: '整段 00:12–02:12',
    })
  })

  test('maps video elapsed time into wall-clock dub audio time accurately across 0.75x and 1x speeds', () => {
    // At 1x: 4s of video progress == 4s into recorded audio
    expect(
      computeExpectedDubAudioTime({ videoTime: 29.0, dubStartVideoSec: 25.0, dubRate: 1 })
    ).toBeCloseTo(4.0, 2)

    // At 0.75x: 3s of video progress took 4s of wall-clock recording time
    expect(
      computeExpectedDubAudioTime({ videoTime: 28.0, dubStartVideoSec: 25.0, dubRate: 0.75 })
    ).toBeCloseTo(4.0, 2)
  })

  test('detects audio-video drift above 160ms threshold and ignores micro-jitter', () => {
    expect(shouldResyncDubAudio(4.05, 4.0)).toBe(false)
    expect(shouldResyncDubAudio(4.25, 4.0)).toBe(true)
    expect(shouldResyncDubAudio(3.75, 4.0)).toBe(true)
  })

  test('computes dub audio rate ratio safely when replaying at another speed', () => {
    expect(computeDubAudioPlaybackRate(0.75, 0.75)).toBe(1)
    expect(computeDubAudioPlaybackRate(1.0, 0.75)).toBe(1.33)
    expect(computeDubAudioPlaybackRate(0.75, 1.0)).toBe(0.75)
  })

  test('formats sanitized MP4 export filenames', () => {
    expect(formatDubExportFilename('owfR2IAV-dk', 65, 132)).toBe(
      'echolab-dub-owfR2IAV-dk-01m05s-02m12s.mp4'
    )
  })

  test('computeDubCountdownState calculates speed-aware remaining time, ending-soon warning, and manual overtime', () => {
    // 4.0s sentence at 1x -> 4.0s total; after 1.5s -> 2.5s remaining (not ending soon yet)
    const mid1x = computeDubCountdownState({
      startSec: 0,
      endSec: 4.0,
      playbackRate: 1,
      elapsedWallMs: 1500,
    })
    expect(mid1x.totalWallSec).toBeCloseTo(4.0, 2)
    expect(mid1x.formattedRemaining).toBe('2.5s')
    expect(mid1x.isEndingSoon).toBe(false)
    expect(mid1x.isOvertime).toBe(false)

    // Same 4.0s sentence at 0.75x -> 5.33s wall-clock total; at 4.2s -> 1.1s left (ending soon!)
    const endSlow = computeDubCountdownState({
      startSec: 0,
      endSec: 4.0,
      playbackRate: 0.75,
      elapsedWallMs: 4200,
    })
    expect(endSlow.totalWallSec).toBeCloseTo(5.33, 2)
    expect(endSlow.isEndingSoon).toBe(true)
    expect(endSlow.isOvertime).toBe(false)

    // Overtime in manual-stop mode: 5.2s elapsed on a 4.0s 1x sentence -> +1.2s overtime
    const over = computeDubCountdownState({
      startSec: 0,
      endSec: 4.0,
      playbackRate: 1,
      elapsedWallMs: 5200,
    })
    expect(over.isOvertime).toBe(true)
    expect(over.progressPct).toBe(100)
    expect(over.formattedRemaining).toBe('+1.2s')

    // Long slice (> 60s remaining) formats as M:SS
    const longSlice = computeDubCountdownState({
      startSec: 0,
      endSec: 120,
      playbackRate: 1,
      elapsedWallMs: 45000,
    })
    expect(longSlice.formattedRemaining).toBe('1:15')
  })
})
