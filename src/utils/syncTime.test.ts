import { describe, expect, it } from 'bun:test'
import type { Segment } from '../types'
import { YOUTUBE_SPEED_OPTIONS } from './playbackRate'
import {
  extractSentenceKeyWords,
  findSegmentAtTime,
  shouldSyncSubtitleAtTime,
} from './syncTime'

const CONTINUOUS_SEGMENTS: Segment[] = [
  { id: 's0000', chapter: 'Intro', speaker: 'Lex', start: 0, end: 12, ts: '00:00', text: 'The following is a conversation with Boris Cherny.', expressions: [] },
  { id: 's0001', chapter: 'Intro', speaker: 'Lex', start: 12, end: 30, ts: '00:12', text: 'Throughout its history, Anthropic has created several AI systems that fundamentally transformed the entire industry.', expressions: [] },
  { id: 's0002', chapter: 'Intro', speaker: 'Lex', start: 30, end: 41, ts: '00:30', text: 'There are a lot of great AI models and companies.', expressions: [] },
  { id: 's0003', chapter: 'Intro', speaker: 'Lex', start: 41, end: 48, ts: '00:41', text: 'The competition is intense and hard to predict.', expressions: [] },
  { id: 's0004', chapter: 'Intro', speaker: 'Lex', start: 48, end: 67, ts: '00:48', text: 'And while it is fun to track the winners of the week.', expressions: [] },
  { id: 's0005', chapter: 'Main', speaker: 'Boris', start: 67, end: 75, ts: '01:07', text: 'World-class engineers building agentic tooling.', expressions: [] },
]

describe('findSegmentAtTime & multi-speed playback sync', () => {
  it('selects #2 (00:12) when video time is 0:17', () => {
    expect(findSegmentAtTime(CONTINUOUS_SEGMENTS, 17)?.id).toBe('s0001')
  })

  it('transitions cleanly across 6 consecutive segments at ALL 5 YouTube speeds (0.5x to 1.5x)', () => {
    for (const speed of YOUTUBE_SPEED_OPTIONS) {
      let mediaTime = 0
      let prevTime = 0
      const visited: string[] = []
      const tickWallSec = 0.1 // 100ms poll interval

      // Simulate playing from 0s to 72s at this exact playback speed
      while (mediaTime <= 72) {
        mediaTime = Number((mediaTime + tickWallSec * speed).toFixed(4))
        const shouldSync = shouldSyncSubtitleAtTime({
          sec: mediaTime,
          prevSec: prevTime,
          isPlaying: true,
          nowMs: 5000,
          seekGuardUntilMs: 0,
        })
        expect(shouldSync).toBe(true)
        prevTime = mediaTime

        const seg = findSegmentAtTime(CONTINUOUS_SEGMENTS, mediaTime)
        if (seg && visited[visited.length - 1] !== seg.id) {
          visited.push(seg.id)
        }
      }

      // Every single speed must visit the exact same 6 segments in exact chronological order!
      expect(visited).toEqual(['s0000', 's0001', 's0002', 's0003', 's0004', 's0005'])
    }
  })

  it('syncs when user manually scrubs timeline while paused, but ignores micro-jitter', () => {
    expect(
      shouldSyncSubtitleAtTime({
        sec: 17.0,
        prevSec: 0.0,
        isPlaying: false,
        nowMs: 5000,
        seekGuardUntilMs: 0,
      })
    ).toBe(true)

    expect(
      shouldSyncSubtitleAtTime({
        sec: 12.1,
        prevSec: 12.0,
        isPlaying: false,
        nowMs: 5000,
        seekGuardUntilMs: 0,
      })
    ).toBe(false)
  })

  it('respects manual seek settle guard window', () => {
    expect(
      shouldSyncSubtitleAtTime({
        sec: 5.0,
        prevSec: 30.0,
        isPlaying: true,
        nowMs: 1200,
        seekGuardUntilMs: 1500,
      })
    ).toBe(false)
  })

  it('extractSentenceKeyWords surfaces high-value vocabulary and filters stopwords', () => {
    const words = extractSentenceKeyWords(CONTINUOUS_SEGMENTS[1].text, 6)
    expect(words).toContain('fundamentally')
    expect(words).toContain('transformed')
    expect(words).not.toContain('that')
    expect(words).not.toContain('the')
  })
})
