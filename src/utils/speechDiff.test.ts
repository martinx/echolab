import { describe, expect, test } from 'bun:test'
import { evaluateSpeech } from './speechDiff'

describe('evaluateSpeech', () => {
  test('scores exact match with punctuation and smart quotes as 100%', () => {
    const res = evaluateSpeech(
      'We’re able to automate most of product development, right?',
      "we're able to automate most of product development right"
    )
    expect(res.score).toBe(100)
    expect(res.missedWords).toEqual([])
  })

  test('detects partial match and surfaces missed content words', () => {
    const res = evaluateSpeech(
      'The core choke point is the messages API across all clouds.',
      'the core point is the API across clouds'
    )
    expect(res.score).toBeGreaterThan(60)
    expect(res.score).toBeLessThan(90)
    expect(res.missedWords).toContain('choke')
    expect(res.missedWords).toContain('messages')
  })

  test('handles empty speech input gracefully without NaN', () => {
    const res = evaluateSpeech('Distributed systems are much harder.', '')
    expect(res.score).toBe(0)
    expect(res.matchedCount).toBe(0)
    expect(res.tips.length).toBeGreaterThan(0)
  })
})
