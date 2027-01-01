import type {
  AiDiscoveredExpression,
  AiRetellFeedback,
  AiSentenceAnalysis,
  AiTermAnalysis,
  AppSettings,
  ExpressionCategory,
} from '../types'
import {
  parsePartialAiSentenceAnalysis,
  parsePartialAiTermAnalysis,
} from './streamingJson'

const AI_TERM_CACHE_KEY = 'echolab_ai_term_cache_v2'
const AI_SLICE_CACHE_KEY = 'echolab_ai_slice_cache_v2'
const AI_SENTENCE_CACHE_KEY = 'echolab_ai_sentence_cache_v2'
const AI_CACHE_SCHEMA_VERSION = 'v2'
const AI_PROMPT_VERSION = 'p2'

export interface AiCacheContext {
  aiProvider?: string
  aiBaseUrl?: string
  aiModel?: string
  aiLanguageMode?: 'bilingual' | 'english'
}

/** Fast deterministic FNV-1a 32-bit hex hash for content-sensitive cache isolation (P1-06). */
export function hashTextContent(text: string): string {
  const normalized = (text || '').replace(/\s+/g, ' ').trim().toLowerCase()
  let h = 0x811c9dc5
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function normalizeProviderIdentity(baseUrl?: string, provider?: string): string {
  const safe = (baseUrl || 'http://127.0.0.1:11434/v1')
    .trim()
    .replace(/:\/\/[^/@]+@/, '://')
    .replace(/\/+$/, '')
    .toLowerCase()
  return `${provider || 'ollama'}@${hashTextContent(safe)}`
}

export interface AiModelInfo {
  id: string
  isEmbedding: boolean
}

/**
 * Extracts a JSON object from LLM text output robustly (handles markdown code fences,
 * preamble/postscript text, and trailing commas common in local 7B models).
 */
export function extractJsonObject<T>(rawText: string): T | null {
  if (!rawText || typeof rawText !== 'string') return null
  // Defensively strip any <think>...</think> reasoning blocks emitted by thinking models
  const trimmed = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()

  const candidates: string[] = [trimmed]

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch && fenceMatch[1]) {
    candidates.unshift(fenceMatch[1].trim())
  }

  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1))
  }

  for (const cand of candidates) {
    try {
      return JSON.parse(cand) as T
    } catch {
      // Try removing trailing commas before } or ]
      try {
        const cleaned = cand.replace(/,\s*([}\]])/g, '$1')
        return JSON.parse(cleaned) as T
      } catch {
        // try next candidate
      }
    }
  }
  return null
}

function loadJsonMap<T>(key: string): Record<string, T> {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, T>) : {}
  } catch {
    return {}
  }
}

function saveJsonMap<T>(key: string, map: Record<string, T>, maxEntries = 180): void {
  try {
    const keys = Object.keys(map)
    if (keys.length > maxEntries) {
      const trimmed: Record<string, T> = {}
      keys.slice(-maxEntries).forEach((k) => {
        trimmed[k] = map[k]
      })
      localStorage.setItem(key, JSON.stringify(trimmed))
      return
    }
    localStorage.setItem(key, JSON.stringify(map))
  } catch {
    // ignore quota errors
  }
}

export function makeTermCacheKey(
  videoId: string,
  segId: string,
  term: string,
  ctx?: AiCacheContext | ('bilingual' | 'english'),
  sourceSentence = ''
): string {
  const resolved: AiCacheContext =
    typeof ctx === 'string' ? { aiLanguageMode: ctx } : ctx || {}
  const langMode = resolved.aiLanguageMode || 'bilingual'
  const prov = normalizeProviderIdentity(resolved.aiBaseUrl, resolved.aiProvider)
  const model = (resolved.aiModel || 'default').trim().toLowerCase()
  const contentHash = sourceSentence ? hashTextContent(sourceSentence) : 'any'
  return `${AI_CACHE_SCHEMA_VERSION}::${AI_PROMPT_VERSION}::${prov}::${model}::${langMode}::${videoId}::${segId || 'global'}::${contentHash}::${term.trim().toLowerCase()}`
}

