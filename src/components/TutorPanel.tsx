import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookmarkPlus,
  Brain,
  Check,
  Layers,
  Loader2,
  Maximize2,
  MessageCircle,
  Minimize2,
  Play,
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
import { getAiAssistantLabel } from '../utils/storage'
import {
  buildTutorAnchorKey,
  buildTutorQuickChips,
  getTutorSourceLabel,
  inferStudyNoteTag,
  parseTutorReplySegments,
  streamTutorReply,
} from '../utils/tutorClient'
import { playNaturalSpeech } from '../utils/ttsPlayer'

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
  expanded: boolean
  onToggleExpand: () => void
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
                  const isPlayingSlow = playingPhrase === `${seg.text}@0.72`
                  return (
                    <span key={sIdx} className="tutor-speak-chip">
                      <button
                        type="button"
                        className={`tutor-speak-main ${isPlayingFast ? 'playing' : ''}`}
                        title="点击原速朗读这个英文短语"
                        onClick={() => onPlayPhrase(seg.text, 1)}
                      >
                        <Volume2 size={11} />
                        <span>{seg.text}</span>
                      </button>
                      <button
                        type="button"
                        className={`tutor-speak-slow ${isPlayingSlow ? 'playing' : ''}`}
                        title="0.72x 慢速细听连读与重音"
                        onClick={() => onPlayPhrase(seg.text, 0.72)}
                      >
                        0.7x
                      </button>
                    </span>
                  )
                }
                // Render simple **bold** inside plain text cleanly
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
  expanded,
  onToggleExpand,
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
  const anchorKey = useMemo(() => buildTutorAnchorKey(anchor), [anchor])
  const currentThread = useMemo(
    () => threads.find((t) => t.anchorKey === anchorKey) ?? null,
    [threads, anchorKey]
  )

  const [input, setInput] = useState('')
  const [deepThink, setDeepThink] = useState(false)
  const [streaming, setStreaming] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const [streamingModel, setStreamingModel] = useState('')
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

    // Optimistically save user turn so UI updates immediately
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
    setStreamingModel(settings.aiModel)

    try {
      const res = await streamTutorReply({
        settings,
        anchor: targetAnchor,
        history: baseHistory,
        userQuestion: cleanQ,
        think: deepThink,
        signal: ctrl.signal,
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
      }
    }
  }

  // Handle external trigger (e.g. Global Selection Popover / Inspector bottom input / Cmd+J)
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
    <div className={`tutor-panel ${expanded ? 'expanded' : ''}`}>
      {/* Header bar with expand/collapse drawer & saved threads count */}
      <div className="tutor-top-bar">
        <div
          className="tutor-top-title"
          title={`底层引擎：${settings.aiModel || '未配置'} · 上下文自动挂载，所有追问自动存入本机 SQLite`}
        >
          <Sparkles size={13} className="accent-icon" />
          <span>向 {aiLabel} 随时追问</span>
          <span className="tutor-model-badge">{settings.aiModel || 'AI'}</span>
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
          <button
            type="button"
            className="tiny-action-btn"
            title={expanded ? '收回到右侧栏 (Esc)' : '展开为宽屏毛玻璃学习抽屉 (⌘J)'}
            onClick={onToggleExpand}
          >
            {expanded ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
            {expanded ? '收回' : '宽抽屉'}
          </button>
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
                例如追问连读/吞音、译文语感、近义表达辨析或要更多例句；回复里的英文短语可直接点 0.7x 慢读，干货一键存笔记或变闪卡。
              </div>
            </div>
          </div>
        )}

        {messages.map((msg, idx) => {
          const prevQuestion = msg.role === 'assistant' ? findPrecedingUserQuestion(idx) : undefined
          const noteTag = inferStudyNoteTag(prevQuestion, msg.content, msg.sourceKind || anchor.sourceKind)
          return (
            <div key={msg.id} className={`tutor-msg ${msg.role}`}>
              <div className="tutor-msg-head">
                <span className="tutor-msg-role">
                  {msg.role === 'user' ? '你' : `✨ ${aiLabel}`}
                </span>
                {msg.model && <span className="tutor-msg-model">{msg.model}</span>}
              </div>

              {msg.role === 'user' && msg.quote && (
                <div className="tutor-msg-quote">“{msg.quote}”</div>
              )}

              <div className="tutor-msg-body" data-tutor-source="ai_explanation">
                {msg.role === 'assistant'
                  ? renderInteractiveReply(msg.content, playingPhrase, handlePlayPhrase)
                  : msg.content}
              </div>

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
                </div>
              )}
            </div>
          )
        })}

        {streaming && (
          <div className="tutor-msg assistant streaming">
            <div className="tutor-msg-head">
              <span className="tutor-msg-role">
                <Loader2 size={11} className="spin" /> {aiLabel} 正在解答…
              </span>
              {streamingModel && <span className="tutor-msg-model">{streamingModel}</span>}
            </div>
            <div className="tutor-msg-body">
              {streamingText
                ? renderInteractiveReply(streamingText, playingPhrase, handlePlayPhrase)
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
          rows={2}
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
