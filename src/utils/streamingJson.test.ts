import { describe, expect, test } from 'bun:test'
import {
  extractStreamingJsonString,
  parsePartialAiSentenceAnalysis,
  parsePartialAiTermAnalysis,
} from './streamingJson'

describe('progressive streaming JSON parser', () => {
  test('extracts partial unclosed string fields as tokens arrive', () => {
    const partial = '{"contextMeaningZh": "识别出并承认（正在实时生成'
    expect(extractStreamingJsonString(partial, 'contextMeaningZh')).toBe(
      '识别出并承认（正在实时生成'
    )
    expect(extractStreamingJsonString(partial, 'coreMetaphorBridge')).toBe('')
  })

  test('handles escaped quotes and newlines inside streaming strings', () => {
    const partial = '{"contextMeaningZh": "意思是 \\"识别\\"\\n继续输出'
    expect(extractStreamingJsonString(partial, 'contextMeaningZh')).toBe('意思是 "识别"\n继续输出')
  })

  test('progressively populates AiTermAnalysis fields & completed array items before closing brace', () => {
    const midStream = `{"contextMeaningZh": "实时识别规律", "coreMetaphorBridge": "画面联想：从模糊信号中认出熟悉轮廓", "sentenceIdioms": [{"phrase": "at scale", "meaningZh": "在大规模场景下", "tip": "连读"}], {"phrase": "incompl`
    const parsed = parsePartialAiTermAnalysis(midStream, 'recognizing', 'qwen3.5:9b')
    expect(parsed).not.toBeNull()
    expect(parsed?.contextMeaningZh).toBe('实时识别规律')
    expect(parsed?.coreMetaphorBridge).toContain('画面联想')
    expect(parsed?.sentenceIdioms).toHaveLength(1)
    expect(parsed?.sentenceIdioms[0].phrase).toBe('at scale')
  })

  test('progressively populates AiSentenceAnalysis fields before stream completes', () => {
    const midStream = `{"translationZh": "我们正在大规模场景下识别模式。", "structureBreakdown": "We are recognizing / patterns / at sc`
    const parsed = parsePartialAiSentenceAnalysis(midStream, 's001', 'qwen3.5:9b')
    expect(parsed).not.toBeNull()
    expect(parsed?.translationZh).toBe('我们正在大规模场景下识别模式。')
    expect(parsed?.structureBreakdown).toBe('We are recognizing / patterns / at sc')
  })
})