export function getCachedTermAnalysis(
  videoId: string,
  segId: string,
  term: string,
  ctx?: AiCacheContext | ('bilingual' | 'english'),
  sourceSentence = ''
): AiTermAnalysis | null {
  const map = loadJsonMap<AiTermAnalysis>(AI_TERM_CACHE_KEY)
  return map[makeTermCacheKey(videoId, segId, term, ctx, sourceSentence)] ?? null
}

export function saveCachedTermAnalysis(
  videoId: string,
  segId: string,
  term: string,
  analysis: AiTermAnalysis,
  ctx?: AiCacheContext | ('bilingual' | 'english'),
  sourceSentence = ''
): void {
  const map = loadJsonMap<AiTermAnalysis>(AI_TERM_CACHE_KEY)
  map[makeTermCacheKey(videoId, segId, term, ctx, sourceSentence)] = analysis
  saveJsonMap(AI_TERM_CACHE_KEY, map)
}

export function makeSliceIdiomsCacheKey(
  videoId: string,
  sliceId: string,
  ctx?: AiCacheContext,
  sliceText = ''
): string {
  const prov = normalizeProviderIdentity(ctx?.aiBaseUrl, ctx?.aiProvider)
  const model = (ctx?.aiModel || 'default').trim().toLowerCase()
  const contentHash = sliceText ? hashTextContent(sliceText) : 'any'
  return `${AI_CACHE_SCHEMA_VERSION}::${AI_PROMPT_VERSION}::${prov}::${model}::${videoId}::${sliceId}::${contentHash}`
}

export function getCachedSliceIdioms(
  videoId: string,
  sliceId: string,
  ctx?: AiCacheContext,
  sliceText = ''
): AiDiscoveredExpression[] | null {
  const map = loadJsonMap<AiDiscoveredExpression[]>(AI_SLICE_CACHE_KEY)
  return map[makeSliceIdiomsCacheKey(videoId, sliceId, ctx, sliceText)] ?? null
}

export function saveCachedSliceIdioms(
  videoId: string,
  sliceId: string,
  items: AiDiscoveredExpression[],
  ctx?: AiCacheContext,
  sliceText = ''
): void {
  const map = loadJsonMap<AiDiscoveredExpression[]>(AI_SLICE_CACHE_KEY)
  map[makeSliceIdiomsCacheKey(videoId, sliceId, ctx, sliceText)] = items
  saveJsonMap(AI_SLICE_CACHE_KEY, map, 120)
}

export function makeSentenceCacheKey(
  videoId: string,
  segId: string,
  ctx?: AiCacheContext | ('bilingual' | 'english'),
  sentenceText = ''
): string {
  const resolved: AiCacheContext =
    typeof ctx === 'string' ? { aiLanguageMode: ctx } : ctx || {}
  const langMode = resolved.aiLanguageMode || 'bilingual'
  const prov = normalizeProviderIdentity(resolved.aiBaseUrl, resolved.aiProvider)
  const model = (resolved.aiModel || 'default').trim().toLowerCase()
  const contentHash = sentenceText ? hashTextContent(sentenceText) : 'any'
  return `${AI_CACHE_SCHEMA_VERSION}::${AI_PROMPT_VERSION}::${prov}::${model}::${langMode}::${videoId}::${segId}::${contentHash}`
}

export function getCachedSentenceAnalysis(
  videoId: string,
  segId: string,
  ctx?: AiCacheContext | ('bilingual' | 'english'),
  sentenceText = ''
): AiSentenceAnalysis | null {
  const map = loadJsonMap<AiSentenceAnalysis>(AI_SENTENCE_CACHE_KEY)
  return map[makeSentenceCacheKey(videoId, segId, ctx, sentenceText)] ?? null
}

