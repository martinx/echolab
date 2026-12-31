import type { AppSettings } from '../types'

export interface NeuralVoiceOption {
  id: string
  label: string
  accent: string
}

export const EDGE_NEURAL_VOICES: NeuralVoiceOption[] = [
  { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew · 美音男声（播客主持人质感，推荐）', accent: 'US' },
  { id: 'en-US-AvaMultilingualNeural', label: 'Ava · 美音女声（自然流畅、连读清晰）', accent: 'US' },
  { id: 'en-US-BrianMultilingualNeural', label: 'Brian · 美音男声（沉稳技术演讲风）', accent: 'US' },
  { id: 'en-US-EmmaMultilingualNeural', label: 'Emma · 美音女声（亲切日常对话）', accent: 'US' },
  { id: 'en-GB-RyanNeural', label: 'Ryan · 英音男声（纯正英式）', accent: 'UK' },
  { id: 'en-GB-SoniaNeural', label: 'Sonia · 英音女声（清晰英式）', accent: 'UK' },
  { id: 'en-IN-PrabhatNeural', label: 'Prabhat · 印度英语男声（专练印度同事口音）', accent: 'IN' },
  { id: 'en-IN-NeerjaNeural', label: 'Neerja · 印度英语女声（印式英语）', accent: 'IN' },
  { id: 'en-AU-WilliamNeural', label: 'William · 澳音男声（澳洲英语）', accent: 'AU' },
]

export const TTS_RATE_OPTIONS = [
  { value: '-15%', label: '慢速 (-15%，精听连读)' },
  { value: '-8%', label: '稍慢 (-8%)' },
  { value: '+0%', label: '标准母语语速 (0%)' },
  { value: '+10%', label: '稍快 (+10%)' },
]

const blobCache = new Map<string, string>()
let activeAudio: HTMLAudioElement | null = null

export function makeTtsMemoryKey(text: string, settings: Pick<AppSettings, 'ttsEngine' | 'ttsVoice' | 'ttsRate' | 'ttsOpenAiModel' | 'ttsOpenAiVoice'>): string {
  const clean = text.replace(/\s+/g, ' ').trim().toLowerCase()
  const voice = settings.ttsEngine === 'openai-compat' ? settings.ttsOpenAiVoice : settings.ttsVoice
  return `${settings.ttsEngine}|${settings.ttsOpenAiModel}|${voice}|${settings.ttsRate}|${clean}`
}

export function shouldPreferDictionaryHumanAudio(
  text: string,
  dictionaryAudioUrl: string | undefined,
  ttsVoice: string
): boolean {
  if (!dictionaryAudioUrl) return false
  // Only use single-word dictionary recordings when user isn't explicitly training Indian/AU accent
  const isSingleWord = !/\s+/.test(text.trim())
  const wantsSpecialAccent = /^en-(IN|AU)-/i.test(ttsVoice)
  return isSingleWord && !wantsSpecialAccent
}

function stopCurrentPlayback() {
  if (activeAudio) {
    try {
      activeAudio.pause()
      activeAudio.currentTime = 0
    } catch {
      // ignore
    }
    activeAudio = null
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel()
    } catch {
      // ignore
    }
  }
}

function playAudioUrl(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    stopCurrentPlayback()
    const audio = new Audio(url)
    activeAudio = audio
    audio.onended = () => resolve()
    audio.onerror = () => reject(new Error('Audio playback failed'))
    audio.play().catch(reject)
  })
}

function speakBrowserFallback(text: string, voiceHint = 'en-US'): Promise<void> {
  return new Promise((resolve) => {
    stopCurrentPlayback()
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      resolve()
      return
    }
    try {
      const u = new SpeechSynthesisUtterance(text)
      const langPrefix = voiceHint.slice(0, 5) || 'en-US'
      u.lang = langPrefix
      const voices = window.speechSynthesis.getVoices?.() || []
      // Prefer enhanced / natural OS voices over default robotic speech
      const preferred =
        voices.find((v) => v.lang.startsWith(langPrefix) && /enhanced|premium|natural|samantha|daniel|ava|allison/i.test(v.name)) ||
        voices.find((v) => v.lang.startsWith(langPrefix)) ||
        voices.find((v) => v.lang.startsWith('en'))
      if (preferred) u.voice = preferred
      u.rate = 0.94
      u.onend = () => resolve()
      u.onerror = () => resolve()
      window.speechSynthesis.speak(u)
    } catch {
      resolve()
    }
  })
}

/**
 * Unified hybrid pronunciation player:
 * 1. Real human dictionary MP3 for single words (when available and accent matches)
 * 2. Local Neural TTS gateway (/api/tts -> Edge Neural or Kokoro/OpenAI-compat with disk+memory cache)
 * 3. Enhanced OS speechSynthesis fallback if offline
 */
export async function playNaturalSpeech(params: {
  text: string
  settings: AppSettings
  dictionaryAudioUrl?: string
}): Promise<{ source: 'dictionary' | 'neural' | 'browser' }> {
  const cleanText = params.text.replace(/\s+/g, ' ').trim()
  if (!cleanText) return { source: 'browser' }

  // Tier 1: Real human dictionary audio for single words
  if (
    shouldPreferDictionaryHumanAudio(cleanText, params.dictionaryAudioUrl, params.settings.ttsVoice) &&
    params.dictionaryAudioUrl
  ) {
    try {
      await playAudioUrl(params.dictionaryAudioUrl)
      return { source: 'dictionary' }
    } catch {
      // fall through to Neural TTS
    }
  }

  // Tier 2: Neural TTS (Edge Neural or OpenAI/Kokoro-compatible)
  if (params.settings.ttsEngine !== 'browser') {
    const memKey = makeTtsMemoryKey(cleanText, params.settings)
    const cachedBlobUrl = blobCache.get(memKey)
    if (cachedBlobUrl) {
      try {
        await playAudioUrl(cachedBlobUrl)
        return { source: 'neural' }
      } catch {
        blobCache.delete(memKey)
      }
    }

    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: cleanText,
          engine: params.settings.ttsEngine,
          voice: params.settings.ttsVoice,
          rate: params.settings.ttsRate,
          proxy: params.settings.importProxy,
          openaiBaseUrl: params.settings.ttsOpenAiBaseUrl,
          openaiModel: params.settings.ttsOpenAiModel,
          openaiVoice: params.settings.ttsOpenAiVoice,
          openaiApiKey: params.settings.ttsOpenAiApiKey,
        }),
      })
      if (res.ok && res.headers.get('content-type')?.includes('audio')) {
        const blob = await res.blob()
        const url = URL.createObjectURL(blob)
        if (blobCache.size > 150) {
          const firstKey = blobCache.keys().next().value
          if (firstKey) {
            URL.revokeObjectURL(blobCache.get(firstKey)!)
            blobCache.delete(firstKey)
          }
        }
        blobCache.set(memKey, url)
        await playAudioUrl(url)
        return { source: 'neural' }
      }
    } catch {
      // fall through cleanly to OS speechSynthesis
    }
  }

  // Tier 3: Browser fallback
  await speakBrowserFallback(cleanText, params.settings.ttsVoice || params.settings.speechLang)
  return { source: 'browser' }
}
