import type { AppSettings } from '../types'

export interface NeuralVoiceOption {
  id: string
  label: string
  accent: string
}

export const EDGE_NEURAL_VOICES: NeuralVoiceOption[] = [
  { id: 'en-US-AndrewNeural', label: 'Andrew · 美音男声（极速低延迟，播客男声推荐）', accent: 'US' },
  { id: 'en-US-AriaNeural', label: 'Aria · 美音女声（极速响应，自然连读推荐）', accent: 'US' },
  { id: 'en-US-BrianNeural', label: 'Brian · 美音男声（沉稳技术演讲风）', accent: 'US' },
  { id: 'en-US-AvaNeural', label: 'Ava · 美音女声（亲切日常对话）', accent: 'US' },
  { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew Multilingual · 多语种男声（延迟偏高）', accent: 'US' },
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
const inFlightPrefetch = new Set<string>()
let playSeq = 0
let activeAbort: AbortController | null = null
let activeAudio: HTMLAudioElement | null = null
let activeCancelResolve: (() => void) | null = null

export function makeTtsMemoryKey(
  text: string,
  settings: Pick<
    AppSettings,
    'ttsEngine' | 'ttsVoice' | 'ttsRate' | 'ttsOpenAiBaseUrl' | 'ttsOpenAiModel' | 'ttsOpenAiVoice'
  >
): string {
  const clean = text.replace(/\s+/g, ' ').trim().toLowerCase()
  const voice = settings.ttsEngine === 'openai-compat' ? settings.ttsOpenAiVoice : settings.ttsVoice
  const base =
    settings.ttsEngine === 'openai-compat'
      ? (settings.ttsOpenAiBaseUrl || '').replace(/:\/\/[^/@]+@/, '://').replace(/\/+$/, '').toLowerCase()
      : 'edge'
  return `${settings.ttsEngine}|${base}|${settings.ttsOpenAiModel}|${voice}|${settings.ttsRate}|${clean}`
}

export function shouldPreferDictionaryHumanAudio(
  text: string,
  dictionaryAudioUrl: string | undefined,
  ttsVoice: string,
  strictLocalMode = false
): boolean {
  if (strictLocalMode || !dictionaryAudioUrl) return false
  const isSingleWord = !/\s+/.test(text.trim())
  const wantsSpecialAccent = /^en-(IN|AU)-/i.test(ttsVoice)
  return isSingleWord && !wantsSpecialAccent
}

export function stopCurrentSpeechPlayback(): void {
  if (activeAbort) {
    try {
      activeAbort.abort()
    } catch {
      // ignore
    }
    activeAbort = null
  }
  if (activeAudio) {
    try {
      activeAudio.onended = null
      activeAudio.onerror = null
      activeAudio.pause()
      activeAudio.currentTime = 0
    } catch {
      // ignore
    }
    activeAudio = null
  }
  if (activeCancelResolve) {
    const fn = activeCancelResolve
    activeCancelResolve = null
    fn()
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel()
    } catch {
      // ignore
    }
  }
}

export function clearTtsMemoryCache(): void {
  for (const url of blobCache.values()) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      // ignore
    }
  }
  blobCache.clear()
}

export function setActiveSpeechPlaybackRate(rate: number): void {
  if (!activeAudio || !Number.isFinite(rate)) return
  const clamped = Math.max(0.5, Math.min(2.0, rate))
  try {
    activeAudio.playbackRate = clamped
  } catch {
    // ignore
  }
}