export function saveCachedSentenceAnalysis(
  videoId: string,
  segId: string,
  analysis: AiSentenceAnalysis,
  ctx?: AiCacheContext | ('bilingual' | 'english'),
  sentenceText = ''
): void {
  const map = loadJsonMap<AiSentenceAnalysis>(AI_SENTENCE_CACHE_KEY)
  map[makeSentenceCacheKey(videoId, segId, ctx, sentenceText)] = analysis
  saveJsonMap(AI_SENTENCE_CACHE_KEY, map, 160)
}

export async function fetchAvailableAiModels(params: {
  baseUrl: string
  apiKey?: string
}): Promise<{ ok: boolean; models?: AiModelInfo[]; error?: string }> {
  try {
    const res = await fetch('/api/ai/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseUrl: params.baseUrl,
        apiKey: params.apiKey || '',
      }),
    })
    const data = (await res.json()) as { ok?: boolean; models?: AiModelInfo[]; error?: string }
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` }
    }
    return { ok: true, models: data.models || [] }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export async function warmupLocalAiModel(settings: AppSettings): Promise<void> {
  if (!settings.aiEnabled || settings.aiProvider !== 'ollama' || !settings.aiModel) return
  try {
    await fetch('/api/ai/warmup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: settings.aiProvider,
        baseUrl: settings.aiBaseUrl,
        model: settings.aiModel,
        keepAlive: '30m',
      }),
    })
  } catch {
    // Silent best-effort warmup
  }
}

async function callLocalAiChat(
  settings: AppSettings,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  opts: {
    temperature?: number
    jsonMode?: boolean
    signal?: AbortSignal
    priority?: 'background' | 'interactive'
    maxTokens?: number
  } = {}
): Promise<{ content: string; model: string }> {
  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-EchoLab-Priority': opts.priority || 'interactive',
    },
    signal: opts.signal,
    body: JSON.stringify({
      provider: settings.aiProvider,
      baseUrl: settings.aiBaseUrl,
      apiKey: settings.aiApiKey,
      model: settings.aiModel,
      messages,
      temperature: opts.temperature ?? 0.25,
      jsonMode: opts.jsonMode ?? true,
      maxTokens: opts.maxTokens ?? 768,
    }),
  })
  const data = (await res.json()) as {
    ok?: boolean
    content?: string
    model?: string
    error?: string
  }
  if (!res.ok || !data.ok || !data.content) {
    throw new Error(data.error || `AI 请求失败 (HTTP ${res.status})`)
  }
  return { content: data.content, model: data.model || settings.aiModel }
}

async function callLocalAiChatStream(
  settings: AppSettings,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  opts: {
    temperature?: number
    jsonMode?: boolean
    signal?: AbortSignal
    priority?: 'background' | 'interactive'
    maxTokens?: number
    onAccumulated?: (fullText: string, model: string) => void
  } = {}
): Promise<{ content: string; model: string }> {
  const res = await fetch('/api/ai/chat/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-EchoLab-Priority': opts.priority || 'interactive',
    },
    signal: opts.signal,
    body: JSON.stringify({
      provider: settings.aiProvider,
      baseUrl: settings.aiBaseUrl,
      apiKey: settings.aiApiKey,
      model: settings.aiModel,
      messages,
      temperature: opts.temperature ?? 0.25,
      jsonMode: opts.jsonMode ?? true,
      maxTokens: opts.maxTokens ?? 768,
    }),
  })

  if (!res.ok || !res.body) {
    let errMsg = `AI 流式请求失败 (HTTP ${res.status})`
    try {
      const errData = (await res.json()) as { error?: string }
      if (errData?.error) errMsg = errData.error
    } catch {
      // ignore
    }
    throw new Error(errMsg)
  }

  const reader = res.body.getReader()
  const onAbortCancel = () => {
    void reader.cancel().catch(() => {})
  }
  opts.signal?.addEventListener('abort', onAbortCancel, { once: true })
  const streamWatchdog = setTimeout(() => {
    void reader.cancel().catch(() => {})
  }, 90_000)

  const decoder = new TextDecoder()
  let buffer = ''
  let accumulated = ''
  let resolvedModel = settings.aiModel

  try {
    while (true) {
      if (opts.signal?.aborted) {
        const abortErr = new Error('Aborted')
        abortErr.name = 'AbortError'
        throw abortErr
      }
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split('\n\n')
      buffer = events.pop() ?? ''

      for (const evt of events) {
        for (const rawLine of evt.split('\n')) {
          const line = rawLine.trim()
          if (!line.startsWith('data:')) continue
          const payloadStr = line.slice(5).trim()
          if (!payloadStr) continue
          try {
            const obj = JSON.parse(payloadStr) as {
              delta?: string
              done?: boolean
              model?: string
              error?: string
            }
            if (obj.error) throw new Error(obj.error)
            if (obj.model) resolvedModel = obj.model
            if (obj.delta) {
              accumulated += obj.delta
              opts.onAccumulated?.(accumulated, resolvedModel)
            }
          } catch (err) {
            if (err instanceof Error && !err.message.includes('JSON')) {
              throw err
            }
          }
        }
      }
    }
  } finally {
    clearTimeout(streamWatchdog)
    opts.signal?.removeEventListener('abort', onAbortCancel)
    try {
      reader.releaseLock()
    } catch {
      // ignore
    }
  }

  if (!accumulated.trim()) {
    throw new Error('本地模型返回空内容，请点击重讲再试一次。')
  }
  return { content: accumulated, model: resolvedModel }
}

function normalizeCategory(raw: unknown): ExpressionCategory {
  const s = String(raw || '').toLowerCase()
  if (s === 'idiom' || s === 'phrasal' || s === 'tech' || s === 'slang') return s
  return 'idiom'
}

/**
 * Context-aware semantic deep-dive for a word/phrase inside its real video sentence.
 */
export async function analyzeTermWithAi(params: {
  settings: AppSettings
  videoTitle: string
  term: string
  sentence: string
  surroundingContext?: string
  signal?: AbortSignal
  priority?: 'background' | 'interactive'
  onPartial?: (partial: AiTermAnalysis) => void
}): Promise<AiTermAnalysis> {
  const englishOnly = params.settings.aiLanguageMode === 'english'

  const systemPrompt = englishOnly
    ? [
        'You are a native American senior software engineering communication coach.',
        'Explain English words and idioms in crystal-clear, simple everyday English ONLY (no Chinese) so the learner thinks directly in English without mental translation.',
        'Always reply with ONLY a valid JSON object matching the requested schema. No extra text outside JSON.',
      ].join(' ')
    : [
        'You are a bilingual (Chinese + English) senior software engineering communication coach.',
        'Explain English words and idioms inside real technical podcast transcripts so Chinese engineers think directly in English imagery instead of rigid dictionary translation.',
        'Always reply with ONLY a valid JSON object matching the requested schema. No extra text outside JSON.',
      ].join(' ')

  const userPrompt = englishOnly
    ? `Target term: "${params.term}"
