import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookmarkPlus,
  Brain,
  Check,
  Clock,
  Layers,
  Loader2,
  Maximize2,
  MessageCircle,
  Minimize2,
  PanelRight,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Volume2,
  X,
} from 'lucide-react'
import type {
  AppSettings,
  StudyNoteTag,
  TutorAnchorContext,
  TutorMessage,
  TutorThread,
} from '../types'
import { fetchAvailableAiModels } from '../utils/aiClient'
import { getAiAssistantLabel } from '../utils/storage'
import {
  buildTutorAnchorKey,
  buildTutorQuickChips,
  formatDurationCompact,
  formatFullTimestamp,
  formatMessageTimestamp,
  formatSlowRateLabel,
  formatTutorMetricsSummary,
  getTutorSourceLabel,
  inferStudyNoteTag,
  parseTutorReplySegments,
  streamTutorReply,
} from '../utils/tutorClient'
import { playNaturalSpeech } from '../utils/ttsPlayer'

export type TutorViewMode = 'inline' | 'drawer' | 'modal'

export interface PendingTutorRequest {
  id: number
  anchor: TutorAnchorContext
  prompt?: string
  autoSend?: boolean
}

interface Props {
  anchor: TutorAnchorContext
  settings: AppSettings
  threads: TutorThread[]
  pendingRequest: PendingTutorRequest | null
  viewMode: TutorViewMode
  onChangeViewMode: (mode: TutorViewMode) => void
  onConsumePendingRequest: (id: number) => void
  onUpsertThread: (thread: TutorThread) => void
  onDeleteThread: (threadId: string) => void
  onSaveNote: (params: {
    anchor: TutorAnchorContext
    question?: string
    content: string
    tag: StudyNoteTag
    model?: string
  }) => Promise<boolean>
  onAppendToWordbook: (params: {
    term: string
    content: string
    anchor: TutorAnchorContext
  }) => void
  onCreateFlashcard: (params: {
    term: string
    question?: string
    content: string
    anchor: TutorAnchorContext
  }) => void
  onJumpToSegment: (segId: string) => void
  onClearQuote: () => void
  onOpenSettings: () => void
}

function renderInteractiveReply(
  text: string,
  slowRate: number,
  slowLabel: string,
  playingPhrase: string | null,
  onPlayPhrase: (phrase: string, rate: number) => void
) {
  const paragraphs = text.split(/\n{2,}/)
  return paragraphs.map((para, pIdx) => {
    const lines = para.split('\n')
    return (
      <div key={pIdx} className="tutor-para">
        {lines.map((line, lIdx) => {
          const segs = parseTutorReplySegments(line)
          return (
            <div key={lIdx} className="tutor-line">
              {segs.map((seg, sIdx) => {
                if (seg.kind === 'speakable') {
                  const isPlayingFast = playingPhrase === `${seg.text}@1`
                  const isPlayingSlow = playingPhrase === `${seg.text}@${slowRate}`
                  return (
                    <span key={sIdx} className="tutor-speak-chip">
                      <button
                        type="button"
                        className={`tutor-speak-main ${isPlayingFast ? 'playing' : ''}`}
                        title="点击 1x 原速朗读这个英文短语"
                        onClick={() => onPlayPhrase(seg.text, 1)}
                      >
                        <Volume2 size={11} />
                        <span>{seg.text}</span>
                      </button>
                      <button
                        type="button"
                        className={`tutor-speak-slow ${isPlayingSlow ? 'playing' : ''}`}
                        title={`${slowLabel} 慢速细听连读与重音（可在「设置 → 播放与发音」自定义慢读倍速）`}
                        onClick={() => onPlayPhrase(seg.text, slowRate)}
                      >
                        {slowLabel}
                      </button>
                    </span>
                  )
                }
                const parts = seg.text.split(/(\*\*[^*]+\*\*)/g)
                return (
                  <span key={sIdx}>
                    {parts.map((part, bIdx) =>
                      part.startsWith('**') && part.endsWith('**') ? (
                        <strong key={bIdx}>{part.slice(2, -2)}</strong>
                      ) : (
                        <span key={bIdx}>{part}</span>
                      )
                    )}
                  </span>
                )
              })}
            </div>
          )
        })}
      </div>
    )
  })
}

