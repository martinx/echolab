import { describe, expect, it } from 'bun:test'
import type { ExpressionItem, ExpressionOccurrence } from '../types'
import {
  analyzeWordStructure,
  extractTranscriptCollocations,
  findRelatedIdiomsAndPhrases,
} from './dictionary'

describe('dictionary enrichment helpers', () => {
  it('extractTranscriptCollocations finds recurring real chunks around target term', () => {
    const occs: ExpressionOccurrence[] = [
      {
        segId: 's1',
        ts: '01:09:30',
        start: 4170,
        speaker: 'Boris',
        chapter: 'Ch1',
        text: 'You just need some very simple harness around the model.',
      },
      {
        segId: 's2',
        ts: '02:03:46',
        start: 7426,
        speaker: 'Boris',
        chapter: 'Ch2',
        text: 'We build a simple harness for the model and an agent harness.',
      },
    ]

    const collocs = extractTranscriptCollocations('harness', occs)
    const phrases = collocs.map((c) => c.phrase)
    expect(phrases).toContain('simple harness')
    expect(collocs.find((c) => c.phrase === 'simple harness')?.count).toBe(2)
    expect(phrases).toContain('agent harness')
  })

  it('findRelatedIdiomsAndPhrases merges video expressions and builtin idioms without self-duplicating', () => {
    const videoExprs: ExpressionItem[] = [
      {
        term: 'harness',
        category: 'tech',
        zh: '运行框架',
        en: 'wrapper tooling',
        count: 5,
        occurrences: [],
      },
      {
        term: 'set up',
        category: 'phrasal',
        zh: '搭建',
        en: 'configure',
        count: 3,
        occurrences: [],
      },
    ]

    const related = findRelatedIdiomsAndPhrases('harness', videoExprs)
    expect(related.some((r) => r.term === 'agent harness')).toBe(true)
    expect(related.some((r) => r.term === 'test harness')).toBe(true)
    expect(related.some((r) => r.term === 'harness')).toBe(false)

    const setRelated = findRelatedIdiomsAndPhrases('set', videoExprs)
    expect(setRelated.some((r) => r.term === 'set up' && r.source === 'video')).toBe(true)
    expect(setRelated.some((r) => r.term === 'set the bar' && r.source === 'builtin')).toBe(true)
  })

  it('analyzeWordStructure detects affixes and spoken linking patterns', () => {
    const flapT = analyzeWordStructure('set up')
    expect(flapT.linkingTips.some((t) => t.includes('Flap T'))).toBe(true)

    const morph = analyzeWordStructure('unpredictable')
    expect(morph.prefixes.some((p) => p.affix === 'un-')).toBe(true)
    expect(morph.suffixes.some((s) => s.affix === '-able')).toBe(true)
  })
})
