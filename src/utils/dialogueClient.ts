import type {
  AppSettings,
  DialogueFixItem,
  DialogueMode,
  DialogueScope,
  DialogueScores6D,
  DialogueSession,
  DialogueSessionSummary,
  DialogueSpeechStats,
  DialogueTurn,
  DialogueTurnCoaching,
  Slice,
  VideoDataset,
  WordbookEntry,
} from '../types'
import { acquireInteractiveAiSlot } from './aiBundleClient'
import { extractJsonObject } from './aiClient'

export interface VideoBriefing {
  summaryBlock: string
  targetTerms: string[]
}

export interface SessionProgressSnapshot {
  evaluatedTurns: number
  avgScores: DialogueScores6D
  overallTrendDelta: number | null
  weakestKey: keyof Omit<DialogueScores6D, 'overall'> | null
  strongestKey: keyof Omit<DialogueScores6D, 'overall'> | null
  fixCountByCategory: Record<DialogueFixItem['category'], number>
  recurringIssues: string[]
  usedTargetTerms: string[]
}

export const DIALOGUE_DIM_META: Array<{
  key: keyof Omit<DialogueScores6D, 'overall'>
  label: string
  shortLabel: string
  color: string
}> = [
  { key: 'pronunciation', label: '发音与连读', shortLabel: '发音', color: '#38bdf8' },
  { key: 'spoken', label: '口语地道度', shortLabel: '口语', color: '#a78bfa' },
  { key: 'grammar', label: '语法准确性', shortLabel: '语法', color: '#34d399' },
  { key: 'semantics', label: '语义清晰度', shortLabel: '语义', color: '#fbbf24' },
  { key: 'logic', label: '逻辑与合理性', shortLabel: '逻辑', color: '#f472b6' },
  { key: 'accuracy', label: '内容正确性', shortLabel: '准确', color: '#60a5fa' },
]

export function getDialogueModeMeta(mode: DialogueMode): {
  label: string
  badge: string
  desc: string
} {
  switch (mode) {
    case 'qa':
      return {
        label: '你提我答',
        badge: 'Host Q&A',
        desc: '由 Native 主持围绕视频核心观点逐层提问，根据你的回答实时深挖与点评',
      }
    case 'debate':
      return {
        label: '观点辩论',
        badge: 'Friendly Debate',
        desc: 'Native 扮演友善的反方辩手向你发起思辨追问，刻意锤炼英文说服力与逻辑表达',
      }
    default:
      return {
        label: '开放互聊',
        badge: 'Free Discussion',
        desc: '像和母语朋友看完播客喝咖啡聊天一样自由交流、互相发问，边聊边纠偏进阶',
      }
  }
}

/**
 * Builds a compact, high-signal video briefing (kept ~1,500 chars so local Ollama stays fast).
 */
