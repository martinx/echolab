import { describe, expect, it } from 'bun:test'
import { extractJsonObject, makeTermCacheKey } from './aiClient'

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

  it('builds case-insensitive normalized cache keys separated by language mode', () => {
    expect(makeTermCacheKey('Ghu6Od2nCuA', 's0010', ' Set Up ', 'bilingual')).toBe(
      'Ghu6Od2nCuA::s0010::bilingual::set up'
    )
    expect(makeTermCacheKey('Ghu6Od2nCuA', 's0010', ' Set Up ', 'english')).toBe(
      'Ghu6Od2nCuA::s0010::english::set up'
    )
  })
})
