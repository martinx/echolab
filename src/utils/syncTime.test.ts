import { describe, expect, it } from 'bun:test'
import type { Segment } from '../types'
import { findSegmentAtTime } from './syncTime'

const SAMPLE_SEGMENTS: Segment[] = [
  {
    id: 's0000',
    chapter: 'Introduction',
    speaker: 'Lex Fridman',
    start: 0,
    end: 12,
    ts: '00:00',
    text: 'The following is a conversation...',
    expressions: [],
  },
  {
    id: 's0001',
    chapter: 'Introduction',
    speaker: 'Lex Fridman',
    start: 12,
    end: 30,
    ts: '00:12',
    text: 'Throughout its history, Anthropic has created...',
    expressions: [],
  },
  {
    id: 's0002',
    chapter: 'Introduction',
    speaker: 'Lex Fridman',
    start: 30,
    end: 45,
    ts: '00:30',
    text: 'And now let us welcome our guests...',
    expressions: [],
  },
]

describe('findSegmentAtTime', () => {
  it('selects #2 (00:12) when video time is 0:17', () => {
    expect(findSegmentAtTime(SAMPLE_SEGMENTS, 17)?.id).toBe('s0001')
  })

  it('transitions cleanly at exact segment boundary (12.0s -> s0001)', () => {
    expect(findSegmentAtTime(SAMPLE_SEGMENTS, 0)?.id).toBe('s0000')
    expect(findSegmentAtTime(SAMPLE_SEGMENTS, 11.5)?.id).toBe('s0000')
    expect(findSegmentAtTime(SAMPLE_SEGMENTS, 12.0)?.id).toBe('s0001')
    expect(findSegmentAtTime(SAMPLE_SEGMENTS, 30.0)?.id).toBe('s0002')
  })

  it('handles past-end timestamps and empty lists gracefully', () => {
    expect(findSegmentAtTime(SAMPLE_SEGMENTS, 999)?.id).toBe('s0002')
    expect(findSegmentAtTime([], 17)).toBeNull()
  })
})