export function buildVideoBriefingContext(
  dataset: VideoDataset,
  activeSlice: Slice | null,
  scope: DialogueScope,
  wordbook: WordbookEntry[]
): VideoBriefing {
  const segById = new Map(dataset.segments.map((s) => [s.id, s]))
  const targetTerms: string[] = []
  const seen = new Set<string>()
  const addTerm = (t: string) => {
    const clean = t.trim()
    const key = clean.toLowerCase()
    if (clean.length >= 2 && clean.length <= 42 && !seen.has(key)) {
      seen.add(key)
      targetTerms.push(clean)
    }
  }

  for (const w of wordbook) {
    if (w.contexts.some((c) => c.videoId === dataset.id)) addTerm(w.term)
    if (targetTerms.length >= 8) break
  }
  for (const ex of dataset.expressions) {
    addTerm(ex.term)
    if (targetTerms.length >= 16) break
  }

  let excerptLines: string[] = []
  let scopeHeader = ''

  if (scope === 'slice' && activeSlice) {
    scopeHeader = `当前切片：${activeSlice.chapter} (${activeSlice.startTs} – ${activeSlice.endTs})`
    const sliceSegs = activeSlice.segmentIds
      .map((id) => segById.get(id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s))
    let chars = 0
    for (const seg of sliceSegs) {
      const line = `[${seg.ts} ${seg.speaker}] ${seg.text}`
      if (chars + line.length > 1450) break
      excerptLines.push(line)
      chars += line.length
    }
  } else {
    const chapters: string[] = []
    for (const sl of dataset.slices) {
      if (sl.chapter && !chapters.includes(sl.chapter)) chapters.push(sl.chapter)
      if (chapters.length >= 14) break
    }
    scopeHeader = `全片范围 (${dataset.durationTs}) · 主要章节：${chapters.join(' / ') || 'Main Talk'}`
    // Sample evenly across opening, middle, and closing so the AI knows the whole arc
    const total = dataset.segments.length
    const sampleCount = Math.min(18, total)
    const step = sampleCount > 1 ? (total - 1) / (sampleCount - 1) : 1
    let chars = 0
    const pickedIdx = new Set<number>()
    for (let i = 0; i < sampleCount; i += 1) {
      const idx = Math.min(total - 1, Math.round(i * step))
      if (pickedIdx.has(idx)) continue
      pickedIdx.add(idx)
      const seg = dataset.segments[idx]
      const line = `[${seg.ts} ${seg.speaker}] ${seg.text}`
      if (chars + line.length > 1550) break
      excerptLines.push(line)
      chars += line.length
    }
  }

  const summaryBlock = [
    `视频标题：${dataset.title}`,
    `演讲者：${dataset.speakers} · 口音：${dataset.accent}`,
    scopeHeader,
    targetTerms.length > 0 ? `本片重点表达/词本目标词：${targetTerms.slice(0, 12).join(', ')}` : '',
    '原片代表性内容摘录：',
    excerptLines.join('\n'),
  ]
    .filter(Boolean)
    .join('\n')

  return { summaryBlock, targetTerms: targetTerms.slice(0, 14) }
}

const FILLER_PATTERNS: Array<{ label: string; rx: RegExp }> = [
  { label: 'um', rx: /\bumm?\b/gi },
  { label: 'uh', rx: /\buhh?\b/gi },
  { label: 'like', rx: /\blike\b/gi },
  { label: 'you know', rx: /\byou know\b/gi },
  { label: 'actually', rx: /\bactually\b/gi },
  { label: 'basically', rx: /\bbasically\b/gi },
]

export function computeSpeechFluencyStats(params: {
  transcript: string
  inputMethod: 'voice' | 'text'
  durationMs?: number
  confidenceSamples?: Array<{ text: string; confidence: number }>
}): DialogueSpeechStats {
  const clean = (params.transcript || '').trim()
  const words = clean.match(/[A-Za-z0-9'-]+/g) ?? []
  const wordCount = words.length
  const durationSec =
    params.inputMethod === 'voice' && params.durationMs && params.durationMs > 300
      ? Math.round((params.durationMs / 1000) * 10) / 10
      : undefined
  const wpm =
    durationSec && durationSec >= 1.5 && wordCount > 0
      ? Math.round((wordCount / durationSec) * 60)
      : undefined

  const fillerWords: string[] = []
  for (const f of FILLER_PATTERNS) {
    const hits = clean.match(f.rx)
    if (hits && hits.length >= (f.label === 'like' || f.label === 'actually' ? 2 : 1)) {
      fillerWords.push(`${f.label}×${hits.length}`)
    }
  }

  let avgConfidence: number | undefined
  const lowConfidenceWords: string[] = []
  if (params.confidenceSamples && params.confidenceSamples.length > 0) {
    const valid = params.confidenceSamples.filter(
      (s) => Number.isFinite(s.confidence) && s.confidence > 0
    )
    if (valid.length > 0) {
      const avg = valid.reduce((acc, s) => acc + s.confidence, 0) / valid.length
      avgConfidence = Math.round(avg * 100) / 100
      for (const s of valid) {
        if (s.confidence < 0.78) {
          const snippet = s.text.trim().slice(0, 48)
          if (snippet && !lowConfidenceWords.includes(snippet)) {
            lowConfidenceWords.push(snippet)
          }
        }
      }
    }
  }

  return {
    inputMethod: params.inputMethod,
    ...(durationSec !== undefined ? { durationSec } : {}),
    wordCount,
    ...(wpm !== undefined ? { wpm } : {}),
    fillerWords,
    ...(avgConfidence !== undefined ? { avgConfidence } : {}),
    lowConfidenceWords: lowConfidenceWords.slice(0, 5),
  }
}

export function detectUsedTargetTerms(text: string, targetTerms: string[]): string[] {
  if (!text || targetTerms.length === 0) return []
  const hits: string[] = []
  for (const term of targetTerms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(text)) {
      hits.push(term)
    }
  }
  return hits
}

function clampScore(v: unknown, fallback = 75): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.min(100, Math.round(n)))
}

