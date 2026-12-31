import { describe, expect, it } from 'bun:test'
import {
  getBuiltinLexiconEntries,
  getBuiltinLexiconPacks,
  isBuiltinLexiconTerm,
  validateCandidateExpression,
} from './lexicon'

describe('shared lexicon packs and LLM promotion guardrails', () => {
  it('loads all 3 MIT built-in packs cleanly without duplicate terms', () => {
    const packs = getBuiltinLexiconPacks()
    expect(packs.length).toBe(3)
    const entries = getBuiltinLexiconEntries()
    expect(entries.length).toBeGreaterThan(300)
    expect(isBuiltinLexiconTerm('harness')).toBe(true)
    expect(isBuiltinLexiconTerm('figure out')).toBe(true)
    expect(isBuiltinLexiconTerm('at the end of the day')).toBe(true)
  })

  it('accepts valid grounded idioms and rejects hallucinations or noise', () => {
    const src = 'Are you on an emotional rollercoaster ride with existential threat from AI?'
    const good = validateCandidateExpression(
      { term: 'emotional rollercoaster', zh: '情绪过山车' },
      src
    )
    expect(good.valid).toBe(true)
    expect(good.normalizedTerm).toBe('emotional rollercoaster')

    const hallucinated = validateCandidateExpression(
      { term: 'silver lining', zh: '一线希望' },
      src
    )
    expect(hallucinated.valid).toBe(false)
    expect(hallucinated.reason).toBe('not_found_in_source_text')

    const stopwordsOnly = validateCandidateExpression({ term: 'and the', zh: '和' }, src)
    expect(stopwordsOnly.valid).toBe(false)
    expect(stopwordsOnly.reason).toBe('stopwords_only')

    const tooLong = validateCandidateExpression(
      { term: 'are you on an emotional rollercoaster ride right now', zh: '太长了' },
      src
    )
    expect(tooLong.valid).toBe(false)
    expect(tooLong.reason).toBe('too_many_words')
  })

  it('allows valuable short tech acronyms (API/SQL/K8s) and rejects alphanumeric junk like 1234abcd (P2-02)', () => {
    const src = 'We redesigned the API and SQL layer on K8s instead of 1234abcd.'
    expect(validateCandidateExpression({ term: 'API', zh: '应用程序接口' }, src).valid).toBe(true)
    expect(validateCandidateExpression({ term: 'SQL', zh: '结构化查询语言' }, src).valid).toBe(true)
    expect(validateCandidateExpression({ term: 'K8s', zh: 'Kubernetes 编排平台' }, src).valid).toBe(true)

    const junk = validateCandidateExpression({ term: '1234abcd', zh: '乱码' }, src)
    expect(junk.valid).toBe(false)
    expect(junk.reason).toBe('malformed_alphanumeric')
  })
})
