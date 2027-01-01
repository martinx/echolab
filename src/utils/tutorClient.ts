import type {
  AppSettings,
  StudyNote,
  StudyNoteTag,
  TutorAnchorContext,
  TutorMessage,
  TutorMessageMetrics,
  TutorSourceKind,
  TutorThread,
} from '../types'
import { acquireInteractiveAiSlot } from './aiBundleClient'

export interface TutorQuickChip {
  label: string
  prompt: string
  tagHint?: StudyNoteTag
}

export interface TutorReplySegment {
  kind: 'text' | 'speakable'
  text: string
}

export const STUDY_NOTE_TAGS: StudyNoteTag[] = [
  '连读发音',
  '地道表达',
  '语法结构',
  '文化语境',
  '易混辨析',
  '通用笔记',
]

export function formatSlowRateLabel(rate?: number): string {
  const safe = Number.isFinite(Number(rate)) ? Math.max(0.5, Math.min(1.0, Number(rate))) : 0.75
  return `${Number(safe.toFixed(2))}x`
}

export function formatMessageTimestamp(ts: number, nowTs = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const d = new Date(ts)
  const now = new Date(nowTs)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return `${hh}:${mm}`
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  return `${mo}-${da} ${hh}:${mm}`
}

export function formatFullTimestamp(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const d = new Date(ts)
  const yyyy = d.getFullYear()
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${yyyy}-${mo}-${da} ${hh}:${mm}:${ss}`
}

export function formatDurationCompact(ms?: number): string {
  if (!Number.isFinite(ms) || ms === undefined || ms <= 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatTutorMetricsSummary(metrics?: TutorMessageMetrics): string {
  if (!metrics) return ''
  const parts: string[] = []
  if (typeof metrics.ttftMs === 'number' && metrics.ttftMs > 0) {
    parts.push(`首字 ${formatDurationCompact(metrics.ttftMs)}`)
  }
  if (typeof metrics.totalMs === 'number' && metrics.totalMs > 0) {
    parts.push(`总计 ${formatDurationCompact(metrics.totalMs)}`)
  }
  if (typeof metrics.evalTokens === 'number' && metrics.evalTokens > 0) {
    parts.push(`${metrics.evalTokens} tok`)
  }
  if (typeof metrics.tokensPerSec === 'number' && metrics.tokensPerSec > 0) {
    parts.push(`${metrics.tokensPerSec.toFixed(1)} tok/s`)
  }
  return parts.join(' · ')
}

export function getTutorSourceLabel(kind: TutorSourceKind): string {
  switch (kind) {
    case 'transcript':
      return '原文字幕'
    case 'translation':
      return '译文与语境'
    case 'ai_explanation':
      return 'AI 精讲'
    case 'pronunciation':
      return '听辨与连读'
    case 'dictionary':
      return '词典释义'
    case 'idiom':
      return '习语搭配'
    case 'retell':
      return '自由复述'
    default:
      return '当前学习区'
  }
}

export function buildTutorAnchorKey(anchor: TutorAnchorContext): string {
  if (anchor.segId) return `seg:${anchor.segId}`
  if (anchor.term) return `term:${anchor.term.trim().toLowerCase()}`
  return 'global'
}

export function buildTutorQuickChips(anchor: TutorAnchorContext): TutorQuickChip[] {
  const focus = anchor.quote?.trim() || anchor.term?.trim() || ''
  const shortFocus = focus.length > 28 ? `${focus.slice(0, 26)}…` : focus
  const targetLabel = shortFocus ? `「${shortFocus}」` : '这句话'

  switch (anchor.sourceKind) {
    case 'pronunciation':
    case 'transcript':
      return [
        {
          label: '🗣️ 拆解连读与弱读',
          prompt: `请详细拆解${targetLabel}里的连读、失去爆破、闪音(Flap-T)和弱读，用音节+重音标注出母语者真实的口语流，并标出最容易听糊的地方。`,
          tagHint: '连读发音',
        },
        {
          label: '🐢 标重音与节奏停顿',
          prompt: `请把${targetLabel}按意群切分，标出重读词（大写）和轻读弱化词，教我怎么跟读才像母语者。`,
          tagHint: '连读发音',
        },
        {
          label: '🎧 为啥容易听糊？',
          prompt: `母语者快速说${targetLabel}时，为什么中国学习者很容易听糊或听错？请拆出具体的音变规律并给 2 个同类短语练习。`,
          tagHint: '连读发音',
        },
        {
          label: '💬 给 2 个日常/会议例句',
          prompt: `围绕${targetLabel}的核心表达，给我 2 个真实工作/技术会议场景中的地道口语例句（附简短中文语境说明）。`,
          tagHint: '地道表达',
        },
      ]
    case 'ai_explanation':
    case 'translation':
      return [
        {
          label: '🧠 为什么这样翻译？',
          prompt: `请解释一下${targetLabel}背后的英文底层画面感，为什么不能直译、这样意译好在哪里？`,
          tagHint: '地道表达',
        },
        {
          label: '⚖️ 和近义表达区别',
          prompt: `请对比${targetLabel}和它最常见的 2 个近义表达在语气、正式程度和使用场景上的细微差别。`,
          tagHint: '易混辨析',
        },
        {
          label: '💬 换 3 个工作场景例句',
          prompt: `请用${targetLabel}造 3 个不同语境（日常聊天、技术评审、英文面试）的自然地道例句。`,
          tagHint: '地道表达',
        },
        {
          label: '🗣️ 这句怎么连读？',
          prompt: `如果我要把${targetLabel}自然地说出来，哪些地方需要连读、弱读或重音强调？`,
          tagHint: '连读发音',
        },
      ]
    case 'dictionary':
    case 'idiom':
      return [
        {
          label: '🎯 本句里具体怎么理解？',
          prompt: `结合当前原句，${targetLabel}在这里最准确的意思和语气是什么？`,
          tagHint: '地道表达',
        },
        {
          label: '💬 怎么用到口语中？',
          prompt: `我想在英文口语里主动用出${targetLabel}，给我 2–3 个高频固定搭配和拿来就能说的例句。`,
          tagHint: '地道表达',
        },
        {
          label: '⚖️ 常见误用与近义辨析',
          prompt: `使用${targetLabel}时有哪些常见中式误用？和相近表达有什么区别？`,
          tagHint: '易混辨析',
        },
        {
          label: '🗣️ 发音与连读要点',
          prompt: `${targetLabel}在快语速口语里怎么发音、重音在哪、和前后词怎么连读？`,
          tagHint: '连读发音',
        },
      ]
    case 'retell':
      return [
        {
          label: '✨ 改成更地道母语版',
          prompt: `基于${targetLabel}，请帮我改写成更简洁、自然的母语者口语表达，并说明改了哪几个关键点。`,
          tagHint: '地道表达',
        },
        {
          label: '🔧 逐处纠错与语法解释',
          prompt: `请指出${targetLabel}里不够地道或有语法瑕疵的地方，并解释原因。`,
          tagHint: '语法结构',
        },
        {
          label: '🗣️ 标出朗读重音和连读',
          prompt: `请把地道改写版标出重音和连读节奏，方便我直接跟着练口语。`,
          tagHint: '连读发音',
        },
      ]
    default:
      return [
        {
          label: '🗣️ 拆解本句连读发音',
          prompt: `请拆解当前原句里的连读、弱读、失去爆破和重音节奏。`,
          tagHint: '连读发音',
        },
        {
          label: '🎯 深度讲透核心表达',
          prompt: `请把当前句子里最值得积累的地道表达和底层逻辑讲透，并给 2 个实用例句。`,
          tagHint: '地道表达',
        },
        {
          label: '📐 拆解句子语法结构',
          prompt: `请把当前句子的主干和从句结构拆清楚，帮我瞬间听懂长难句。`,
          tagHint: '语法结构',
        },
      ]
  }
}

export function inferStudyNoteTag(
  question?: string,
  content?: string,
  sourceKind?: TutorSourceKind
): StudyNoteTag {
  const blob = `${question || ''} ${content || ''}`.toLowerCase()
  if (
    sourceKind === 'pronunciation' ||
    /连读|弱读|吞音|爆破|闪音|flap|linking|重音|音标|发音|音节|浊化|省音|pronunciation/.test(blob)
  ) {
    return '连读发音'
  }
  if (/区别|辨析|近义|反义|对比|difference|versus|\bvs\b|误用/.test(blob)) {
    return '易混辨析'
  }
  if (/语法|从句|时态|虚拟|倒装|结构|句型|grammar|tense|clause/.test(blob)) {
    return '语法结构'
  }
  if (/文化|背景|梗|典故|硅谷|历史|culture|context|background/.test(blob)) {
    return '文化语境'
  }
  if (
    sourceKind === 'idiom' ||
    sourceKind === 'ai_explanation' ||
    sourceKind === 'translation' ||
    /地道|习语|短语|翻译|例句|口语|表达|idiom|metaphor/.test(blob)
  ) {
    return '地道表达'
  }
  return '通用笔记'
}

/**
 * Parses an AI tutor reply so that `[[English phrase]]` and inline English code spans
 * (like `go hog wild` or `going to`) become clickable neural-TTS audio chips right inside the chat!
 */
export function parseTutorReplySegments(text: string): TutorReplySegment[] {
  if (!text) return []
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const rx = /\[\[([^\]\n]{2,140})\]\]|`([^`\n]{2,120})`/g
  const segments: TutorReplySegment[] = []
  let lastIndex = 0
  let m: RegExpExecArray | null

  const isSpeakableEnglish = (s: string): boolean => {
    const t = s.trim()
    if (t.length < 2) return false
    // Skip pure IPA phonetic blocks like /ˈɡʌn.ə/ or CLI commands/URLs
    if (/^\/.*\/$/.test(t) || /https?:\/\//i.test(t) || /[{};=<>]/.test(t)) return false
    const latinWords = t.match(/[A-Za-z][A-Za-z'-]*/g)
    if (!latinWords || latinWords.length === 0) return false
    // Avoid Chinese-heavy spans inside backticks
    const cjkCount = (t.match(/[\u4e00-\u9fff]/g) || []).length
    return cjkCount === 0
  }

  while ((m = rx.exec(cleaned)) !== null) {
    const rawPhrase = (m[1] ?? m[2] ?? '').trim()
    if (!isSpeakableEnglish(rawPhrase)) {
      continue
    }
    if (m.index > lastIndex) {
      segments.push({ kind: 'text', text: cleaned.slice(lastIndex, m.index) })
    }
    segments.push({ kind: 'speakable', text: rawPhrase })
    lastIndex = m.index + m[0].length
  }

  if (lastIndex < cleaned.length) {
    segments.push({ kind: 'text', text: cleaned.slice(lastIndex) })
  }
  return segments
}

export function buildTutorSystemPrompt(
  anchor: TutorAnchorContext,
  languageMode: 'bilingual' | 'english'
): string {
  const isEnglishOnly = languageMode === 'english'
  const lines: string[] = [
    isEnglishOnly
      ? 'You are EchoLab’s interactive English listening, pronunciation, and idiom coach. Answer in clear, idiomatic English only (no Chinese).'
      : '你是 EchoLab 的互动式英语精听、连读发音与地道表达私教（昵称「小回声」）。请用简洁、直击要害、通俗易懂的中文讲解，结合真实英文例句与语感画面。',
    '核心规则：',
    '1. 紧扣用户当前正在学习的视频上下文和引用的文字片段直接作答，不要寒暄废话。',
    '2. 当用户追问「连读 / 发音 / 听糊 / 弱读 / 节奏」时，请按要点拆出具体音变现象（辅元连读、失去爆破/吞音、闪音 Flap-T、功能词弱读、缩读），给出清晰 IPA 音标和直观重音切分（如 GO-hog-WILD）。',
    '3. 凡是值得用户点击试听跟读的英文短语或完整例句，请用双方括号包裹，例如 [[go hog wild]] 或 [[It is gonna take me two hours.]]（方括号内只放纯英文，不要放中文或音标），界面会自动把它渲染成可点读的语音练习按钮。',
    '4. 回复结构清晰（用短段落或数字要点），控制精炼实用（一般 150–380 字），方便用户一键收藏成学习笔记。',
    '',
    '【当前学习上下文】',
    `- 视频标题：${anchor.videoTitle || anchor.videoId}`,
  ]
  if (anchor.segTs || anchor.sentence) {
    lines.push(`- 当前原句 (${anchor.segTs || '当前句'})：${anchor.sentence || ''}`)
  }
  if (anchor.term) {
    lines.push(`- 当前聚焦词条：${anchor.term}`)
  }
  if (anchor.quote && anchor.quote.trim() && anchor.quote.trim() !== anchor.sentence?.trim()) {
    lines.push(`- 用户划选/引用的具体内容（来自${anchor.sourceLabel || getTutorSourceLabel(anchor.sourceKind)}）：${anchor.quote.trim()}`)
  }
  if (anchor.surroundingContext) {
    lines.push(`- 前后语境参考：${anchor.surroundingContext.slice(0, 320)}`)
  }
  return lines.join('\n')
}

export async function streamTutorReply(params: {
  settings: AppSettings
  anchor: TutorAnchorContext
  history: TutorMessage[]
  userQuestion: string
  think?: boolean
  signal?: AbortSignal
  onFirstToken?: (ttftMs: number) => void
  onAccumulated?: (fullText: string, model: string) => void
}): Promise<{ content: string; model: string; metrics: TutorMessageMetrics }> {
  const {
    settings,
    anchor,
    history,
    userQuestion,
    think = false,
    signal,
    onFirstToken,
    onAccumulated,
  } = params
  if (!settings.aiEnabled) {
    throw new Error('请先在「设置 → AI 助教」中启用本地或云端大模型。')
  }

  const releaseSlot = acquireInteractiveAiSlot()
  const systemPrompt = buildTutorSystemPrompt(anchor, settings.aiLanguageMode)
  // Keep sliding window of last 6 messages (3 recent turns) so local Ollama stays crisp and fast
  const recentHistory = history.slice(-6).map((m) => ({
    role: m.role,
    content: m.content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim(),
  }))
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: systemPrompt },
    ...recentHistory,
    { role: 'user', content: userQuestion.trim() },
  ]
  const clientStartedAt = Date.now()
  let clientFirstTokenMs: number | undefined
  let serverMetrics: Partial<TutorMessageMetrics> | null = null

  try {
    const res = await fetch('/api/ai/chat/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-EchoLab-Priority': 'interactive',
      },
      signal,
      body: JSON.stringify({
        provider: settings.aiProvider,
        baseUrl: settings.aiBaseUrl,
        apiKey: settings.aiApiKey,
        model: settings.aiModel,
        messages,
        temperature: 0.35,
        jsonMode: false,
        think,
        maxTokens: think ? 1400 : 900,
      }),
    })

    if (!res.ok || !res.body) {
      let errMsg = `AI 追问请求失败 (HTTP ${res.status})`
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
    signal?.addEventListener('abort', onAbortCancel, { once: true })
    const streamWatchdog = setTimeout(() => {
      void reader.cancel().catch(() => {})
    }, 110_000)

    const decoder = new TextDecoder()
    let buffer = ''
    let accumulated = ''
    let resolvedModel = settings.aiModel

    try {
      while (true) {
        if (signal?.aborted) {
          const abortErr = new Error('Aborted')
          abortErr.name = 'AbortError'
          throw abortErr
        }
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''

        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line.startsWith('data:')) continue
          const payloadStr = line.slice(5).trim()
          if (!payloadStr) continue
          let evt: {
            delta?: string
            done?: boolean
            model?: string
            error?: string
            metrics?: Partial<TutorMessageMetrics>
          }
          try {
            evt = JSON.parse(payloadStr)
          } catch {
            continue
          }
          if (evt.error) throw new Error(evt.error)
          if (evt.model) resolvedModel = evt.model
          if (evt.metrics && typeof evt.metrics === 'object') {
            serverMetrics = evt.metrics
          }
          if (evt.delta) {
            if (clientFirstTokenMs === undefined) {
              clientFirstTokenMs = Math.max(1, Date.now() - clientStartedAt)
              onFirstToken?.(clientFirstTokenMs)
            }
            accumulated += evt.delta
            const display = accumulated.replace(/<think>[\s\S]*?<\/think>/gi, '').trimStart()
            onAccumulated?.(display, resolvedModel)
          }
        }
      }
    } finally {
      clearTimeout(streamWatchdog)
      signal?.removeEventListener('abort', onAbortCancel)
      try {
        reader.releaseLock()
      } catch {
        // ignore
      }
    }

    const finalClean = accumulated.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
    if (!finalClean) {
      throw new Error('模型返回为空，请检查本机 Ollama 是否正常运行后重试。')
    }
    const clientTotalMs = Math.max(1, Date.now() - clientStartedAt)
    const mergedMetrics: TutorMessageMetrics = {
      totalMs:
        typeof serverMetrics?.totalMs === 'number' && serverMetrics.totalMs > 0
          ? serverMetrics.totalMs
          : clientTotalMs,
      ttftMs:
        typeof serverMetrics?.ttftMs === 'number' && serverMetrics.ttftMs > 0
          ? serverMetrics.ttftMs
          : clientFirstTokenMs,
      ...(typeof serverMetrics?.promptTokens === 'number'
        ? { promptTokens: serverMetrics.promptTokens }
        : {}),
      ...(typeof serverMetrics?.evalTokens === 'number'
        ? { evalTokens: serverMetrics.evalTokens }
        : {}),
      ...(typeof serverMetrics?.tokensPerSec === 'number'
        ? { tokensPerSec: serverMetrics.tokensPerSec }
        : {}),
      ...(think ? { think: true } : {}),
    }
    return { content: finalClean, model: resolvedModel, metrics: mergedMetrics }
  } finally {
    releaseSlot()
  }
}