export function normalizeDialogueCoaching(raw: Record<string, unknown> | null | undefined): DialogueTurnCoaching {
  const sRaw = (raw?.scores && typeof raw.scores === 'object'
    ? raw.scores
    : {}) as Record<string, unknown>
  const pronunciation = clampScore(sRaw.pronunciation, 76)
  const spoken = clampScore(sRaw.spoken, 75)
  const grammar = clampScore(sRaw.grammar, 78)
  const semantics = clampScore(sRaw.semantics, 80)
  const logic = clampScore(sRaw.logic, 80)
  const accuracy = clampScore(sRaw.accuracy, 80)
  const computedOverall = Math.round(
    (pronunciation + spoken + grammar + semantics + logic + accuracy) / 6
  )
  const overall = clampScore(sRaw.overall, computedOverall)

  const allowedCats = new Set<DialogueFixItem['category']>([
    'pronunciation',
    'spoken',
    'grammar',
    'semantics',
    'logic',
    'accuracy',
  ])
  const fixes: DialogueFixItem[] = Array.isArray(raw?.fixes)
    ? (raw.fixes as Array<Record<string, unknown>>)
        .filter((f) => f && (f.original || f.better))
        .slice(0, 5)
        .map((f) => {
          const catRaw = String(f.category || 'spoken').toLowerCase() as DialogueFixItem['category']
          return {
            category: allowedCats.has(catRaw) ? catRaw : 'spoken',
            original: String(f.original || '').trim(),
            better: String(f.better || '').trim(),
            reason: String(f.reason || '').trim(),
          }
        })
    : []

  const strengths = Array.isArray(raw?.strengths)
    ? (raw.strengths as unknown[]).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 3)
    : []

  return {
    scores: { pronunciation, spoken, grammar, semantics, logic, accuracy, overall },
    strengths,
    pronunciationNotes: String(raw?.pronunciationNotes || '').trim(),
    spokenNotes: String(raw?.spokenNotes || '').trim(),
    grammarNotes: String(raw?.grammarNotes || '').trim(),
    semanticsNotes: String(raw?.semanticsNotes || '').trim(),
    logicNotes: String(raw?.logicNotes || '').trim(),
    accuracyNotes: String(raw?.accuracyNotes || '').trim(),
    nativeUpgrade: String(raw?.nativeUpgrade || '').trim(),
    fixes,
    topAdvice: String(raw?.topAdvice || '').trim() || '继续用完整自然句回应，尝试主动融入本片地道短语。',
    ...(raw?.recurringIssueDetected
      ? { recurringIssueDetected: String(raw.recurringIssueDetected).trim() }
      : {}),
  }
}

