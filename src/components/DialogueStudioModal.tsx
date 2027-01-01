import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Award,
  Check,
  ChevronDown,
  Clock,
  Cpu,
  Download,
  Eye,
  EyeOff,
  History,
  Layers,
  Lightbulb,
  Loader2,
  MessageSquare,
  Mic,
  Play,
  Plus,
  Send,
  Sparkles,
  Square,
  StickyNote,
  Target,
  Trash2,
  TrendingUp,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import type {
  AppSettings,
  DialogueFixItem,
  DialogueMode,
  DialogueScope,
  DialogueSession,
  DialogueTurn,
  Slice,
  StudyNoteTag,
  TutorAnchorContext,
  VideoDataset,
  WordbookEntry,
} from '../types'
import { fetchAvailableAiModels } from '../utils/aiClient'
import {
  DIALOGUE_DIM_META,
  aggregateSessionProgress,
  buildVideoBriefingContext,
  computeSpeechFluencyStats,
  deleteDialogueSession,
  detectUsedTargetTerms,
  exportDialogueToMarkdown,
  fetchDialogueSessions,
  generateDialogueSessionReport,
  getDialogueModeMeta,
  saveDialogueSession,
  startNativeDialogueOpening,
  submitDialogueTurn,
} from '../utils/dialogueClient'
import { getAiAssistantLabel } from '../utils/storage'
import {
  formatDurationCompact,
  formatMessageTimestamp,
  formatSlowRateLabel,
  parseTutorReplySegments,
} from '../utils/tutorClient'
import { playNaturalSpeech, stopCurrentSpeechPlayback } from '../utils/ttsPlayer'