export async function fetchTutorThreads(videoId: string): Promise<TutorThread[]> {
  try {
    const res = await fetch(`/api/tutor/threads?videoId=${encodeURIComponent(videoId)}`)
    if (!res.ok) return []
    const data = (await res.json()) as { ok?: boolean; threads?: TutorThread[] }
    return Array.isArray(data.threads) ? data.threads : []
  } catch {
    return []
  }
}

export async function saveTutorThread(payload: {
  id?: string
  videoId: string
  anchorKey: string
  segId?: string
  segTs?: string
  term?: string
  title: string
  messages: TutorMessage[]
}): Promise<TutorThread | null> {
  try {
    const res = await fetch('/api/tutor/threads', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; thread?: TutorThread }
    return data.thread ?? null
  } catch {
    return null
  }
}

export async function deleteTutorThread(threadId: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/tutor/threads/${encodeURIComponent(threadId)}`, {
      method: 'DELETE',
    })
    return res.ok
  } catch {
    return false
  }
}

export async function fetchStudyNotes(videoId?: string): Promise<StudyNote[]> {
  try {
    const qs = videoId ? `?videoId=${encodeURIComponent(videoId)}` : ''
    const res = await fetch(`/api/notes${qs}`)
    if (!res.ok) return []
    const data = (await res.json()) as { ok?: boolean; notes?: StudyNote[] }
    return Array.isArray(data.notes) ? data.notes : []
  } catch {
    return []
  }
}

export async function saveStudyNote(payload: {
  id?: string
  videoId: string
  videoTitle?: string
  segId?: string
  segTs?: string
  segStart?: number
  term?: string
  quote?: string
  question?: string
  content: string
  tag: StudyNoteTag
  sourceKind?: TutorSourceKind
  model?: string
}): Promise<StudyNote | null> {
  try {
    const res = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; note?: StudyNote }
    return data.note ?? null
  } catch {
    return null
  }
}

export async function deleteStudyNote(noteId: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/notes/${encodeURIComponent(noteId)}`, {
      method: 'DELETE',
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * Generates clean, Obsidian/Notion-ready Markdown from saved study notes.
 */
export function exportStudyNotesToMarkdown(notes: StudyNote[], scopeTitle?: string): string {
  const header = scopeTitle ? `# EchoLab 学习笔记 · ${scopeTitle}` : '# EchoLab 精听学习笔记'
  const lines: string[] = [
    header,
    '',
    `> 导出时间：${new Date().toISOString().slice(0, 16).replace('T', ' ')} · 共 ${notes.length} 条笔记`,
    '',
  ]

  notes.forEach((n, idx) => {
    const cleanContent = n.content.replace(/\[\[([^\]\n]+)\]\]/g, '**$1**')
    const metaParts: string[] = [`#${n.tag}`]
    if (n.videoTitle) metaParts.push(n.videoTitle)
    if (n.segTs) metaParts.push(`⏱ ${n.segTs}`)
    if (n.term) metaParts.push(`词条：\`${n.term}\``)
    if (n.model) metaParts.push(`模型：${n.model}`)

    lines.push(`## ${idx + 1}. ${n.question || n.term || n.quote?.slice(0, 40) || '精听笔记'}`)
    lines.push('')
    lines.push(`- **元信息**：${metaParts.join(' · ')}`)
    if (n.quote) {
      lines.push('')
      lines.push(`> ${n.quote.replace(/\n+/g, ' ')}`)
    }
    lines.push('')
    lines.push(cleanContent)
    lines.push('')
    lines.push('---')
    lines.push('')
  })

  return lines.join('\n')
}