export function aggregateSessionProgress(turns: DialogueTurn[]): SessionProgressSnapshot {
  const userTurns = turns.filter((t) => t.role === 'user' && t.coaching)
  const fixCountByCategory: Record<DialogueFixItem['category'], number> = {
    pronunciation: 0,
    spoken: 0,
    grammar: 0,
    semantics: 0,
    logic: 0,
    accuracy: 0,
  }
  const recurringIssues: string[] = []
  const usedSet = new Set<string>()

  for (const t of turns) {
    for (const term of t.usedTargetTerms || []) usedSet.add(term)
  }

  if (userTurns.length === 0) {
    return {
      evaluatedTurns: 0,
      avgScores: {
        pronunciation: 0,
        spoken: 0,
        grammar: 0,
        semantics: 0,
        logic: 0,
        accuracy: 0,
        overall: 0,
      },
      overallTrendDelta: null,
      weakestKey: null,
      strongestKey: null,
      fixCountByCategory,
      recurringIssues,
      usedTargetTerms: Array.from(usedSet),
    }
  }

  const sums: DialogueScores6D = {
    pronunciation: 0,
    spoken: 0,
    grammar: 0,
    semantics: 0,
    logic: 0,
    accuracy: 0,
    overall: 0,
  }

  for (const t of userTurns) {
    const c = t.coaching!
    sums.pronunciation += c.scores.pronunciation
    sums.spoken += c.scores.spoken
    sums.grammar += c.scores.grammar
    sums.semantics += c.scores.semantics
    sums.logic += c.scores.logic
    sums.accuracy += c.scores.accuracy
    sums.overall += c.scores.overall
    for (const f of c.fixes) {
      fixCountByCategory[f.category] = (fixCountByCategory[f.category] || 0) + 1
    }
    if (c.recurringIssueDetected && !recurringIssues.includes(c.recurringIssueDetected)) {
      recurringIssues.push(c.recurringIssueDetected)
    }
  }

  const n = userTurns.length
  const avgScores: DialogueScores6D = {
    pronunciation: Math.round(sums.pronunciation / n),
    spoken: Math.round(sums.spoken / n),
    grammar: Math.round(sums.grammar / n),
    semantics: Math.round(sums.semantics / n),
    logic: Math.round(sums.logic / n),
    accuracy: Math.round(sums.accuracy / n),
    overall: Math.round(sums.overall / n),
  }

  const overallTrendDelta =
    n >= 2
      ? userTurns[n - 1].coaching!.scores.overall - userTurns[0].coaching!.scores.overall
      : null

  const dimKeys: Array<keyof Omit<DialogueScores6D, 'overall'>> = [
    'pronunciation',
    'spoken',
    'grammar',
    'semantics',
    'logic',
    'accuracy',
  ]
  let weakestKey = dimKeys[0]
  let strongestKey = dimKeys[0]
  for (const k of dimKeys) {
    if (avgScores[k] < avgScores[weakestKey]) weakestKey = k
    if (avgScores[k] > avgScores[strongestKey]) strongestKey = k
  }

  return {
    evaluatedTurns: n,
    avgScores,
    overallTrendDelta,
    weakestKey,
    strongestKey,
    fixCountByCategory,
    recurringIssues,
    usedTargetTerms: Array.from(usedSet),
  }
}

async function callDialogueAiJson<T>(
  settings: AppSettings,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  opts: { maxTokens?: number; temperature?: number; signal?: AbortSignal } = {}
): Promise<{ data: T | null; rawText: string; model: string; durationMs: number }> {
  if (!settings.aiEnabled) {
    throw new Error('请先在「设置 → AI 助教」中启用本机 Ollama 或云端模型。')
  }
  const releaseSlot = acquireInteractiveAiSlot()
  const t0 = Date.now()
  try {
    const res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-EchoLab-Priority': 'interactive',
      },
      signal: opts.signal,
      body: JSON.stringify({
        provider: settings.aiProvider,
        baseUrl: settings.aiBaseUrl,
        apiKey: settings.aiApiKey,
        model: settings.aiModel,
        messages,
        temperature: opts.temperature ?? 0.35,
        jsonMode: true,
        maxTokens: opts.maxTokens ?? 1200,
      }),
    })
    const payload = (await res.json()) as {
      ok?: boolean
      content?: string
      model?: string
      error?: string
    }
    if (!res.ok || !payload.ok || !payload.content) {
      throw new Error(payload.error || `AI 对话请求失败 (HTTP ${res.status})`)
    }
    const parsed = extractJsonObject<T>(payload.content)
    return {
      data: parsed,
      rawText: payload.content,
      model: payload.model || settings.aiModel,
      durationMs: Math.max(1, Date.now() - t0),
    }
  } finally {
    releaseSlot()
  }
}