Video: ${params.videoTitle}
Current sentence: "${params.sentence}"
${params.surroundingContext ? `Nearby context: "${params.surroundingContext}"` : ''}

Return a JSON object with EXACTLY these keys (ALL explanations in simple, vivid English — NO Chinese):
{
  "contextMeaningZh": "Plain, natural English paraphrase of what this term means in THIS sentence (10-22 words)",
  "coreMetaphorBridge": "The physical/literal picture behind the word and how it extends to this tech/spoken context (25-50 words in simple English)",
  "nuanceAndUsage": "Why a native engineer picks this exact phrase here (tone, formality, nuance; 20-40 words in simple English)",
  "sentenceIdioms": [
    {
      "phrase": "Another useful idiom/phrasal verb/connected-speech spot in this sentence (max 3)",
      "meaningZh": "Short plain-English meaning",
      "tip": "Quick listening or speaking tip in English"
    }
  ],
  "nativeAlternatives": [
    {
      "en": "Natural senior-engineer sentence using this term or a close native equivalent",
      "zh": "Short plain-English gloss of when to say it"
    }
  ]
}
Provide 2 items in nativeAlternatives and 1-3 items in sentenceIdioms.`
    : `Target term: "${params.term}"
Video: ${params.videoTitle}
Current sentence: "${params.sentence}"
${params.surroundingContext ? `Nearby context: "${params.surroundingContext}"` : ''}

