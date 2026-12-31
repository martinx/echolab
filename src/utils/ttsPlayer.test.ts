import { describe, expect, it } from 'bun:test'
import {
  EDGE_NEURAL_VOICES,
  makeTtsMemoryKey,
  shouldPreferDictionaryHumanAudio,
} from './ttsPlayer'

describe('hybrid neural TTS player helpers', () => {
  it('prefers real human dictionary audio for single US/UK words, but uses neural TTS for phrases and Indian accent practice', () => {
    expect(
      shouldPreferDictionaryHumanAudio(
        'harness',
        'https://api.dictionaryapi.dev/media/pronunciations/en/harness-us.mp3',
        'en-US-AndrewMultilingualNeural'
      )
    ).toBe(true)

    expect(
      shouldPreferDictionaryHumanAudio(
        'set up',
        'https://example.com/set.mp3',
        'en-US-AndrewMultilingualNeural'
      )
    ).toBe(false)

    expect(
      shouldPreferDictionaryHumanAudio(
        'harness',
        'https://api.dictionaryapi.dev/media/pronunciations/en/harness-us.mp3',
        'en-IN-PrabhatNeural'
      )
    ).toBe(false)
  })

  it('builds distinct cache keys across voices, rates, and engines', () => {
    const k1 = makeTtsMemoryKey('Zoom Out', {
      ttsEngine: 'edge-neural',
      ttsVoice: 'en-US-AndrewMultilingualNeural',
      ttsRate: '+0%',
      ttsOpenAiModel: 'kokoro',
      ttsOpenAiVoice: 'af_heart',
    })
    const k2 = makeTtsMemoryKey('  zoom   out ', {
      ttsEngine: 'edge-neural',
      ttsVoice: 'en-IN-PrabhatNeural',
      ttsRate: '+0%',
      ttsOpenAiModel: 'kokoro',
      ttsOpenAiVoice: 'af_heart',
    })
    expect(k1).not.toBe(k2)
    expect(EDGE_NEURAL_VOICES.some((v) => v.id === 'en-IN-PrabhatNeural')).toBe(true)
  })
})