export function TutorPanel({
  anchor,
  settings,
  threads,
  pendingRequest,
  viewMode,
  onChangeViewMode,
  onConsumePendingRequest,
  onUpsertThread,
  onDeleteThread,
  onSaveNote,
  onAppendToWordbook,
  onCreateFlashcard,
  onJumpToSegment,
  onClearQuote,
  onOpenSettings,
}: Props) {
  const aiLabel = getAiAssistantLabel(settings)
  const slowRate = settings.slowSpeechRate ?? 0.75
  const slowLabel = formatSlowRateLabel(slowRate)
  const anchorKey = useMemo(() => buildTutorAnchorKey(anchor), [anchor])
  const currentThread = useMemo(
    () => threads.find((t) => t.anchorKey === anchorKey) ?? null,
    [threads, anchorKey]
  )

  const [input, setInput] = useState('')
  const [deepThink, setDeepThink] = useState(false)
  const [selectedModel, setSelectedModel] = useState<string>(settings.aiModel)
  const [availableModels, setAvailableModels] = useState<string[]>([])
  const [streaming, setStreaming] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const [streamingModel, setStreamingModel] = useState('')
  const [streamStartedAt, setStreamStartedAt] = useState<number | null>(null)
  const [streamElapsedMs, setStreamElapsedMs] = useState(0)
  const [streamTtftMs, setStreamTtftMs] = useState<number | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [savedMsgIds, setSavedMsgIds] = useState<Record<string, boolean>>({})
  const [wordbookMsgIds, setWordbookMsgIds] = useState<Record<string, boolean>>({})
  const [cardMsgIds, setCardMsgIds] = useState<Record<string, boolean>>({})
  const [playingPhrase, setPlayingPhrase] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const lastConsumedReqRef = useRef<number>(0)

  const messages = currentThread?.messages ?? []
  const quickChips = useMemo(() => buildTutorQuickChips(anchor), [anchor])

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [messages.length, streamingText])

  // Live elapsed timer during streaming so user always sees exact response time
  useEffect(() => {
    if (!streaming || !streamStartedAt) return
    const id = window.setInterval(() => {
      setStreamElapsedMs(Date.now() - streamStartedAt)
    }, 200)
    return () => window.clearInterval(id)
  }, [streaming, streamStartedAt])

  // Sync default selected model whenever global default changes (keeps 9b default; 4b only on demand)
  useEffect(() => {
    setSelectedModel(settings.aiModel)
  }, [settings.aiModel])

  // Auto-populate installed non-embedding models for 1-click on-demand switching in Tutor header
  useEffect(() => {
    if (!settings.aiEnabled) return
    if (settings.aiProvider === 'openai-compat' && !settings.aiApiKey.trim()) return
    let cancelled = false
    fetchAvailableAiModels({ baseUrl: settings.aiBaseUrl, apiKey: settings.aiApiKey })
      .then((res) => {
        if (cancelled || !res.ok || !res.models) return
        const chatIds = res.models.filter((m) => !m.isEmbedding).map((m) => m.id)
        setAvailableModels(chatIds)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [settings.aiEnabled, settings.aiProvider, settings.aiBaseUrl, settings.aiApiKey])

  const effectiveModel = selectedModel || settings.aiModel
  const modelOptions = useMemo(() => {
    const list: string[] = []
    const add = (m?: string) => {
      const clean = String(m || '').trim()
      if (clean && !list.includes(clean)) list.push(clean)
    }
    add(settings.aiModel)
    for (const id of availableModels) add(id)
    add(selectedModel)
    return list
  }, [settings.aiModel, availableModels, selectedModel])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [])

  async function handlePlayPhrase(phrase: string, rate: number) {
    const key = `${phrase}@${rate}`
    setPlayingPhrase(key)
    try {
      await playNaturalSpeech({ text: phrase, settings, playbackRate: rate })
    } finally {
      setPlayingPhrase((cur) => (cur === key ? null : cur))
    }
  }

  async function sendPrompt(questionText: string, overrideAnchor?: TutorAnchorContext) {
    const cleanQ = questionText.trim()
    if (!cleanQ) return
    const targetAnchor = overrideAnchor ?? anchor
    const targetAnchorKey = buildTutorAnchorKey(targetAnchor)
    const existing = threads.find((t) => t.anchorKey === targetAnchorKey) ?? null

    if (!settings.aiEnabled) {
      setErrorMsg('尚未启用 AI 助教，请先在设置中开启本机 Ollama 或云端模型。')
      return
    }

    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl

    const userMsg: TutorMessage = {
      id: `m_${Date.now()}_u`,
      role: 'user',
      content: cleanQ,
      createdAt: Date.now(),
      quote: targetAnchor.quote,
      sourceKind: targetAnchor.sourceKind,
    }
    const baseHistory = existing?.messages ?? []
    const nextWithUser = [...baseHistory, userMsg]
    const threadTitle =
      existing?.title ||
      (targetAnchor.segTs
        ? `${targetAnchor.segTs} · ${(targetAnchor.term || targetAnchor.quote || targetAnchor.sentence || '精听追问').slice(0, 36)}`
        : (targetAnchor.term || targetAnchor.quote || '自由追问').slice(0, 42))

    const optimisticThread: TutorThread = {
      id: existing?.id || `thr_${Date.now()}`,
      videoId: targetAnchor.videoId,
      anchorKey: targetAnchorKey,
      segId: targetAnchor.segId,
      segTs: targetAnchor.segTs,
      term: targetAnchor.term,
      title: threadTitle,
      messages: nextWithUser,
      updatedAt: Date.now(),
    }
    onUpsertThread(optimisticThread)
    setInput('')
    setErrorMsg(null)
    setStreaming(true)
    setStreamingText('')
    setStreamingModel(effectiveModel)
    setStreamStartedAt(Date.now())
    setStreamElapsedMs(0)
    setStreamTtftMs(null)

    try {
      const effectiveSettings: AppSettings =
        effectiveModel && effectiveModel !== settings.aiModel
          ? { ...settings, aiModel: effectiveModel }
          : settings
      const res = await streamTutorReply({
        settings: effectiveSettings,
        anchor: targetAnchor,
        history: baseHistory,
        userQuestion: cleanQ,
        think: deepThink,
        signal: ctrl.signal,
        onFirstToken: (ttft) => setStreamTtftMs(ttft),
        onAccumulated: (fullText, model) => {
          setStreamingText(fullText)
          setStreamingModel(model)
        },
      })
      if (ctrl.signal.aborted) return

      const aiMsg: TutorMessage = {
        id: `m_${Date.now()}_a`,
        role: 'assistant',
        content: res.content,
        model: res.model,
        createdAt: Date.now(),
        quote: targetAnchor.quote,
        sourceKind: targetAnchor.sourceKind,
        metrics: res.metrics,
      }
      onUpsertThread({
        ...optimisticThread,
        messages: [...nextWithUser, aiMsg],
        updatedAt: Date.now(),
      })
      setStreamingText('')
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setErrorMsg(err instanceof Error ? err.message : '追问失败，请检查本机 Ollama 服务。')
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null
        setStreaming(false)
        setStreamStartedAt(null)
      }
    }
  }

  useEffect(() => {
    if (!pendingRequest || pendingRequest.id === lastConsumedReqRef.current) return
    lastConsumedReqRef.current = pendingRequest.id
    onConsumePendingRequest(pendingRequest.id)
    if (pendingRequest.autoSend && pendingRequest.prompt) {
      void sendPrompt(pendingRequest.prompt, pendingRequest.anchor)
    } else {
      if (pendingRequest.prompt) {
        setInput(pendingRequest.prompt)
      }
      setTimeout(() => inputRef.current?.focus(), 60)
    }
  }, [pendingRequest])

  function findPrecedingUserQuestion(idx: number): string | undefined {
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'user') return messages[i].content
    }
    return undefined
  }

  function resolveSaveTerm(msg: TutorMessage, question?: string): string {
    if (anchor.term?.trim()) return anchor.term.trim()
    if (msg.quote && msg.quote.trim().length <= 48) return msg.quote.trim()
    if (anchor.quote && anchor.quote.trim().length <= 48) return anchor.quote.trim()
    const match = msg.content.match(/\[\[([^\]\n]{2,48})\]\]/)
    if (match?.[1]) return match[1].trim()
    return (question || '精听连读要点').slice(0, 36)
  }

  return (
    <div className={`tutor-panel mode-${viewMode}`}>
      {/* Header bar with 3-mode window switcher (inline / drawer / spacious modal) */}
      <div className="tutor-top-bar">
        <div
          className="tutor-top-title"
          title={`默认引擎：${settings.aiModel || '未配置'}；可按需在此临时切换其他已装模型（如高速轻量模型），不影响全局默认设置`}
        >
          <Sparkles size={13} className="accent-icon" />
          <span>向 {aiLabel} 随时追问</span>
          {modelOptions.length > 1 ? (
            <select
              className="tutor-model-select"
              value={effectiveModel}
              disabled={streaming}
              title="按需临时切换本轮追问模型（默认保持全局主力模型，不影响后台备课）"
              onChange={(e) => setSelectedModel(e.target.value)}
            >
              {modelOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                  {m === settings.aiModel ? ' (默认)' : ''}
                </option>
              ))}
            </select>
          ) : (
            <span className="tutor-model-badge">{effectiveModel || 'AI'}</span>
          )}
        </div>
        <div className="tutor-top-actions">
          {currentThread && messages.length > 0 && (
            <button
              type="button"
              className="icon-btn"
              title="清空当前锚点的对话历史"
              onClick={() => onDeleteThread(currentThread.id)}
            >
              <Trash2 size={13} />
            </button>
          )}
          {viewMode === 'inline' && (
            <>
              <button
                type="button"
                className="icon-btn"
                title="展开为可拖拽宽度的侧滑抽屉 (⌘J)"
                onClick={() => onChangeViewMode('drawer')}
              >
                <PanelRight size={13} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="展开为居中沉浸大窗口"
                onClick={() => onChangeViewMode('modal')}
              >
                <Maximize2 size={13} />
              </button>
            </>
          )}
          {viewMode === 'drawer' && (
            <>
              <button
                type="button"
                className="tiny-action-btn"
                title="切换为居中沉浸大窗口"
                onClick={() => onChangeViewMode('modal')}
              >
                <Maximize2 size={11} /> 大窗口
              </button>
              <button
                type="button"
                className="tiny-action-btn"
                title="收回到右侧栏 (Esc)"
                onClick={() => onChangeViewMode('inline')}
              >
                <Minimize2 size={11} /> 收回
              </button>
            </>
          )}
          {viewMode === 'modal' && (
            <>
              <button
                type="button"
                className="tiny-action-btn"
                title="切换为侧边可调宽抽屉"
                onClick={() => onChangeViewMode('drawer')}
              >
                <PanelRight size={11} /> 侧边抽屉
              </button>
              <button
                type="button"
                className="tiny-action-btn"
                title="收回到右侧栏 (Esc)"
                onClick={() => onChangeViewMode('inline')}
              >
                <Minimize2 size={11} /> 收回
              </button>
            </>
          )}
        </div>
      </div>

      {/* Auto-attached Anchor Context Card */}
      <div className="tutor-anchor-card">
        <div className="tutor-anchor-head">
          <span className="tutor-anchor-meta">
            📎 {anchor.segTs ? `#${anchor.segTs}` : '当前聚焦'} ·{' '}
            {anchor.sourceLabel || getTutorSourceLabel(anchor.sourceKind)}
            {anchor.term ? ` · 「${anchor.term}」` : ''}
          </span>
          <div className="tutor-anchor-btns">
            {anchor.segId && (
              <button
                type="button"
                className="tutor-mini-link"
                title="回放这一句原视频"
                onClick={() => onJumpToSegment(anchor.segId!)}
              >
                <Play size={10} /> 回放原句
              </button>
            )}
            {anchor.quote && (
              <button
                type="button"
                className="tutor-mini-link"
                title="清除划选引用，改为针对整句追问"
                onClick={onClearQuote}
              >
                <X size={10} /> 清除引用
              </button>
            )}
          </div>
        </div>
        <div className="tutor-anchor-quote">
          {anchor.quote?.trim() || anchor.sentence?.trim() || '选中任意字幕、翻译或解释即可自动带入追问上下文'}
        </div>
      </div>

      {/* Multi-turn Messages Stream */}
      <div ref={scrollRef} className="tutor-messages">
        {messages.length === 0 && !streaming && (
          <div className="tutor-empty">
            <MessageCircle size={18} className="muted-icon" />
            <div>
              <strong>页面上任何看不懂的地方，划词或点下方快捷芯片就能问</strong>
              <div className="muted-sm">
                回复里的英文短语默认点词 1x 原速、点右侧 {slowLabel} 慢速听辨（倍速可在设置里调整）；干货一键存笔记、追加词本或转成复习闪卡。
              </div>
            </div>
          </div>
        )}

        {messages.map((msg, idx) => {
          const prevQuestion = msg.role === 'assistant' ? findPrecedingUserQuestion(idx) : undefined
          const noteTag = inferStudyNoteTag(prevQuestion, msg.content, msg.sourceKind || anchor.sourceKind)
          const metricsSummary = msg.role === 'assistant' ? formatTutorMetricsSummary(msg.metrics) : ''
          const timeLabel = formatMessageTimestamp(msg.createdAt)
          const fullTime = formatFullTimestamp(msg.createdAt)

          return (
            <div key={msg.id} className={`tutor-msg ${msg.role}`}>
              <div className="tutor-msg-head">
                <div className="tutor-msg-head-left">
                  <span className="tutor-msg-role">
                    {msg.role === 'user' ? '你' : `✨ ${aiLabel}`}
                  </span>
                  {msg.model && <span className="tutor-msg-model">{msg.model}</span>}
                  {msg.metrics?.think && (
                    <span className="tutor-think-pill" title="本轮开启了深度思考模式">
                      <Brain size={10} /> 深度
                    </span>
                  )}
                </div>
                {timeLabel && (
                  <span className="tutor-msg-time" title={fullTime}>
                    <Clock size={10} /> {timeLabel}
                  </span>
                )}
              </div>

              {msg.role === 'user' && msg.quote && (
                <div className="tutor-msg-quote">“{msg.quote}”</div>
              )}

              <div className="tutor-msg-body" data-tutor-source="ai_explanation">
                {msg.role === 'assistant'
                  ? renderInteractiveReply(msg.content, slowRate, slowLabel, playingPhrase, handlePlayPhrase)
                  : msg.content}
              </div>

              {msg.role === 'assistant' && metricsSummary && (
                <div
                  className="tutor-metrics-bar"
                  title={
                    msg.metrics?.promptTokens
                      ? `输入 ${msg.metrics.promptTokens} tok · ${metricsSummary}`
                      : metricsSummary
                  }
                >
                  {metricsSummary}
                </div>
              )}

              {msg.role === 'assistant' && (
                <div className="tutor-msg-actions">
                  <button
                    type="button"
                    className={`tutor-act-btn ${savedMsgIds[msg.id] ? 'done' : ''}`}
                    title={`保存为「#${noteTag}」学习笔记（永久存本机 SQLite，支持 Markdown 导出）`}
                    onClick={async () => {
                      const ok = await onSaveNote({
                        anchor: {
                          ...anchor,
                          quote: msg.quote || anchor.quote,
                          sourceKind: msg.sourceKind || anchor.sourceKind,
                        },
                        question: prevQuestion,
                        content: msg.content,
                        tag: noteTag,
                        model: msg.model || settings.aiModel,
                      })
                      if (ok) {
                        setSavedMsgIds((prev) => ({ ...prev, [msg.id]: true }))
                      }
                    }}
                  >
                    {savedMsgIds[msg.id] ? <Check size={11} /> : <StickyNote size={11} />}
                    {savedMsgIds[msg.id] ? '已存笔记' : `存笔记 #${noteTag}`}
                  </button>

                  <button
                    type="button"
                    className={`tutor-act-btn ${wordbookMsgIds[msg.id] ? 'done' : ''}`}
                    title="把这条追问要点追加到词本备注"
                    onClick={() => {
                      onAppendToWordbook({
                        term: resolveSaveTerm(msg, prevQuestion),
                        content: msg.content,
                        anchor,
                      })
                      setWordbookMsgIds((prev) => ({ ...prev, [msg.id]: true }))
                    }}
                  >
                    {wordbookMsgIds[msg.id] ? <Check size={11} /> : <BookmarkPlus size={11} />}
                    {wordbookMsgIds[msg.id] ? '已同步词本' : '追加词本'}
                  </button>

                  <button
                    type="button"
                    className={`tutor-act-btn ${cardMsgIds[msg.id] ? 'done' : ''}`}
                    title="把这次追问的连读/表达要点直接生成一张 SRS 间隔复习闪卡"
                    onClick={() => {
                      onCreateFlashcard({
                        term: resolveSaveTerm(msg, prevQuestion),
                        question: prevQuestion,
                        content: msg.content,
                        anchor,
                      })
                      setCardMsgIds((prev) => ({ ...prev, [msg.id]: true }))
                    }}
                  >
                    {cardMsgIds[msg.id] ? <Check size={11} /> : <Layers size={11} />}
                    {cardMsgIds[msg.id] ? '已进闪卡' : '转闪卡'}
                  </button>

                  {prevQuestion && !streaming && (
                    <button
                      type="button"
                      className="tutor-act-btn"
                      title={`用当前选中的模型 (${effectiveModel}) 重新回答这一题，方便对比效果`}
                      onClick={() => void sendPrompt(prevQuestion)}
                    >
                      <RefreshCw size={11} />
                      {msg.model && msg.model !== effectiveModel
                        ? `用 ${effectiveModel} 重答`
                        : '重答'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}

        {streaming && (
          <div className="tutor-msg assistant streaming">
            <div className="tutor-msg-head">
              <div className="tutor-msg-head-left">
                <span className="tutor-msg-role">
                  <Loader2 size={11} className="spin" /> {aiLabel} 正在解答…
                </span>
                {streamingModel && <span className="tutor-msg-model">{streamingModel}</span>}
              </div>
              <span className="tutor-msg-time">
                <Clock size={10} /> 已耗时 {formatDurationCompact(streamElapsedMs || 100)}
                {streamTtftMs ? ` · 首字 ${formatDurationCompact(streamTtftMs)}` : ''}
              </span>
            </div>
            <div className="tutor-msg-body">
              {streamingText
                ? renderInteractiveReply(streamingText, slowRate, slowLabel, playingPhrase, handlePlayPhrase)
                : deepThink
                  ? '深度思考中，首次推理可能需要 10–20 秒…'
                  : '正在结合原句与语音规律组织解答…'}
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="tutor-error-box">
            <span>{errorMsg}</span>
            {!settings.aiEnabled && (
              <button type="button" className="tiny-action-btn" onClick={onOpenSettings}>
                去设置开启
              </button>
            )}
          </div>
        )}
      </div>

      {/* 1-Click Contextual Follow-Up Chips */}
      <div className="tutor-quick-chips">
        {quickChips.map((chip) => (
          <button
            key={chip.label}
            type="button"
            className="tutor-chip-btn"
            disabled={streaming}
            onClick={() => void sendPrompt(chip.prompt)}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {/* Composer */}
      <div className="tutor-composer">
        <textarea
          ref={inputRef}
          rows={viewMode === 'modal' ? 3 : 2}
          className="tutor-textarea"
          placeholder={`向 ${aiLabel} 追问连读、翻译、语境或例句… (Enter 发送，Shift+Enter 换行)`}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (!streaming && input.trim()) {
                void sendPrompt(input)
              }
            }
          }}
        />
        <div className="tutor-composer-bar">
          <label
            className="tutor-think-toggle"
            title="默认关闭思考过程，1–2秒秒回；遇到复杂语法/文化辨析时可勾选深度思考"
          >
            <input
              type="checkbox"
              checked={deepThink}
              onChange={(e) => setDeepThink(e.target.checked)}
            />
            <Brain size={11} />
            <span>深度思考</span>
          </label>
          <div className="tutor-composer-right">
            {streaming ? (
              <button
                type="button"
                className="btn btn-stop tutor-send-btn"
                onClick={() => {
                  abortRef.current?.abort()
                  setStreaming(false)
                  setStreamStartedAt(null)
                }}
              >
                <Square size={11} /> 停止
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary tutor-send-btn"
                disabled={!input.trim()}
                onClick={() => void sendPrompt(input)}
              >
                <Send size={11} /> 发送
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