Return a JSON object with EXACTLY these keys:
{
  "contextMeaningZh": "该词在这句话里最地道的中文意译（简洁精准，15-35字）",
  "coreMetaphorBridge": "本义到当前工程/口语语境的画面联想桥梁（帮学习者直接用英文画面理解，不要死背，40-80字中文）",
  "nuanceAndUsage": "母语者为什么这里用这个词，以及它的口语/技术语气色彩（30-60字中文）",
  "sentenceIdioms": [
    {
      "phrase": "这句原话里另一个值得注意的短语/口语表达/连读点（最多3个）",
      "meaningZh": "简短中文解释",
      "tip": "听辨或口语使用小提示"
    }
  ],
  "nativeAlternatives": [
    {
      "en": "同技术讨论场景下可直接脱口而出的地道英文例句（使用该词或同义地道表达）",
      "zh": "自然中文意思"
    }
  ]
}
Provide 2 items in nativeAlternatives and 1-3 items in sentenceIdioms.`

  const termMessages: Array<{ role: 'system' | 'user'; content: string }> = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ]

  const { content, model } = params.onPartial
    ? await callLocalAiChatStream(params.settings, termMessages, {
        temperature: 0.25,
        jsonMode: true,
        signal: params.signal,
        onAccumulated: (fullText, liveModel) => {
          const partial = parsePartialAiTermAnalysis(fullText, params.term, liveModel)
          if (partial) params.onPartial?.(partial)
        },
      })
    : await callLocalAiChat(params.settings, termMessages, {
        temperature: 0.25,
        jsonMode: true,
        signal: params.signal,
        priority: params.priority,
        maxTokens: 768,
      })

  const parsed = extractJsonObject<Partial<AiTermAnalysis>>(content)
  if (!parsed || !parsed.contextMeaningZh) {
    throw new Error('本地模型返回格式未能解析，请点击重新生成再试一次。')
  }

  return {
    term: params.term,
    contextMeaningZh: String(parsed.contextMeaningZh || '').trim(),
    coreMetaphorBridge: String(parsed.coreMetaphorBridge || '').trim(),
    nuanceAndUsage: String(parsed.nuanceAndUsage || '').trim(),
    sentenceIdioms: Array.isArray(parsed.sentenceIdioms)
      ? parsed.sentenceIdioms
          .filter((x) => x && x.phrase)
          .slice(0, 4)
          .map((x) => ({
            phrase: String(x.phrase).trim(),
            meaningZh: String(x.meaningZh || '').trim(),
            tip: String(x.tip || '').trim(),
          }))
      : [],
    nativeAlternatives: Array.isArray(parsed.nativeAlternatives)
      ? parsed.nativeAlternatives
          .filter((x) => x && x.en)
          .slice(0, 3)
          .map((x) => ({
            en: String(x.en).trim(),
            zh: String(x.zh || '').trim(),
          }))
      : [],
    generatedAt: Date.now(),
    model,
  }
}

/**
 * Evaluates a learner's free-form spoken retell and produces a native senior-engineer rewrite.
 */
export async function evaluateRetellWithAi(params: {
  settings: AppSettings
  referenceText: string
  spokenText: string
}): Promise<AiRetellFeedback> {
  const englishOnly = params.settings.aiLanguageMode === 'english'
  const langInstruction = englishOnly
    ? 'Write ALL feedback, strengths, reasons, and keyTakeaway in clear, simple English (no Chinese).'
    : 'Write strengths, reasons, and keyTakeaway in concise Chinese, and keep nativeRewrite and better phrases in natural English.'

  const systemPrompt = [
    'You are an encouraging, sharp English speaking coach for senior software engineers.',
    'Compare the learner spoken English retell against the original technical discussion, diagnose unnatural phrasing or grammar slips, and provide a crisp natural native rewrite they can shadow.',
    langInstruction,
    'Reply ONLY with a valid JSON object.',
  ].join(' ')

  const userPrompt = `Original context snippet:
