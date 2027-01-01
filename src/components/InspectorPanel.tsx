import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookmarkCheck,
  BookmarkPlus,
  BookOpenText,
  Bot,
  Check,
  ExternalLink,
  Languages,
  Link2,
  ListVideo,
  Loader2,
  MessageCircle,
  Pin,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  Volume2,
  Waves,
  X,
} from 'lucide-react'
import type {
  AiBundleSummary,
  AiSentenceAnalysis,
  AiTermAnalysis,
  AppSettings,
  CustomWordGroup,
  DictionaryLookupResult,
  ExpressionCategory,
  ExpressionItem,
  ExpressionOccurrence,
  Segment,
  TutorSourceKind,
  VideoAiBundle,
  WordbookEntry,
} from '../types'
import {
  acquireInteractiveAiSlot,
  makeAiProfileMeta,
  makeTermBundleItemKey,
  resolveSentenceFromBundle,
  resolveTermFromBundle,
  saveVideoAiItem,
} from '../utils/aiBundleClient'
import {
  analyzeSentenceWithAi,
  analyzeTermWithAi,
  getCachedSentenceAnalysis,
  getCachedTermAnalysis,
  hashTextContent,
  saveCachedSentenceAnalysis,
  saveCachedTermAnalysis,
} from '../utils/aiClient'
import {
  analyzeWordStructure,
  extractTranscriptCollocations,
  findRelatedIdiomsAndPhrases,
} from '../utils/dictionary'
import { createLatestRequestGuard, type InspectorMode } from '../utils/asyncGuard'
import { getAiAssistantLabel } from '../utils/storage'
import { extractSentenceKeyWords } from '../utils/syncTime'
import { playNaturalSpeech, prefetchNaturalSpeech } from '../utils/ttsPlayer'

export interface InspectedTerm {
  term: string
  category?: ExpressionCategory
  zh: string
  en: string
  phonetic: string
  audioUrl: string
  occurrences: ExpressionOccurrence[]
  lookupLoading?: boolean
  dictionary?: DictionaryLookupResult | null
}

type InspectorTab = 'contexts' | 'ai' | 'meanings' | 'idioms' | 'notes' | 'tutor'

const POS_ZH: Record<string, string> = {
  noun: '名词 n.',
  verb: '动词 v.',
  adjective: '形容词 adj.',
  adverb: '副词 adv.',
  preposition: '介词 prep.',
  conjunction: '连词 conj.',
  pronoun: '代词 pron.',
  interjection: '感叹词 int.',
}

interface Props {
  inspected: InspectedTerm | null
  inspectorMode: InspectorMode
  activeSegmentExpressions: ExpressionItem[]
  wordbookTermSet: Set<string>
  settings: AppSettings
  videoId: string
  videoTitle: string
  videoAiBundle: VideoAiBundle | null
  activeSegment: Segment | null
  surroundingContext: string
  categoryMeta: Record<ExpressionCategory, { label: string; cls: string }>
  savedEntry: WordbookEntry | null
  wordGroups: CustomWordGroup[]
  videoExpressions: ExpressionItem[]
  noteInput: string
  saveGroup: string
  savedToast: string | null
  onToggleFollowMode: () => void
  onEditorOpenChange: (open: boolean) => void
  onAiItemPersisted?: (
    profileKey: string,
    itemType: 'term' | 'sentence',
    itemKey: string,
    payload: AiTermAnalysis | AiSentenceAnalysis,
    summary?: AiBundleSummary | null
  ) => void
  onChangeNote: (val: string) => void
  onChangeSaveGroup: (groupId: string) => void
  onAddGroup: (label: string) => void
  onSaveToWordbook: () => void
  onRemoveFromWordbook: (entryId: string) => void
  onJumpToSegment: (segId: string) => void
  onInspectTerm: (term: string) => void
  onInspectExpression: (expr: ExpressionItem) => void
  onRetryLookup: (term: string) => void
  onOpenSettings: () => void
  tutorTabActive?: boolean
  tutorMessageCount?: number
  tutorSlot?: ReactNode
  onActivateTutorTab?: (active: boolean) => void
  onQuickAskTutor?: (params: {
    prompt?: string
    sourceKind: TutorSourceKind
    quote?: string
    autoSend?: boolean
  }) => void
}

function highlightTermInSentence(text: string, term: string) {
  const clean = term.trim()
  if (!clean) return text
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rx = new RegExp(`(${escaped})`, 'gi')
  const parts = text.split(rx)
  if (parts.length <= 1) return text
  return parts.map((part, idx) =>
    part.toLowerCase() === clean.toLowerCase() ? (
      <mark key={idx} className="occ-hl">
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    )
  )
}

