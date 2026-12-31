import { afterEach, describe, expect, it } from 'bun:test'
import { DEFAULT_SETTINGS } from './storage'
import {
  clearTtsMemoryCache,
  EDGE_NEURAL_VOICES,
  makeTtsMemoryKey,
  playNaturalSpeech,
  prefetchNaturalSpeech,
  setActiveSpeechPlaybackRate,
  shouldPreferDictionaryHumanAudio,
  stopCurrentSpeechPlayback,
} from './ttsPlayer'

const origFetch = globalThis.fetch
const origAudio = globalThis.Audio
const origCreateObjectURL = URL.createObjectURL
const origRevokeObjectURL = URL.revokeObjectURL

afterEach(() => {
  stopCurrentSpeechPlayback()
  clearTtsMemoryCache()
  globalThis.fetch = origFetch
  globalThis.Audio = origAudio
  URL.createObjectURL = origCreateObjectURL
  URL.revokeObjectURL = origRevokeObjectURL
})

describe('hybrid neural TTS player helpers & concurrency safety (P1-08)', () => {
  it('prefers real human dictionary audio for single US/UK words, respects strictLocalMode & special accents', () => {
    expect(
      shouldPreferDictionaryHumanAudio(
        'harness',
        'https://api.dictionaryapi.dev/media/pronunciations/en/harness-us.mp3',
        'en-US-AndrewMultilingualNeural',
        false
      )
    ).toBe(true)

    expect(
      shouldPreferDictionaryHumanAudio(
        'harness',
        'https://api.dictionaryapi.dev/media/pronunciations/en/harness-us.mp3',
        'en-US-AndrewMultilingualNeural',
        true
      )
    ).toBe(false)

    expect(
      shouldPreferDictionaryHumanAudio(
        'set up',
        'https://example.com/set.mp3',
        'en-US-AndrewMultilingualNeural',
        false
      )
    ).toBe(false)

    expect(
      shouldPreferDictionaryHumanAudio(
        'harness',
        'https://api.dictionaryapi.dev/media/pronunciations/en/harness-us.mp3',
        'en-IN-PrabhatNeural',
        false
      )
    ).toBe(false)
  })

  it('builds distinct cache keys across voices, endpoints, rates, and engines', () => {
    const k1 = makeTtsMemoryKey('Zoom Out', {
      ttsEngine: 'edge-neural',
      ttsVoice: 'en-US-AndrewMultilingualNeural',
      ttsRate: '+0%',
      ttsOpenAiBaseUrl: 'http://127.0.0.1:8880/v1',
      ttsOpenAiModel: 'kokoro',
      ttsOpenAiVoice: 'af_heart',
    })
    const k2 = makeTtsMemoryKey('  zoom   out ', {
      ttsEngine: 'edge-neural',
      ttsVoice: 'en-IN-PrabhatNeural',
      ttsRate: '+0%',
      ttsOpenAiBaseUrl: 'http://127.0.0.1:8880/v1',
      ttsOpenAiModel: 'kokoro',
      ttsOpenAiVoice: 'af_heart',
    })
    expect(k1).not.toBe(k2)
    expect(EDGE_NEURAL_VOICES.some((v) => v.id === 'en-IN-PrabhatNeural')).toBe(true)
  })

  it('prevents slow earlier TTS request (40ms) from hijacking faster newer click (1ms) (P1-08)', async () => {
    const playedOrder: string[] = []
    let urlCounter = 0

    URL.createObjectURL = () => `blob:mock-${++urlCounter}`
    URL.revokeObjectURL = () => {}

    class MockAudio {
      src: string
      currentTime = 0
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(src: string) {
        this.src = src
      }
      play() {
        playedOrder.push(this.src)
        setTimeout(() => this.onended?.(), 5)
        return Promise.resolve()
      }
      pause() {}
    }
    ;(globalThis as unknown as { Audio: typeof Audio }).Audio = MockAudio as unknown as typeof Audio

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as { text?: string }
      const delayMs = body.text === 'first slow click' ? 40 : 1
      await new Promise((r) => setTimeout(r, delayMs))
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      })
    }) as unknown as typeof fetch

    const p1 = playNaturalSpeech({ text: 'first slow click', settings: DEFAULT_SETTINGS })
    const p2 = playNaturalSpeech({ text: 'second fast click', settings: DEFAULT_SETTINGS })

    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.source).toBe('canceled')
    expect(r2.source).toBe('neural')
    // Only the second click's audio must ever play; the slow first click must NOT interrupt!
    expect(playedOrder.length).toBe(1)
  })

  it('prefetchNaturalSpeech warms memory cache silently and respects strictLocalMode', async () => {
    let fetchCount = 0
    URL.createObjectURL = () => `blob:prefetched-${fetchCount}`
    URL.revokeObjectURL = () => {}

    class MockAudio {
      src: string
      currentTime = 0
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(src: string) {
        this.src = src
      }
      play() {
        setTimeout(() => this.onended?.(), 2)
        return Promise.resolve()
      }
      pause() {}
    }
    ;(globalThis as unknown as { Audio: typeof Audio }).Audio = MockAudio as unknown as typeof Audio

    globalThis.fetch = (async () => {
      fetchCount += 1
      return new Response(new Uint8Array([9, 8, 7, 6]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      })
    }) as unknown as typeof fetch

    // Strict local mode must never hit Edge TTS network
    await prefetchNaturalSpeech({
      text: 'under the hood',
      settings: { ...DEFAULT_SETTINGS, strictLocalMode: true },
    })
    expect(fetchCount).toBe(0)

    // Normal mode prefetches once; subsequent click hits memory cache with 0 extra fetches
    await prefetchNaturalSpeech({ text: 'under the hood', settings: DEFAULT_SETTINGS })
    expect(fetchCount).toBe(1)

    const res = await playNaturalSpeech({ text: 'under the hood', settings: DEFAULT_SETTINGS })
    expect(res.source).toBe('neural')
    expect(fetchCount).toBe(1)
  })

  it('applies playbackRate to Demo/TTS audio and updates active audio rate live mid-playback', async () => {
    const seenRates: number[] = []
    let currentInstance: { playbackRate: number; finish: () => void } | null = null
    URL.createObjectURL = () => 'blob:rate-test'
    URL.revokeObjectURL = () => {}

    class MockAudio {
      src: string
      currentTime = 0
      playbackRate = 1
      preservesPitch = false
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(src: string) {
        this.src = src
      }
      play() {
        seenRates.push(this.playbackRate)
        currentInstance = {
          get playbackRate() {
            return self.playbackRate
          },
          set playbackRate(v: number) {
            self.playbackRate = v
          },
          finish: () => this.onended?.(),
        }
        const self = this
        return Promise.resolve()
      }
      pause() {}
    }
    ;(globalThis as unknown as { Audio: typeof Audio }).Audio = MockAudio as unknown as typeof Audio

    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      })) as unknown as typeof fetch

    const p = playNaturalSpeech({
      text: 'slow speed drill sentence',
      settings: DEFAULT_SETTINGS,
      playbackRate: 0.5,
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(seenRates[0]).toBe(0.5)

    setActiveSpeechPlaybackRate(1.25)
    expect(currentInstance?.playbackRate).toBe(1.25)
    currentInstance?.finish()
    const res = await p
    expect(res.source).toBe('neural')
  })
})
