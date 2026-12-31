import { describe, expect, test } from 'bun:test'
import { resolveSupportedPlaybackRate, YOUTUBE_SPEED_OPTIONS } from './playbackRate'

describe('playbackRate', () => {
  test('all UI speed options are standard YouTube 0.25x discrete rates', () => {
    for (const rate of YOUTUBE_SPEED_OPTIONS) {
      expect((rate * 100) % 25).toBe(0)
    }
  })

  test('snaps legacy or unsupported rates (0.85, 1.15) to nearest available YouTube rate', () => {
    const ytAvailable = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
    expect(resolveSupportedPlaybackRate(0.85, ytAvailable)).toBe(0.75)
    expect(resolveSupportedPlaybackRate(1.15, ytAvailable)).toBe(1.25)
    expect(resolveSupportedPlaybackRate(0.75, ytAvailable)).toBe(0.75)
    expect(resolveSupportedPlaybackRate(1.0, ytAvailable)).toBe(1)
  })

  test('ignores YouTube uninitialized placeholder [1] so 0.5x/0.75x/1.5x are not snapped to 1x', () => {
    expect(resolveSupportedPlaybackRate(0.5, [1])).toBe(0.5)
    expect(resolveSupportedPlaybackRate(0.75, [1])).toBe(0.75)
    expect(resolveSupportedPlaybackRate(1.5, [1])).toBe(1.5)
  })
})