function playAudioUrl(url: string, mySeq: number, playbackRate = 1.0): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (mySeq !== playSeq) {
      resolve(false)
      return
    }
    stopCurrentSpeechPlayback()
    const audio = new Audio(url)
    const clampedRate = Number.isFinite(playbackRate)
      ? Math.max(0.5, Math.min(2.0, playbackRate))
      : 1.0
    audio.playbackRate = clampedRate
    if ('preservesPitch' in audio) {
      ;(audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true
    }
    activeAudio = audio
    let settled = false
    const done = (played: boolean) => {
      if (settled) return
      settled = true
      if (activeAudio === audio) activeAudio = null
      activeCancelResolve = null
      resolve(played)
    }
    activeCancelResolve = () => done(false)
    audio.onended = () => done(true)
    audio.onerror = () => {
      if (settled) return
      settled = true
      if (activeAudio === audio) activeAudio = null
      activeCancelResolve = null
      reject(new Error('Audio playback failed'))
    }
    audio.play().catch((err) => {
      if (settled) return
      settled = true
      if (activeAudio === audio) activeAudio = null
      activeCancelResolve = null
      reject(err)
    })
  })
}

function speakBrowserFallback(
  text: string,
  voiceHint: string,
  mySeq: number,
  playbackRate = 1.0
): Promise<boolean> {
  return new Promise((resolve) => {
    if (mySeq !== playSeq) {
      resolve(false)
      return
    }
    stopCurrentSpeechPlayback()
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      resolve(false)
      return
    }
    let settled = false
    const done = (played: boolean) => {
      if (settled) return
      settled = true
      activeCancelResolve = null
      resolve(played)
    }
    activeCancelResolve = () => done(false)
    try {
      const u = new SpeechSynthesisUtterance(text)
      const langPrefix = voiceHint.slice(0, 5) || 'en-US'
      u.lang = langPrefix
      const voices = window.speechSynthesis.getVoices?.() || []
      const preferred =
        voices.find(
          (v) =>
            v.lang.startsWith(langPrefix) &&
            /enhanced|premium|natural|samantha|daniel|ava|allison/i.test(v.name)
        ) ||
        voices.find((v) => v.lang.startsWith(langPrefix)) ||
        voices.find((v) => v.lang.startsWith('en'))
      if (preferred) u.voice = preferred
      u.rate = Number.isFinite(playbackRate) ? Math.max(0.5, Math.min(2.0, playbackRate)) : 0.94
      u.onend = () => done(true)
      u.onerror = () => done(false)
      window.speechSynthesis.speak(u)
    } catch {
      done(false)
    }
  })
}

/**
 * Silent background pre-warmer: synthesizes & caches neural speech into disk + memory
 * while the learner reads a word/sentence, so clicking the speaker button plays in ~4ms
 * without ever interrupting active audio playback.
 */
export async function prefetchNaturalSpeech(params: {
  text: string
  settings: AppSettings
  dictionaryAudioUrl?: string
}): Promise<void> {
  const cleanText = params.text.replace(/\s+/g, ' ').trim()
  if (!cleanText || cleanText.length > 320) return
  if (params.settings.strictLocalMode && params.settings.ttsEngine === 'edge-neural') return
  if (params.settings.ttsEngine === 'browser') return
  if (
    shouldPreferDictionaryHumanAudio(
      cleanText,
      params.dictionaryAudioUrl,
      params.settings.ttsVoice,
      params.settings.strictLocalMode
    )
  ) {
    return
  }

  const memKey = makeTtsMemoryKey(cleanText, params.settings)
  if (blobCache.has(memKey) || inFlightPrefetch.has(memKey)) return
  inFlightPrefetch.add(memKey)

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
      if (!blobCache.has(memKey)) {
        const url = URL.createObjectURL(blob)
        if (blobCache.size >= 150) {
          const firstKey = blobCache.keys().next().value
          if (firstKey) {
            const oldUrl = blobCache.get(firstKey)
            if (oldUrl) {
              try {
                URL.revokeObjectURL(oldUrl)
              } catch {
                // ignore
              }
            }
            blobCache.delete(firstKey)
          }
        }
        blobCache.set(memKey, url)
      }
    }
  } catch {
    // Silent best-effort prefetch
  } finally {
    inFlightPrefetch.delete(memKey)
  }
}

/**
 * Concurrency-safe hybrid pronunciation player (P1-08):
 * - Every call increments `playSeq` and immediately aborts any previous in-flight synthesis or playback.
 * - A slow earlier request NEVER hijacks or interrupts a newer click.
 * - Revokes Blob URLs cleanly on cache eviction or playback failure.
 */