export async function startNativeDialogueOpening(params: {
  settings: AppSettings
  briefing: VideoBriefing
  mode: DialogueMode
  signal?: AbortSignal
}): Promise<{
  replyEn: string
  replyZh: string
  nextTurnHints: string[]
  model: string
  durationMs: number
}> {
  const modeRole =
    params.mode === 'qa'
      ? 'You are an insightful native English podcast host interviewing the learner about the video they just studied. Ask 1 sharp, open-ended question grounded in a concrete point from the video.'
      : params.mode === 'debate'
        ? 'You are a friendly, sharp native English engineer playing devil’s advocate on a bold claim from the video. State a concise, thought-provoking counter-angle and invite the learner to defend or challenge it.'
        : 'You are a friendly native English colleague grabbing coffee with the learner right after watching this video together. Share a brief authentic reaction to one concrete point in the video and invite their thoughts naturally.'

  const sys = [
    modeRole,
    'Speak like a real educated native speaker (natural spoken rhythm, warm, 2–3 concise sentences in English, ~40–65 words).',
    'Output STRICT JSON only:',
    '{"replyEn":"Natural spoken English opening (2-3 sentences)","replyZh":"精准自然的中文对照翻译","nextTurnHints":["Short English starter / phrase idea 1","Idea 2 using a video idiom","Idea 3"]}',
  ].join('\n')

  const user = `Here is the video context the learner just studied:\n${params.briefing.summaryBlock}`
  const out = await callDialogueAiJson<{
    replyEn?: string
    replyZh?: string
    nextTurnHints?: string[]
  }>(
    params.settings,
    [
      { role: 'system', content: sys },
      { role: 'user', content: user },
    ],
    { maxTokens: 520, temperature: 0.45, signal: params.signal }
  )

  const replyEn =
    out.data?.replyEn?.trim() ||
    "Hey! That was such an interesting talk. What part stood out to you the most, and do you agree with the speaker's main takeaway?"
  const replyZh =
    out.data?.replyZh?.trim() || '嘿！这期分享挺有意思的。你印象最深的是哪一部分，你认同演讲者的核心观点吗？'
  const nextTurnHints = Array.isArray(out.data?.nextTurnHints)
    ? out.data!.nextTurnHints.map(String).filter(Boolean).slice(0, 3)
    : ['What really stood out to me was...', 'I partly agree, though in practice...', 'From my own experience...']

  return { replyEn, replyZh, nextTurnHints, model: out.model, durationMs: out.durationMs }
}