interface SpeechRecognitionAlternativeLike {
  transcript: string
  confidence: number
}
interface SpeechRecognitionResultLike {
  isFinal: boolean
  length: number
  [index: number]: SpeechRecognitionAlternativeLike
}
interface SpeechRecognitionEventLike {
  results: { length: number; [index: number]: SpeechRecognitionResultLike }
}
interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null
  onerror: ((ev: { error?: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as Record<string, unknown>
  return (w.SpeechRecognition || w.webkitSpeechRecognition || null) as
    | (new () => SpeechRecognitionLike)
    | null
}

interface Props {
  open: boolean
  dataset: VideoDataset
  activeSlice: Slice | null
  wordbook: WordbookEntry[]
  settings: AppSettings
  onClose: () => void
  onSaveNote: (params: {
    anchor: TutorAnchorContext
    question?: string
    content: string
    tag: StudyNoteTag
    model?: string
  }) => Promise<boolean>
  onCreateFlashcard: (params: {
    term: string
    question?: string
    content: string
    anchor: TutorAnchorContext
  }) => void
  onOpenSettings: () => void
}

const FIX_CAT_LABELS: Record<DialogueFixItem['category'], string> = {
  pronunciation: '发音连读',
  spoken: '口语地道',
  grammar: '语法',
  semantics: '语义',
  logic: '逻辑',
  accuracy: '事实准确',
}

function scoreColorClass(score: number): string {
  if (score >= 85) return 'good'
  if (score >= 70) return 'mid'
  return 'low'
}

export function DialogueStudioModal({
  open,
  dataset,
  activeSlice,
  wordbook,
  settings,
  onClose,
  onSaveNote,
  onCreateFlashcard,
  onOpenSettings,
}: Props) {
  const aiLabel = getAiAssistantLabel(settings)
  const slowRate = settings.slowSpeechRate ?? 0.75
  const slowLabel = formatSlowRateLabel(slowRate)

  const [mode, setMode] = useState<DialogueMode>('qa')
  const [scope, setScope] = useState<DialogueScope>('video')
  const [selectedModel, setSelectedModel] = useState<string>(settings.aiModel)
  const [availableModels, setAvailableModels] = useState<string[]>([])
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const modelMenuRef = useRef<HTMLDivElement | null>(null)
  const [autoSpeak, setAutoSpeak] = useState(true)
  const [blindText, setBlindText] = useState(false)
  const [revealedTurnIds, setRevealedTurnIds] = useState<Record<string, boolean>>({})
  const [showZhTurnIds, setShowZhTurnIds] = useState<Record<string, boolean>>({})

  const [savedSessions, setSavedSessions] = useState<DialogueSession[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [activeSession, setActiveSession] = useState<DialogueSession>(() => ({
    id: `dlg_${Date.now()}`,
    videoId: dataset.id,
    videoTitle: dataset.title,
    mode: 'qa',
    scope: 'video',
    sliceId: activeSlice?.id,
    model: settings.aiModel,
    turns: [],
    summary: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }))

  const [selectedCoachTurnId, setSelectedCoachTurnId] = useState<string | null>(null)

  useEffect(() => {
    if (!modelMenuOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelMenuOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [modelMenuOpen])
  const [rightTab, setRightTab] = useState<'turn' | 'progress'>('turn')

  // Voice + Text input state
  const [inputText, setInputText] = useState('')
  const [recording, setRecording] = useState(false)
  const [recordElapsedSec, setRecordElapsedSec] = useState(0)
  const [turnAudioUrls, setTurnAudioUrls] = useState<Record<string, string>>({})
  const [playingAudioUrl, setPlayingAudioUrl] = useState<string | null>(null)
  const [speakingText, setSpeakingText] = useState<string | null>(null)

  // Async AI request states
  const [busy, setBusy] = useState(false)
  const [busyStartedAt, setBusyStartedAt] = useState<number | null>(null)
  const [busyElapsedMs, setBusyElapsedMs] = useState(0)
  const [reportBusy, setReportBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [savedUpgradeTurnIds, setSavedUpgradeTurnIds] = useState<Record<string, boolean>>({})
  const [cardUpgradeTurnIds, setCardUpgradeTurnIds] = useState<Record<string, boolean>>({})

  // Refs for voice capture & cleanup
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const pendingAudioBlobUrlRef = useRef<string | null>(null)
  const recordStartMsRef = useRef<number>(0)
  const recordDurationMsRef = useRef<number>(0)
  const lastInputWasVoiceRef = useRef<boolean>(false)
  const confidenceSamplesRef = useRef<Array<{ text: string; confidence: number }>>([])
  const recordTimerRef = useRef<number | null>(null)
  const audioElRef = useRef<HTMLAudioElement | null>(null)
  const aiAbortRef = useRef<AbortController | null>(null)
  const chatScrollRef = useRef<HTMLDivElement | null>(null)

  const briefing = useMemo(
    () => buildVideoBriefingContext(dataset, activeSlice, scope, wordbook),
    [dataset, activeSlice, scope, wordbook]
  )

  const progress = useMemo(
    () => aggregateSessionProgress(activeSession.turns),
    [activeSession.turns]
  )

  const effectiveModel = selectedModel || settings.aiModel
  const effectiveSettings = useMemo<AppSettings>(
    () => (effectiveModel !== settings.aiModel ? { ...settings, aiModel: effectiveModel } : settings),
    [settings, effectiveModel]
  )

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

  // Keep selectedModel synced when global default changes
  useEffect(() => {
    setSelectedModel(settings.aiModel)
  }, [settings.aiModel])

  // Load saved sessions & discover installed models when modal opens
  useEffect(() => {
    if (!open) return
    let cancelled = false
    void fetchDialogueSessions(dataset.id).then((list) => {
      if (!cancelled) setSavedSessions(list)
    })
    if (settings.aiEnabled && (settings.aiProvider === 'ollama' || settings.aiApiKey.trim())) {
      void fetchAvailableAiModels({ baseUrl: settings.aiBaseUrl, apiKey: settings.aiApiKey })
        .then((res) => {
          if (cancelled || !res.ok || !res.models) return
          setAvailableModels(res.models.filter((m) => !m.isEmbedding).map((m) => m.id))
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [open, dataset.id, settings.aiEnabled, settings.aiProvider, settings.aiBaseUrl, settings.aiApiKey])

  // Reset session shell if user switched videos while modal was closed
  useEffect(() => {
    if (activeSession.videoId !== dataset.id) {
      setActiveSession({
        id: `dlg_${Date.now()}`,
        videoId: dataset.id,
        videoTitle: dataset.title,
        mode,
        scope,
        sliceId: activeSlice?.id,
        model: effectiveModel,
        turns: [],
        summary: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      setSelectedCoachTurnId(null)
    }
  }, [dataset.id, dataset.title, activeSession.videoId, activeSlice?.id, mode, scope, effectiveModel])

  // Auto-scroll chat feed
  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight
    }
  }, [activeSession.turns.length, busy])

  // Busy live elapsed timer
  useEffect(() => {
    if (!busy || !busyStartedAt) return
    const id = window.setInterval(() => setBusyElapsedMs(Date.now() - busyStartedAt), 200)
    return () => window.clearInterval(id)
  }, [busy, busyStartedAt])

  // Escape key closes modal cleanly
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        handleClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Cleanup voice/audio on unmount or close
  function cleanupVoiceCapture() {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current)
      recordTimerRef.current = null
    }
    try {
      recognitionRef.current?.stop()
    } catch {
      // ignore
    }
    recognitionRef.current = null
    try {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop()
      }
    } catch {
      // ignore
    }
    mediaRecorderRef.current = null
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop())
    mediaStreamRef.current = null
    setRecording(false)
  }

  function handleClose() {
    cleanupVoiceCapture()
    aiAbortRef.current?.abort()
    stopCurrentSpeechPlayback()
    audioElRef.current?.pause()
    onClose()
  }

  useEffect(() => {
    return () => {
      cleanupVoiceCapture()
      aiAbortRef.current?.abort()
      Object.values(turnAudioUrls).forEach((u) => {
        try {
          URL.revokeObjectURL(u)
        } catch {
          // ignore
        }
      })
    }
  }, [])

  function persistSession(next: DialogueSession) {
    setActiveSession(next)
    setSavedSessions((prev) => [next, ...prev.filter((s) => s.id !== next.id)])
    void saveDialogueSession(next)
  }

  function startFreshSession(nextMode = mode, nextScope = scope) {
    cleanupVoiceCapture()
    aiAbortRef.current?.abort()
    stopCurrentSpeechPlayback()
    setBusy(false)
    setErrorMsg(null)
    setInputText('')
    setSelectedCoachTurnId(null)
    setRightTab('turn')
    setActiveSession({
      id: `dlg_${Date.now()}`,
      videoId: dataset.id,
      videoTitle: dataset.title,
      mode: nextMode,
      scope: nextScope,
      sliceId: activeSlice?.id,
      model: effectiveModel,
      turns: [],
      summary: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  }

  async function speakText(text: string, rate = 1) {
    const key = `${text}@${rate}`
    setSpeakingText(key)
    try {
      await playNaturalSpeech({ text, settings, playbackRate: rate })
    } finally {
      setSpeakingText((cur) => (cur === key ? null : cur))
    }
  }

  function playUserRecording(url: string) {
    if (audioElRef.current) {
      audioElRef.current.pause()
    }
    const audio = new Audio(url)
    audioElRef.current = audio
    setPlayingAudioUrl(url)
    audio.onended = () => setPlayingAudioUrl(null)
    audio.onerror = () => setPlayingAudioUrl(null)
    void audio.play().catch(() => setPlayingAudioUrl(null))
  }

  async function handleStartOpening() {
    if (busy) return
    aiAbortRef.current?.abort()
    const ctrl = new AbortController()
    aiAbortRef.current = ctrl
    setErrorMsg(null)
    setBusy(true)
    setBusyStartedAt(Date.now())
    setBusyElapsedMs(0)
    try {
      const res = await startNativeDialogueOpening({
        settings: effectiveSettings,
        briefing,
        mode,
        signal: ctrl.signal,
      })
      if (ctrl.signal.aborted) return
      const openingTurn: DialogueTurn = {
        id: `dt_${Date.now()}_a`,
        role: 'assistant',
        contentEn: res.replyEn,
        contentZh: res.replyZh,
        nextTurnHints: res.nextTurnHints,
        model: res.model,
        durationMs: res.durationMs,
        createdAt: Date.now(),
      }
      const nextSession: DialogueSession = {
        ...activeSession,
        mode,
        scope,
        sliceId: activeSlice?.id,
        model: res.model,
        turns: [...activeSession.turns, openingTurn],
        updatedAt: Date.now(),
      }
      persistSession(nextSession)
      if (autoSpeak) {
        void speakText(res.replyEn, 1)
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setErrorMsg(err instanceof Error ? err.message : '无法发起开场对话，请检查本地 Ollama 服务。')
    } finally {
      if (aiAbortRef.current === ctrl) {
        aiAbortRef.current = null
        setBusy(false)
        setBusyStartedAt(null)
      }
    }
  }

  async function startVoiceCapture() {
    if (recording) return
    stopCurrentSpeechPlayback()
    setErrorMsg(null)
    confidenceSamplesRef.current = []
    audioChunksRef.current = []
    pendingAudioBlobUrlRef.current = null
    recordStartMsRef.current = Date.now()
    recordDurationMsRef.current = 0
    lastInputWasVoiceRef.current = true
    setRecordElapsedSec(0)

    const SRCtor = getSpeechRecognitionCtor()
    if (!SRCtor) {
      setErrorMsg('当前浏览器不支持 Web Speech API 语音识别（推荐 Chrome / Edge），可直接打字交流。')
      return
    }

    // Best-effort mic audio recording so user can replay their own pronunciation
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        mediaStreamRef.current = stream
        const mr = new MediaRecorder(stream)
        mr.ondataavailable = (ev) => {
          if (ev.data.size > 0) audioChunksRef.current.push(ev.data)
        }
        mr.onstop = () => {
          if (audioChunksRef.current.length > 0) {
            const blob = new Blob(audioChunksRef.current, { type: mr.mimeType || 'audio/webm' })
            pendingAudioBlobUrlRef.current = URL.createObjectURL(blob)
          }
          stream.getTracks().forEach((t) => t.stop())
        }
        mediaRecorderRef.current = mr
        mr.start()
      }
    } catch {
      // SpeechRecognition can still run even if MediaRecorder isn't available
    }

    try {
      const rec = new SRCtor()
      rec.lang = settings.speechLang || 'en-US'
      rec.continuous = true
      rec.interimResults = true
      const prefix = inputText.trim() ? `${inputText.trim()} ` : ''
      rec.onresult = (ev) => {
        let full = ''
        const samples: Array<{ text: string; confidence: number }> = []
        for (let i = 0; i < ev.results.length; i += 1) {
          const item = ev.results[i]
          const alt = item[0]
          if (alt?.transcript) {
            full += `${alt.transcript} `
            if (item.isFinal && typeof alt.confidence === 'number') {
              samples.push({ text: alt.transcript, confidence: alt.confidence })
            }
          }
        }
        confidenceSamplesRef.current = samples
        setInputText((prefix + full).replace(/\s+/g, ' ').trimStart())
      }
      rec.onerror = (ev) => {
        if (ev.error && ev.error !== 'no-speech' && ev.error !== 'aborted') {
          setErrorMsg(`语音识别提示：${ev.error}（可继续手动编辑文本后发送）`)
        }
      }
      rec.onend = () => {
        recordDurationMsRef.current = Math.max(500, Date.now() - recordStartMsRef.current)
        if (recordTimerRef.current) {
          window.clearInterval(recordTimerRef.current)
          recordTimerRef.current = null
        }
        try {
          if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            mediaRecorderRef.current.stop()
          }
        } catch {
          // ignore
        }
        setRecording(false)
      }
      recognitionRef.current = rec
      rec.start()
      setRecording(true)
      recordTimerRef.current = window.setInterval(() => {
        setRecordElapsedSec(Math.floor((Date.now() - recordStartMsRef.current) / 1000))
      }, 250)
    } catch (err) {
      cleanupVoiceCapture()
      setErrorMsg(`无法启动麦克风语音识别：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  function stopVoiceCapture() {
    recordDurationMsRef.current = Math.max(500, Date.now() - recordStartMsRef.current)
    cleanupVoiceCapture()
  }

  async function handleSendUserTurn() {
    const cleanText = inputText.trim()
    if (!cleanText || busy) return
    if (recording) stopVoiceCapture()

    aiAbortRef.current?.abort()
    const ctrl = new AbortController()
    aiAbortRef.current = ctrl

    const inputMethod = lastInputWasVoiceRef.current ? 'voice' : 'text'
    const speechStats = computeSpeechFluencyStats({
      transcript: cleanText,
      inputMethod,
      durationMs: inputMethod === 'voice' ? recordDurationMsRef.current : undefined,
      confidenceSamples: inputMethod === 'voice' ? confidenceSamplesRef.current : undefined,
    })
    const usedTargetTerms = detectUsedTargetTerms(cleanText, briefing.targetTerms)
    const userTurnId = `dt_${Date.now()}_u`

    // Attach recorded voice audio blob to this turn for instant self-playback
    if (pendingAudioBlobUrlRef.current) {
      const audioUrl = pendingAudioBlobUrlRef.current
      pendingAudioBlobUrlRef.current = null
      setTurnAudioUrls((prev) => ({ ...prev, [userTurnId]: audioUrl }))
    }

    const pendingUserTurn: DialogueTurn = {
      id: userTurnId,
      role: 'user',
      contentEn: cleanText,
      usedTargetTerms,
      speechStats,
      createdAt: Date.now(),
    }

    const prevTurns = activeSession.turns
    const optimisticSession: DialogueSession = {
      ...activeSession,
      mode,
      scope,
      turns: [...prevTurns, pendingUserTurn],
      updatedAt: Date.now(),
    }
    setActiveSession(optimisticSession)
    setInputText('')
    lastInputWasVoiceRef.current = false
    confidenceSamplesRef.current = []
    setErrorMsg(null)
    setBusy(true)
    setBusyStartedAt(Date.now())
    setBusyElapsedMs(0)

    try {
      const res = await submitDialogueTurn({
        settings: effectiveSettings,
        briefing,
        mode,
        history: prevTurns,
        userText: cleanText,
        speechStats,
        priorProgress: progress,
        signal: ctrl.signal,
      })
      if (ctrl.signal.aborted) return

      const evaluatedUserTurn: DialogueTurn = {
        ...pendingUserTurn,
        coaching: res.coaching,
      }
      const aiReplyTurn: DialogueTurn = {
        id: `dt_${Date.now()}_a`,
        role: 'assistant',
        contentEn: res.replyEn,
        contentZh: res.replyZh,
        nextTurnHints: res.nextTurnHints,
        model: res.model,
        durationMs: res.durationMs,
        createdAt: Date.now(),
      }
      const nextSession: DialogueSession = {
        ...optimisticSession,
        model: res.model,
        turns: [...prevTurns, evaluatedUserTurn, aiReplyTurn],
        updatedAt: Date.now(),
      }
      persistSession(nextSession)
      setSelectedCoachTurnId(evaluatedUserTurn.id)
      setRightTab('turn')
      if (autoSpeak) {
        void speakText(res.replyEn, 1)
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setErrorMsg(err instanceof Error ? err.message : '分析回复失败，请检查本地模型服务。')
    } finally {
      if (aiAbortRef.current === ctrl) {
        aiAbortRef.current = null
        setBusy(false)
        setBusyStartedAt(null)
      }
    }
  }

  async function handleGenerateSessionReport() {
    if (reportBusy || progress.evaluatedTurns === 0) return
    setReportBusy(true)
    setErrorMsg(null)
    try {
      const summary = await generateDialogueSessionReport({
        settings: effectiveSettings,
        session: activeSession,
        progress,
      })
      persistSession({ ...activeSession, summary, updatedAt: Date.now() })
      setRightTab('progress')
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成总复盘报告失败。')
    } finally {
      setReportBusy(false)
    }
  }

  function handleExportMarkdown() {
    const md = exportDialogueToMarkdown(activeSession)
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `echolab-dialogue-${dataset.id}-${new Date().toISOString().slice(0, 10)}.md`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  if (!open) return null

  const evaluatedUserTurns = activeSession.turns.filter((t) => t.role === 'user' && t.coaching)
  const focusedTurn =
    (selectedCoachTurnId
      ? evaluatedUserTurns.find((t) => t.id === selectedCoachTurnId)
      : null) ?? evaluatedUserTurns[evaluatedUserTurns.length - 1] ?? null
  const focusedCoaching = focusedTurn?.coaching ?? null
  const lastAssistantTurn = [...activeSession.turns].reverse().find((t) => t.role === 'assistant') ?? null
  const modeMeta = getDialogueModeMeta(mode)

  return (
    <div className="dlg-backdrop" onClick={handleClose}>
      <div className="dlg-shell" onClick={(e) => e.stopPropagation()}>
        {/* Top Studio Bar */}
        <header className="dlg-header">
          <div className="dlg-header-left">
            <span className="dlg-brand-dot" />
            <strong>Native 自由对谈室</strong>
            <span className="dlg-video-chip" title={dataset.title}>
              {dataset.title}
            </span>
          </div>

          <div className="dlg-header-controls">
            {/* 3 Modes */}
            <div className="dlg-seg-switch" role="tablist" aria-label="对谈模式">
              {(['qa', 'free', 'debate'] as DialogueMode[]).map((m) => {
                const info = getDialogueModeMeta(m)
                return (
                  <button
                    key={m}
                    type="button"
                    className={mode === m ? 'dlg-seg-btn active' : 'dlg-seg-btn'}
                    title={info.desc}
                    onClick={() => {
                      setMode(m)
                      if (activeSession.turns.length === 0) {
                        setActiveSession((s) => ({ ...s, mode: m }))
                      }
                    }}
                  >
                    {info.label}
                  </button>
                )
              })}
            </div>

            {/* Scope */}
            <div className="dlg-seg-switch" aria-label="讨论范围">
              <button
                type="button"
                className={scope === 'video' ? 'dlg-seg-btn active' : 'dlg-seg-btn'}
                title="围绕整期视频的核心论点与章节自由探讨"
                onClick={() => setScope('video')}
              >
                整片
              </button>
              <button
                type="button"
                className={scope === 'slice' ? 'dlg-seg-btn active' : 'dlg-seg-btn'}
                disabled={!activeSlice}
                title={activeSlice ? `聚焦当前切片：${activeSlice.chapter}` : '当前无激活切片'}
                onClick={() => setScope('slice')}
              >
                当前切片
              </button>
            </div>

            <span className="dlg-toolbar-sep" aria-hidden="true" />

            {/* On-demand Model selector (custom dark frosted menu matching toolbar style) */}
            <div ref={modelMenuRef} className="dlg-model-dropdown">
              <button
                type="button"
                className={`dlg-ctrl-btn dlg-model-trigger ${modelMenuOpen ? 'active' : ''}`}
                disabled={busy}
                aria-haspopup="listbox"
                aria-expanded={modelMenuOpen}
                title="按需切换本场对谈模型（默认跟随全局主力模型）"
                onClick={() => setModelMenuOpen((v) => !v)}
              >
                <Cpu size={13} />
                <span className="dlg-model-label">
                  {effectiveModel}
                  {effectiveModel === settings.aiModel ? ' (默认)' : ''}
                </span>
                <ChevronDown
                  size={13}
                  className={`dlg-model-chevron ${modelMenuOpen ? 'open' : ''}`}
                />
              </button>
              {modelMenuOpen && (
                <div className="dlg-model-menu" role="listbox" aria-label="选择对谈模型">
                  {modelOptions.map((m) => {
                    const isSelected = m === effectiveModel
                    const isDefault = m === settings.aiModel
                    return (
                      <button
                        key={m}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`dlg-model-item ${isSelected ? 'selected' : ''}`}
                        onClick={() => {
                          setSelectedModel(m)
                          setModelMenuOpen(false)
                        }}
                      >
                        <span className="dlg-model-item-check">
                          {isSelected ? <Check size={13} /> : null}
                        </span>
                        <span className="dlg-model-item-name">{m}</span>
                        {isDefault && <span className="dlg-model-default-tag">默认</span>}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              className={`dlg-ctrl-btn icon-only ${autoSpeak ? 'active' : ''}`}
              title={autoSpeak ? '自动朗读 Native 回复：已开启（点击关闭）' : '自动朗读：已关闭（点击开启）'}
              onClick={() => setAutoSpeak((v) => !v)}
            >
              {autoSpeak ? <Volume2 size={14} /> : <VolumeX size={14} />}
            </button>

            <button
              type="button"
              className={`dlg-ctrl-btn icon-only ${blindText ? 'active' : ''}`}
              title={blindText ? '盲听模式已开启（隐藏 Native 英文文字，点击单条偷看）' : '开启盲听模式（练纯听觉对话）'}
              onClick={() => setBlindText((v) => !v)}
            >
              {blindText ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>

            <span className="dlg-toolbar-sep" aria-hidden="true" />

            <button
              type="button"
              className={`dlg-ctrl-btn ${historyOpen ? 'active' : ''}`}
              title="查看或恢复历史对谈记录"
              onClick={() => setHistoryOpen((v) => !v)}
            >
              <History size={13} />
              <span>历史 ({savedSessions.length})</span>
            </button>

            <button
              type="button"
              className="dlg-ctrl-btn"
              title="开启一场全新的对谈"
              onClick={() => startFreshSession(mode, scope)}
            >
              <Plus size={13} />
              <span>新对谈</span>
            </button>

            <button
              type="button"
              className="dlg-ctrl-btn icon-only close-btn"
              onClick={handleClose}
              title="关闭 (Esc)"
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* Optional History Session Strip */}
        {historyOpen && (
          <div className="dlg-history-strip">
            {savedSessions.length === 0 ? (
              <span className="muted-sm">本视频暂无历史对谈记录。</span>
            ) : (
              savedSessions.slice(0, 8).map((s) => (
                <div
                  key={s.id}
                  className={`dlg-history-pill ${s.id === activeSession.id ? 'active' : ''}`}
                >
                  <button
                    type="button"
                    className="dlg-history-load"
                    onClick={() => {
                      setActiveSession(s)
                      setMode(s.mode)
                      setScope(s.scope)
                      const lastU = [...s.turns].reverse().find((t) => t.role === 'user' && t.coaching)
                      setSelectedCoachTurnId(lastU?.id ?? null)
                      setHistoryOpen(false)
                    }}
                  >
                    <span>{getDialogueModeMeta(s.mode).label}</span>
                    <span>· {s.turns.filter((t) => t.role === 'user').length} 轮</span>
                    <span>· {formatMessageTimestamp(s.updatedAt)}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="删除该场记录"
                    onClick={() => {
                      setSavedSessions((prev) => prev.filter((x) => x.id !== s.id))
                      void deleteDialogueSession(s.id)
                      if (s.id === activeSession.id) startFreshSession()
                    }}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {/* Main 2-Column Body */}
        <div className="dlg-body">
          {/* LEFT: Live Native Dialogue Stage */}
          <section className="dlg-left-stage">
            <div ref={chatScrollRef} className="dlg-chat-feed">
              {activeSession.turns.length === 0 ? (
                <div className="dlg-welcome-card">
                  <div className="dlg-welcome-badge">
                    <Sparkles size={13} /> {modeMeta.label} · {modeMeta.badge}
                  </div>
                  <h3>学完本片，像和 Native 朋友一样直接开聊</h3>
                  <p className="muted-sm">{modeMeta.desc}</p>
                  <p className="muted-sm">
                    每一轮你的回答，<strong>{aiLabel}</strong> 都会同步给出 <strong>Native 真人感回应</strong> +{' '}
                    <strong>6 维实时分析（发音连读 / 口语地道 / 语法 / 语义 / 逻辑合理性 / 内容正确性）</strong>，并跨轮自主发现你的重复薄弱点。
                  </p>

                  {briefing.targetTerms.length > 0 && (
                    <div className="dlg-target-preview">
                      <span className="muted-sm">🎯 本场试着用出这些本片高频表达（用出来会自动点亮）：</span>
                      <div className="dlg-chip-row">
                        {briefing.targetTerms.slice(0, 8).map((t) => (
                          <span key={t} className="dlg-target-chip">
                            {t}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="dlg-welcome-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || !settings.aiEnabled}
                      onClick={() => void handleStartOpening()}
                    >
                      {busy ? <Loader2 size={14} className="spin" /> : <MessageSquare size={14} />}
                      {busy
                        ? `${aiLabel} 正在构思开场问题 (${formatDurationCompact(busyElapsedMs || 100)})…`
                        : `让 Native 发起「${modeMeta.label}」开场`}
                    </button>
                    {!settings.aiEnabled && (
                      <button type="button" className="btn btn-ghost" onClick={onOpenSettings}>
                        先去开启 AI 模型
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                activeSession.turns.map((turn) => {
                  const isUser = turn.role === 'user'
                  const isBlurred = !isUser && blindText && !revealedTurnIds[turn.id]
                  const userAudio = turnAudioUrls[turn.id]
                  const isSelectedForCoach = isUser && focusedTurn?.id === turn.id

                  return (
                    <div
                      key={turn.id}
                      className={`dlg-turn ${isUser ? 'user' : 'assistant'} ${
                        isSelectedForCoach ? 'coach-selected' : ''
                      }`}
                    >
                      <div className="dlg-turn-head">
                        <span className="dlg-turn-who">
                          {isUser ? '🗣️ 我' : `🎧 Native Partner (${aiLabel})`}
                        </span>
                        <div className="dlg-turn-meta">
                          {turn.model && <span className="tutor-msg-model">{turn.model}</span>}
                          {turn.durationMs && (
                            <span className="tutor-msg-time">{formatDurationCompact(turn.durationMs)}</span>
                          )}
                          <span className="tutor-msg-time">
                            <Clock size={10} /> {formatMessageTimestamp(turn.createdAt)}
                          </span>
                        </div>
                      </div>

                      <div
                        className={`dlg-turn-text ${isBlurred ? 'blurred' : ''}`}
                        onClick={() => {
                          if (isBlurred) {
                            setRevealedTurnIds((prev) => ({ ...prev, [turn.id]: true }))
                          }
                        }}
                        title={isBlurred ? '点击查看原文' : undefined}
                      >
                        {turn.contentEn}
                      </div>

                      {!isUser && showZhTurnIds[turn.id] && turn.contentZh && (
                        <div className="dlg-turn-zh">{turn.contentZh}</div>
                      )}

                      <div className="dlg-turn-footer">
                        {!isUser ? (
                          <>
                            <button
                              type="button"
                              className={`tutor-act-btn ${speakingText === `${turn.contentEn}@1` ? 'done' : ''}`}
                              onClick={() => void speakText(turn.contentEn, 1)}
                            >
                              <Volume2 size={11} /> 原速
                            </button>
                            <button
                              type="button"
                              className={`tutor-act-btn ${
                                speakingText === `${turn.contentEn}@${slowRate}` ? 'done' : ''
                              }`}
                              onClick={() => void speakText(turn.contentEn, slowRate)}
                            >
                              <Volume2 size={11} /> {slowLabel}
                            </button>
                            {turn.contentZh && (
                              <button
                                type="button"
                                className="tutor-act-btn"
                                onClick={() =>
                                  setShowZhTurnIds((prev) => ({ ...prev, [turn.id]: !prev[turn.id] }))
                                }
                              >
                                {showZhTurnIds[turn.id] ? '隐藏译文' : '看中文对照'}
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            {userAudio && (
                              <button
                                type="button"
                                className={`tutor-act-btn ${playingAudioUrl === userAudio ? 'done' : ''}`}
                                onClick={() => playUserRecording(userAudio)}
                              >
                                <Play size={11} /> 回听我说的
                              </button>
                            )}
                            {turn.speechStats?.wpm && (
                              <span className="dlg-stat-chip">
                                🎙️ {turn.speechStats.wpm} WPM
                                {turn.speechStats.avgConfidence
                                  ? ` · 清晰度 ${Math.round(turn.speechStats.avgConfidence * 100)}%`
                                  : ''}
                              </span>
                            )}
                            {turn.usedTargetTerms && turn.usedTargetTerms.length > 0 && (
                              <span className="dlg-hit-chip">
                                ✓ 活用表达：{turn.usedTargetTerms.join(', ')}
                              </span>
                            )}
                            {turn.coaching && (
                              <button
                                type="button"
                                className={`dlg-score-pill ${scoreColorClass(turn.coaching.scores.overall)}`}
                                onClick={() => {
                                  setSelectedCoachTurnId(turn.id)
                                  setRightTab('turn')
                                }}
                              >
                                综合 {turn.coaching.scores.overall} 分 · 查看 6 维精析 →
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )
                })
              )}

              {busy && activeSession.turns.length > 0 && (
                <div className="dlg-busy-banner">
                  <Loader2 size={14} className="spin" />
                  <span>
                    {aiLabel} 正在结合视频上下文分析你的发音、口语、语法、语义、逻辑与正确性，并组织下一轮回复…（已耗时{' '}
                    {formatDurationCompact(busyElapsedMs || 100)}）
                  </span>
                </div>
              )}

              {errorMsg && (
                <div className="error-banner" style={{ marginTop: 4 }}>
                  <AlertCircle size={13} className="inline-icon" /> {errorMsg}
                </div>
              )}
            </div>

            {/* Next-Turn Starter Hints */}
            {lastAssistantTurn?.nextTurnHints && lastAssistantTurn.nextTurnHints.length > 0 && !busy && (
              <div className="dlg-hints-bar">
                <span className="dlg-hints-label">
                  <Lightbulb size={12} /> 思路/开头提示：
                </span>
                {lastAssistantTurn.nextTurnHints.map((h, i) => (
                  <button
                    key={i}
                    type="button"
                    className="tutor-chip-btn"
                    title="点此填入输入框，或直接照着开口说"
                    onClick={() => setInputText((prev) => (prev ? `${prev} ${h}` : `${h} `))}
                  >
                    {h}
                  </button>
                ))}
              </div>
            )}

            {/* Voice + Text Composer Dock */}
            <div className="dlg-composer">
              <div className="dlg-composer-row">
                <button
                  type="button"
                  className={`btn dlg-mic-btn ${recording ? 'btn-danger' : 'btn-ghost'}`}
                  disabled={busy}
                  title={recording ? '点击结束说话，可检查文字后发送' : '点击开口说英文（自动转文字并记录语速/清晰度用于发音分析）'}
                  onClick={() => (recording ? stopVoiceCapture() : void startVoiceCapture())}
                >
                  {recording ? <Square size={14} /> : <Mic size={14} />}
                  {recording ? `说话中 ${recordElapsedSec}s · 停止` : '开口说英文'}
                </button>

                <textarea
                  rows={2}
                  className="dlg-textarea"
                  placeholder={
                    recording
                      ? '正在实时识别你的英文口语，说完点「停止」或直接按 Enter 发送…'
                      : '用英文自由回答、反驳或向 Native 提问（可先点左侧「开口说」或直接打字，Enter 发送）'
                  }
                  value={inputText}
                  onChange={(e) => {
                    setInputText(e.target.value)
                    if (!recording && !e.target.value.trim()) {
                      lastInputWasVoiceRef.current = false
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void handleSendUserTurn()
                    }
                  }}
                />

                <button
                  type="button"
                  className="btn btn-primary dlg-send-btn"
                  disabled={busy || !inputText.trim()}
                  onClick={() => void handleSendUserTurn()}
                >
                  <Send size={14} /> 发送
                </button>
              </div>
            </div>
          </section>

          {/* RIGHT: Live 6-Dimension Coach & Autonomous Progress Tracker */}
          <aside className="dlg-right-coach">
            <div className="dlg-coach-tabs">
              <button
                type="button"
                className={rightTab === 'turn' ? 'dlg-ctab active' : 'dlg-ctab'}
                onClick={() => setRightTab('turn')}
              >
                <Target size={13} /> 本轮 6 维精析
              </button>
              <button
                type="button"
                className={rightTab === 'progress' ? 'dlg-ctab active' : 'dlg-ctab'}
                onClick={() => setRightTab('progress')}
              >
                <TrendingUp size={13} /> 持续诊断与复盘 ({progress.evaluatedTurns})
              </button>
            </div>

            {rightTab === 'turn' ? (
              <div className="dlg-coach-scroll">
                {!focusedCoaching || !focusedTurn ? (
                  <div className="dlg-coach-empty">
                    <Sparkles size={22} className="accent-icon" />
                    <strong>你的 6 维实时口语与逻辑私教已就位</strong>
                    <p className="muted-sm">
                      在左侧开口或打字发出你的第一轮回答后，这里会立刻呈现：
                    </p>
                    <ul className="dlg-empty-list">
                      <li>发音与连读（结合语速 WPM、清晰度与音变规律）</li>
                      <li>口语地道度 + 一键可跟读的 Native Upgrade 升级句</li>
                      <li>语法精准纠偏（原话 → 地道改写 + 原因）</li>
                      <li>语义清晰度、逻辑合理性与视频事实正确性核对</li>
                    </ul>
                  </div>
                ) : (
                  <>
                    {/* 6-Dimension Score Grid */}
                    <div className="dlg-score-card">
                      <div className="dlg-score-head">
                        <div>
                          <div className="dlg-score-label">本轮综合表现</div>
                          <div className="muted-sm">
                            基于你的原话实时评估 · 点击左侧任意历史回答可切换回看
                          </div>
                        </div>
                        <div className={`dlg-big-score ${scoreColorClass(focusedCoaching.scores.overall)}`}>
                          {focusedCoaching.scores.overall}
                        </div>
                      </div>

                      <div className="dlg-dim-bars">
                        {DIALOGUE_DIM_META.map((dim) => {
                          const val = focusedCoaching.scores[dim.key]
                          return (
                            <div key={dim.key} className="dlg-dim-row">
                              <span className="dlg-dim-name">{dim.label}</span>
                              <div className="dlg-dim-track">
                                <div
                                  className="dlg-dim-fill"
                                  style={{ width: `${val}%`, background: dim.color }}
                                />
                              </div>
                              <span className="dlg-dim-val">{val}</span>
                            </div>
                          )
                        })}
                      </div>
                    </div>

                    {/* Top Priority Actionable Advice */}
                    <div className="dlg-advice-card">
                      <div className="dlg-card-kicker">🎯 下一轮最优先改进这 1 件事</div>
                      <div className="dlg-advice-text">{focusedCoaching.topAdvice}</div>
                      {focusedCoaching.recurringIssueDetected && (
                        <div className="dlg-recurring-alert">
                          ⚠️ 自主发现跨轮习惯：{focusedCoaching.recurringIssueDetected}
                        </div>
                      )}
                    </div>

                    {/* Native Upgrade with Play, Save Note & Create Flashcard */}
                    {focusedCoaching.nativeUpgrade && (
                      <div className="dlg-upgrade-card">
                        <div className="dlg-card-kicker">✨ Native 地道升级版（建议跟读 2 遍）</div>
                        <div className="dlg-upgrade-en">{focusedCoaching.nativeUpgrade}</div>
                        <div className="dlg-upgrade-actions">
                          <button
                            type="button"
                            className="tutor-act-btn"
                            onClick={() => void speakText(focusedCoaching.nativeUpgrade, 1)}
                          >
                            <Volume2 size={11} /> 原速
                          </button>
                          <button
                            type="button"
                            className="tutor-act-btn"
                            onClick={() => void speakText(focusedCoaching.nativeUpgrade, slowRate)}
                          >
                            <Volume2 size={11} /> {slowLabel}
                          </button>
                          <button
                            type="button"
                            className={`tutor-act-btn ${savedUpgradeTurnIds[focusedTurn.id] ? 'done' : ''}`}
                            onClick={async () => {
                              const ok = await onSaveNote({
                                anchor: {
                                  videoId: dataset.id,
                                  videoTitle: dataset.title,
                                  quote: focusedTurn.contentEn,
                                  sourceKind: 'retell',
                                  sourceLabel: 'Native 自由对谈',
                                },
                                question: '自由对谈 Native 地道升级与 6 维纠偏',
                                content: [
                                  `我的原话：${focusedTurn.contentEn}`,
                                  `Native 升级版：[[${focusedCoaching.nativeUpgrade}]]`,
                                  focusedCoaching.pronunciationNotes
                                    ? `发音连读：${focusedCoaching.pronunciationNotes}`
                                    : '',
                                  `核心建议：${focusedCoaching.topAdvice}`,
                                ]
                                  .filter(Boolean)
                                  .join('\n'),
                                tag: '地道表达',
                                model: activeSession.model || effectiveModel,
                              })
                              if (ok) {
                                setSavedUpgradeTurnIds((prev) => ({ ...prev, [focusedTurn.id]: true }))
                              }
                            }}
                          >
                            {savedUpgradeTurnIds[focusedTurn.id] ? (
                              <Check size={11} />
                            ) : (
                              <StickyNote size={11} />
                            )}
                            {savedUpgradeTurnIds[focusedTurn.id] ? '已存笔记' : '存笔记'}
                          </button>
                          <button
                            type="button"
                            className={`tutor-act-btn ${cardUpgradeTurnIds[focusedTurn.id] ? 'done' : ''}`}
                            onClick={() => {
                              onCreateFlashcard({
                                term: focusedCoaching.nativeUpgrade.slice(0, 60),
                                question: `如何更地道地表达：${focusedTurn.contentEn}`,
                                content: `${focusedCoaching.nativeUpgrade}\n\n建议：${focusedCoaching.topAdvice}`,
                                anchor: {
                                  videoId: dataset.id,
                                  videoTitle: dataset.title,
                                  sentence: focusedTurn.contentEn,
                                  quote: focusedTurn.contentEn,
                                  sourceKind: 'retell',
                                },
                              })
                              setCardUpgradeTurnIds((prev) => ({ ...prev, [focusedTurn.id]: true }))
                            }}
                          >
                            {cardUpgradeTurnIds[focusedTurn.id] ? (
                              <Check size={11} />
                            ) : (
                              <Layers size={11} />
                            )}
                            {cardUpgradeTurnIds[focusedTurn.id] ? '已进闪卡' : '转闪卡'}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Specific Fixes */}
                    {focusedCoaching.fixes.length > 0 && (
                      <div className="dlg-section-card">
                        <div className="dlg-card-kicker">🔧 逐处精准纠偏</div>
                        <div className="dlg-fixes-list">
                          {focusedCoaching.fixes.map((fix, i) => (
                            <div key={i} className="dlg-fix-item">
                              <div className="dlg-fix-top">
                                <span className="dlg-fix-cat">{FIX_CAT_LABELS[fix.category]}</span>
                                <span className="fix-orig">{fix.original}</span>
                                <span>→</span>
                                <strong className="fix-better">{fix.better}</strong>
                                {fix.better && (
                                  <button
                                    type="button"
                                    className="tiny-speak-btn"
                                    title="朗读改进表达"
                                    onClick={() => void speakText(fix.better, 0.9)}
                                  >
                                    <Volume2 size={10} />
                                  </button>
                                )}
                              </div>
                              {fix.reason && <div className="dlg-fix-reason">{fix.reason}</div>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Detailed 6-Dimension Notes */}
                    <div className="dlg-section-card">
                      <div className="dlg-card-kicker">🔍 6 维逐项深度点评</div>
                      <div className="dlg-dim-notes">
                        {[
                          { label: '发音与连读', text: focusedCoaching.pronunciationNotes },
                          { label: '口语地道度', text: focusedCoaching.spokenNotes },
                          { label: '语法准确性', text: focusedCoaching.grammarNotes },
                          { label: '语义清晰度', text: focusedCoaching.semanticsNotes },
                          { label: '逻辑与合理性', text: focusedCoaching.logicNotes },
                          { label: '事实/视频正确性', text: focusedCoaching.accuracyNotes },
                        ]
                          .filter((x) => x.text)
                          .map((item) => {
                            const segs = parseTutorReplySegments(item.text)
                            return (
                              <div key={item.label} className="dlg-note-row">
                                <strong>{item.label}：</strong>
                                <span>
                                  {segs.map((s, si) =>
                                    s.kind === 'speakable' ? (
                                      <button
                                        key={si}
                                        type="button"
                                        className="note-inline-speak"
                                        onClick={() => void speakText(s.text, slowRate)}
                                      >
                                        <Volume2 size={10} /> {s.text}
                                      </button>
                                    ) : (
                                      <span key={si}>{s.text.replace(/\*\*/g, '')}</span>
                                    )
                                  )}
                                </span>
                              </div>
                            )
                          })}
                      </div>

                      {focusedCoaching.strengths.length > 0 && (
                        <div className="dlg-strengths-row">
                          <Award size={12} className="icon-done" />
                          <span>亮点：{focusedCoaching.strengths.join('；')}</span>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            ) : (
              /* TAB 2: Autonomous Cross-Turn Progress & Final Session Report */
              <div className="dlg-coach-scroll">
                <div className="dlg-score-card">
                  <div className="dlg-score-head">
                    <div>
                      <div className="dlg-score-label">本场跨轮表现趋势</div>
                      <div className="muted-sm">
                        已完成 {progress.evaluatedTurns} 轮回答
                        {progress.overallTrendDelta !== null
                          ? ` · 较第 1 轮 ${progress.overallTrendDelta >= 0 ? '+' : ''}${progress.overallTrendDelta} 分`
                          : ''}
                      </div>
                    </div>
                    <div className={`dlg-big-score ${scoreColorClass(progress.avgScores.overall || 75)}`}>
                      {progress.evaluatedTurns > 0 ? progress.avgScores.overall : '—'}
                    </div>
                  </div>

                  {progress.evaluatedTurns > 0 && (
                    <div className="dlg-dim-bars">
                      {DIALOGUE_DIM_META.map((dim) => {
                        const val = progress.avgScores[dim.key]
                        const isWeakest = progress.weakestKey === dim.key
                        return (
                          <div key={dim.key} className="dlg-dim-row">
                            <span className="dlg-dim-name">
                              {dim.label}
                              {isWeakest ? ' (待突破)' : ''}
                            </span>
                            <div className="dlg-dim-track">
                              <div
                                className="dlg-dim-fill"
                                style={{ width: `${val}%`, background: dim.color }}
                              />
                            </div>
                            <span className="dlg-dim-val">{val}</span>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* Target Expressions Active-Production Checklist */}
                {briefing.targetTerms.length > 0 && (
                  <div className="dlg-section-card">
                    <div className="dlg-card-kicker">
                      🎯 本片表达主动运用进度（{progress.usedTargetTerms.length}/
                      {Math.min(10, briefing.targetTerms.length)}）
                    </div>
                    <div className="dlg-chip-row">
                      {briefing.targetTerms.slice(0, 10).map((t) => {
                        const used = progress.usedTargetTerms.some(
                          (u) => u.toLowerCase() === t.toLowerCase()
                        )
                        return (
                          <span
                            key={t}
                            className={`dlg-target-chip ${used ? 'used' : ''}`}
                            title={used ? '你已经在这场对话中成功主动用出！' : '试着在下一轮回答中自然用出它'}
                          >
                            {used ? '✓ ' : ''}
                            {t}
                          </span>
                        )
                      })}
                    </div>
                  </div>
                )}

                {/* Autonomous Recurring Weaknesses */}
                {progress.recurringIssues.length > 0 && (
                  <div className="dlg-section-card">
                    <div className="dlg-card-kicker">⚠️ 跨轮自主识别的重复习惯</div>
                    <ul className="dlg-empty-list">
                      {progress.recurringIssues.map((iss, idx) => (
                        <li key={idx}>{iss}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Session Executive Review Report */}
                <div className="dlg-section-card">
                  <div className="dlg-report-head">
                    <span className="dlg-card-kicker" style={{ marginBottom: 0 }}>
                      📋 本场总复盘与下一步训练计划
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary tutor-send-btn"
                        disabled={reportBusy || progress.evaluatedTurns === 0}
                        onClick={() => void handleGenerateSessionReport()}
                      >
                        {reportBusy ? <Loader2 size={11} className="spin" /> : <Sparkles size={11} />}
                        {activeSession.summary ? '重新生成复盘' : '生成总复盘'}
                      </button>
                      <button
                        type="button"
                        className="tiny-action-btn"
                        disabled={activeSession.turns.length === 0}
                        title="导出完整对话与 6 维精析报告为 Markdown"
                        onClick={handleExportMarkdown}
                      >
                        <Download size={11} /> 导出 MD
                      </button>
                    </div>
                  </div>

                  {activeSession.summary ? (
                    <div className="dlg-summary-body">
                      <div>
                        <strong>🌟 本场亮点</strong>
                        <ul className="dlg-empty-list">
                          {activeSession.summary.strengths.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <strong>🔍 核心薄弱点</strong>
                        <ul className="dlg-empty-list">
                          {activeSession.summary.recurringWeaknesses.map((w, i) => (
                            <li key={i}>{w}</li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <strong>🚀 下一步进步建议</strong>
                        <ul className="dlg-empty-list">
                          {activeSession.summary.nextStepPlan.map((p, i) => (
                            <li key={i}>{p}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  ) : (
                    <p className="muted-sm" style={{ margin: '6px 0 0' }}>
                      聊完 2–5 轮后点「生成总复盘」，{aiLabel} 会跨轮总结你的高频痛点并制定下一场专项练习计划（自动存入本机 SQLite，支持一键导出 Markdown）。
                    </p>
                  )}
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  )
}