export async function playNaturalSpeech(params: {
  text: string
  settings: AppSettings
  dictionaryAudioUrl?: string
  playbackRate?: number
}): Promise<{ source: 'dictionary' | 'neural' | 'browser' | 'canceled' }> {
  const cleanText = params.text.replace(/\s+/g, ' ').trim()
  if (!cleanText) return { source: 'canceled' }

  const mySeq = ++playSeq
  const rate = params.playbackRate ?? 1.0
  stopCurrentSpeechPlayback()

  // Respect Strict Local Mode (P0-04): disallow Microsoft Edge online TTS when strictLocalMode is enabled
  const effectiveEngine =
    params.settings.strictLocalMode && params.settings.ttsEngine === 'edge-neural'
      ? 'browser'
      : params.settings.ttsEngine

  // Tier 1: Real human dictionary audio for single words
  if (
    shouldPreferDictionaryHumanAudio(
      cleanText,
      params.dictionaryAudioUrl,
      params.settings.ttsVoice,
      params.settings.strictLocalMode
    ) &&
    params.dictionaryAudioUrl
  ) {
    try {
      const played = await playAudioUrl(params.dictionaryAudioUrl, mySeq, rate)
      if (mySeq !== playSeq) return { source: 'canceled' }
      if (played) return { source: 'dictionary' }
    } catch {
      if (mySeq !== playSeq) return { source: 'canceled' }
    }
  }

  // Tier 2: Neural TTS (Edge Neural or Local Kokoro / OpenAI-compatible)
  if (effectiveEngine !== 'browser') {
    const memKey = makeTtsMemoryKey(cleanText, params.settings)
    const cachedBlobUrl = blobCache.get(memKey)
    if (cachedBlobUrl) {
      try {
        const played = await playAudioUrl(cachedBlobUrl, mySeq, rate)
        if (mySeq !== playSeq) return { source: 'canceled' }
        if (played) return { source: 'neural' }
      } catch {
        try {
          URL.revokeObjectURL(cachedBlobUrl)
        } catch {
          // ignore
        }
        blobCache.delete(memKey)
        if (mySeq !== playSeq) return { source: 'canceled' }
      }
    }

    const ctrl = new AbortController()
    activeAbort = ctrl
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          text: cleanText,
          engine: effectiveEngine,
          voice: params.settings.ttsVoice,
          rate: params.settings.ttsRate,
          proxy: params.settings.importProxy,
          openaiBaseUrl: params.settings.ttsOpenAiBaseUrl,
          openaiModel: params.settings.ttsOpenAiModel,
          openaiVoice: params.settings.ttsOpenAiVoice,
          openaiApiKey: params.settings.ttsOpenAiApiKey,
        }),
      })
      if (mySeq !== playSeq) return { source: 'canceled' }

      if (res.ok && res.headers.get('content-type')?.includes('audio')) {
        const blob = await res.blob()
        if (mySeq !== playSeq) return { source: 'canceled' }

        const url = URL.createObjectURL(blob)
        if (blobCache.size >= 150) {
          const firstKey = blobCache.keys().next().value
          if (firstKey) {
            const oldUrl = blobCache.get(firstKey)
            if (oldUrl) {
              try {
                URL.revokeObjectURL(oldUrl)
              } catch {
                // ignore
              }
            }
            blobCache.delete(firstKey)
          }
        }
        blobCache.set(memKey, url)
        const played = await playAudioUrl(url, mySeq, rate)
        return { source: played && mySeq === playSeq ? 'neural' : 'canceled' }
      }
    } catch {
      if (mySeq !== playSeq) return { source: 'canceled' }
    } finally {
      if (activeAbort === ctrl) activeAbort = null
    }
  }

  if (mySeq !== playSeq) return { source: 'canceled' }
  const played = await speakBrowserFallback(
    cleanText,
    params.settings.ttsVoice || params.settings.speechLang,
    mySeq,
    rate
  )
  return { source: played && mySeq === playSeq ? 'browser' : 'canceled' }
}