export async function submitDialogueTurn(params: {
  settings: AppSettings
  briefing: VideoBriefing
  mode: DialogueMode
  history: DialogueTurn[]
  userText: string
  speechStats: DialogueSpeechStats
  priorProgress: SessionProgressSnapshot
  signal?: AbortSignal
}): Promise<{
  replyEn: string
  replyZh: string
  nextTurnHints: string[]
  coaching: DialogueTurnCoaching
  model: string
  durationMs: number
}> {
  const isEnglishOnly = params.settings.aiLanguageMode === 'english'
  const coachLangRule = isEnglishOnly
    ? 'Write all coaching notes and advice in crisp, clear English.'
    : '所有 coaching 分析点评、修改原因与改进建议用简洁犀利的中文撰写；英文示范和改写保持地道英文，值得点读的英文连读/短语可用 [[phrase]] 标记。'

  const modeInstruction =
    params.mode === 'qa'
      ? 'Act as an engaging native podcast host: react authentically to what the learner just said, connect to the video, and ask one sharp follow-up question.'
      : params.mode === 'debate'
        ? 'Act as a friendly native devil’s advocate: acknowledge the learner’s point, push back respectfully with a concrete counter-example or angle from the video, and invite their rebuttal.'
        : 'Act as a warm native peer discussing the video over coffee: engage genuinely with the learner’s point, share your own brief perspective tied to the video, and keep the two-way conversation flowing naturally.'

  const sys = [
    'You serve TWO synchronized roles in ONE JSON response:',
    `ROLE 1 (Native Partner): ${modeInstruction} Keep replyEn natural, spoken, warm, 2–4 sentences (~45–85 words).`,
    'ROLE 2 (Real-Time 6-Dimension Language & Logic Coach): Evaluate the learner’s latest reply across 6 dimensions (0–100 each):',
    '  1. pronunciation (发音与连读): Use the provided voice WPM, filler words, STT confidence / low-confidence words (or if typed, predict spoken linking/stress traps in their sentence) to give concrete pronunciation & connected-speech tips.',
    '  2. spoken (口语地道度): Spot textbook/Chinglish phrasing and give a complete, natural `nativeUpgrade` sentence they can shadow.',
    '  3. grammar (语法准确性): Catch tense, agreement, preposition, article, or clause errors.',
    '  4. semantics (语义清晰度): Check word choice precision and whether the intended meaning comes across clearly.',
    '  5. logic (逻辑与合理性): Evaluate coherence, relevance to the previous turn, and persuasiveness.',
    '  6. accuracy (内容正确性): Verify whether references to the video’s facts/arguments are accurate; gently clarify any misunderstanding.',
    'Also autonomously check if the learner is repeating a pattern from earlier turns and surface it in `recurringIssueDetected` (empty string if none yet).',
    coachLangRule,
    'Output STRICT valid JSON matching this exact schema:',
    '{"replyEn":"...","replyZh":"...","nextTurnHints":["Starter 1","Starter 2","Starter 3"],"coaching":{"scores":{"pronunciation":80,"spoken":78,"grammar":82,"semantics":84,"logic":85,"accuracy":86,"overall":82},"strengths":["1 concise strength"],"pronunciationNotes":"...","spokenNotes":"...","grammarNotes":"...","semanticsNotes":"...","logicNotes":"...","accuracyNotes":"...","nativeUpgrade":"Full natural native English rewrite of what the learner meant","fixes":[{"category":"grammar|spoken|pronunciation|semantics|logic|accuracy","original":"...","better":"...","reason":"..."}],"topAdvice":"The #1 highest-leverage thing to try in the very next turn","recurringIssueDetected":""}}',
  ].join('\n')

  const recentDialogue = params.history
    .slice(-6)
    .map((t) => `${t.role === 'assistant' ? 'Native' : 'Learner'}: ${t.contentEn}`)
    .join('\n')

  const acousticLine =
    params.speechStats.inputMethod === 'voice'
      ? `Voice Telemetry: ${params.speechStats.wordCount} words in ${params.speechStats.durationSec ?? '?'}s (${params.speechStats.wpm ?? '?'} WPM); avg STT confidence=${params.speechStats.avgConfidence ?? 'n/a'}; low-confidence/possibly slurred spans=[${params.speechStats.lowConfidenceWords.join(' | ') || 'none'}]; fillers=[${params.speechStats.fillerWords.join(', ') || 'none'}]`
      : `Input Method: typed text (${params.speechStats.wordCount} words); give spoken linking & stress advice for saying this sentence naturally aloud.`

  const priorMemoryLine =
    params.priorProgress.evaluatedTurns > 0
      ? `Cross-turn coach memory (${params.priorProgress.evaluatedTurns} prior turns): avg overall=${params.priorProgress.avgScores.overall}, weakest=${params.priorProgress.weakestKey}, prior recurring patterns=[${params.priorProgress.recurringIssues.join('; ') || 'none'}], target idioms already used=[${params.priorProgress.usedTargetTerms.join(', ') || 'none'}]`
      : 'First evaluated turn of this session.'

  const userMsg = [
    '=== VIDEO CONTEXT ===',
    params.briefing.summaryBlock,
    '',
    '=== CONVERSATION SO FAR ===',
    recentDialogue || '(Opening turn)',
    '',
    '=== COACH MEMORY ===',
    priorMemoryLine,
    '',
    '=== LEARNER LATEST REPLY ===',
    params.userText.trim(),
    acousticLine,
  ].join('\n')

  const out = await callDialogueAiJson<{
    replyEn?: string
    replyZh?: string
    nextTurnHints?: string[]
    coaching?: Record<string, unknown>
  }>(
    params.settings,
    [
      { role: 'system', content: sys },
      { role: 'user', content: userMsg },
    ],
    { maxTokens: 1350, temperature: 0.3, signal: params.signal }
  )

  const replyEn =
    out.data?.replyEn?.trim() ||
    "That's a really interesting point! Could you walk me through a concrete example of how you've seen that play out?"
  const replyZh =
    out.data?.replyZh?.trim() || '这个观点很有意思！能举个你实际遇到过的具体例子展开说说吗？'
  const nextTurnHints = Array.isArray(out.data?.nextTurnHints)
    ? out.data!.nextTurnHints.map(String).filter(Boolean).slice(0, 3)
    : ['For example, in my daily work...', 'What makes it tricky is that...', 'Looking at the big picture...']

  const coaching = normalizeDialogueCoaching(out.data?.coaching)
  return {
    replyEn,
    replyZh,
    nextTurnHints,
    coaching,
    model: out.model,
    durationMs: out.durationMs,
  }
}

