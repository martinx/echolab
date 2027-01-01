import { describe, expect, it } from 'bun:test'
import { extractJsonObject, makeTermCacheKey, mineSliceIdiomsWithAi } from './aiClient'
import { DEFAULT_SETTINGS } from './storage'

describe('aiClient JSON extraction and cache keys', () => {
  it('parses raw JSON cleanly', () => {
    const res = extractJsonObject<{ contextMeaningZh: string }>(
      '{"contextMeaningZh":"运行脚手架"}'
    )
    expect(res?.contextMeaningZh).toBe('运行脚手架')
  })

  it('extracts JSON wrapped in markdown fences and extra prose from local 7B models', () => {
    const noisy = `Sure! Here is the structured explanation:
\`\`\`json
{
  "contextMeaningZh": "把更多控制层放到用户态",
  "score": 88,
}
\`\`\`
Hope this helps!`
    const res = extractJsonObject<{ contextMeaningZh: string; score: number }>(noisy)
    expect(res?.contextMeaningZh).toBe('把更多控制层放到用户态')
    expect(res?.score).toBe(88)
  })

  it('strips <think> reasoning tags before extracting JSON', () => {
    const withThink = `<think>Let me think about this term carefully...</think>
{"contextMeaningZh":"内置在底层里","score":92}`
    const res = extractJsonObject<{ contextMeaningZh: string; score: number }>(withThink)
    expect(res?.contextMeaningZh).toBe('内置在底层里')
    expect(res?.score).toBe(92)
  })

  it('returns null gracefully on non-JSON gibberish', () => {
    expect(extractJsonObject('just plain text without braces')).toBeNull()
  })

  it('isolates cache keys by model, provider, language mode, and source text content (P1-06)', () => {
    const baseCtx = {
      aiProvider: 'ollama',
      aiBaseUrl: 'http://127.0.0.1:11434/v1',
      aiModel: 'qwen3.5:9b',
      aiLanguageMode: 'bilingual' as const,
    }
    const kQwen = makeTermCacheKey('Ghu6Od2nCuA', 's0010', ' Set Up ', baseCtx, 'We set up the harness.')
    const kGemma = makeTermCacheKey(
      'Ghu6Od2nCuA',
      's0010',
      ' Set Up ',
      { ...baseCtx, aiModel: 'gemma3:12b' },
      'We set up the harness.'
    )
    const kEng = makeTermCacheKey(
      'Ghu6Od2nCuA',
      's0010',
      ' Set Up ',
      { ...baseCtx, aiLanguageMode: 'english' },
      'We set up the harness.'
    )
    const kRevised = makeTermCacheKey(
      'Ghu6Od2nCuA',
      's0010',
      ' Set Up ',
      baseCtx,
      'We set up a different database.'
    )
    expect(kQwen).not.toBe(kGemma)
    expect(kQwen).not.toBe(kEng)
    expect(kQwen).not.toBe(kRevised)
  })

  it('rejects truncated/incomplete JSON in mineSliceIdiomsWithAi instead of silently caching empty []', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          model: 'qwen3.5:9b',
          content: '{"expressions":[{"term":"stand up for","zh":"挺身而出","en":"defend',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as unknown as typeof fetch

    try {
      let threw = false
      try {
        await mineSliceIdiomsWithAi({
          settings: { ...DEFAULT_SETTINGS, aiEnabled: true },
          sliceText: 'We must stand up for what is right.',
          existingTerms: [],
        })
      } catch {
        threw = true
      }
      expect(threw).toBe(true)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