"${params.referenceText.slice(0, 1200)}"

Learner spoken retell:
"${params.spokenText}"

Return ONLY a JSON object with these keys:
{
  "score": 0-100 integer reflecting clarity and naturalness,
  "strengths": ["1-2 short bullet points on what sounded clear or accurate"],
  "chinglishFixes": [
    {
      "original": "phrase from learner speech that sounded stiff or unclear",
      "better": "more natural native English phrase",
      "reason": "short explanation"
    }
  ],
  "nativeRewrite": "A concise, natural 2-3 sentence native English rewrite keeping the learner's meaning so they can shadow it",
  "keyTakeaway": "One actionable speaking tip for next attempt"
}`

  const { content, model } = await callLocalAiChat(
    params.settings,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    { temperature: 0.3, jsonMode: true }
  )

  const parsed = extractJsonObject<Partial<AiRetellFeedback>>(content)
  if (!parsed || !parsed.nativeRewrite) {
    throw new Error('模型未能返回结构化润色建议，请重试。')
  }

  const rawScore = Number(parsed.score)
  const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : 75

  return {
    score,
    strengths: Array.isArray(parsed.strengths) ? parsed.strengths.map(String).slice(0, 3) : [],
    chinglishFixes: Array.isArray(parsed.chinglishFixes)
      ? parsed.chinglishFixes
          .filter((f) => f && (f.original || f.better))
          .slice(0, 4)
          .map((f) => ({
            original: String(f.original || '').trim(),
            better: String(f.better || '').trim(),
            reason: String(f.reason || '').trim(),
          }))
      : [],
    nativeRewrite: String(parsed.nativeRewrite).trim(),
    keyTakeaway: String(parsed.keyTakeaway || '').trim(),
    model,
  }
}

/**
 * Mines hidden native idioms, phrasal verbs, and engineering slang inside the current slice.
 */
export async function mineSliceIdiomsWithAi(params: {
  settings: AppSettings
  sliceText: string
  existingTerms: string[]
  signal?: AbortSignal
  priority?: 'background' | 'interactive'
}): Promise<AiDiscoveredExpression[]> {
  const systemPrompt = [
    'Extract 3-4 genuinely idiomatic English phrases, phrasal verbs, or tech slang that appear verbatim in the excerpt.',
    'Reply ONLY with compact single-line minified JSON (no markdown, no pretty-printing).',
    'Keep zh concise (<=14 Chinese chars) and en concise (<=8 words).',
  ].join(' ')

  const userPrompt = `Excerpt: "${params.sliceText.slice(0, 1800)}"
Skip: ${params.existingTerms.join(', ') || 'none'}
JSON format: {"expressions":[{"term":"exact 1-4 word phrase","category":"idiom|phrasal|tech|slang","zh":"简短中文释义","en":"short gloss"}]}`

  const { content } = await callLocalAiChat(
    params.settings,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    {
      temperature: 0.2,
      jsonMode: true,
      signal: params.signal,
      priority: params.priority,
      maxTokens: 600,
    }
  )

  const parsed = extractJsonObject<{ expressions?: Array<Record<string, unknown>> }>(content)
  if (!parsed || !Array.isArray(parsed.expressions)) {
    throw new Error('地道表达 JSON 解析失败（输出不完整），将自动重试。')
  }
  const rawList = parsed.expressions
  const existingSet = new Set(params.existingTerms.map((t) => t.toLowerCase()))

  const out: AiDiscoveredExpression[] = []
  const seen = new Set<string>()
  for (const item of rawList) {
    const term = String(item?.term || '').trim()
    if (!term || term.length < 2 || term.length > 48) continue
    const key = term.toLowerCase()
    if (existingSet.has(key) || seen.has(key)) continue
    seen.add(key)
    out.push({
      term,
      category: normalizeCategory(item.category),
      zh: String(item.zh || '').trim() || '点击查看语境精讲',
      en: String(item.en || '').trim(),
      whyImportant: item.whyImportant ? String(item.whyImportant).trim() : undefined,
    })
  }
  return out.slice(0, 6)
}

/**
 * Full-sentence deep-dive for Mode 1 Sentence Spotlight (when the current sentence
 * has no highlighted idiom or when the learner wants to unpack grammar + connected speech).
 */
export async function analyzeSentenceWithAi(params: {
  settings: AppSettings
  videoTitle: string
  segId: string
  sentence: string
  surroundingContext?: string
  signal?: AbortSignal
  priority?: 'background' | 'interactive'
  onPartial?: (partial: AiSentenceAnalysis) => void
}): Promise<AiSentenceAnalysis> {
  const englishOnly = params.settings.aiLanguageMode === 'english'

  const systemPrompt = englishOnly
    ? 'You are a native American English listening & speaking coach. Unpack the sentence in clear, simple everyday English ONLY (no Chinese). Reply ONLY with valid JSON.'
    : 'You are a bilingual (Chinese + English) senior technical English listening coach. Help Chinese engineers unpack spoken sentences: natural translation, sentence backbone, connected-speech traps, and reusable spoken chunks. Reply ONLY with valid JSON.'

  const userPrompt = englishOnly
    ? `Video: ${params.videoTitle}