export async function generateDialogueSessionReport(params: {
  settings: AppSettings
  session: DialogueSession
  progress: SessionProgressSnapshot
  signal?: AbortSignal
}): Promise<DialogueSessionSummary> {
  const userTurns = params.session.turns.filter((t) => t.role === 'user')
  const digest = userTurns
    .map((t, i) => {
      const c = t.coaching
      const fixes = (c?.fixes || []).map((f) => `${f.original} -> ${f.better}`).join('; ')
      return `Turn ${i + 1} (${c?.scores.overall ?? '-'}分): "${t.contentEn}" | topAdvice: ${c?.topAdvice || '-'} | fixes: ${fixes || 'none'}`
    })
    .join('\n')

  const sys = [
    'You are an executive English speaking & communication coach writing a concise post-conversation diagnostic report in Chinese (with key English examples).',
    'Output STRICT JSON only:',
    '{"overallScore":82,"strengths":["亮点1","亮点2","亮点3"],"recurringWeaknesses":["共性短板1（含具体改法）","共性短板2","共性短板3"],"nextStepPlan":["下一次练习可直接执行的动作1","动作2","动作3"]}',
  ].join('\n')

  const user = [
    `视频：${params.session.videoTitle}`,
    `模式：${params.session.mode} · 共 ${userTurns.length} 轮回答`,
    `6 维平均分：发音 ${params.progress.avgScores.pronunciation} / 口语 ${params.progress.avgScores.spoken} / 语法 ${params.progress.avgScores.grammar} / 语义 ${params.progress.avgScores.semantics} / 逻辑 ${params.progress.avgScores.logic} / 准确 ${params.progress.avgScores.accuracy}`,
    `主动用出的视频表达：${params.progress.usedTargetTerms.join(', ') || '暂无'}`,
    '逐轮记录：',
    digest,
  ].join('\n')

  const out = await callDialogueAiJson<{
    overallScore?: number
    strengths?: string[]
    recurringWeaknesses?: string[]
    nextStepPlan?: string[]
  }>(
    params.settings,
    [
      { role: 'system', content: sys },
      { role: 'user', content: user },
    ],
    { maxTokens: 700, temperature: 0.3, signal: params.signal }
  )

  return {
    overallScore: clampScore(out.data?.overallScore, params.progress.avgScores.overall || 78),
    strengths:
      Array.isArray(out.data?.strengths) && out.data!.strengths.length > 0
        ? out.data!.strengths.map(String).slice(0, 4)
        : ['敢于围绕真实视频话题用英文完整输出观点'],
    recurringWeaknesses:
      Array.isArray(out.data?.recurringWeaknesses) && out.data!.recurringWeaknesses.length > 0
        ? out.data!.recurringWeaknesses.map(String).slice(0, 4)
        : ['可进一步减少中式直译，提升连读与母语高频短语复现率'],
    nextStepPlan:
      Array.isArray(out.data?.nextStepPlan) && out.data!.nextStepPlan.length > 0
        ? out.data!.nextStepPlan.map(String).slice(0, 4)
        : ['把本场 Native Upgrade 句跟读 3 遍并存入闪卡复习'],
    model: out.model,
    generatedAt: Date.now(),
  }
}