export function InspectorPanel({
  inspected,
  inspectorMode,
  activeSegmentExpressions,
  wordbookTermSet,
  settings,
  videoId,
  videoTitle,
  videoAiBundle,
  activeSegment,
  surroundingContext,
  categoryMeta,
  savedEntry,
  wordGroups,
  videoExpressions,
  noteInput,
  saveGroup,
  savedToast,
  onToggleFollowMode,
  onEditorOpenChange,
  onAiItemPersisted,
  onChangeNote,
  onChangeSaveGroup,
  onAddGroup,
  onSaveToWordbook,
  onRemoveFromWordbook,
  onJumpToSegment,
  onInspectTerm,
  onInspectExpression,
  onRetryLookup,
  onOpenSettings,
  tutorTabActive = false,
  tutorMessageCount = 0,
  tutorSlot,
  onActivateTutorTab,
  onQuickAskTutor,
}: Props) {
  const followMode = inspectorMode.kind === 'following'
  const [activeTab, setActiveTab] = useState<InspectorTab>('contexts')
  const [quickFollowInput, setQuickFollowInput] = useState('')
  const [editorOpen, setEditorOpen] = useState(false)
  const [aiAnalysis, setAiAnalysis] = useState<AiTermAnalysis | null>(null)
  const [aiIsOfflineFallback, setAiIsOfflineFallback] = useState(false)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)

  // Sentence Spotlight AI analysis (Mode 1 when active sentence has no matched idiom)
  const [sentAi, setSentAi] = useState<AiSentenceAnalysis | null>(null)
  const [sentAiIsOfflineFallback, setSentAiIsOfflineFallback] = useState(false)
  const [sentAiLoading, setSentAiLoading] = useState(false)
  const [sentAiError, setSentAiError] = useState<string | null>(null)
  const [speakingText, setSpeakingText] = useState<string | null>(null)

  const currentProfile = useMemo(() => makeAiProfileMeta(settings), [
    settings.aiProvider,
    settings.aiBaseUrl,
    settings.aiModel,
    settings.aiLanguageMode,
    settings.targetSliceSeconds,
  ])
  const allowOfflineFallback = !settings.aiEnabled || videoId === 'demo-welcome'
  const assistantName = getAiAssistantLabel(settings)

  const termAiGuardRef = useRef(createLatestRequestGuard())
  const termAiAbortRef = useRef<AbortController | null>(null)
  const sentAiGuardRef = useRef(createLatestRequestGuard())
  const sentAiAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      termAiAbortRef.current?.abort()
      sentAiAbortRef.current?.abort()
    }
  }, [])

  const setEditorOpenSynced = useCallback(
    (next: boolean) => {
      setEditorOpen(next)
      onEditorOpenChange(next)
    },
    [onEditorOpenChange]
  )

  const handleSpeak = useCallback(
    async (text: string, dictionaryAudioUrl?: string) => {
      setSpeakingText(text)
      try {
        await playNaturalSpeech({ text, settings, dictionaryAudioUrl })
      } finally {
        setSpeakingText((cur) => (cur === text ? null : cur))
      }
    },
    [settings]
  )

  // Close maintenance drawer when user explicitly inspects a different term (never while actively editing)
  useEffect(() => {
    if (inspectorMode.kind !== 'editing' && editorOpen) {
      setEditorOpen(false)
    }
  }, [inspected?.term])

  // Load cached sentence AI analysis from SQLite video bundle (with offline fallback) or localStorage,
  // and auto-generate in Sentence Spotlight mode when aiAutoPreload is enabled so the user needs zero extra clicks.
  useEffect(() => {
    sentAiGuardRef.current.invalidate()
    sentAiAbortRef.current?.abort()
    setSentAiLoading(false)
    setSentAiError(null)
    if (!activeSegment) {
      setSentAi(null)
      setSentAiIsOfflineFallback(false)
      return
    }
    const fromBundle = resolveSentenceFromBundle(
      videoAiBundle,
      currentProfile.profileKey,
      activeSegment.id,
      allowOfflineFallback
    )
    if (fromBundle) {
      setSentAi(fromBundle.value)
      setSentAiIsOfflineFallback(fromBundle.isOfflineFallback)
      return
    }
    const localCached = getCachedSentenceAnalysis(
      videoId,
      activeSegment.id,
      settings,
      activeSegment.text
    )
    if (localCached) {
      setSentAi(localCached)
      setSentAiIsOfflineFallback(false)
      return
    }
    setSentAiIsOfflineFallback(false)
    setSentAi(null)

    // Auto-trigger sentence deep-dive when Sentence Spotlight is visible and auto-preload is ON
    if (!inspected && settings.aiEnabled && settings.aiAutoPreload && videoId !== 'demo-welcome') {
      const timer = window.setTimeout(() => {
        void runSentenceAi(false)
      }, 450)
      return () => window.clearTimeout(timer)
    }
  }, [
    videoId,
    videoAiBundle,
    currentProfile.profileKey,
    allowOfflineFallback,
    inspected?.term,
    activeSegment?.id,
    activeSegment?.text,
    settings.aiEnabled,
    settings.aiAutoPreload,
    settings.aiProvider,
    settings.aiBaseUrl,
    settings.aiModel,
    settings.aiLanguageMode,
  ])

  const sentenceKeyWords = useMemo(
    () => (activeSegment ? extractSentenceKeyWords(activeSegment.text, 9) : []),
    [activeSegment]
  )

  async function runSentenceAi(forceRefresh = false) {
    if (!activeSegment || !settings.aiEnabled) return
    const targetVideoId = videoId
    const targetSegId = activeSegment.id
    const targetSentence = activeSegment.text
    const targetSettings = settings
    const targetProfile = currentProfile

    if (!forceRefresh) {
      const fromBundle = resolveSentenceFromBundle(
        videoAiBundle,
        targetProfile.profileKey,
        targetSegId,
        false
      )
      if (fromBundle) {
        setSentAi(fromBundle.value)
        setSentAiIsOfflineFallback(false)
        setSentAiError(null)
        return
      }
      const cached = getCachedSentenceAnalysis(
        targetVideoId,
        targetSegId,
        targetSettings,
        targetSentence
      )
      if (cached) {
        setSentAi(cached)
        setSentAiIsOfflineFallback(false)
        setSentAiError(null)
        return
      }
    }

    sentAiAbortRef.current?.abort()
    const controller = new AbortController()
    sentAiAbortRef.current = controller
    const token = sentAiGuardRef.current.next()
    const releaseGpu = acquireInteractiveAiSlot()

    setSentAiLoading(true)
    setSentAiError(null)
    setSentAiIsOfflineFallback(false)
    try {
      const res = await analyzeSentenceWithAi({
        settings: targetSettings,
        videoTitle,
        segId: targetSegId,
        sentence: targetSentence,
        surroundingContext,
        signal: controller.signal,
        onPartial: (partial) => {
          if (!controller.signal.aborted && sentAiGuardRef.current.isCurrent(token)) {
            setSentAi(partial)
          }
        },
      })
      saveCachedSentenceAnalysis(targetVideoId, targetSegId, res, targetSettings, targetSentence)
      // Persist into SQLite video AI bundle so it survives cache eviction & exports in offline packs
      const summary = await saveVideoAiItem({
        videoId: targetVideoId,
        profile: targetProfile,
        itemType: 'sentence',
        itemKey: targetSegId,
        contentHash: hashTextContent(targetSentence),
        payload: res,
      })
      onAiItemPersisted?.(targetProfile.profileKey, 'sentence', targetSegId, res, summary)
      if (sentAiGuardRef.current.isCurrent(token)) {
        setSentAi(res)
      }
    } catch (e) {
      if (controller.signal.aborted || !sentAiGuardRef.current.isCurrent(token)) return
      // Graceful fallback to any bundled offline AI profile if Ollama is unreachable
      const offlineHit = resolveSentenceFromBundle(
        videoAiBundle,
        targetProfile.profileKey,
        targetSegId,
        true
      )
      if (offlineHit) {
        setSentAi(offlineHit.value)
        setSentAiIsOfflineFallback(true)
        setSentAiError(null)
      } else {
        setSentAiError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      releaseGpu()
      if (sentAiGuardRef.current.isCurrent(token)) {
        setSentAiLoading(false)
      }
    }
  }

  // Choose the best reference sentence containing the inspected term
  const contextSentenceObj = useMemo(() => {
    if (!inspected) return { segId: '', text: '' }
    const termLow = inspected.term.toLowerCase()
    if (activeSegment && activeSegment.text.toLowerCase().includes(termLow)) {
      return { segId: activeSegment.id, text: activeSegment.text }
    }
    const firstOcc = inspected.occurrences[0]
    if (firstOcc) return { segId: firstOcc.segId, text: firstOcc.text }
    return { segId: activeSegment?.id || 'global', text: activeSegment?.text || inspected.term }
  }, [inspected, activeSegment])

  const runAiExplain = useCallback(
    async (forceRefresh = false) => {
      if (!inspected || !settings.aiEnabled) return
      const targetVideoId = videoId
      const targetSegId = contextSentenceObj.segId || 'global'
      const targetTerm = inspected.term
      const targetSentence = contextSentenceObj.text || inspected.term
      const targetSettings = settings
      const targetProfile = currentProfile
      const bundleItemKey = makeTermBundleItemKey(targetSegId, targetTerm)

      if (!forceRefresh) {
        const fromBundle = resolveTermFromBundle(
          videoAiBundle,
          targetProfile.profileKey,
          targetSegId,
          targetTerm,
          false
        )
        if (fromBundle) {
          setAiAnalysis(fromBundle.value)
          setAiIsOfflineFallback(false)
          setAiError(null)
          return
        }
        const cached = getCachedTermAnalysis(
          targetVideoId,
          targetSegId,
          targetTerm,
          targetSettings,
          targetSentence
        )
        if (cached) {
          setAiAnalysis(cached)
          setAiIsOfflineFallback(false)
          setAiError(null)
          return
        }
      }

      termAiAbortRef.current?.abort()
      const controller = new AbortController()
      termAiAbortRef.current = controller
      const token = termAiGuardRef.current.next()
      const releaseGpu = acquireInteractiveAiSlot()

      setAiLoading(true)
      setAiError(null)
      setAiIsOfflineFallback(false)
      try {
        const res = await analyzeTermWithAi({
          settings: targetSettings,
          videoTitle,
          term: targetTerm,
          sentence: targetSentence,
          surroundingContext,
          signal: controller.signal,
          onPartial: (partial) => {
            if (!controller.signal.aborted && termAiGuardRef.current.isCurrent(token)) {
              setAiAnalysis(partial)
            }
          },
        })
        saveCachedTermAnalysis(
          targetVideoId,
          targetSegId,
          targetTerm,
          res,
          targetSettings,
          targetSentence
        )
        const summary = await saveVideoAiItem({
          videoId: targetVideoId,
          profile: targetProfile,
          itemType: 'term',
          itemKey: bundleItemKey,
          contentHash: hashTextContent(targetSentence),
          payload: res,
        })
        onAiItemPersisted?.(targetProfile.profileKey, 'term', bundleItemKey, res, summary)
        if (termAiGuardRef.current.isCurrent(token)) {
          setAiAnalysis(res)
        }
      } catch (e) {
        if (controller.signal.aborted || !termAiGuardRef.current.isCurrent(token)) return
        const offlineHit = resolveTermFromBundle(
          videoAiBundle,
          targetProfile.profileKey,
          targetSegId,
          targetTerm,
          true
        )
        if (offlineHit) {
          setAiAnalysis(offlineHit.value)
          setAiIsOfflineFallback(true)
          setAiError(null)
        } else {
          setAiError(e instanceof Error ? e.message : String(e))
        }
      } finally {
        releaseGpu()
        if (termAiGuardRef.current.isCurrent(token)) {
          setAiLoading(false)
        }
      }
    },
    [
      inspected,
      settings,
      videoId,
      videoTitle,
      videoAiBundle,
      currentProfile,
      contextSentenceObj,
      surroundingContext,
      onAiItemPersisted,
    ]
  )

  // Load cached AI analysis immediately from SQLite bundle or localStorage when term/model/sentence changes;
  // abort any stale in-flight request so old response A never overwrites new term B (P1-05)
  useEffect(() => {
    termAiGuardRef.current.invalidate()
    termAiAbortRef.current?.abort()
    setAiLoading(false)
    if (!inspected) {
      setAiAnalysis(null)
      setAiIsOfflineFallback(false)
      setAiError(null)
      return
    }
    const segId = contextSentenceObj.segId || 'global'
    const fromBundle = resolveTermFromBundle(
      videoAiBundle,
      currentProfile.profileKey,
      segId,
      inspected.term,
      allowOfflineFallback
    )
    if (fromBundle) {
      setAiAnalysis(fromBundle.value)
      setAiIsOfflineFallback(fromBundle.isOfflineFallback)
      setAiError(null)
      return
    }
    const cached = getCachedTermAnalysis(
      videoId,
      segId,
      inspected.term,
      settings,
      contextSentenceObj.text || inspected.term
    )
    setAiAnalysis(cached)
    setAiIsOfflineFallback(false)
    setAiError(null)
    if (activeTab === 'ai' && !cached && settings.aiEnabled && !followMode) {
      void runAiExplain(false)
    }
  }, [
    inspected?.term,
    contextSentenceObj.segId,
    contextSentenceObj.text,
    videoId,
    videoAiBundle,
    currentProfile.profileKey,
    allowOfflineFallback,
    activeTab,
    followMode,
    settings.aiEnabled,
    settings.aiProvider,
    settings.aiBaseUrl,
    settings.aiModel,
    settings.aiLanguageMode,
    runAiExplain,
  ])

  // Silent background TTS pre-warming for the inspected term so clicking the speaker icon plays in ~4ms
  useEffect(() => {
    if (!inspected?.term) return
    const timer = window.setTimeout(() => {
      void prefetchNaturalSpeech({
        text: inspected.term,
        settings,
        dictionaryAudioUrl: inspected.audioUrl,
      })
    }, 180)
    return () => window.clearTimeout(timer)
  }, [
    inspected?.term,
    inspected?.audioUrl,
    settings.ttsEngine,
    settings.ttsVoice,
    settings.ttsRate,
    settings.strictLocalMode,
  ])

  const collocations = useMemo(
    () => (inspected ? extractTranscriptCollocations(inspected.term, inspected.occurrences) : []),
    [inspected]
  )

  const relatedIdioms = useMemo(
    () => (inspected ? findRelatedIdiomsAndPhrases(inspected.term, videoExpressions) : []),
    [inspected, videoExpressions]
  )

  const structure = useMemo(
    () => (inspected ? analyzeWordStructure(inspected.term) : null),
    [inspected]
  )

  const savedGroupObj = useMemo(
    () => (savedEntry ? wordGroups.find((g) => g.id === savedEntry.group) ?? null : null),
    [savedEntry, wordGroups]
  )

  const totalMeaningCount = useMemo(() => {
    const ms = inspected?.dictionary?.meanings || []
    return ms.reduce((acc, m) => acc + m.definitions.length, 0)
  }, [inspected?.dictionary])

  const idiomBadgeCount =
    relatedIdioms.length +
    collocations.length +
    (inspected?.dictionary?.synonyms?.length || 0)

  const effectiveTab: InspectorTab = tutorTabActive ? 'tutor' : activeTab
  const selectInspectorTab = (tab: InspectorTab) => {
    if (tab === 'tutor') {
      setActiveTab('tutor')
      onActivateTutorTab?.(true)
    } else {
      setActiveTab(tab)
      onActivateTutorTab?.(false)
    }
  }

  const currentTabSourceKind = (): TutorSourceKind => {
    if (!inspected) return 'transcript'
    switch (effectiveTab) {
      case 'ai':
        return 'ai_explanation'
      case 'meanings':
        return 'dictionary'
      case 'idioms':
        return 'idiom'
      case 'notes':
        return 'pronunciation'
      default:
        return 'transcript'
    }
  }

  const renderQuickAskFooter = () => {
    if (!onQuickAskTutor || effectiveTab === 'tutor') return null
    return (
      <div className="ins-quick-ask-bar" data-tutor-ignore="true">
        <button
          type="button"
          className="ins-quick-link-btn"
          title={`让${assistantName}拆解当前句子/词条的连读与弱读`}
          onClick={() =>
            onQuickAskTutor({
              sourceKind: 'pronunciation',
              quote: inspected?.term || activeSegment?.text,
              prompt: inspected?.term
                ? `请拆解「${inspected.term}」在当前原句里的连读、吞音、弱读和重音节奏。`
                : '请拆解当前原句里的连读、失去爆破、弱读和重音节奏，标出容易听糊的地方。',
              autoSend: true,
            })
          }
        >
          <Waves size={12} /> 连读
        </button>
        <input
          className="ins-quick-ask-input"
          placeholder={`不懂继续问${assistantName}… (回车追问)`}
          value={quickFollowInput}
          onChange={(e) => setQuickFollowInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && quickFollowInput.trim()) {
              e.preventDefault()
              const q = quickFollowInput.trim()
              setQuickFollowInput('')
              onQuickAskTutor({
                sourceKind: currentTabSourceKind(),
                prompt: q,
                autoSend: true,
              })
            }
          }}
        />
        <button
          type="button"
          className="ins-quick-send-btn"
          title={`打开与${assistantName}的多轮追问 (⌘J)`}
          onClick={() => {
            const q = quickFollowInput.trim()
            setQuickFollowInput('')
            onQuickAskTutor({
              sourceKind: currentTabSourceKind(),
              prompt: q || undefined,
              autoSend: Boolean(q),
            })
          }}
        >
          {quickFollowInput.trim() ? <Send size={12} /> : <MessageCircle size={12} />}
        </button>
      </div>
    )
  }

  return (
    <div className="panel-card inspector-card">
      <div className="panel-header-row">
        <span className="panel-title">
          <Sparkles size={14} className="inline-icon" /> 划词 / 习语解析与词本
        </span>
        <div className="inspector-header-right">
          {onActivateTutorTab && (
            <button
              type="button"
              className={`follow-pill tutor-pill ${effectiveTab === 'tutor' ? 'active' : ''}`}
              onClick={() => selectInspectorTab(effectiveTab === 'tutor' ? 'contexts' : 'tutor')}
              title={`与${assistantName}多轮追问任何不懂的内容 (⌘J)`}
            >
              <MessageCircle size={11} />
              追问{tutorMessageCount > 0 ? `(${tutorMessageCount})` : ''}
            </button>
          )}
          <button
            type="button"
            className={`follow-pill ${followMode ? 'following' : 'pinned'}`}
            onClick={onToggleFollowMode}
            title={
              inspectorMode.kind === 'editing'
                ? '正在编辑词本备注，已临时锁定防播放覆盖（保存或取消后自动恢复）'
                : followMode
                  ? '当前自动跟随正在播放的字幕句（点词/查释会自动锁定防打断）'
                  : '已锁定当前词条不被播放刷走，点击恢复自动跟随字幕'
            }
          >
            {followMode ? <Link2 size={11} /> : <Pin size={11} />}
            {inspectorMode.kind === 'editing'
              ? '编辑中 · 已锁定'
              : followMode
                ? '跟随字幕'
                : '已锁定 · 恢复跟随'}
          </button>
        </div>
      </div>

      {/* When following a sentence that hits multiple idioms, offer 1-click switch pills */}
      {followMode && activeSegmentExpressions.length > 1 && (
        <div className="seg-hit-strip">
          <span className="muted-sm" style={{ margin: 0 }}>
            本句命中：
          </span>
          {activeSegmentExpressions.map((ex) => (
            <button
              key={ex.term}
              type="button"
              className={`seg-hit-pill ${
                inspected?.term.toLowerCase() === ex.term.toLowerCase() ? 'active' : ''
              }`}
              onClick={() => onInspectExpression(ex)}
            >
              {ex.term}
            </button>
          ))}
        </div>
      )}

      {effectiveTab === 'tutor' && tutorSlot ? (
        <div className="inspector-tab-body inspector-tutor-wrap">{tutorSlot}</div>
      ) : !inspected ? (
        activeSegment ? (
          /* Mode 1 Sentence Spotlight: shown automatically when current sentence has no matched idiom */
          <div className="inspector-tab-body inspector-scroll">
            <div className="spotlight-head">
              <span className="badge-mono">▶ {activeSegment.ts}</span>
              <span className="muted-sm" style={{ margin: 0 }}>
                {activeSegment.speaker} · 本句速览
              </span>
            </div>

            <div className="spotlight-sentence" data-tutor-source="transcript" data-seg-id={activeSegment.id}>
              {activeSegment.text}
            </div>

            {sentenceKeyWords.length > 0 && (
              <div className="sub-section">
                <div className="sub-section-title">本句重点实词（点击锁定查 5-Tab 详情）</div>
                <div className="chip-cloud">
                  {sentenceKeyWords.map((w) => {
                    const isSaved = wordbookTermSet.has(w.toLowerCase())
                    return (
                      <button
                        key={w}
                        type="button"
                        className={`word-chip ${isSaved ? 'saved' : ''}`}
                        onClick={() => onInspectTerm(w)}
                      >
                        {isSaved ? <Check size={11} /> : <Plus size={11} />}
                        {w}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="sub-section">
              <div className="ai-bar-meta">
                <span className="sub-section-title">本句 AI 整句拆解（意译 / 断句 / 连读）</span>
                {sentAi && (
                  <button
                    type="button"
                    className="tiny-action-btn"
                    disabled={sentAiLoading}
                    onClick={() => void runSentenceAi(true)}
                  >
                    <RefreshCw size={11} /> 重讲
                  </button>
                )}
              </div>

              {sentAiLoading && !sentAi ? (
                <div className="ai-loading-card" title={`当前引擎：${settings.aiModel}`}>
                  <Loader2 size={15} className="spin" />
                  <span>{assistantName}正在拆解整句意译与连读...</span>
                </div>
              ) : sentAiError ? (
                <div className="empty-sense-box">
                  <div className="error-banner" style={{ marginTop: 0, width: '100%' }}>
                    {sentAiError}
                  </div>
                  <button type="button" className="btn btn-ghost" onClick={() => void runSentenceAi(true)}>
                    <RefreshCw size={12} /> 重试
                  </button>
                </div>
              ) : sentAi ? (
                <>
                  <div className="sense-card sense-card-ai" data-tutor-source="translation">
                    <div className="sense-card-label" title={`底层模型：${sentAi.model}`}>
                      {assistantName} · 地道意译
                      {sentAiLoading
                        ? ' · 实时流式输出中...'
                        : sentAiIsOfflineFallback
                          ? ' · 离线预置包'
                          : ''}
                    </div>
                    <div className="sense-zh">{sentAi.translationZh}</div>
                  </div>
                  {sentAi.structureBreakdown && (
                    <div className="sense-card" data-tutor-source="ai_explanation">
                      <div className="ai-sub-label">意群断句与主干</div>
                      <div className="ai-body-text">{sentAi.structureBreakdown}</div>
                    </div>
                  )}
                  {sentAi.listeningTraps && (
                    <div className="sense-card" data-tutor-source="pronunciation">
                      <div className="ai-sub-label">连读与弱读听辨提醒</div>
                      <div className="ai-body-text">{sentAi.listeningTraps}</div>
                    </div>
                  )}
                  {sentAi.keyChunks.length > 0 && (
                    <div className="idiom-cards">
                      {sentAi.keyChunks.map((kc, idx) => (
                        <div key={idx} className="idiom-mini-card">
                          <div className="idiom-mini-top">
                            <button
                              type="button"
                              className="inline-term-link"
                              onClick={() => onInspectTerm(kc.chunk)}
                            >
                              {kc.chunk}
                            </button>
                            <button
                              type="button"
                              className="tiny-speak-btn"
                              onClick={() => void handleSpeak(kc.chunk)}
                              title="神经拟真朗读语块"
                            >
                              {speakingText === kc.chunk ? (
                                <Loader2 size={11} className="spin" />
                              ) : (
                                <Volume2 size={11} />
                              )}
                            </button>
                          </div>
                          <div className="idiom-mini-zh">{kc.meaning}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-full"
                  disabled={!settings.aiEnabled}
                  onClick={() => void runSentenceAi(false)}
                >
                  <Sparkles size={14} /> 让{assistantName}精讲本整句
                </button>
              )}
            </div>
          </div>
        ) : (
          <p className="muted">
            点击当前句下方的任意单词按钮即可一键入本并查音标；也可以在字幕里拖选多词短语或点击高亮习语。
          </p>
        )
      ) : (
        <>
          {/* Compact Term Header with Inline Small Action Icons */}
          <div className="expr-summary-block">
            <div className="expr-title-row">
              <div className="expr-title-inline">
                <span className="expr-detail-term">{inspected.term}</span>

                <button
                  type="button"
                  className="term-mini-icon"
                  title="神经拟真朗读发音"
                  onClick={() => void handleSpeak(inspected.term, inspected.audioUrl)}
                >
                  {speakingText === inspected.term ? (
                    <Loader2 size={14} className="spin" />
                  ) : (
                    <Volume2 size={14} />
                  )}
                </button>

                <button
                  type="button"
                  className={`term-mini-icon ${savedEntry ? 'saved' : ''} ${
                    editorOpen ? 'active' : ''
                  }`}
                  title={
                    savedEntry
                      ? `已收录在「${savedGroupObj?.label || '词本'}」，点击编辑备注/分类`
                      : '加入词本 / 编辑备注与分类'
                  }
                  onClick={() => setEditorOpenSynced(!editorOpen)}
                >
                  {savedEntry ? <BookmarkCheck size={14} /> : <BookmarkPlus size={14} />}
                </button>

                {savedGroupObj && (
                  <button
                    type="button"
                    className="saved-group-chip"
                    onClick={() => setEditorOpenSynced(!editorOpen)}
                    title="点击修改词本备注或调整分类"
                  >
                    <span className="pill-dot" style={{ background: savedGroupObj.color }} />
                    {savedGroupObj.label}
                  </button>
                )}
              </div>

              <div className="expr-title-inline">
                {inspected.phonetic && <span className="expr-phonetic">{inspected.phonetic}</span>}
                <span
                  className={`tag-mini ${
                    inspected.category ? categoryMeta[inspected.category].cls : 'cat-phrasal'
                  }`}
                >
                  {inspected.category ? categoryMeta[inspected.category].label : '点词查释'} · 全片{' '}
                  {inspected.occurrences.length} 处
                </span>
              </div>
            </div>

            {inspected.zh && <div className="expr-detail-zh">{inspected.zh}</div>}
            {inspected.en && <div className="expr-detail-en-compact">{inspected.en}</div>}
          </div>

          {/* Collapsible Wordbook Maintenance Drawer (hidden by default) */}
          {editorOpen && (
            <div className="wb-editor-drawer">
              <div className="wb-editor-head">
                <span>维护词本备注与分类</span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setEditorOpenSynced(false)}
                  title="收起"
                >
                  <X size={13} />
                </button>
              </div>
              <input
                placeholder="补充中文备注 / 记忆点（可直接编辑）"
                value={noteInput}
                onChange={(e) => onChangeNote(e.target.value)}
              />
              <div className="save-row">
                <select
                  className="mini-select"
                  value={saveGroup}
                  onChange={(e) => onChangeSaveGroup(e.target.value)}
                >
                  {wordGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-ghost"
                  title="新建自定义分类"
                  onClick={() => {
                    const name = window.prompt('输入新的词本分类名称（如：系统设计高频）：')
                    if (name && name.trim()) onAddGroup(name.trim())
                  }}
                >
                  <Plus size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-grow"
                  onClick={() => {
                    onSaveToWordbook()
                    setEditorOpenSynced(false)
                  }}
                >
                  <Check size={14} /> {savedEntry ? '更新词条' : '加入词本'}
                </button>
                {savedEntry && (
                  <button
                    type="button"
                    className="icon-btn"
                    title="从词本移出"
                    onClick={() => {
                      onRemoveFromWordbook(savedEntry.id)
                      setEditorOpenSynced(false)
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          )}

          {savedToast && <div className="toast-ok">{savedToast}</div>}

          {/* 6-Tab Learning Switcher */}
          <div className="inspector-tabs">
            <button
              type="button"
              className={effectiveTab === 'contexts' ? 'ins-tab active' : 'ins-tab'}
              onClick={() => selectInspectorTab('contexts')}
              title="全片出现语境"
            >
              <ListVideo size={11} /> 语境({inspected.occurrences.length})
            </button>
            <button
              type="button"
              className={effectiveTab === 'ai' ? 'ins-tab ins-tab-ai active' : 'ins-tab ins-tab-ai'}
              onClick={() => selectInspectorTab('ai')}
              title={`本机 AI 模型 (${settings.aiModel}) 结合原句深度精讲`}
            >
              <Bot size={11} /> AI精讲
            </button>
            <button
              type="button"
              className={effectiveTab === 'meanings' ? 'ins-tab active' : 'ins-tab'}
              onClick={() => selectInspectorTab('meanings')}
              title="全词性词典释义"
            >
              <BookOpenText size={11} /> 释义{totalMeaningCount > 0 ? `(${totalMeaningCount})` : ''}
            </button>
            <button
              type="button"
              className={effectiveTab === 'idioms' ? 'ins-tab active' : 'ins-tab'}
              onClick={() => selectInspectorTab('idioms')}
              title="相关习语、搭配与近反义词"
            >
              <Sparkles size={11} /> 习语{idiomBadgeCount > 0 ? `(${idiomBadgeCount})` : ''}
            </button>
            <button
              type="button"
              className={effectiveTab === 'notes' ? 'ins-tab active' : 'ins-tab'}
              onClick={() => selectInspectorTab('notes')}
              title="词形、连读提示与外部词典"
            >
              <Languages size={11} /> 听辨
            </button>
          </div>

          {/* TAB 1: Full-Video Context Occurrences */}
          {effectiveTab === 'contexts' && (
            <div className="inspector-tab-body" data-tutor-source="transcript">
              <div className="occ-list">
                {inspected.occurrences.slice(0, 50).map((occ, i) => (
                  <button
                    key={i}
                    type="button"
                    className="occ-item"
                    onClick={() => onJumpToSegment(occ.segId)}
                  >
                    <div className="occ-meta">
                      <span>▶ {occ.ts}</span>
                      <span>{occ.speaker}</span>
                    </div>
                    <div className="occ-text">
                      {highlightTermInSentence(occ.text, inspected.term)}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* TAB 2: Local / Cloud LLM Context Deep-Dive */}
          {effectiveTab === 'ai' && (
            <div className="inspector-tab-body inspector-scroll" data-tutor-source="ai_explanation">
              <div className="ai-bar-meta">
                <span
                  className="ai-model-pill"
                  title={`当前引擎：${aiAnalysis?.model || settings.aiModel}（可在设置中自定义助教昵称或切换模型）`}
                >
                  <Sparkles size={12} /> {assistantName}
                  {aiLoading
                    ? ' · 实时输出中...'
                    : aiIsOfflineFallback
                      ? ' · 离线预置包'
                      : aiAnalysis
                        ? ' · 本地库已存'
                        : ''}
                </span>
                <div className="ai-bar-actions">
                  <button
                    type="button"
                    className="tiny-action-btn"
                    disabled={aiLoading || !settings.aiEnabled}
                    onClick={() => void runAiExplain(true)}
                    title="让本地模型结合当前原句重新生成精讲"
                  >
                    {aiLoading ? <Loader2 size={11} className="spin" /> : <RefreshCw size={11} />}
                    重讲
                  </button>
                  <button
                    type="button"
                    className="tiny-action-btn"
                    onClick={onOpenSettings}
                    title="切换本地 Ollama 模型或云端 API"
                  >
                    模型设置
                  </button>
                </div>
              </div>

              {contextSentenceObj.text && (
                <div className="ai-quote-box">
                  <div className="ai-quote-label">分析所基于的当前原句：</div>
                  <div className="ai-quote-text">
                    {highlightTermInSentence(contextSentenceObj.text, inspected.term)}
                  </div>
                </div>
              )}

              {!settings.aiEnabled && !aiAnalysis ? (
                <div className="empty-sense-box">
                  <p className="muted-sm">AI 语境助教当前已关闭，且该词条暂无离线预置解析，可在「设置 → AI 模型」中开启。</p>
                  <button type="button" className="btn btn-primary" onClick={onOpenSettings}>
                    前往开启 AI 模型
                  </button>
                </div>
              ) : aiLoading && !aiAnalysis ? (
                <div className="ai-loading-card" title={`当前引擎：${settings.aiModel}`}>
                  <Loader2 size={16} className="spin" />
                  <div>
                    <div>{assistantName}正在流式精讲「{inspected.term}」...</div>
                    <div className="muted-sm">首字约 1–2 秒实时呈现，完成后自动缓存下次秒开</div>
                  </div>
                </div>
              ) : aiError ? (
                <div className="empty-sense-box">
                  <div className="error-banner" style={{ marginTop: 0, width: '100%' }}>
                    {aiError}
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => void runAiExplain(true)}
                  >
                    <RefreshCw size={12} /> 重试生成
                  </button>
                </div>
              ) : aiAnalysis ? (
                <>
                  <div className="sense-card sense-card-ai">
                    <div className="sense-card-label">本句地道语义</div>
                    <div className="sense-zh">{aiAnalysis.contextMeaningZh}</div>
                  </div>

                  {aiAnalysis.coreMetaphorBridge && (
                    <div className="sense-card">
                      <div className="ai-sub-label">英文画面联想桥梁（告别中译英）</div>
                      <div className="ai-body-text">{aiAnalysis.coreMetaphorBridge}</div>
                    </div>
                  )}

                  {aiAnalysis.nuanceAndUsage && (
                    <div className="sense-card">
                      <div className="ai-sub-label">母语语气与工程用法</div>
                      <div className="ai-body-text">{aiAnalysis.nuanceAndUsage}</div>
                    </div>
                  )}

                  {aiAnalysis.sentenceIdioms.length > 0 && (
                    <div className="sub-section">
                      <div className="sub-section-title">本句顺带拆解（习语 / 口语 / 连读）</div>
                      <div className="idiom-cards">
                        {aiAnalysis.sentenceIdioms.map((item, idx) => (
                          <div key={idx} className="idiom-mini-card">
                            <div className="idiom-mini-top">
                              <button
                                type="button"
                                className="inline-term-link"
                                onClick={() => onInspectTerm(item.phrase)}
                              >
                                {item.phrase}
                              </button>
                              <button
                                type="button"
                                className="tiny-speak-btn"
                                title="神经拟真朗读"
                                onClick={() => void handleSpeak(item.phrase)}
                              >
                                {speakingText === item.phrase ? (
                                  <Loader2 size={11} className="spin" />
                                ) : (
                                  <Volume2 size={11} />
                                )}
                              </button>
                            </div>
                            <div className="idiom-mini-zh">{item.meaningZh}</div>
                            {item.tip && <div className="idiom-mini-en">{item.tip}</div>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {aiAnalysis.nativeAlternatives.length > 0 && (
                    <div className="sub-section">
                      <div className="sub-section-title">同场景地道替换表达（点喇叭跟读）</div>
                      <div className="idiom-cards">
                        {aiAnalysis.nativeAlternatives.map((alt, idx) => (
                          <div key={idx} className="idiom-mini-card">
                            <div className="idiom-mini-top">
                              <span className="ai-alt-en">{alt.en}</span>
                              <button
                                type="button"
                                className="tiny-speak-btn"
                                title="神经拟真朗读地道表达"
                                onClick={() => void handleSpeak(alt.en)}
                              >
                                {speakingText === alt.en ? (
                                  <Loader2 size={11} className="spin" />
                                ) : (
                                  <Volume2 size={11} />
                                )}
                              </button>
                            </div>
                            {alt.zh && <div className="idiom-mini-en">{alt.zh}</div>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="empty-sense-box">
                  <p className="muted-sm">点击下方按钮，让{assistantName}结合原句精讲此词。</p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void runAiExplain(false)}
                    title={`当前引擎：${settings.aiModel}`}
                  >
                    <Sparkles size={14} /> 让{assistantName}精讲此词
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Multi-POS Semantic Definitions & Examples */}
          {effectiveTab === 'meanings' && (
            <div className="inspector-tab-body inspector-scroll" data-tutor-source="dictionary">
              {(inspected.zh || inspected.en) && (
                <div className="sense-card sense-card-highlight">
                  <div className="sense-card-label">本片 / 工程语境核心义</div>
                  {inspected.zh && <div className="sense-zh">{inspected.zh}</div>}
                  {inspected.en && <div className="sense-en">{inspected.en}</div>}
                </div>
              )}

              {inspected.lookupLoading ? (
                <div className="muted-sm">正在拉取全词性释义与原版例句...</div>
              ) : inspected.dictionary && inspected.dictionary.meanings.length > 0 ? (
                <>
                  {inspected.dictionary.queriedHeadword && (
                    <div className="headword-banner">
                      短语核心词 <strong>{inspected.dictionary.queriedHeadword}</strong> 的全词性语义参考：
                    </div>
                  )}
                  {inspected.dictionary.meanings.map((m) => (
                    <div key={m.partOfSpeech} className="pos-section">
                      <div className="pos-badge">
                        {POS_ZH[m.partOfSpeech] || m.partOfSpeech}
                      </div>
                      <ol className="def-list">
                        {m.definitions.slice(0, 6).map((d, idx) => (
                          <li key={idx} className="def-item">
                            <div className="def-text">{d.definition}</div>
                            {d.example && (
                              <div className="def-example">
                                <span>“{d.example}”</span>
                                <button
                                  type="button"
                                  className="tiny-speak-btn"
                                  title="神经拟真朗读例句"
                                  onClick={() => void handleSpeak(d.example!)}
                                >
                                  {speakingText === d.example ? (
                                    <Loader2 size={11} className="spin" />
                                  ) : (
                                    <Volume2 size={11} />
                                  )}
                                </button>
                              </div>
                            )}
                          </li>
                        ))}
                      </ol>
                    </div>
                  ))}
                </>
              ) : (
                <div className="empty-sense-box">
                  <p className="muted-sm">暂未拉取到英英全词性词典数据（可能处于离线状态或该词为专有缩写）。</p>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => onRetryLookup(inspected.term)}
                  >
                    <RefreshCw size={12} /> 重新查询词典
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Idioms, Video Collocations, Synonyms & Antonyms */}
          {effectiveTab === 'idioms' && (
            <div className="inspector-tab-body inspector-scroll" data-tutor-source="idiom">
              <div className="sub-section">
                <div className="sub-section-title">高频习语与工程固定搭配</div>
                {relatedIdioms.length > 0 ? (
                  <div className="idiom-cards">
                    {relatedIdioms.map((item) => (
                      <div
                        key={item.term}
                        className={`idiom-mini-card ${item.expr ? 'clickable' : ''}`}
                        onClick={() => {
                          if (item.expr) onInspectExpression(item.expr)
                        }}
                      >
                        <div className="idiom-mini-top">
                          <strong>{item.term}</strong>
                          <div className="idiom-mini-right">
                            <span
                              className={`tag-mini ${
                                item.source === 'video' ? 'cat-tech' : 'cat-idiom'
                              }`}
                            >
                              {item.source === 'video' ? '本片出现' : '拓展习语'}
                            </span>
                            <button
                              type="button"
                              className="tiny-speak-btn"
                              title="神经拟真朗读短语"
                              onClick={(e) => {
                                e.stopPropagation()
                                void handleSpeak(item.term)
                              }}
                            >
                              {speakingText === item.term ? (
                                <Loader2 size={11} className="spin" />
                              ) : (
                                <Volume2 size={11} />
                              )}
                            </button>
                          </div>
                        </div>
                        <div className="idiom-mini-zh">{item.zh}</div>
                        <div className="idiom-mini-en">{item.en}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="muted-sm">当前词暂无额外拓展习语，可看下方本片真实高频搭配与近义词。</div>
                )}
              </div>

              {collocations.length > 0 && (
                <div className="sub-section">
                  <div className="sub-section-title">本片真实高频搭配（按语块记忆）</div>
                  <div className="chip-cloud">
                    {collocations.map((c) => (
                      <button
                        key={c.phrase}
                        type="button"
                        className="colloc-chip"
                        title="点击神经拟真朗读这个搭配"
                        onClick={() => void handleSpeak(c.phrase)}
                      >
                        <Volume2 size={11} />
                        <span>{c.phrase}</span>
                        {c.count > 1 && <span className="chip-count">×{c.count}</span>}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {inspected.dictionary && inspected.dictionary.synonyms.length > 0 && (
                <div className="sub-section">
                  <div className="sub-section-title">近义词集群（点击切换查释）</div>
                  <div className="chip-cloud">
                    {inspected.dictionary.synonyms.map((syn) => (
                      <button
                        key={syn}
                        type="button"
                        className="syn-chip"
                        onClick={() => onInspectTerm(syn)}
                      >
                        {syn}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {inspected.dictionary && inspected.dictionary.antonyms.length > 0 && (
                <div className="sub-section">
                  <div className="sub-section-title">反义词对比</div>
                  <div className="chip-cloud">
                    {inspected.dictionary.antonyms.map((ant) => (
                      <button
                        key={ant}
                        type="button"
                        className="ant-chip"
                        onClick={() => onInspectTerm(ant)}
                      >
                        {ant}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: Morphology, Pronunciation & Deep External References */}
          {effectiveTab === 'notes' && structure && (
            <div className="inspector-tab-body inspector-scroll" data-tutor-source="pronunciation">
              {/* Phonetics & Accents */}
              <div className="sub-section">
                <div className="sub-section-title">音标与多口音发音</div>
                <div className="phonetic-list">
                  {inspected.dictionary && inspected.dictionary.phonetics.length > 0 ? (
                    inspected.dictionary.phonetics.map((ph, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className="phonetic-pill"
                        onClick={() => void handleSpeak(inspected.term, ph.audio || undefined)}
                      >
                        <Volume2 size={12} />
                        {ph.accentLabel && <span className="ph-accent">{ph.accentLabel}</span>}
                        <span>{ph.text || inspected.term}</span>
                      </button>
                    ))
                  ) : (
                    <button
                      type="button"
                      className="phonetic-pill"
                      onClick={() => void handleSpeak(inspected.term, inspected.audioUrl || undefined)}
                    >
                      <Volume2 size={12} />
                      <span>{inspected.phonetic || inspected.term}（朗读）</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Morphology / Word Roots */}
              {(structure.prefixes.length > 0 || structure.suffixes.length > 0) && (
                <div className="sub-section">
                  <div className="sub-section-title">词形与词缀拆解</div>
                  <div className="affix-list">
                    {structure.prefixes.map((p) => (
                      <div key={p.affix} className="affix-row">
                        <span className="affix-tag">{p.affix}</span>
                        <span>{p.meaning}</span>
                      </div>
                    ))}
                    {structure.suffixes.map((s) => (
                      <div key={s.affix} className="affix-row">
                        <span className="affix-tag">{s.affix}</span>
                        <span>{s.meaning}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Linking & Listening Tips */}
              <div className="sub-section">
                <div className="sub-section-title">母语连读与听辨要点</div>
                <ul className="note-bullets">
                  {structure.linkingTips.map((tip, i) => (
                    <li key={`l-${i}`}>{tip}</li>
                  ))}
                  {structure.usageTips.map((tip, i) => (
                    <li key={`u-${i}`}>{tip}</li>
                  ))}
                </ul>
              </div>

              {/* External Deep Lookup Links */}
              <div className="sub-section">
                <div className="sub-section-title">深度外链（真人原声 / 词源 / 剑桥双解）</div>
                <div className="ext-links-grid">
                  <a
                    className="ext-link-btn"
                    href={`https://youglish.com/pronounce/${encodeURIComponent(inspected.term)}/english/us`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    YouGlish 美音原声 <ExternalLink size={11} />
                  </a>
                  <a
                    className="ext-link-btn"
                    href={`https://dictionary.cambridge.org/dictionary/english-chinese-simplified/${encodeURIComponent(
                      inspected.term.toLowerCase().replace(/\s+/g, '-')
                    )}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    剑桥英汉双解 <ExternalLink size={11} />
                  </a>
                  <a
                    className="ext-link-btn"
                    href={`https://www.etymonline.com/search?q=${encodeURIComponent(
                      inspected.term.split(/\s+/)[0]
                    )}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Etymonline 词源 <ExternalLink size={11} />
                  </a>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {renderQuickAskFooter()}
    </div>
  )
}