Sentence: "${params.sentence}"
${params.surroundingContext ? `Nearby context: "${params.surroundingContext}"` : ''}

Return ONLY a JSON object with these keys (in simple English):
{
  "translationZh": "Natural, plain-English paraphrase of the whole sentence",
  "structureBreakdown": "Sentence backbone and natural spoken pause chunks (use / to show thought groups)",
  "listeningTraps": "Key connected-speech, weak forms, or fast-speech linking spots to listen for",
  "keyChunks": [
    { "chunk": "2-4 word reusable spoken chunk from the sentence", "meaning": "short plain-English gloss" }
  ]
}
Provide 2-3 items in keyChunks.`
    : `Video: ${params.videoTitle}
Sentence: "${params.sentence}"
${params.surroundingContext ? `Nearby context: "${params.surroundingContext}"` : ''}

Return ONLY a JSON object with these keys:
{
  "translationZh": "整句话最自然地道的中文意译（不要生硬直译）",
  "structureBreakdown": "用 / 划出意群断句，并一句话点明主干结构（30-70字）",
  "listeningTraps": "母语者快速说这句话时最容易听糊的连读、弱读或吞音点（30-60字中文）",
  "keyChunks": [
    { "chunk": "句中最值得按语块背下来的 2-4 词表达", "meaning": "简短中文解释" }
  ]
}
Provide 2-3 items in keyChunks.`

  const sentMessages: Array<{ role: 'system' | 'user'; content: string }> = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ]

  const { content, model } = params.onPartial
    ? await callLocalAiChatStream(params.settings, sentMessages, {
        temperature: 0.25,
        jsonMode: true,
        signal: params.signal,
        onAccumulated: (fullText, liveModel) => {
          const partial = parsePartialAiSentenceAnalysis(fullText, params.segId, liveModel)
          if (partial) params.onPartial?.(partial)
        },
      })
    : await callLocalAiChat(params.settings, sentMessages, {
        temperature: 0.25,
        jsonMode: true,
        signal: params.signal,
        priority: params.priority,
        maxTokens: 700,
      })

  const parsed = extractJsonObject<Partial<AiSentenceAnalysis>>(content)
  if (!parsed || !parsed.translationZh) {
    throw new Error('整句精讲解析失败，请点击重试。')
  }

  return {
    segId: params.segId,
    translationZh: String(parsed.translationZh || '').trim(),
    structureBreakdown: String(parsed.structureBreakdown || '').trim(),
    listeningTraps: String(parsed.listeningTraps || '').trim(),
    keyChunks: Array.isArray(parsed.keyChunks)
      ? parsed.keyChunks
          .filter((x) => x && x.chunk)
          .slice(0, 4)
          .map((x) => ({
            chunk: String(x.chunk).trim(),
            meaning: String(x.meaning || '').trim(),
          }))
      : [],
    generatedAt: Date.now(),
    model,
  }
}