export async function fetchDialogueSessions(videoId?: string): Promise<DialogueSession[]> {
  try {
    const qs = videoId ? `?videoId=${encodeURIComponent(videoId)}` : ''
    const res = await fetch(`/api/dialogue/sessions${qs}`)
    if (!res.ok) return []
    const data = (await res.json()) as { ok?: boolean; sessions?: DialogueSession[] }
    return Array.isArray(data.sessions) ? data.sessions : []
  } catch {
    return []
  }
}

export async function saveDialogueSession(session: DialogueSession): Promise<DialogueSession | null> {
  try {
    const res = await fetch('/api/dialogue/sessions', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(session),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; session?: DialogueSession }
    return data.session ?? null
  } catch {
    return null
  }
}

export async function deleteDialogueSession(sessionId: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/dialogue/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    })
    return res.ok
  } catch {
    return false
  }
}

export function exportDialogueToMarkdown(session: DialogueSession): string {
  const modeMeta = getDialogueModeMeta(session.mode)
  const progress = aggregateSessionProgress(session.turns)
  const lines: string[] = [
    `# EchoLab Native 自由对谈复盘 · ${session.videoTitle}`,
    '',
    `- **模式**：${modeMeta.label} (${modeMeta.badge}) · 范围：${session.scope === 'slice' ? '当前切片' : '整片主题'}`,
    `- **轮数**：${progress.evaluatedTurns} 轮作答 · 综合均分：**${progress.avgScores.overall || '-'}**`,
    `- **6 维均分**：发音 ${progress.avgScores.pronunciation} · 口语 ${progress.avgScores.spoken} · 语法 ${progress.avgScores.grammar} · 语义 ${progress.avgScores.semantics} · 逻辑 ${progress.avgScores.logic} · 准确 ${progress.avgScores.accuracy}`,
    progress.usedTargetTerms.length > 0
      ? `- **本场成功运用本片表达**：${progress.usedTargetTerms.map((t) => `\`${t}\``).join('、')}`
      : '',
    '',
  ].filter((x) => x !== '')

  if (session.summary) {
    lines.push('## 本场总复盘报告', '')
    lines.push('### 亮点', ...session.summary.strengths.map((s) => `- ${s}`), '')
    lines.push('### 共性问题与薄弱点', ...session.summary.recurringWeaknesses.map((w) => `- ${w}`), '')
    lines.push('### 下一步进步建议', ...session.summary.nextStepPlan.map((p) => `- ${p}`), '')
  }

  lines.push('## 完整对话与逐轮 6 维精析', '')
  session.turns.forEach((t, idx) => {
    if (t.role === 'assistant') {
      lines.push(`### [Native · #${idx + 1}]`, '', `> ${t.contentEn}`, '')
      if (t.contentZh) lines.push(`*中文对照*：${t.contentZh}`, '')
    } else {
      lines.push(`### [我的回答 · #${idx + 1}]${t.coaching ? ` — 综合 ${t.coaching.scores.overall} 分` : ''}`, '')
      lines.push(t.contentEn, '')
      if (t.coaching) {
        const c = t.coaching
        if (c.nativeUpgrade) {
          lines.push(`- **Native 地道升级版**：**${c.nativeUpgrade}**`)
        }
        if (c.topAdvice) lines.push(`- **最优先建议**：${c.topAdvice}`)
        if (c.pronunciationNotes) lines.push(`- **发音与连读**：${c.pronunciationNotes}`)
        if (c.spokenNotes) lines.push(`- **口语地道度**：${c.spokenNotes}`)
        if (c.grammarNotes) lines.push(`- **语法准确性**：${c.grammarNotes}`)
        if (c.semanticsNotes) lines.push(`- **语义清晰度**：${c.semanticsNotes}`)
        if (c.logicNotes) lines.push(`- **逻辑合理性**：${c.logicNotes}`)
        if (c.accuracyNotes) lines.push(`- **内容正确性**：${c.accuracyNotes}`)
        if (c.fixes.length > 0) {
          lines.push('- **具体改写**：')
          for (const f of c.fixes) {
            lines.push(`  - \`${f.original}\` → **${f.better}**（${f.reason}）`)
          }
        }
        lines.push('')
      }
    }
  })

  return lines.join('\n')
}
