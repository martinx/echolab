import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookMarked,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  Circle,
  Command,
  Download,
  Eye,
  EyeOff,
  Film,
  Filter,
  Headphones,
  Layers,
  Loader2,
  MessageCircle,
  Mic,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Repeat1,
  RotateCcw,
  Search,
  Settings,
  SkipBack,
  SkipForward,
  Sparkles,
  StickyNote,
  Trash2,
  Volume2,
  X,
} from 'lucide-react'
import { DialogueStudioModal } from './components/DialogueStudioModal'
import { FlashcardReviewModal } from './components/FlashcardReviewModal'
import { InspectorPanel, type InspectedTerm } from './components/InspectorPanel'
import { LibraryModal } from './components/LibraryModal'
import { RecorderPanel } from './components/RecorderPanel'
import { SelectionAskPopover } from './components/SelectionAskPopover'
import { SettingsModal } from './components/SettingsModal'
import { StudyNotesPane } from './components/StudyNotesPane'
import { TutorPanel, type PendingTutorRequest, type TutorViewMode } from './components/TutorPanel'
import { YouTubePlayer, type YouTubePlayerHandle } from './components/YouTubePlayer'
import type {
  AiBundleSummary,
  AiDiscoveredExpression,
  AiSentenceAnalysis,
  AiTermAnalysis,
  AppSettings,
  CustomWordGroup,
  DictionaryLookupResult,
  ExpressionCategory,
  ExpressionItem,
  ExpressionOccurrence,
  Segment,
  StudyNote,
  StudyNoteTag,
  TutorAnchorContext,
  TutorSourceKind,
  TutorThread,
  VideoAiBundle,
  VideoDataset,
  VideoMeta,
  WordbookEntry,
} from './types'
import {
  acquireInteractiveAiSlot,
  deleteVideoAiProfile,
  fetchVideoAiBundle,
  formatPreloadEta,
  isInteractiveAiBusy,
  makeAiProfileMeta,
  makeTermBundleItemKey,
  resolveSliceIdiomsFromBundle,
  saveVideoAiItem,
  shouldDeepDiveSliceInBackground,
  subscribeInteractiveAiBusy,
  waitForInteractiveAiIdle,
} from './utils/aiBundleClient'
import {
  analyzeSentenceWithAi,
  analyzeTermWithAi,
  getCachedSliceIdioms,
  hashTextContent,
  mineSliceIdiomsWithAi,
  saveCachedSentenceAnalysis,
  saveCachedSliceIdioms,
  saveCachedTermAnalysis,
  warmupLocalAiModel,
} from './utils/aiClient'
import {
  createLatestRequestGuard,
  shouldAutoFollowSentence,
  type InspectorMode,
} from './utils/asyncGuard'
import { lookupEnglishWord } from './utils/dictionary'
import { computeDubCountdownState, type DubCountdownState, type DubScope } from './utils/dubbingSync'
import { upsertDiscoveredExpressions } from './utils/lexicon'
import { resolveActiveLoopRange, type LoopMode } from './utils/playbackLoop'
import { findSegmentAtTime, shouldSyncSubtitleAtTime } from './utils/syncTime'
import { buildSlicesFromSegments, formatSliceDurationLabel } from './utils/transcriptParser'
import {
  buildTutorAnchorKey,
  deleteStudyNote,
  deleteTutorThread,
  fetchStudyNotes,
  fetchTutorThreads,
  getTutorSourceLabel,
  inferStudyNoteTag,
  saveStudyNote,
  saveTutorThread,
} from './utils/tutorClient'
import { playNaturalSpeech, setActiveSpeechPlaybackRate } from './utils/ttsPlayer'
import {
  applySrsRating,
  deleteCustomVideo,
  getAiAssistantLabel,
  GROUP_COLORS,
  loadCompletedSlices,
  loadCustomVideoDataset,
  loadCustomVideosMeta,
  loadPlaybackPrefs,
  loadSettings,
  loadWordbook,
  loadWordGroups,
  resolveNextActiveVideoAfterDelete,
  saveCompletedSlices,
  saveCustomVideo,
  savePlaybackPrefs,
  saveSettings,
  saveWordbook,
  saveWordGroups,
  type ReviewRating,
} from './utils/storage'

import { YOUTUBE_SPEED_OPTIONS } from './utils/playbackRate'

type LeftTab = 'slices' | 'expressions' | 'wordbook' | 'notes'

const CATEGORY_META: Record<ExpressionCategory, { label: string; cls: string }> = {
  idiom: { label: '习语', cls: 'cat-idiom' },
  phrasal: { label: '动词短语', cls: 'cat-phrasal' },
  tech: { label: '工程高频', cls: 'cat-tech' },
  slang: { label: '硅谷口语', cls: 'cat-slang' },
}

const SPEEDS = YOUTUBE_SPEED_OPTIONS

function extractClickableWords(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const matches = text.match(/[A-Za-z][A-Za-z'-]{1,}/g) || []
  for (const raw of matches) {
    const cleaned = raw.replace(/^['-]+|['-]+$/g, '')
    if (cleaned.length < 2) continue
    const key = cleaned.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(cleaned)
    }
  }
  return out
}

function renderHighlightedText(
  seg: Segment,
  exprMap: Map<string, ExpressionItem>,
  onPickExpr: (expr: ExpressionItem) => void
) {
  if (!seg.expressions.length) return seg.text

  const sorted = [...seg.expressions].sort((a, b) => b.length - a.length)
  const escaped = sorted.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const rx = new RegExp(`\\b(${escaped.join('|')})\\b`, 'gi')

  const parts: Array<{ text: string; expr?: ExpressionItem }> = []
  let last = 0
  let m: RegExpExecArray | null
  while ((m = rx.exec(seg.text)) !== null) {
    if (m.index > last) parts.push({ text: seg.text.slice(last, m.index) })
    const matched = m[0]
    const expr = exprMap.get(matched.toLowerCase())
    parts.push({ text: matched, expr })
    last = m.index + matched.length
  }
  if (last < seg.text.length) parts.push({ text: seg.text.slice(last) })

  return parts.map((p, idx) =>
    p.expr ? (
      <button
        key={idx}
        type="button"
        className={`inline-expr ${CATEGORY_META[p.expr.category].cls}`}
        onClick={(e) => {
          e.stopPropagation()
          onPickExpr(p.expr!)
        }}
        title={`${p.expr.zh} — 点击查看全片上下文`}
      >
        {p.text}
      </button>
    ) : (
      <span key={idx}>{p.text}</span>
    )
  )
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings())
  const [wordGroups, setWordGroups] = useState<CustomWordGroup[]>(() => loadWordGroups())

  const [builtinVideos, setBuiltinVideos] = useState<VideoMeta[]>([])
  const [customVideos, setCustomVideos] = useState<VideoMeta[]>(() => loadCustomVideosMeta())
  const [activeVideoId, setActiveVideoId] = useState<string>('')
  const [reloadNonce, setReloadNonce] = useState<number>(0)
  const [dataset, setDataset] = useState<VideoDataset | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [apiStatus, setApiStatus] = useState<'checking' | 'ready' | 'unavailable'>('checking')
  const [apiRetryCount, setApiRetryCount] = useState(0)
  const [catalogNonce, setCatalogNonce] = useState(0)
  const [storageError, setStorageError] = useState<string | null>(null)
  const [demoPlaying, setDemoPlaying] = useState(false)

  const [libraryOpen, setLibraryOpen] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [dialogueOpen, setDialogueOpen] = useState(false)

  const [leftTab, setLeftTab] = useState<LeftTab>('slices')
  const [activeSliceId, setActiveSliceId] = useState<string>('')
  const [activeSegId, setActiveSegId] = useState<string>('')

  const [playbackRate, setPlaybackRate] = useState<number>(() => loadPlaybackPrefs().playbackRate)
  const [loopMode, setLoopMode] = useState<LoopMode>(() => loadPlaybackPrefs().loopMode)
  const [blindMode, setBlindMode] = useState<boolean>(() => loadPlaybackPrefs().blindMode)
  const [revealedSegIds, setRevealedSegIds] = useState<Record<string, boolean>>({})
  const [isPlaying, setIsPlaying] = useState<boolean>(false)
  const [preferLocalMedia, setPreferLocalMedia] = useState<boolean>(true)
  const [currentTime, setCurrentTime] = useState<number>(0)
  const [dubCountdown, setDubCountdown] = useState<number | null>(null)
  const [dubOverlayBanner, setDubOverlayBanner] = useState<{
    kind: 'recording' | 'dub-playing'
    text: string
    progressPct?: number
    isEndingSoon?: boolean
    isOvertime?: boolean
  } | null>(null)
  const [dubRecordingState, setDubRecordingState] = useState<
    (DubCountdownState & { scope: DubScope }) | null
  >(null)

  const [inspected, setInspected] = useState<InspectedTerm | null>(null)
  const [inspectorMode, setInspectorMode] = useState<InspectorMode>({ kind: 'following' })
  const [noteInput, setNoteInput] = useState('')
  const [savedToast, setSavedToast] = useState<string | null>(null)

  // Interactive Local-LLM Tutor & Persistent Study Notes (Phase 1 + Phase 2)
  const [tutorThreads, setTutorThreads] = useState<TutorThread[]>([])
  const [studyNotes, setStudyNotes] = useState<StudyNote[]>([])
  const [tutorTabActive, setTutorTabActive] = useState(false)
  const [tutorViewMode, setTutorViewMode] = useState<TutorViewMode>('inline')
  const [tutorDrawerWidth, setTutorDrawerWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('echolab_tutor_drawer_width'))
      if (Number.isFinite(saved) && saved >= 420 && saved <= 960) return saved
    } catch {
      // ignore
    }
    return 560
  })
  const [tutorQuoteOverride, setTutorQuoteOverride] = useState<{
    quote?: string
    sourceKind: TutorSourceKind
    segId?: string
  } | null>(null)
  const [pendingTutorRequest, setPendingTutorRequest] = useState<PendingTutorRequest | null>(null)
  const tutorReqCounterRef = useRef(0)

  const startResizeTutorDrawer = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      const startX = e.clientX
      const startW = tutorDrawerWidth
      const onMove = (ev: MouseEvent) => {
        const delta = startX - ev.clientX
        const nextW = Math.max(420, Math.min(Math.min(960, window.innerWidth - 60), startW + delta))
        setTutorDrawerWidth(nextW)
      }
      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        setTutorDrawerWidth((cur) => {
          try {
            localStorage.setItem('echolab_tutor_drawer_width', String(Math.round(cur)))
          } catch {
            // ignore
          }
          return cur
        })
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [tutorDrawerWidth]
  )

  const [exprFilter, setExprFilter] = useState<ExpressionCategory | 'all'>('all')
  const [exprSearch, setExprSearch] = useState('')
  const [sliceSearch, setSliceSearch] = useState('')

  const [wordbook, setWordbook] = useState<WordbookEntry[]>(() => loadWordbook())
  const [wbGroupFilter, setWbGroupFilter] = useState<string>('all')
  const [saveGroup, setSaveGroup] = useState<string>(() => loadWordGroups()[0]?.id || 'idioms')
  const [inlineNewGroup, setInlineNewGroup] = useState('')
  const [showInlineNewGroup, setShowInlineNewGroup] = useState(false)

  const [completedSlices, setCompletedSlices] = useState<Record<string, boolean>>(() =>
    loadCompletedSlices()
  )
  const [aiSliceIdioms, setAiSliceIdioms] = useState<AiDiscoveredExpression[]>([])
  const [miningSliceIdioms, setMiningSliceIdioms] = useState(false)
  const [miningSliceErr, setMiningSliceErr] = useState<string | null>(null)
  const [videoAiBundle, setVideoAiBundle] = useState<VideoAiBundle | null>(null)
  const [preloadPaused, setPreloadPaused] = useState(false)
  const [preloadFullVideo, setPreloadFullVideo] = useState(false)
  const [preloadForceDemo, setPreloadForceDemo] = useState(false)
  const [preloadNonce, setPreloadNonce] = useState(0)
  const [preloadStatus, setPreloadStatus] = useState<{
    running: boolean
    yielding: boolean
    doneSlices: number
    targetSlices: number
    activeSliceId: string | null
    currentLabel: string
    etaText: string
    stepStartedAt: number | null
    lastError: string | null
  }>({
    running: false,
    yielding: false,
    doneSlices: 0,
    targetSlices: 0,
    activeSliceId: null,
    currentLabel: '',
    etaText: '',
    stepStartedAt: null,
    lastError: null,
  })
  const [preloadElapsedSec, setPreloadElapsedSec] = useState(0)

  // Live 1-second heartbeat while a background AI step is active so the user can always see it ticking
  useEffect(() => {
    if (!preloadStatus.running || !preloadStatus.stepStartedAt) {
      setPreloadElapsedSec(0)
      return
    }
    const update = () => {
      setPreloadElapsedSec(Math.max(0, Math.floor((Date.now() - preloadStatus.stepStartedAt!) / 1000)))
    }
    update()
    const id = window.setInterval(update, 1000)
    return () => window.clearInterval(id)
  }, [preloadStatus.running, preloadStatus.stepStartedAt])

  const currentAiProfile = useMemo(
    () => makeAiProfileMeta(settings),
    [
      settings.aiProvider,
      settings.aiBaseUrl,
      settings.aiModel,
      settings.aiLanguageMode,
      settings.targetSliceSeconds,
    ]
  )
  const assistantName = getAiAssistantLabel(settings)

  const playerRef = useRef<YouTubePlayerHandle | null>(null)
  const rangeEndCallbackRef = useRef<(() => void) | null>(null)
  const lastPlayerTimeRef = useRef<number>(-1)
  const seekGuardUntilRef = useRef<number>(0)
  const segRowRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const videoLoadGuardRef = useRef(createLatestRequestGuard())
  const sliceMineGuardRef = useRef(createLatestRequestGuard())
  const sliceMineAbortRef = useRef<AbortController | null>(null)

  const allVideos = useMemo(() => {
    const map = new Map<string, VideoMeta>()
    builtinVideos.forEach((v) => map.set(v.id, v))
    customVideos.forEach((v) => map.set(v.id, v))
    return Array.from(map.values())
  }, [builtinVideos, customVideos])

  const activeVideoMeta = useMemo(
    () => allVideos.find((v) => v.id === (dataset?.id || activeVideoId)) ?? null,
    [allVideos, dataset?.id, activeVideoId]
  )

  const masteredGroupId = useMemo(
    () => wordGroups.find((g) => g.isMastered)?.id || 'mastered',
    [wordGroups]
  )

  const firstActiveGroupId = useMemo(
    () => wordGroups.find((g) => !g.isMastered)?.id || wordGroups[0]?.id || 'idioms',
    [wordGroups]
  )

  const wordbookTermSet = useMemo(() => {
    const s = new Set<string>()
    wordbook.forEach((w) => s.add(w.term.toLowerCase()))
    return s
  }, [wordbook])

  // Load built-in video catalog (supports ?video=<id> deep-link from Chrome Companion Extension)
  useEffect(() => {
    let cancelled = false
    const requestedVideoId = (() => {
      try {
        const id = new URLSearchParams(window.location.search).get('video')?.trim() || ''
        return /^[A-Za-z0-9_-]{2,64}$/.test(id) ? id : ''
      } catch {
        return ''
      }
    })()

    fetch('/data/videos.json')
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return (await r.json()) as { videos?: VideoMeta[] }
      })
      .then((data) => {
        if (cancelled) return
        setApiStatus('ready')
        setApiRetryCount(0)
        const list = Array.isArray(data.videos) ? data.videos : []
        setBuiltinVideos(list)
        if (requestedVideoId) {
          setActiveVideoId(requestedVideoId)
          return
        }
        if (list.length > 0) {
          setActiveVideoId((prev) => prev || list[0].id)
        } else {
          const customs = loadCustomVideosMeta()
          if (customs.length > 0) {
            setActiveVideoId((prev) => prev || customs[0].id)
          } else {
            setActiveVideoId((prev) => prev || 'demo-welcome')
          }
        }
      })
      .catch(() => {
        if (cancelled) return
        const customs = loadCustomVideosMeta()
        if (customs.length > 0) {
          setApiStatus('ready')
          setActiveVideoId((prev) => prev || customs[0].id)
          return
        }
        // Backend API is starting or restarting — show friendly auto-reconnect page instead of blank/error!
        setApiStatus('unavailable')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [catalogNonce])

  // Auto-poll /api/health every 2s whenever the local API server is starting or restarting
  useEffect(() => {
    if (apiStatus !== 'unavailable') return
    let cancelled = false
    const checkHealth = async () => {
      try {
        const res = await fetch('/api/health')
        if (!cancelled && res.ok) {
          setApiStatus('checking')
          setLoading(true)
          setCatalogNonce((n) => n + 1)
          return
        }
      } catch {
        // still booting
      }
      if (!cancelled) {
        setApiRetryCount((c) => c + 1)
      }
    }
    const timer = window.setInterval(() => void checkHealth(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [apiStatus])

  // Load active video dataset with AbortController + generation guard (P1-03)
  useEffect(() => {
    if (!activeVideoId) return
    const token = videoLoadGuardRef.current.next()
    const controller = new AbortController()
    lastPlayerTimeRef.current = -1
    setLoading(true)
    setLoadError(null)

    const customDs = loadCustomVideoDataset(activeVideoId)
    const loader: Promise<VideoDataset> = customDs
      ? Promise.resolve(customDs)
      : fetch(`/data/${encodeURIComponent(activeVideoId)}.json`, { signal: controller.signal }).then(
          async (r) => {
            if (!r.ok) throw new Error(`无法加载视频数据 (${activeVideoId}, HTTP ${r.status})`)
            return (await r.json()) as VideoDataset
          }
        )

    loader
      .then((ds) => {
        if (controller.signal.aborted || !videoLoadGuardRef.current.isCurrent(token)) return
        setDataset(ds)
        const meta = allVideos.find((v) => v.id === activeVideoId)
        const defaultIdx = meta?.recommendedStartSlice ?? 0
        const sl = ds.slices[defaultIdx] ?? ds.slices[0]
        if (sl) {
          setActiveSliceId(sl.id)
          setActiveSegId(sl.segmentIds[0] ?? '')
        }
        setInspectorMode({ kind: 'following' })
        setInspected(null)
        setLoading(false)
      })
      .catch((err) => {
        if (controller.signal.aborted || !videoLoadGuardRef.current.isCurrent(token)) return
        if (activeVideoId === 'demo-welcome') {
          setDataset(null)
          setLoadError(null)
        } else {
          setLoadError(err instanceof Error ? err.message : '加载视频字幕数据失败')
        }
        setLoading(false)
      })

    return () => {
      controller.abort()
    }
  }, [activeVideoId, reloadNonce])

  // P0-03: Surface storage write failures (e.g., QuotaExceededError) loudly instead of swallowing
  useEffect(() => {
    const res = saveWordbook(wordbook)
    if (!res.ok && res.error) setStorageError(res.error)
  }, [wordbook])

  useEffect(() => {
    const res = saveWordGroups(wordGroups)
    if (!res.ok && res.error) setStorageError(res.error)
  }, [wordGroups])

  useEffect(() => {
    const res = saveSettings(settings)
    if (!res.ok && res.error) setStorageError(res.error)
  }, [settings])

  useEffect(() => {
    const res = saveCompletedSlices(completedSlices)
    if (!res.ok && res.error) setStorageError(res.error)
  }, [completedSlices])

  // Persist active loop mode (off/sentence/slice), blind mode, and user-chosen speed (default 1x) across refreshes
  useEffect(() => {
    savePlaybackPrefs({ loopMode, blindMode, playbackRate })
  }, [loopMode, blindMode, playbackRate])

  // P1-02: Toggling loop mode immediately cancels any conflicting one-shot range mid-playback
  useEffect(() => {
    playerRef.current?.clearOneShot()
  }, [loopMode])

  // Pre-warm local Ollama model in unified memory (keep_alive: 30m) so first AI click has 0s cold-load delay
  useEffect(() => {
    if (!settings.aiEnabled || settings.aiProvider !== 'ollama') return
    void warmupLocalAiModel(settings)
  }, [settings.aiEnabled, settings.aiProvider, settings.aiBaseUrl, settings.aiModel])

  // Load persisted SQLite AI bundle for active video (contains all models & slice durations isolated)
  useEffect(() => {
    if (!activeVideoId) {
      setVideoAiBundle(null)
      return
    }
    setPreloadFullVideo(false)
    setPreloadForceDemo(false)
    const isCustom = customVideos.some((v) => v.id === activeVideoId)
    if (isCustom) {
      setVideoAiBundle(null)
      return
    }
    const ctrl = new AbortController()
    fetchVideoAiBundle(activeVideoId, ctrl.signal).then((bundle) => {
      if (!ctrl.signal.aborted) setVideoAiBundle(bundle)
    })
    return () => ctrl.abort()
  }, [activeVideoId, reloadNonce])

  const applyAiItemToBundleState = useCallback(
    (
      videoId: string,
      profileKey: string,
      itemType: 'slice_idioms' | 'term' | 'sentence',
      itemKey: string,
      payload: AiDiscoveredExpression[] | AiTermAnalysis | AiSentenceAnalysis,
      summary?: AiBundleSummary | null
    ) => {
      setVideoAiBundle((prev) => {
        const base: VideoAiBundle =
          prev && prev.videoId === videoId ? prev : { videoId, profiles: {} }
        const existingProf = base.profiles[profileKey]
        const fallbackSummary: AiBundleSummary = existingProf?.summary ?? {
          profileKey,
          provider: currentAiProfile.provider,
          model: currentAiProfile.model,
          languageMode: currentAiProfile.languageMode,
          sliceSeconds: currentAiProfile.sliceSeconds,
          slicesMined: 0,
          termsAnalyzed: 0,
          sentencesAnalyzed: 0,
          updatedAt: Date.now(),
        }
        const nextProf = {
          summary: summary ?? fallbackSummary,
          sliceIdioms: { ...(existingProf?.sliceIdioms ?? {}) },
          termAnalyses: { ...(existingProf?.termAnalyses ?? {}) },
          sentenceAnalyses: { ...(existingProf?.sentenceAnalyses ?? {}) },
        }
        if (itemType === 'slice_idioms') {
          nextProf.sliceIdioms[itemKey] = payload as AiDiscoveredExpression[]
        } else if (itemType === 'term') {
          nextProf.termAnalyses[itemKey] = payload as AiTermAnalysis
        } else {
          nextProf.sentenceAnalyses[itemKey] = payload as AiSentenceAnalysis
        }
        return {
          videoId,
          profiles: { ...base.profiles, [profileKey]: nextProf },
        }
      })

      if (summary) {
        setBuiltinVideos((prev) =>
          prev.map((v) => {
            if (v.id !== videoId) return v
            const others = (v.aiBundles || []).filter((b) => b.profileKey !== summary.profileKey)
            return { ...v, aiBundles: [summary, ...others] }
          })
        )
      }
    },
    [currentAiProfile]
  )

  const segMap = useMemo(() => {
    const m = new Map<string, Segment>()
    dataset?.segments.forEach((s) => m.set(s.id, s))
    return m
  }, [dataset])

  const exprMap = useMemo(() => {
    const m = new Map<string, ExpressionItem>()
    dataset?.expressions.forEach((e) => m.set(e.term.toLowerCase(), e))
    return m
  }, [dataset])

  const effectiveSlices = useMemo(() => {
    if (!dataset) return []
    const targetSec = Math.max(30, Math.min(1800, Math.round(settings.targetSliceSeconds || 120)))
    if (targetSec === 120 && dataset.slices.length > 0) {
      return dataset.slices
    }
    return buildSlicesFromSegments(dataset.segments, targetSec, `slice-${targetSec}s`)
  }, [dataset, settings.targetSliceSeconds])

  const activeSlice = useMemo(() => {
    if (!effectiveSlices.length) return null
    const byId = effectiveSlices.find((s) => s.id === activeSliceId)
    if (byId) return byId
    if (activeSegId) {
      const bySeg = effectiveSlices.find((s) => s.segmentIds.includes(activeSegId))
      if (bySeg) return bySeg
    }
    return effectiveSlices[0]
  }, [effectiveSlices, activeSliceId, activeSegId])

  const sliceSegments = useMemo(() => {
    if (!activeSlice) return []
    return activeSlice.segmentIds.map((id) => segMap.get(id)).filter(Boolean) as Segment[]
  }, [activeSlice, segMap])

  const activeSegment = useMemo(() => segMap.get(activeSegId) ?? sliceSegments[0] ?? null, [
    segMap,
    activeSegId,
    sliceSegments,
  ])

  const activeLoopRange = useMemo(
    () => resolveActiveLoopRange(loopMode, activeSegment, activeSlice),
    [loopMode, activeSegment, activeSlice]
  )

  const sliceExpressions = useMemo(() => {
    const seen = new Set<string>()
    const list: ExpressionItem[] = []
    sliceSegments.forEach((s) => {
      s.expressions.forEach((t) => {
        const key = t.toLowerCase()
        if (!seen.has(key)) {
          seen.add(key)
          const item = exprMap.get(key)
          if (item) list.push(item)
        }
      })
    })
    return list
  }, [sliceSegments, exprMap])

  const activeSegmentExpressions = useMemo(() => {
    if (!activeSegment) return []
    const seen = new Set<string>()
    const list: ExpressionItem[] = []
    activeSegment.expressions.forEach((t) => {
      const key = t.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        const item = exprMap.get(key)
        if (item) list.push(item)
      }
    })
    // Also surface any AI-mined slice idioms that appear inside this active sentence
    if (dataset && aiSliceIdioms.length > 0) {
      const segTextLow = activeSegment.text.toLowerCase()
      for (const aiEx of aiSliceIdioms) {
        const key = aiEx.term.toLowerCase()
        if (!seen.has(key) && segTextLow.includes(key)) {
          seen.add(key)
          const rx = new RegExp(`\\b${aiEx.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
          const occSegs = dataset.segments.filter((s) => rx.test(s.text)).slice(0, 30)
          const base = occSegs.length ? occSegs : [activeSegment]
          list.push({
            term: aiEx.term,
            category: aiEx.category,
            zh: aiEx.zh,
            en: aiEx.en,
            count: base.length,
            occurrences: base.map((s) => ({
              segId: s.id,
              ts: s.ts,
              start: s.start,
              speaker: s.speaker,
              chapter: s.chapter,
              text: s.text,
            })),
          })
        }
      }
    }
    return list
  }, [activeSegment, exprMap, dataset, aiSliceIdioms])

  const sliceReferenceText = useMemo(
    () => sliceSegments.map((s) => `${s.speaker}: ${s.text}`).join('\n'),
    [sliceSegments]
  )

  const surroundingContext = useMemo(() => {
    if (!activeSegment || !sliceSegments.length) return ''
    const idx = sliceSegments.findIndex((s) => s.id === activeSegment.id)
    if (idx === -1) return ''
    return sliceSegments
      .slice(Math.max(0, idx - 1), Math.min(sliceSegments.length, idx + 2))
      .map((s) => s.text)
      .join(' ')
  }, [activeSegment, sliceSegments])

  // Load AI-mined slice idioms from SQLite multi-model bundle (with offline fallback) or localStorage
  useEffect(() => {
    sliceMineGuardRef.current.invalidate()
    sliceMineAbortRef.current?.abort()
    setMiningSliceIdioms(false)
    setMiningSliceErr(null)

    if (!dataset || !activeSlice) {
      setAiSliceIdioms([])
      return
    }
    const allowOfflineFallback = !settings.aiEnabled || dataset.id === 'demo-welcome'
    const fromBundle = resolveSliceIdiomsFromBundle(
      videoAiBundle,
      currentAiProfile.profileKey,
      activeSlice.id,
      allowOfflineFallback
    )
    if (fromBundle) {
      setAiSliceIdioms(fromBundle.value)
      return
    }
    const slicePlainText = sliceSegments.map((s) => s.text).join(' ')
    const cached = getCachedSliceIdioms(dataset.id, activeSlice.id, settings, slicePlainText)
    if (cached) {
      setAiSliceIdioms(cached)
      return
    }
    setAiSliceIdioms([])

    // When background preloader is enabled, it already handles slice mining cleanly without double-calling Ollama
    if (
      settings.aiAutoPreload ||
      !settings.aiEnabled ||
      !settings.aiAutoMineSlice ||
      sliceExpressions.length >= 2 ||
      sliceSegments.length === 0
    ) {
      return
    }

    const token = sliceMineGuardRef.current.next()
    const controller = new AbortController()
    sliceMineAbortRef.current = controller
    const targetVideoId = dataset.id
    const targetSliceId = activeSlice.id
    const targetSettings = settings
    const targetProfile = currentAiProfile

    setMiningSliceIdioms(true)
    mineSliceIdiomsWithAi({
      settings: targetSettings,
      sliceText: slicePlainText,
      existingTerms: sliceExpressions.map((e) => e.term),
      signal: controller.signal,
    })
      .then(async (items) => {
        saveCachedSliceIdioms(targetVideoId, targetSliceId, items, targetSettings, slicePlainText)
        const summary = await saveVideoAiItem({
          videoId: targetVideoId,
          profile: targetProfile,
          itemType: 'slice_idioms',
          itemKey: targetSliceId,
          contentHash: hashTextContent(slicePlainText),
          payload: items,
        })
        applyAiItemToBundleState(
          targetVideoId,
          targetProfile.profileKey,
          'slice_idioms',
          targetSliceId,
          items,
          summary
        )
        if (!controller.signal.aborted && sliceMineGuardRef.current.isCurrent(token)) {
          setAiSliceIdioms(items)
        }
        if (items.length > 0) {
          void upsertDiscoveredExpressions({
            entries: items,
            sourceText: slicePlainText,
            videoId: targetVideoId,
            model: targetSettings.aiModel,
          })
        }
      })
      .catch(() => {
        // Silent fallback on auto-mine; user can still click manual button to see error details
      })
      .finally(() => {
        if (sliceMineGuardRef.current.isCurrent(token)) {
          setMiningSliceIdioms(false)
        }
      })

    return () => {
      controller.abort()
    }
  }, [
    dataset?.id,
    activeSlice?.id,
    videoAiBundle,
    currentAiProfile.profileKey,
    settings.aiEnabled,
    settings.aiAutoPreload,
    settings.aiAutoMineSlice,
    settings.aiProvider,
    settings.aiBaseUrl,
    settings.aiModel,
    sliceExpressions.length,
    sliceSegments.length,
    applyAiItemToBundleState,
  ])

  // Preemptible single-concurrency background AI preloader (writes incrementally to SQLite per profile)
  const bundleRef = useRef<VideoAiBundle | null>(null)
  bundleRef.current = videoAiBundle

  useEffect(() => {
    const isCustom = dataset ? customVideos.some((v) => v.id === dataset.id) : true
    const skipDemo = dataset?.id === 'demo-welcome' && !preloadForceDemo
    if (
      !dataset ||
      isCustom ||
      skipDemo ||
      !settings.aiEnabled ||
      !settings.aiAutoPreload ||
      preloadPaused ||
      effectiveSlices.length === 0
    ) {
      setPreloadStatus((prev) =>
        prev.running || prev.yielding || prev.activeSliceId
          ? {
              ...prev,
              running: false,
              yielding: false,
              activeSliceId: null,
              currentLabel: '',
              etaText: '',
            }
          : prev
      )
      return
    }

    const activeIdx = Math.max(
      0,
      effectiveSlices.findIndex((s) => s.id === activeSlice?.id)
    )
    const windowSize =
      preloadFullVideo || settings.aiPreloadWindowSlices <= 0
        ? effectiveSlices.length
        : Math.min(effectiveSlices.length, settings.aiPreloadWindowSlices)

    // Order slices starting from current active slice, wrapping around only if full-video mode
    const targetSlices = preloadFullVideo
      ? [...effectiveSlices.slice(activeIdx), ...effectiveSlices.slice(0, activeIdx)]
      : effectiveSlices.slice(activeIdx, activeIdx + windowSize)

    const targetVideoId = dataset.id
    const targetTitle = dataset.title
    const targetSettings = settings
    const targetProfile = currentAiProfile

    let cancelled = false
    let stepAbort: AbortController | null = null
    let consecutiveFailures = 0
    const MAX_CONSECUTIVE_FAILURES = 3
    const CLIENT_STEP_TIMEOUT_MS = 95_000
    // Rolling EMA of single LLM call latency (honest 12s baseline for local 9B, adapts after 1st real call)
    let avgCallMs = 12_000
    let measuredCalls = 0

    const recordCallDuration = (elapsedMs: number) => {
      if (elapsedMs < 300 || elapsedMs > 90_000) return
      avgCallMs = measuredCalls === 0 ? elapsedMs : Math.round(avgCallMs * 0.65 + elapsedMs * 0.35)
      measuredCalls += 1
    }

    const createTimedStepController = (): { ctrl: AbortController; clear: () => void } => {
      const ctrl = new AbortController()
      stepAbort = ctrl
      const watchdog = window.setTimeout(() => ctrl.abort(), CLIENT_STEP_TIMEOUT_MS)
      return {
        ctrl,
        clear: () => {
          window.clearTimeout(watchdog)
          if (stepAbort === ctrl) stepAbort = null
        },
      }
    }

    const completedSliceIds = new Set<string>()
    const countSavedSlicesInTarget = (): number => {
      const prof = bundleRef.current?.profiles?.[targetProfile.profileKey]
      if (prof) {
        for (const s of targetSlices) {
          if (s.id in prof.sliceIdioms) completedSliceIds.add(s.id)
        }
      }
      return completedSliceIds.size
    }

    const estimateRemainingCalls = (fromIdx: number): number => {
      const prof = bundleRef.current?.profiles?.[targetProfile.profileKey]
      let calls = 0
      for (let idx = fromIdx; idx < targetSlices.length; idx += 1) {
        const s = targetSlices[idx]
        if (!prof || !(s.id in prof.sliceIdioms)) calls += 1
        if (shouldDeepDiveSliceInBackground(idx, preloadFullVideo)) {
          const leadId = s.segmentIds[0]
          if (leadId && !prof?.sentenceAnalyses?.[leadId]) calls += 1
          // Estimate up to 2 key term deep-dives for immediate learning window slices
          if (!prof || !(s.id in prof.sliceIdioms)) calls += 2
        }
      }
      return calls
    }

    const waitWhileInteractiveBusy = async () => {
      if (cancelled || !isInteractiveAiBusy()) return
      setPreloadStatus((prev) => ({
        ...prev,
        running: true,
        yielding: true,
        activeSliceId: null,
        doneSlices: countSavedSlicesInTarget(),
        targetSlices: targetSlices.length,
        currentLabel: `${assistantName}正在精讲，稍后继续备课…`,
        lastError: null,
      }))
      await waitForInteractiveAiIdle(() => cancelled, 800)
      if (!cancelled) {
        setPreloadStatus((prev) => ({
          ...prev,
          yielding: false,
          currentLabel: prev.yielding ? `${assistantName}恢复后台备课…` : prev.currentLabel,
        }))
      }
    }

    /**
     * Handles single-step failures resiliently:
     * - If interrupted by foreground click -> wait for GPU and signal caller to continue
     * - If transient timeout / JSON parse error / preemption -> cool down 1.5s and skip just this item
     * - Only abort the whole queue after MAX_CONSECUTIVE_FAILURES in a row (Ollama genuinely offline)
     */
    const handleStepError = async (err: unknown, total: number): Promise<'continue' | 'stop'> => {
      if (cancelled) return 'stop'
      if (isInteractiveAiBusy()) {
        await waitWhileInteractiveBusy()
        return cancelled ? 'stop' : 'continue'
      }
      consecutiveFailures += 1
      const errMsg = err instanceof Error ? err.message : String(err || '模型调用失败')
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        setPreloadStatus({
          running: false,
          yielding: false,
          doneSlices: countSavedSlicesInTarget(),
          targetSlices: total,
          activeSliceId: null,
          currentLabel: '',
          etaText: '',
          stepStartedAt: null,
          lastError: `连续 ${MAX_CONSECUTIVE_FAILURES} 次失败已暂停（${errMsg.slice(0, 48)}），可点下方重试`,
        })
        return 'stop'
      }
      // Transient hiccup (single timeout / parse error / tab preemption): wait briefly and keep going!
      setPreloadStatus((prev) => ({
        ...prev,
        running: true,
        yielding: false,
        activeSliceId: null,
        stepStartedAt: null,
        currentLabel: `单步重试中 (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}) · ${errMsg.slice(0, 26)}`,
      }))
      await new Promise((r) => window.setTimeout(r, 1500))
      return cancelled ? 'stop' : 'continue'
    }

    const unsubInteractive = subscribeInteractiveAiBusy((busy) => {
      if (busy && stepAbort) {
        stepAbort.abort()
      }
    })

    const runQueue = async () => {
      // Short settle delay when user rapidly switches slices/models
      await new Promise((r) => window.setTimeout(r, 900))
      if (cancelled) return

      const total = targetSlices.length
      setPreloadStatus((prev) => ({ ...prev, lastError: null }))

      for (let sliceIdx = 0; sliceIdx < targetSlices.length; sliceIdx += 1) {
        const sl = targetSlices[sliceIdx]
        if (cancelled) return
        const segs = sl.segmentIds.map((id) => segMap.get(id)).filter(Boolean) as Segment[]
        if (segs.length === 0) continue

        const slicePlainText = segs.map((s) => s.text).join(' ')
        const staticExprs: ExpressionItem[] = []
        const seenExpr = new Set<string>()
        for (const s of segs) {
          for (const t of s.expressions) {
            const k = t.toLowerCase()
            if (!seenExpr.has(k)) {
              seenExpr.add(k)
              const ex = exprMap.get(k)
              if (ex) staticExprs.push(ex)
            }
          }
        }

        // Step A: Mine hidden slice idioms if not yet saved for this profile
        let existingProf = bundleRef.current?.profiles?.[targetProfile.profileKey]
        let minedItems: AiDiscoveredExpression[] = existingProf?.sliceIdioms?.[sl.id] ?? []

        if (!existingProf || !(sl.id in existingProf.sliceIdioms)) {
          await waitWhileInteractiveBusy()
          if (cancelled) return
          // Re-check bundle in case the foreground interactive action just finished this exact slice!
          existingProf = bundleRef.current?.profiles?.[targetProfile.profileKey]
          if (existingProf && sl.id in existingProf.sliceIdioms) {
            minedItems = existingProf.sliceIdioms[sl.id] ?? []
          } else {
            setPreloadStatus({
              running: true,
              yielding: false,
              doneSlices: countSavedSlicesInTarget(),
              targetSlices: total,
              activeSliceId: sl.id,
              currentLabel: `切分 ${sl.startTs} · 提取地道表达`,
              etaText: formatPreloadEta(estimateRemainingCalls(sliceIdx), avgCallMs),
              stepStartedAt: Date.now(),
              lastError: null,
            })
            const step = createTimedStepController()
            const t0 = Date.now()
            try {
              minedItems = await mineSliceIdiomsWithAi({
                settings: targetSettings,
                sliceText: slicePlainText,
                existingTerms: staticExprs.map((e) => e.term),
                signal: step.ctrl.signal,
                priority: 'background',
              })
              if (cancelled) return
              recordCallDuration(Date.now() - t0)
              consecutiveFailures = 0
              saveCachedSliceIdioms(targetVideoId, sl.id, minedItems, targetSettings, slicePlainText)
              const summary = await saveVideoAiItem({
                videoId: targetVideoId,
                profile: targetProfile,
                itemType: 'slice_idioms',
                itemKey: sl.id,
                contentHash: hashTextContent(slicePlainText),
                payload: minedItems,
              })
              applyAiItemToBundleState(
                targetVideoId,
                targetProfile.profileKey,
                'slice_idioms',
                sl.id,
                minedItems,
                summary
              )
              completedSliceIds.add(sl.id)
              setPreloadStatus({
                running: true,
                yielding: false,
                doneSlices: Math.min(total, countSavedSlicesInTarget()),
                targetSlices: total,
                activeSliceId: null,
                currentLabel: shouldDeepDiveSliceInBackground(sliceIdx, preloadFullVideo)
                  ? `切分 ${sl.startTs} · 已存表达，准备精讲`
                  : `切分 ${sl.startTs} · 已存地道表达`,
                etaText: formatPreloadEta(estimateRemainingCalls(sliceIdx + 1), avgCallMs),
                stepStartedAt: null,
                lastError: null,
              })
              if (minedItems.length > 0) {
                void upsertDiscoveredExpressions({
                  entries: minedItems,
                  sourceText: slicePlainText,
                  videoId: targetVideoId,
                  model: targetSettings.aiModel,
                })
              }
            } catch (err) {
              const action = await handleStepError(err, total)
              if (action === 'stop') return
              existingProf = bundleRef.current?.profiles?.[targetProfile.profileKey]
              minedItems = existingProf?.sliceIdioms?.[sl.id] ?? []
            } finally {
              step.clear()
            }
          }
        }

        // Two-tier speed optimization:
        // Only run heavy lead-sentence + per-term deep-dives for the immediate learning window
        // (current slice + next slice). Distant full-video slices run 1-call fast idiom scan (5x faster!).
        if (shouldDeepDiveSliceInBackground(sliceIdx, preloadFullVideo)) {
          // Step B: Preheat the lead sentence of this slice so Sentence Spotlight opens at 0ms without clicking
          const leadSeg = segs[0]
          if (leadSeg && !cancelled) {
            const latestProfSent = bundleRef.current?.profiles?.[targetProfile.profileKey]
            if (!latestProfSent?.sentenceAnalyses?.[leadSeg.id]) {
              await waitWhileInteractiveBusy()
              if (cancelled) return
              if (!bundleRef.current?.profiles?.[targetProfile.profileKey]?.sentenceAnalyses?.[leadSeg.id]) {
                setPreloadStatus({
                  running: true,
                  yielding: false,
                  doneSlices: countSavedSlicesInTarget(),
                  targetSlices: total,
                  activeSliceId: null,
                  currentLabel: `切分 ${sl.startTs} · 预热首句整句拆解`,
                  etaText: formatPreloadEta(estimateRemainingCalls(sliceIdx), avgCallMs),
                  stepStartedAt: Date.now(),
                  lastError: null,
                })
                const step = createTimedStepController()
                const t0 = Date.now()
                try {
                  const sentRes = await analyzeSentenceWithAi({
                    settings: targetSettings,
                    videoTitle: targetTitle,
                    segId: leadSeg.id,
                    sentence: leadSeg.text,
                    surroundingContext: slicePlainText.slice(0, 600),
                    signal: step.ctrl.signal,
                    priority: 'background',
                  })
                  if (cancelled) return
                  recordCallDuration(Date.now() - t0)
                  consecutiveFailures = 0
                  saveCachedSentenceAnalysis(
                    targetVideoId,
                    leadSeg.id,
                    sentRes,
                    targetSettings,
                    leadSeg.text
                  )
                  const summary = await saveVideoAiItem({
                    videoId: targetVideoId,
                    profile: targetProfile,
                    itemType: 'sentence',
                    itemKey: leadSeg.id,
                    contentHash: hashTextContent(leadSeg.text),
                    payload: sentRes,
                  })
                  applyAiItemToBundleState(
                    targetVideoId,
                    targetProfile.profileKey,
                    'sentence',
                    leadSeg.id,
                    sentRes,
                    summary
                  )
                } catch (err) {
                  const action = await handleStepError(err, total)
                  if (action === 'stop') return
                } finally {
                  step.clear()
                }
              }
            }
          }

          // Step C: Deep-dive top 2 expressions/mined idioms in the immediate window for instant 0ms AI opens
          const candidates: Array<{ term: string; seg: Segment }> = []
          const seenCand = new Set<string>()
          for (const ex of staticExprs) {
            const k = ex.term.toLowerCase()
            if (seenCand.has(k)) continue
            const hostSeg = segs.find((s) => s.text.toLowerCase().includes(k)) ?? segs[0]
            seenCand.add(k)
            candidates.push({ term: ex.term, seg: hostSeg })
            if (candidates.length >= 2) break
          }
          if (candidates.length < 2) {
            for (const aiEx of minedItems) {
              const k = aiEx.term.toLowerCase()
              if (seenCand.has(k)) continue
              const hostSeg = segs.find((s) => s.text.toLowerCase().includes(k)) ?? segs[0]
              seenCand.add(k)
              candidates.push({ term: aiEx.term, seg: hostSeg })
              if (candidates.length >= 2) break
            }
          }

          for (let ci = 0; ci < candidates.length; ci += 1) {
            const cand = candidates[ci]
            if (cancelled) return
            const itemKey = makeTermBundleItemKey(cand.seg.id, cand.term)
            const latestProf = bundleRef.current?.profiles?.[targetProfile.profileKey]
            if (latestProf?.termAnalyses?.[itemKey]) continue

            await waitWhileInteractiveBusy()
            if (cancelled) return
            if (bundleRef.current?.profiles?.[targetProfile.profileKey]?.termAnalyses?.[itemKey]) {
              continue
            }
            setPreloadStatus({
              running: true,
              yielding: false,
              doneSlices: countSavedSlicesInTarget(),
              targetSlices: total,
              activeSliceId: null,
              currentLabel: `切分 ${sl.startTs} · 精讲 ${ci + 1}/${candidates.length}「${cand.term}」`,
              etaText: formatPreloadEta(estimateRemainingCalls(sliceIdx), avgCallMs),
              stepStartedAt: Date.now(),
              lastError: null,
            })
            const step = createTimedStepController()
            const t0 = Date.now()
            try {
              const res = await analyzeTermWithAi({
                settings: targetSettings,
                videoTitle: targetTitle,
                term: cand.term,
                sentence: cand.seg.text,
                surroundingContext: slicePlainText.slice(0, 600),
                signal: step.ctrl.signal,
                priority: 'background',
              })
              if (cancelled) return
              recordCallDuration(Date.now() - t0)
              consecutiveFailures = 0
              saveCachedTermAnalysis(
                targetVideoId,
                cand.seg.id,
                cand.term,
                res,
                targetSettings,
                cand.seg.text
              )
              const summary = await saveVideoAiItem({
                videoId: targetVideoId,
                profile: targetProfile,
                itemType: 'term',
                itemKey,
                contentHash: hashTextContent(cand.seg.text),
                payload: res,
              })
              applyAiItemToBundleState(
                targetVideoId,
                targetProfile.profileKey,
                'term',
                itemKey,
                res,
                summary
              )
            } catch (err) {
              const action = await handleStepError(err, total)
              if (action === 'stop') return
            } finally {
              step.clear()
            }
          }
        }

        const savedNow = countSavedSlicesInTarget()
        setPreloadStatus({
          running: savedNow < total,
          yielding: false,
          doneSlices: savedNow,
          targetSlices: total,
          activeSliceId: null,
          currentLabel: savedNow < total ? `已完成 ${savedNow}/${total} 段` : '',
          etaText: savedNow < total ? formatPreloadEta(estimateRemainingCalls(sliceIdx + 1), avgCallMs) : '',
          stepStartedAt: null,
          lastError: null,
        })
      }

      if (!cancelled) {
        const finalDone = countSavedSlicesInTarget()
        setPreloadStatus({
          running: false,
          yielding: false,
          doneSlices: finalDone,
          targetSlices: total,
          activeSliceId: null,
          currentLabel: '',
          etaText: '',
          stepStartedAt: null,
          lastError: null,
        })
      }
    }

    void runQueue()

    return () => {
      cancelled = true
      stepAbort?.abort()
      unsubInteractive()
      setPreloadStatus((prev) =>
        prev.running || prev.yielding || prev.activeSliceId
          ? {
              ...prev,
              running: false,
              yielding: false,
              activeSliceId: null,
              currentLabel: '',
              etaText: '',
              stepStartedAt: null,
            }
          : prev
      )
    }
  }, [
    dataset?.id,
    activeSlice?.id,
    effectiveSlices,
    currentAiProfile.profileKey,
    settings.aiEnabled,
    settings.aiAutoPreload,
    settings.aiPreloadWindowSlices,
    preloadPaused,
    preloadFullVideo,
    preloadForceDemo,
    preloadNonce,
    customVideos,
    segMap,
    exprMap,
    applyAiItemToBundleState,
  ])

  async function handleRegenerateCurrentProfile() {
    if (!dataset) return
    if (!settings.aiEnabled) {
      setSettingsOpen(true)
      return
    }
    const vid = dataset.id
    const profKey = currentAiProfile.profileKey
    const res = await deleteVideoAiProfile(vid, profKey)
    if (res.ok) {
      setVideoAiBundle((prev) => {
        if (!prev || prev.videoId !== vid) return prev
        const nextProfiles = { ...prev.profiles }
        delete nextProfiles[profKey]
        return { videoId: vid, profiles: nextProfiles }
      })
      if (res.summaries) {
        setBuiltinVideos((prev) =>
          prev.map((v) => (v.id === vid ? { ...v, aiBundles: res.summaries } : v))
        )
      }
    }
    setPreloadPaused(false)
    if (vid === 'demo-welcome') setPreloadForceDemo(true)
    setPreloadNonce((n) => n + 1)
    showToast(`已清空当前配置（${currentAiProfile.model}），正在后台重新生成（其他模型结果已保留）`)
  }

  async function handleMineSliceIdioms() {
    if (!dataset || !activeSlice || !sliceSegments.length) return
    if (!settings.aiEnabled) {
      setSettingsOpen(true)
      return
    }
    sliceMineAbortRef.current?.abort()
    const controller = new AbortController()
    sliceMineAbortRef.current = controller
    const token = sliceMineGuardRef.current.next()
    const targetVideoId = dataset.id
    const targetSliceId = activeSlice.id
    const targetSettings = settings
    const targetProfile = currentAiProfile
    const slicePlainText = sliceSegments.map((s) => s.text).join(' ')
    const releaseGpu = acquireInteractiveAiSlot()

    setMiningSliceIdioms(true)
    setMiningSliceErr(null)
    try {
      const items = await mineSliceIdiomsWithAi({
        settings: targetSettings,
        sliceText: slicePlainText,
        existingTerms: sliceExpressions.map((e) => e.term),
        signal: controller.signal,
      })
      saveCachedSliceIdioms(targetVideoId, targetSliceId, items, targetSettings, slicePlainText)
      const summary = await saveVideoAiItem({
        videoId: targetVideoId,
        profile: targetProfile,
        itemType: 'slice_idioms',
        itemKey: targetSliceId,
        contentHash: hashTextContent(slicePlainText),
        payload: items,
      })
      applyAiItemToBundleState(
        targetVideoId,
        targetProfile.profileKey,
        'slice_idioms',
        targetSliceId,
        items,
        summary
      )
      if (!controller.signal.aborted && sliceMineGuardRef.current.isCurrent(token)) {
        setAiSliceIdioms(items)
      }
      if (items.length > 0) {
        const prom = await upsertDiscoveredExpressions({
          entries: items,
          sourceText: slicePlainText,
          videoId: targetVideoId,
          model: targetSettings.aiModel,
        })
        if (prom.added > 0 && sliceMineGuardRef.current.isCurrent(token)) {
          showToast(`本机词库已自动沉淀 ${prom.added} 条新习语（共 ${prom.userCount} 条）`)
        }
      }
    } catch (e) {
      if (controller.signal.aborted || !sliceMineGuardRef.current.isCurrent(token)) return
      setMiningSliceErr(e instanceof Error ? e.message : String(e))
    } finally {
      releaseGpu()
      if (sliceMineGuardRef.current.isCurrent(token)) {
        setMiningSliceIdioms(false)
      }
    }
  }

  const dueReviewCount = useMemo(() => {
    const now = Date.now()
    return wordbook.filter((w) => w.group !== masteredGroupId && w.nextReviewAt <= now).length
  }, [wordbook, masteredGroupId])

  const showToast = useCallback((msg: string) => {
    setSavedToast(msg)
    window.setTimeout(() => setSavedToast(null), 2200)
  }, [])

  const upsertWordbookItem = useCallback(
    (item: {
      term: string
      group: string
      zh: string
      en: string
      phonetic?: string
      audioUrl?: string
      occurrences: ExpressionOccurrence[]
    }) => {
      if (!dataset) return
      const now = Date.now()
      const key = item.term.toLowerCase()
      const contexts = item.occurrences.slice(0, 6).map((o) => ({
        videoId: dataset.id,
        segId: o.segId,
        ts: o.ts,
        start: o.start,
        text: o.text,
      }))

      setWordbook((prev) => {
        const existing = prev.find((w) => w.term.toLowerCase() === key)
        if (existing) {
          return prev.map((w) =>
            w.id === existing.id
              ? {
                  ...w,
                  group: item.group,
                  zh: item.zh || w.zh,
                  en: item.en || w.en,
                  phonetic: item.phonetic || w.phonetic,
                  audioUrl: item.audioUrl || w.audioUrl,
                  contexts,
                }
              : w
          )
        }
        return [
          {
            id: `wb-${now}-${Math.random().toString(36).slice(2, 6)}`,
            term: item.term,
            group: item.group,
            phonetic: item.phonetic || '',
            audioUrl: item.audioUrl || '',
            zh: item.zh || '点击下方原句回听语境',
            en: item.en || '',
            contexts,
            addedAt: now,
            reviewCount: 0,
            intervalDays: 0,
            nextReviewAt: now,
          },
          ...prev,
        ]
      })
    },
    [dataset]
  )

  const triggerDictionaryLookup = useCallback(
    (term: string) => {
      if (settings.strictLocalMode) {
        setInspected((prev) =>
          prev && prev.term.toLowerCase() === term.toLowerCase()
            ? { ...prev, lookupLoading: false }
            : prev
        )
        return
      }
      setInspected((prev) =>
        prev && prev.term.toLowerCase() === term.toLowerCase()
          ? { ...prev, lookupLoading: true }
          : prev
      )
      lookupEnglishWord(term).then((res: DictionaryLookupResult | null) => {
        setInspected((prev) => {
          if (!prev || prev.term.toLowerCase() !== term.toLowerCase()) return prev
          const enDef =
            !prev.en && res
              ? `${res.partOfSpeech ? `(${res.partOfSpeech}) ` : ''}${res.definition}`
              : prev.en
          return {
            ...prev,
            phonetic: res?.phonetic || prev.phonetic,
            audioUrl: res?.audioUrl || prev.audioUrl,
            en: enDef,
            dictionary: res,
            lookupLoading: false,
          }
        })
      })
    },
    [settings.strictLocalMode]
  )

  const inspectExpression = useCallback(
    (expr: ExpressionItem, opts: { pin?: boolean } = { pin: true }) => {
      if (opts.pin !== false) setInspectorMode({ kind: 'pinned' })
      const existing = wordbook.find((w) => w.term.toLowerCase() === expr.term.toLowerCase())
      const shouldLookup = settings.autoDictionaryLookup && !settings.strictLocalMode
      setInspected({
        term: expr.term,
        category: expr.category,
        zh: existing?.zh || expr.zh,
        en: existing?.en || expr.en,
        phonetic: existing?.phonetic || '',
        audioUrl: existing?.audioUrl || '',
        occurrences: expr.occurrences,
        lookupLoading: shouldLookup,
        dictionary: null,
      })
      setNoteInput(existing?.zh || expr.zh)
      if (existing) setSaveGroup(existing.group)

      if (shouldLookup) {
        triggerDictionaryLookup(expr.term)
      }
    },
    [settings.autoDictionaryLookup, settings.strictLocalMode, wordbook, triggerDictionaryLookup]
  )

  // Mode 1: When Follow Mode is active (and NOT editing wordbook notes — P1-04),
  // sync right inspector automatically with the current sentence!
  useEffect(() => {
    if (!shouldAutoFollowSentence(inspectorMode) || !activeSegment) return
    if (activeSegmentExpressions.length > 0) {
      const target = activeSegmentExpressions[0]
      if (inspected?.term.toLowerCase() !== target.term.toLowerCase()) {
        inspectExpression(target, { pin: false })
      }
    } else {
      setInspected(null)
    }
  }, [inspectorMode, activeSegment?.id, activeSegmentExpressions])

  /**
   * Inspect ANY word/phrase (from word chips, double-click, or drag-selection).
   * Always pins the inspector so playback won't interrupt the learner's lookup.
   */
  const inspectAnyTerm = useCallback(
    (rawTerm: string, fallbackSeg: Segment | null, autoAdd = false) => {
      const cleaned = rawTerm.trim().replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9'-]+$/g, '')
      if (!cleaned || cleaned.length < 2 || cleaned.length > 48 || !dataset) return
      setInspectorMode({ kind: 'pinned' })

      const curated = exprMap.get(cleaned.toLowerCase())
      const rx = new RegExp(`\\b${cleaned.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
      const matchedSegs = dataset.segments.filter((s) => rx.test(s.text)).slice(0, 30)
      const baseSegs = matchedSegs.length > 0 ? matchedSegs : fallbackSeg ? [fallbackSeg] : []
      const occs: ExpressionOccurrence[] = curated
        ? curated.occurrences
        : baseSegs.map((s) => ({
            segId: s.id,
            ts: s.ts,
            start: s.start,
            speaker: s.speaker,
            chapter: s.chapter,
            text: s.text,
          }))

      const existing = wordbook.find((w) => w.term.toLowerCase() === cleaned.toLowerCase())
      const initZh = curated?.zh || existing?.zh || ''
      const initEn = curated?.en || existing?.en || ''
      const targetGroup = existing?.group || saveGroup || firstActiveGroupId
      const shouldLookup = settings.autoDictionaryLookup && !settings.strictLocalMode

      setInspected({
        term: curated?.term || cleaned,
        category: curated?.category,
        zh: initZh,
        en: initEn,
        phonetic: existing?.phonetic || '',
        audioUrl: existing?.audioUrl || '',
        occurrences: occs,
        lookupLoading: shouldLookup,
        dictionary: null,
      })
      setNoteInput(initZh)
      if (existing) setSaveGroup(existing.group)

      if (autoAdd && !existing) {
        upsertWordbookItem({
          term: curated?.term || cleaned,
          group: targetGroup,
          zh: initZh || '点击下方原句回听语境',
          en: initEn,
          occurrences: occs,
        })
        const grpLabel = wordGroups.find((g) => g.id === targetGroup)?.label || '词本'
        showToast(`已自动添加「${curated?.term || cleaned}」到 ${grpLabel}`)
      }

      if (shouldLookup) {
        lookupEnglishWord(cleaned).then((res) => {
          const enDef = res
            ? `${res.partOfSpeech ? `(${res.partOfSpeech}) ` : ''}${res.definition}`
            : ''
          setInspected((prev) => {
            if (!prev || prev.term.toLowerCase() !== (curated?.term || cleaned).toLowerCase()) {
              return prev
            }
            return {
              ...prev,
              phonetic: res?.phonetic || prev.phonetic,
              audioUrl: res?.audioUrl || prev.audioUrl,
              en: prev.en || enDef,
              dictionary: res,
              lookupLoading: false,
            }
          })
          // Enrich freshly auto-added wordbook entry with IPA & English definition automatically!
          if (autoAdd && res) {
            upsertWordbookItem({
              term: curated?.term || cleaned,
              group: targetGroup,
              zh: initZh || '点击下方原句回听语境',
              en: initEn || enDef,
              phonetic: res.phonetic,
              audioUrl: res.audioUrl,
              occurrences: occs,
            })
          }
        })
      }
    },
    [
      dataset,
      exprMap,
      wordbook,
      saveGroup,
      firstActiveGroupId,
      settings.autoDictionaryLookup,
      settings.strictLocalMode,
      upsertWordbookItem,
      wordGroups,
      showToast,
    ]
  )

  const handleDemoSpeakSegment = useCallback(
    async (seg: Segment | null, onEnded?: () => void) => {
      if (!seg) return
      setDemoPlaying(true)
      setIsPlaying(true)
      try {
        await playNaturalSpeech({ text: seg.text, settings, playbackRate })
        onEnded?.()
      } finally {
        setDemoPlaying(false)
        setIsPlaying(false)
      }
    },
    [settings, playbackRate]
  )

  const playSegment = useCallback(
    (seg: Segment, onEnded?: () => void) => {
      setActiveSegId(seg.id)
      lastPlayerTimeRef.current = seg.start
      seekGuardUntilRef.current = Date.now() + 1100
      if (dataset?.id === 'demo-welcome') {
        void handleDemoSpeakSegment(seg, onEnded)
        return
      }
      rangeEndCallbackRef.current = onEnded ?? null
      if (onEnded) {
        playerRef.current?.playRange(seg.start, seg.end, false, playbackRate, 'ab')
        return
      }
      if (loopMode === 'slice' && activeSlice) {
        playerRef.current?.playRange(seg.start, activeSlice.end, true, playbackRate, 'slice')
        return
      }
      const shouldLoop = loopMode === 'sentence'
      playerRef.current?.playRange(seg.start, seg.end, shouldLoop, playbackRate, 'sentence')
    },
    [dataset?.id, handleDemoSpeakSegment, loopMode, activeSlice, playbackRate]
  )

  const jumpToSegmentById = useCallback(
    (segId: string, videoIdOverride?: string) => {
      if (videoIdOverride && videoIdOverride !== activeVideoId) {
        setActiveVideoId(videoIdOverride)
        return
      }
      if (!dataset) return
      const seg = segMap.get(segId)
      if (!seg) return
      const sl = effectiveSlices.find((s) => s.segmentIds.includes(segId))
      if (sl) setActiveSliceId(sl.id)
      setActiveSegId(segId)
      lastPlayerTimeRef.current = seg.start
      seekGuardUntilRef.current = Date.now() + 1100
      if (dataset.id === 'demo-welcome') {
        void handleDemoSpeakSegment(seg)
        return
      }
      rangeEndCallbackRef.current = null
      if (loopMode === 'slice' && sl) {
        playerRef.current?.playRange(seg.start, sl.end, true, playbackRate, 'slice')
        return
      }
      playerRef.current?.playRange(
        seg.start,
        seg.end,
        loopMode === 'sentence',
        playbackRate,
        'sentence'
      )
    },
    [activeVideoId, dataset, segMap, effectiveSlices, handleDemoSpeakSegment, loopMode, playbackRate]
  )

  const playFullSlice = useCallback(() => {
    if (!activeSlice) return
    if (activeSlice.segmentIds[0]) setActiveSegId(activeSlice.segmentIds[0])
    lastPlayerTimeRef.current = activeSlice.start
    seekGuardUntilRef.current = Date.now() + 1100
    if (dataset?.id === 'demo-welcome') {
      const firstSeg = activeSlice.segmentIds[0] ? segMap.get(activeSlice.segmentIds[0]) : null
      void handleDemoSpeakSegment(firstSeg ?? activeSegment)
      return
    }
    rangeEndCallbackRef.current = null
    playerRef.current?.playRange(
      activeSlice.start,
      activeSlice.end,
      loopMode === 'slice',
      playbackRate,
      'slice'
    )
  }, [activeSlice, dataset?.id, segMap, handleDemoSpeakSegment, activeSegment, loopMode, playbackRate])

  // Follow YouTube playback time & manual scrubber drags across ALL speeds (0.5x–1.5x)
  const handlePlayerTimeUpdate = useCallback(
    (sec: number, playingNow: boolean) => {
      setCurrentTime(sec)
      if (!dataset || !dataset.segments.length) return

      const prev = lastPlayerTimeRef.current
      lastPlayerTimeRef.current = sec
      if (prev < 0) return

      const ok = shouldSyncSubtitleAtTime({
        sec,
        prevSec: prev,
        isPlaying: playingNow,
        nowMs: Date.now(),
        seekGuardUntilMs: seekGuardUntilRef.current,
      })
      if (!ok) return

      const matched = findSegmentAtTime(dataset.segments, sec)
      if (!matched) return

      if (matched.id !== activeSegId) {
        setActiveSegId(matched.id)
        const targetSlice = effectiveSlices.find((sl) => sl.segmentIds.includes(matched.id))
        if (targetSlice && targetSlice.id !== activeSlice?.id) {
          setActiveSliceId(targetSlice.id)
        }
      }
    },
    [dataset, activeSegId, effectiveSlices, activeSlice?.id]
  )

  // Keep the highlighted subtitle scrolled comfortably into view when following playback
  useEffect(() => {
    if (!activeSegId) return
    const el = segRowRefs.current.get(activeSegId)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [activeSegId])

  const stepSegment = useCallback(
    (delta: number) => {
      if (!sliceSegments.length || !activeSegment) return
      const idx = sliceSegments.findIndex((s) => s.id === activeSegment.id)
      const next = sliceSegments[Math.max(0, Math.min(sliceSegments.length - 1, idx + delta))]
      if (next) playSegment(next)
    },
    [sliceSegments, activeSegment, playSegment]
  )

  // Global keyboard shortcuts (Cmd+K Library, ',' Settings, Space/R/L/M/Arrows)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setReviewOpen(false)
        setSettingsOpen(false)
        setDialogueOpen(false)
        setLibraryOpen((v) => !v)
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        setLibraryOpen(false)
        setReviewOpen(false)
        setSettingsOpen(false)
        setDialogueOpen(false)
        setTutorViewMode((cur) => (cur === 'inline' ? 'drawer' : 'inline'))
        return
      }
      if (e.key === 'Escape') {
        if (dialogueOpen) {
          setDialogueOpen(false)
          return
        }
        if (tutorViewMode !== 'inline') {
          setTutorViewMode('inline')
          return
        }
        if (settingsOpen) setSettingsOpen(false)
        return
      }
      if (libraryOpen || reviewOpen || settingsOpen || dialogueOpen) return

      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.code === 'Space') {
        e.preventDefault()
        playerRef.current?.togglePlay()
      } else if (e.key === ',') {
        e.preventDefault()
        setSettingsOpen(true)
      } else if (e.key.toLowerCase() === 'r' && activeSegment) {
        e.preventDefault()
        playSegment(activeSegment)
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault()
        setLoopMode((v) => (v === 'sentence' ? 'off' : 'sentence'))
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault()
        setLoopMode((v) => (v === 'slice' ? 'off' : 'slice'))
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault()
        setBlindMode((v) => !v)
        setRevealedSegIds({})
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        stepSegment(-1)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        stepSegment(1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    libraryOpen,
    reviewOpen,
    settingsOpen,
    dialogueOpen,
    tutorViewMode,
    activeSegment,
    playSegment,
    stepSegment,
  ])

  // Load SQLite tutor threads for active video & all study notes
  useEffect(() => {
    let cancelled = false
    void fetchStudyNotes().then((list) => {
      if (!cancelled) setStudyNotes(list)
    })
    return () => {
      cancelled = true
    }
  }, [reloadNonce])

  useEffect(() => {
    if (!dataset?.id) {
      setTutorThreads([])
      return
    }
    let cancelled = false
    void fetchTutorThreads(dataset.id).then((list) => {
      if (!cancelled) setTutorThreads(list)
    })
    return () => {
      cancelled = true
    }
  }, [dataset?.id, reloadNonce])

  const threadMsgCountBySeg = useMemo(() => {
    const map = new Map<string, number>()
    for (const t of tutorThreads) {
      if (t.segId && t.messages.length > 0) {
        map.set(t.segId, (map.get(t.segId) || 0) + Math.ceil(t.messages.length / 2))
      }
    }
    return map
  }, [tutorThreads])

  const noteCountBySeg = useMemo(() => {
    const map = new Map<string, number>()
    for (const n of studyNotes) {
      if (dataset && n.videoId === dataset.id && n.segId) {
        map.set(n.segId, (map.get(n.segId) || 0) + 1)
      }
    }
    return map
  }, [studyNotes, dataset?.id])

  const tutorAnchor = useMemo<TutorAnchorContext>(() => {
    const segById = tutorQuoteOverride?.segId
      ? dataset?.segments.find((s) => s.id === tutorQuoteOverride.segId) ?? activeSegment
      : activeSegment
    const sourceKind: TutorSourceKind = tutorQuoteOverride?.sourceKind || (inspected ? 'ai_explanation' : 'transcript')
    return {
      videoId: dataset?.id || '',
      videoTitle: dataset?.title || '',
      segId: segById?.id,
      segTs: segById?.ts,
      segStart: segById?.start,
      sentence: segById?.text,
      surroundingContext,
      term: inspected?.term,
      quote: tutorQuoteOverride?.quote,
      sourceKind,
      sourceLabel: getTutorSourceLabel(sourceKind),
    }
  }, [dataset, activeSegment, surroundingContext, inspected?.term, tutorQuoteOverride])

  const activeTutorMsgCount = useMemo(() => {
    const key = buildTutorAnchorKey(tutorAnchor)
    const found = tutorThreads.find((t) => t.anchorKey === key)
    return found ? Math.ceil(found.messages.length / 2) : 0
  }, [tutorThreads, tutorAnchor])

  const triggerTutorAsk = useCallback(
    (params: {
      quote?: string
      sourceKind: TutorSourceKind
      segId?: string
      prompt?: string
      autoSend?: boolean
      expandDrawer?: boolean
    }) => {
      if (!dataset) return
      const targetSeg = params.segId
        ? dataset.segments.find((s) => s.id === params.segId) ?? activeSegment
        : activeSegment
      const nextAnchor: TutorAnchorContext = {
        videoId: dataset.id,
        videoTitle: dataset.title,
        segId: targetSeg?.id,
        segTs: targetSeg?.ts,
        segStart: targetSeg?.start,
        sentence: targetSeg?.text,
        surroundingContext,
        term: inspected?.term,
        quote: params.quote,
        sourceKind: params.sourceKind,
        sourceLabel: getTutorSourceLabel(params.sourceKind),
      }
      setTutorQuoteOverride({
        quote: params.quote,
        sourceKind: params.sourceKind,
        segId: targetSeg?.id,
      })
      if (params.expandDrawer) {
        setTutorViewMode('drawer')
      } else if (tutorViewMode === 'inline') {
        setTutorTabActive(true)
      }
      tutorReqCounterRef.current += 1
      setPendingTutorRequest({
        id: tutorReqCounterRef.current,
        anchor: nextAnchor,
        prompt: params.prompt,
        autoSend: params.autoSend,
      })
    },
    [dataset, activeSegment, surroundingContext, inspected?.term, tutorViewMode]
  )

  const handleUpsertTutorThread = useCallback((thread: TutorThread) => {
    setTutorThreads((prev) => {
      const idx = prev.findIndex((t) => t.anchorKey === thread.anchorKey && t.videoId === thread.videoId)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = thread
        return next
      }
      return [thread, ...prev]
    })
    void saveTutorThread(thread).then((saved) => {
      if (!saved) return
      setTutorThreads((prev) =>
        prev.map((t) => (t.anchorKey === saved.anchorKey && t.videoId === saved.videoId ? saved : t))
      )
    })
  }, [])

  const handleDeleteTutorThread = useCallback((threadId: string) => {
    setTutorThreads((prev) => prev.filter((t) => t.id !== threadId))
    void deleteTutorThread(threadId)
    showToast('已清空本处追问历史')
  }, [])

  const handleSaveStudyNote = useCallback(
    async (params: {
      anchor: TutorAnchorContext
      question?: string
      content: string
      tag: StudyNoteTag
      model?: string
    }): Promise<boolean> => {
      const saved = await saveStudyNote({
        videoId: params.anchor.videoId,
        videoTitle: params.anchor.videoTitle,
        segId: params.anchor.segId,
        segTs: params.anchor.segTs,
        segStart: params.anchor.segStart,
        term: params.anchor.term,
        quote: params.anchor.quote || params.anchor.sentence,
        question: params.question,
        content: params.content,
        tag: params.tag,
        sourceKind: params.anchor.sourceKind,
        model: params.model,
      })
      if (saved) {
        setStudyNotes((prev) => [saved, ...prev.filter((n) => n.id !== saved.id)])
        showToast(`已收藏至学习笔记（#${saved.tag}）`)
        return true
      }
      showToast('保存笔记失败，请检查本地服务连接')
      return false
    },
    []
  )

  const handleDeleteStudyNote = useCallback((noteId: string) => {
    setStudyNotes((prev) => prev.filter((n) => n.id !== noteId))
    void deleteStudyNote(noteId)
    showToast('已删除学习笔记')
  }, [])

  const handleAppendTutorToWordbook = useCallback(
    (params: { term: string; content: string; anchor: TutorAnchorContext }) => {
      const cleanTerm = params.term.trim().slice(0, 64)
      if (!cleanTerm) return
      const distilled = params.content.replace(/\[\[([^\]\n]+)\]\]/g, '$1').replace(/\*\*/g, '').trim()
      const snippet = distilled.length > 260 ? `${distilled.slice(0, 260)}…` : distilled
      const now = Date.now()
      const ctx =
        params.anchor.segId && params.anchor.sentence
          ? {
              videoId: params.anchor.videoId,
              segId: params.anchor.segId,
              ts: params.anchor.segTs || '00:00',
              start: params.anchor.segStart ?? 0,
              text: params.anchor.sentence,
            }
          : null

      setWordbook((prev) => {
        const idx = prev.findIndex((w) => w.term.toLowerCase() === cleanTerm.toLowerCase())
        if (idx >= 0) {
          const cur = prev[idx]
          const mergedZh = cur.zh ? `${cur.zh}\n— ${snippet}` : snippet
          const mergedCtx =
            ctx && !cur.contexts.some((c) => c.videoId === ctx.videoId && c.segId === ctx.segId)
              ? [ctx, ...cur.contexts].slice(0, 4)
              : cur.contexts
          const next = [...prev]
          next[idx] = { ...cur, zh: mergedZh, contexts: mergedCtx }
          return next
        }
        const entry: WordbookEntry = {
          id: `wb_${now}_${Math.random().toString(36).slice(2, 7)}`,
          term: cleanTerm,
          group: saveGroup || wordGroups[0]?.id || 'idioms',
          zh: snippet,
          en: params.anchor.quote || '',
          contexts: ctx ? [ctx] : [],
          addedAt: now,
          reviewCount: 0,
          intervalDays: 1,
          nextReviewAt: now,
        }
        return [entry, ...prev]
      })
      showToast(`已同步「${cleanTerm}」到词本备注`)
    },
    [saveGroup, wordGroups]
  )

  const handleCreateFlashcardFromTutor = useCallback(
    (params: {
      term: string
      question?: string
      content: string
      anchor: TutorAnchorContext
    }) => {
      const cleanTerm = params.term.trim().slice(0, 64)
      if (!cleanTerm) return
      const distilled = params.content.replace(/\[\[([^\]\n]+)\]\]/g, '$1').replace(/\*\*/g, '').trim()
      const answerBody = distilled.length > 420 ? `${distilled.slice(0, 420)}…` : distilled
      const now = Date.now()
      const ctx =
        params.anchor.segId && params.anchor.sentence
          ? {
              videoId: params.anchor.videoId,
              segId: params.anchor.segId,
              ts: params.anchor.segTs || '00:00',
              start: params.anchor.segStart ?? 0,
              text: params.anchor.sentence,
            }
          : null

      setWordbook((prev) => {
        const idx = prev.findIndex((w) => w.term.toLowerCase() === cleanTerm.toLowerCase())
        if (idx >= 0) {
          const cur = prev[idx]
          const next = [...prev]
          next[idx] = {
            ...cur,
            zh: answerBody,
            en: params.question || cur.en,
            nextReviewAt: now, // Due immediately for SRS review!
            contexts:
              ctx && !cur.contexts.some((c) => c.videoId === ctx.videoId && c.segId === ctx.segId)
                ? [ctx, ...cur.contexts].slice(0, 4)
                : cur.contexts,
          }
          return next
        }
        const entry: WordbookEntry = {
          id: `fc_${now}_${Math.random().toString(36).slice(2, 7)}`,
          term: cleanTerm,
          group: saveGroup || wordGroups[0]?.id || 'idioms',
          zh: answerBody,
          en: params.question || params.anchor.quote || '',
          contexts: ctx ? [ctx] : [],
          addedAt: now,
          reviewCount: 0,
          intervalDays: 1,
          nextReviewAt: now,
        }
        return [entry, ...prev]
      })
      showToast(`已生成 SRS 复习闪卡「${cleanTerm}」，点顶部「闪卡复习」即可开练`)
    },
    [saveGroup, wordGroups]
  )

  function handleAddWordGroup(label: string, color?: string) {
    const trimmed = label.trim()
    if (!trimmed) return
    const existing = wordGroups.find((g) => g.label.toLowerCase() === trimmed.toLowerCase())
    if (existing) {
      setSaveGroup(existing.id)
      return
    }
    const id = `grp-${Date.now().toString(36)}`
    const nextColor = color || GROUP_COLORS[wordGroups.length % GROUP_COLORS.length]
    setWordGroups((prev) => [...prev, { id, label: trimmed, color: nextColor }])
    setSaveGroup(id)
  }

  function handleRenameGroup(id: string, label: string) {
    setWordGroups((prev) => prev.map((g) => (g.id === id ? { ...g, label } : g)))
  }

  function handleDeleteGroup(id: string) {
    const remaining = wordGroups.filter((g) => g.id !== id)
    if (remaining.length === 0) return
    const fallbackId = remaining[0].id
    setWordGroups(remaining)
    setWordbook((prev) => prev.map((w) => (w.group === id ? { ...w, group: fallbackId } : w)))
    if (saveGroup === id) setSaveGroup(fallbackId)
    if (wbGroupFilter === id) setWbGroupFilter('all')
  }

  function saveInspectedToWordbook() {
    if (!inspected) return
    upsertWordbookItem({
      term: inspected.term,
      group: saveGroup,
      zh: noteInput.trim() || inspected.zh || '点击下方原句回听语境',
      en: inspected.en,
      phonetic: inspected.phonetic,
      audioUrl: inspected.audioUrl,
      occurrences: inspected.occurrences,
    })
    const grpLabel = wordGroups.find((g) => g.id === saveGroup)?.label || '词本'
    showToast(`已保存到「${grpLabel}」并生成语境闪卡`)
  }

  function handleRateFlashcard(entryId: string, rating: ReviewRating) {
    setWordbook((prev) =>
      prev.map((w) =>
        w.id === entryId
          ? applySrsRating(w, rating, Date.now(), masteredGroupId, firstActiveGroupId)
          : w
      )
    )
  }

  function handleAutoImportedVideo(meta: VideoMeta, ds: VideoDataset) {
    setBuiltinVideos((prev) => [meta, ...prev.filter((v) => v.id !== meta.id)])
    setDataset(ds)
    setActiveVideoId(meta.id)
    if (ds.slices[0]) {
      setActiveSliceId(ds.slices[0].id)
      setActiveSegId(ds.slices[0].segmentIds[0] ?? '')
    }
  }

  function handleImportCustomVideo(
    meta: VideoMeta,
    ds: VideoDataset
  ): { ok: boolean; error?: string } {
    const res = saveCustomVideo(meta, ds)
    setCustomVideos(res.videos)
    if (!res.ok) {
      if (res.error) setStorageError(res.error)
      return { ok: false, error: res.error }
    }
    setActiveVideoId(meta.id)
    return { ok: true }
  }

  async function handleDeleteVideo(videoId: string): Promise<{ ok: boolean; error?: string }> {
    const isCustom = customVideos.some((v) => v.id === videoId)
    if (isCustom) {
      const res = deleteCustomVideo(videoId)
      setCustomVideos(res.videos)
      if (!res.ok) {
        if (res.error) setStorageError(res.error)
        return { ok: false, error: res.error || '删除本地视频失败' }
      }
      const remaining = [...builtinVideos, ...res.videos]
      const nextId = resolveNextActiveVideoAfterDelete(remaining, activeVideoId, videoId)
      setActiveVideoId(nextId)
      if (!nextId) setDataset(null)
      setCompletedSlices((prev) => {
        const next: Record<string, boolean> = {}
        const prefix = `${videoId}:`
        for (const [k, v] of Object.entries(prev)) {
          if (!k.startsWith(prefix)) next[k] = v
        }
        return next
      })
      showToast('已从视频库删除该视频')
      return { ok: true }
    }

    try {
      const res = await fetch('/api/videos/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: videoId }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        videos?: VideoMeta[]
        error?: string
      }
      if (!res.ok || !data.ok) {
        return {
          ok: false,
          error: data.error || `删除失败（HTTP ${res.status}），请确认通过 bun run dev 启动本地服务。`,
        }
      }
      const nextBuiltin = Array.isArray(data.videos)
        ? data.videos
        : builtinVideos.filter((v) => v.id !== videoId)
      setBuiltinVideos(nextBuiltin)
      const remaining = [...nextBuiltin, ...customVideos]
      const nextId = resolveNextActiveVideoAfterDelete(remaining, activeVideoId, videoId)
      setActiveVideoId(nextId)
      if (!nextId) setDataset(null)
      setCompletedSlices((prev) => {
        const next: Record<string, boolean> = {}
        const prefix = `${videoId}:`
        for (const [k, v] of Object.entries(prev)) {
          if (!k.startsWith(prefix)) next[k] = v
        }
        return next
      })
      showToast('已删除视频及本地字幕数据（已收录词本保留）')
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `网络错误，未能删除视频：${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  // P1-10: Fail-closed metadata update — check HTTP status and update UI only from server-confirmed metadata
  async function handleUpdateVideoMeta(
    videoId: string,
    patch: { title: string; speakers: string; accent: string; tags: string[] }
  ): Promise<{ ok: boolean; error?: string }> {
    const isCustom = customVideos.some((v) => v.id === videoId)
    if (isCustom) {
      const ds = loadCustomVideoDataset(videoId)
      const meta = customVideos.find((v) => v.id === videoId)
      if (!meta || !ds) {
        return { ok: false, error: '未找到本地自定义视频数据。' }
      }
      const nextMeta = { ...meta, ...patch }
      const nextDs = { ...ds, title: patch.title, speakers: patch.speakers, accent: patch.accent }
      const saved = saveCustomVideo(nextMeta, nextDs)
      if (!saved.ok) {
        if (saved.error) setStorageError(saved.error)
        return { ok: false, error: saved.error || '浏览器存储写入失败' }
      }
      setCustomVideos(saved.videos)
      if (activeVideoId === videoId) setDataset(nextDs)
      return { ok: true }
    }

    try {
      const res = await fetch('/api/videos/update-meta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: videoId, ...patch }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        meta?: VideoMeta
        error?: string
      }
      if (!res.ok || !data.ok || !data.meta) {
        return {
          ok: false,
          error: data.error || `保存失败（HTTP ${res.status}），请确认通过 bun run dev 启动本地服务。`,
        }
      }
      const confirmed = data.meta
      setBuiltinVideos((prev) => prev.map((v) => (v.id === videoId ? { ...v, ...confirmed } : v)))
      if (activeVideoId === videoId) {
        setDataset((prev) =>
          prev
            ? {
                ...prev,
                title: confirmed.title,
                speakers: confirmed.speakers,
                accent: confirmed.accent,
              }
            : prev
        )
      }
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `网络错误，未能保存视频信息：${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  function handleRestoreBackup(payload: {
    settings?: Partial<AppSettings>
    wordGroups?: CustomWordGroup[]
    wordbook?: WordbookEntry[]
    completedSlices?: Record<string, boolean>
  }) {
    if (payload.settings) {
      // P0-02: Merge sanitized backup settings while preserving local machine credentials
      const merged: AppSettings = {
        ...settings,
        ...payload.settings,
        aiApiKey: settings.aiApiKey,
        ttsOpenAiApiKey: settings.ttsOpenAiApiKey,
        importCookiesFile: settings.importCookiesFile,
        importProxy: settings.importProxy,
      }
      setSettings(merged)
      setPlaybackRate(merged.defaultPlaybackRate)
      setLoopMode(merged.defaultLoopSentence ? 'sentence' : 'off')
      setBlindMode(merged.defaultBlindMode)
    }
    if (Array.isArray(payload.wordGroups) && payload.wordGroups.length > 0) {
      setWordGroups(payload.wordGroups)
    }
    if (Array.isArray(payload.wordbook)) setWordbook(payload.wordbook)
    if (payload.completedSlices) setCompletedSlices(payload.completedSlices)
  }

  function exportWordbookJson() {
    const blob = new Blob([JSON.stringify({ wordGroups, wordbook }, null, 2)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `echolab-wordbook-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const filteredSlices = useMemo(() => {
    if (!effectiveSlices.length) return []
    const q = sliceSearch.trim().toLowerCase()
    if (!q) return effectiveSlices
    return effectiveSlices.filter(
      (s) => s.chapter.toLowerCase().includes(q) || s.startTs.includes(q)
    )
  }, [effectiveSlices, sliceSearch])

  const filteredExpressions = useMemo(() => {
    if (!dataset) return []
    const q = exprSearch.trim().toLowerCase()
    return dataset.expressions.filter((e) => {
      if (exprFilter !== 'all' && e.category !== exprFilter) return false
      if (!q) return true
      return (
        e.term.toLowerCase().includes(q) ||
        e.zh.toLowerCase().includes(q) ||
        e.en.toLowerCase().includes(q)
      )
    })
  }, [dataset, exprFilter, exprSearch])

  const filteredWordbook = useMemo(() => {
    if (wbGroupFilter === 'all') return wordbook
    return wordbook.filter((w) => w.group === wbGroupFilter)
  }, [wordbook, wbGroupFilter])

  const completedCount = useMemo(() => {
    if (!dataset) return 0
    return effectiveSlices.filter((s) => completedSlices[`${dataset.id}:${s.id}`]).length
  }, [dataset, effectiveSlices, completedSlices])

  const activeSliceKey = dataset && activeSlice ? `${dataset.id}:${activeSlice.id}` : ''
  const isSliceDone = activeSliceKey ? !!completedSlices[activeSliceKey] : false

  return (
    <div className="app-root">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <Headphones size={20} className="brand-icon" />
          <span className="brand-name">EchoLab</span>
          <span className="brand-sub">Tech Listening & Shadowing Studio</span>
        </div>

        <div className="topbar-meta">
          <button
            className="btn-cmdk"
            onClick={() => setLibraryOpen(true)}
            title="打开视频素材库或一键导入视频"
          >
            <Film size={14} />
            <span>视频库 ({allVideos.length})</span>
            <kbd className="kbd-badge">
              <Command size={11} />K
            </kbd>
          </button>

          <button
            className={`btn ${tutorViewMode !== 'inline' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setTutorViewMode((cur) => (cur === 'inline' ? 'drawer' : 'inline'))}
            title={`随时打开${getAiAssistantLabel(settings)}宽屏追问抽屉或大窗口 (快捷键 ⌘J)`}
          >
            <Sparkles size={14} /> 问{getAiAssistantLabel(settings)}
            <span className="kbd-mini">⌘J</span>
          </button>

          <button
            className={`btn ${dialogueOpen ? 'btn-primary' : 'btn-dialogue'}`}
            disabled={!dataset}
            onClick={() => {
              playerRef.current?.pause()
              setDialogueOpen(true)
            }}
            title="学完本片后与 Native 伙伴进行开放式语音/文字自由对谈，并获得实时 6 维表达诊断"
          >
            <Mic size={14} />
            <span>自由对谈</span>
          </button>

          <button
            className="btn btn-review"
            onClick={() => setReviewOpen(true)}
            title="按语境挖空 + 原声闪卡复习词本"
          >
            <BookOpen size={14} />
            <span>闪卡复习</span>
            {dueReviewCount > 0 && <span className="due-badge">{dueReviewCount}</span>}
          </button>

          {dataset && (
            <>
              <span className="stat-pill">
                <Layers size={13} /> 切分 {completedCount}/{effectiveSlices.length}
              </span>
              <span className="stat-pill">
                <BookMarked size={13} /> 词本 {wordbook.length}
              </span>
            </>
          )}

          <button
            className="btn btn-ghost"
            onClick={() => setSettingsOpen(true)}
            title="全局系统设置 (快捷键 ,)"
          >
            <Settings size={15} /> 设置
          </button>
        </div>
      </header>

      {/* P0-03: Visible fail-closed alert when localStorage fails / hits quota */}
      {storageError && (
        <div className="storage-error-banner" role="alert">
          <AlertTriangle size={15} />
          <span>{storageError}</span>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setSettingsOpen(true)}
          >
            打开设置导出备份
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setStorageError(null)}
            title="关闭提示"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {apiStatus === 'unavailable' ? (
        <div className="api-boot-screen">
          <div className="api-boot-card">
            <div className="api-boot-spinner">
              <Loader2 size={28} className="spin brand-icon" />
            </div>
            <h2 className="api-boot-title">EchoLab 本地服务正在启动或重连中…</h2>
            <p className="api-boot-desc">
              页面正在自动等待本地 API 就绪（每 2 秒自动重连{apiRetryCount > 0 ? ` · 已尝试 ${apiRetryCount} 次` : ''}），就绪后会自动进入学习工作台，无需手动刷新。
            </p>
            <div className="api-boot-hint">
              如果是首次打开且未启动后台服务，请在终端运行 <code>bun run dev</code> 或启动 Docker 容器。
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 14 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setApiStatus('checking')
                  setLoading(true)
                  setCatalogNonce((n) => n + 1)
                }}
              >
                <RefreshCw size={14} /> 立即重连
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setApiStatus('ready')
                  setActiveVideoId('demo-welcome')
                }}
              >
                <Sparkles size={14} /> 先进入离线演示
              </button>
            </div>
          </div>
        </div>
      ) : loading ? (
        <div className="api-boot-screen">
          <div className="api-boot-card">
            <div className="api-boot-spinner">
              <Loader2 size={26} className="spin brand-icon" />
            </div>
            <h2 className="api-boot-title">正在准备字幕与习语索引…</h2>
            <p className="api-boot-desc">正在从本机 SQLite 载入你的学习进度与视频切分。</p>
          </div>
        </div>
      ) : loadError ? (
        <div className="loading-state">
          <h2 style={{ marginTop: 0, color: '#f8fafc' }}>字幕加载失败</h2>
          <p className="muted" style={{ marginBottom: 16 }}>
            {loadError}
          </p>
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              className="btn btn-primary"
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              <RefreshCw size={15} /> 重新加载
            </button>
            <button className="btn btn-ghost" onClick={() => setLibraryOpen(true)}>
              <Film size={15} /> 切换其他视频 (⌘K)
            </button>
          </div>
        </div>
      ) : !dataset ? (
        <div className="loading-state">
          <h2 style={{ marginTop: 0, color: '#f8fafc' }}>欢迎使用 EchoLab</h2>
          <p className="muted" style={{ marginBottom: 16 }}>
            当前视频库为空。点击下方按钮（或按 ⌘K）粘贴任意 YouTube 链接 / ID 即可一键自动导入字幕、切分片段并开始精听跟读。
          </p>
          <button className="btn btn-primary btn-lg" onClick={() => setLibraryOpen(true)}>
            <Film size={16} /> 导入第一个 YouTube 视频 (⌘K)
          </button>
        </div>
      ) : (
        <main className="workspace">
          {/* LEFT SIDEBAR */}
          <aside className="sidebar-left">
            <button
              type="button"
              className="video-card video-card-btn"
              onClick={() => setLibraryOpen(true)}
              title="点击切换视频或一键导入新视频 (⌘K)"
            >
              <div className="video-card-head">
                <span className="video-card-label">当前视频 · 点击切换</span>
                <span className="kbd-mini">⌘K</span>
              </div>
              <div className="video-card-title">{dataset.title}</div>
              <div className="video-meta-grid">
                <span>
                  口音：{dataset.accent} · {dataset.durationTs}
                </span>
                <span>演讲者：{dataset.speakers}</span>
              </div>
            </button>

            <div className="tab-strip tab-strip-4">
              <button
                className={leftTab === 'slices' ? 'tab active' : 'tab'}
                onClick={() => setLeftTab('slices')}
                title={`当前按 ${formatSliceDurationLabel(settings.targetSliceSeconds)} 切分，可在右上角「设置」中调整`}
              >
                切分({effectiveSlices.length})
              </button>
              <button
                className={leftTab === 'expressions' ? 'tab active' : 'tab'}
                onClick={() => setLeftTab('expressions')}
              >
                习语({dataset.expressionCount})
              </button>
              <button
                className={leftTab === 'wordbook' ? 'tab active' : 'tab'}
                onClick={() => setLeftTab('wordbook')}
              >
                词本({wordbook.length})
              </button>
              <button
                className={leftTab === 'notes' ? 'tab active' : 'tab'}
                onClick={() => setLeftTab('notes')}
                title="查看并导出本机保存的精听与追问笔记"
              >
                笔记({studyNotes.filter((n) => n.videoId === dataset.id).length})
              </button>
            </div>

            {leftTab === 'slices' && (
              <div className="list-pane">
                <div className="search-box">
                  <Search size={14} />
                  <input
                    placeholder="按章节或时间过滤（如 Intro / 18:）"
                    value={sliceSearch}
                    onChange={(e) => setSliceSearch(e.target.value)}
                  />
                </div>
                <div className="scroll-list">
                  {filteredSlices.map((sl) => {
                    const done = !!completedSlices[`${dataset.id}:${sl.id}`]
                    const active = sl.id === activeSlice?.id
                    return (
                      <button
                        key={sl.id}
                        className={`slice-item ${active ? 'active' : ''}`}
                        onClick={() => {
                          setActiveSliceId(sl.id)
                          if (sl.segmentIds[0]) setActiveSegId(sl.segmentIds[0])
                          setRevealedSegIds({})
                          seekGuardUntilRef.current = Date.now() + 1800
                          playerRef.current?.seekTo(sl.start, false)
                        }}
                      >
                        <div className="slice-top">
                          <span className="slice-time">
                            {sl.startTs} – {sl.endTs}
                          </span>
                          <span className="slice-count">
                            {done ? (
                              <CheckCircle2 size={14} className="icon-done" />
                            ) : (
                              <Circle size={13} className="icon-todo" />
                            )}
                            {sl.segmentIds.length} 句
                          </span>
                        </div>
                        <div className="slice-chapter">{sl.chapter}</div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {leftTab === 'expressions' && (
              <div className="list-pane">
                <div className="search-box">
                  <Search size={14} />
                  <input
                    placeholder="搜索习语 / 短语 / 中文解释"
                    value={exprSearch}
                    onChange={(e) => setExprSearch(e.target.value)}
                  />
                </div>
                <div className="filter-pills">
                  {(['all', 'idiom', 'phrasal', 'tech', 'slang'] as const).map((cat) => (
                    <button
                      key={cat}
                      className={exprFilter === cat ? 'pill active' : 'pill'}
                      onClick={() => setExprFilter(cat)}
                    >
                      {cat === 'all' ? '全部' : CATEGORY_META[cat].label}
                    </button>
                  ))}
                </div>
                <div className="scroll-list">
                  {filteredExpressions.map((expr) => (
                    <button
                      key={expr.term}
                      className={`expr-list-item ${
                        inspected?.term.toLowerCase() === expr.term.toLowerCase() ? 'active' : ''
                      }`}
                      onClick={() => inspectExpression(expr)}
                    >
                      <div className="expr-row-top">
                        <strong>{expr.term}</strong>
                        <span className={`tag-mini ${CATEGORY_META[expr.category].cls}`}>
                          {CATEGORY_META[expr.category].label} · {expr.count}次
                        </span>
                      </div>
                      <div className="expr-row-zh">{expr.zh}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {leftTab === 'wordbook' && (
              <div className="list-pane">
                <div className="wb-top-actions">
                  <button
                    className="btn btn-primary btn-full"
                    disabled={wordbook.length === 0}
                    onClick={() => setReviewOpen(true)}
                  >
                    <BookOpen size={14} /> 语境闪卡复习（待复习 {dueReviewCount}）
                  </button>
                  {wordbook.length > 0 && (
                    <button className="btn-icon-text" onClick={exportWordbookJson} title="导出 JSON">
                      <Download size={13} />
                    </button>
                  )}
                </div>

                <div className="filter-pills">
                  <button
                    className={wbGroupFilter === 'all' ? 'pill active' : 'pill'}
                    onClick={() => setWbGroupFilter('all')}
                  >
                    全部 ({wordbook.length})
                  </button>
                  {wordGroups.map((g) => (
                    <button
                      key={g.id}
                      className={wbGroupFilter === g.id ? 'pill active' : 'pill'}
                      onClick={() => setWbGroupFilter(g.id)}
                    >
                      <span className="pill-dot" style={{ background: g.color }} />
                      {g.label} ({wordbook.filter((w) => w.group === g.id).length})
                    </button>
                  ))}
                  <button
                    className="pill pill-add"
                    onClick={() => setShowInlineNewGroup((v) => !v)}
                    title="新增自定义分类"
                  >
                    + 新分类
                  </button>
                </div>

                {showInlineNewGroup && (
                  <div className="inline-group-creator">
                    <input
                      placeholder="输入新分类名，回车创建"
                      value={inlineNewGroup}
                      onChange={(e) => setInlineNewGroup(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && inlineNewGroup.trim()) {
                          handleAddWordGroup(inlineNewGroup.trim())
                          setInlineNewGroup('')
                          setShowInlineNewGroup(false)
                        }
                      }}
                    />
                    <button
                      className="btn btn-primary"
                      disabled={!inlineNewGroup.trim()}
                      onClick={() => {
                        handleAddWordGroup(inlineNewGroup.trim())
                        setInlineNewGroup('')
                        setShowInlineNewGroup(false)
                      }}
                    >
                      添加
                    </button>
                  </div>
                )}

                <div className="scroll-list">
                  {filteredWordbook.length === 0 ? (
                    <div className="empty-hint">
                      点击当前句下方的任意单词按钮即可一键自动添加，也可以在字幕里划选多词短语入本。
                    </div>
                  ) : (
                    filteredWordbook.map((entry) => (
                      <div key={entry.id} className="wb-card">
                        <div className="wb-card-top">
                          <div>
                            <strong>{entry.term}</strong>
                            {entry.phonetic && <span className="wb-phonetic">{entry.phonetic}</span>}
                          </div>
                          <div className="wb-card-actions">
                            <select
                              className="mini-select"
                              value={entry.group}
                              onChange={(e) => {
                                const nextG = e.target.value
                                setWordbook((prev) =>
                                  prev.map((w) => (w.id === entry.id ? { ...w, group: nextG } : w))
                                )
                              }}
                            >
                              {wordGroups.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.label}
                                </option>
                              ))}
                            </select>
                            <button
                              className="icon-btn"
                              onClick={() =>
                                setWordbook((prev) => prev.filter((w) => w.id !== entry.id))
                              }
                              title="删除"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                        <div className="wb-card-zh">{entry.zh}</div>
                        <div className="wb-contexts">
                          {entry.contexts.slice(0, 2).map((ctx, i) => (
                            <button
                              key={i}
                              className="ctx-jump"
                              onClick={() => jumpToSegmentById(ctx.segId, ctx.videoId)}
                            >
                              <span className="ctx-ts">▶ {ctx.ts}</span>
                              <span className="ctx-text">{ctx.text}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {leftTab === 'notes' && (
              <StudyNotesPane
                notes={studyNotes}
                currentVideoId={dataset.id}
                currentVideoTitle={dataset.title}
                settings={settings}
                onJumpToNote={(note) => {
                  if (note.segId) {
                    jumpToSegmentById(note.segId, note.videoId)
                  }
                }}
                onFollowUpNote={(note) => {
                  if (note.segId && note.videoId === dataset.id) {
                    jumpToSegmentById(note.segId, note.videoId)
                  }
                  triggerTutorAsk({
                    quote: note.quote || note.content.slice(0, 140),
                    sourceKind: note.sourceKind || 'ai_explanation',
                    segId: note.videoId === dataset.id ? note.segId : undefined,
                    autoSend: false,
                    expandDrawer: true,
                  })
                }}
                onNoteToFlashcard={(note) => {
                  handleCreateFlashcardFromTutor({
                    term: note.term || note.question?.slice(0, 36) || note.tag,
                    question: note.question,
                    content: note.content,
                    anchor: {
                      videoId: note.videoId,
                      videoTitle: note.videoTitle || dataset.title,
                      segId: note.segId,
                      segTs: note.segTs,
                      segStart: note.segStart,
                      sentence: note.quote,
                      term: note.term,
                      quote: note.quote,
                      sourceKind: note.sourceKind || 'general',
                    },
                  })
                }}
                onDeleteNote={handleDeleteStudyNote}
              />
            )}

            {/* Video-level SQLite AI Local Pack & Preloader Card (Left Sidebar Footer) */}
            {!customVideos.some((v) => v.id === dataset.id) &&
              (() => {
                const curProf = videoAiBundle?.profiles?.[currentAiProfile.profileKey]
                const totalProfiles = Object.keys(videoAiBundle?.profiles || {}).length
                const minedCount = curProf?.summary.slicesMined ?? 0
                const termsCount = curProf?.summary.termsAnalyzed ?? 0
                const totalSlicesCount = Math.max(1, effectiveSlices.length)
                const pct = Math.min(100, Math.round((minedCount / totalSlicesCount) * 100))
                const isComplete = minedCount >= totalSlicesCount
                return (
                  <div className="sidebar-ai-footer">
                    <div className="sidebar-ai-head">
                      <span
                        className="sidebar-ai-model"
                        title={`当前引擎：${currentAiProfile.model}（${settings.aiProvider === 'ollama' ? '本机隐私运行' : '兼容接口'}）· 按 ${formatSliceDurationLabel(currentAiProfile.sliceSeconds)} 切分\n可在右上角「设置」中自定义助教昵称或切换模型`}
                      >
                        <Sparkles size={13} className="brand-icon" />
                        <strong>{assistantName}</strong>
                      </span>
                      <span
                        className="sidebar-ai-counts"
                        title={`当前模型 ${currentAiProfile.model} 已备课 ${minedCount}/${totalSlicesCount} 段、${termsCount} 词精讲`}
                      >
                        {minedCount}/{totalSlicesCount}段 · {termsCount}词
                        {totalProfiles > 1 ? ` · ${totalProfiles}套` : ''}
                      </span>
                    </div>

                    <div className="sidebar-ai-progress-track">
                      <div
                        className={`sidebar-ai-progress-fill ${isComplete ? 'complete' : ''}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    <div className="sidebar-ai-status-line" title={preloadStatus.lastError || [preloadStatus.etaText, preloadStatus.currentLabel, `底层模型：${currentAiProfile.model}`].filter(Boolean).join(' · ')}>
                      {preloadStatus.running ? (
                        <span className="sidebar-ai-live">
                          <Loader2 size={11} className="spin inline-icon" />{' '}
                          {preloadStatus.yielding
                            ? preloadStatus.currentLabel
                            : `备课 ${preloadStatus.doneSlices}/${preloadStatus.targetSlices}${preloadStatus.etaText ? ` · ${preloadStatus.etaText}` : ''} · ${preloadStatus.currentLabel}${preloadStatus.stepStartedAt && preloadElapsedSec > 0 ? ` (${preloadElapsedSec}s)` : ''}`}
                        </span>
                      ) : preloadStatus.lastError ? (
                        <span className="sidebar-ai-warn">{preloadStatus.lastError}</span>
                      ) : isComplete ? (
                        <span className="sidebar-ai-done">
                          ✓ 本片已备好课（可在视频库 ⌘K 导出离线包）
                        </span>
                      ) : preloadPaused ? (
                        <span className="sidebar-ai-muted">已暂停后台备课</span>
                      ) : (
                        <span className="sidebar-ai-muted">
                          前几段已备好课 · 点「全片备课」生成离线包
                        </span>
                      )}
                    </div>

                    {settings.aiEnabled && (
                      <div className="sidebar-ai-actions">
                        {settings.aiAutoPreload && (
                          <button
                            type="button"
                            className="tiny-action-btn"
                            onClick={() => setPreloadPaused((p) => !p)}
                            title={preloadPaused ? `让${assistantName}继续后台异步备课` : `暂停${assistantName}后台备课`}
                          >
                            {preloadPaused ? <Play size={11} /> : <Pause size={11} />}
                            {preloadPaused ? '继续' : '暂停'}
                          </button>
                        )}
                        {!isComplete && (!preloadFullVideo || !preloadStatus.running) && effectiveSlices.length > 1 && (
                          <button
                            type="button"
                            className="tiny-action-btn"
                            onClick={() => {
                              setPreloadPaused(false)
                              setPreloadFullVideo(true)
                              if (dataset.id === 'demo-welcome') setPreloadForceDemo(true)
                              setPreloadNonce((n) => n + 1)
                            }}
                            title={`让${assistantName}（${currentAiProfile.model}）后台备完全片，完成后可在视频库 (⌘K) 导出完整离线包`}
                          >
                            {preloadFullVideo && !preloadStatus.running
                              ? `继续备课 (${totalSlicesCount - minedCount}段)`
                              : `全片备课 (${effectiveSlices.length}段)`}
                          </button>
                        )}
                        <button
                          type="button"
                          className="tiny-action-btn"
                          onClick={() => void handleRegenerateCurrentProfile()}
                          title={`仅重新生成当前配置（${currentAiProfile.model} + ${formatSliceDurationLabel(currentAiProfile.sliceSeconds)}），其他模型结果不受影响`}
                        >
                          <RefreshCw size={11} /> 重算
                        </button>
                      </div>
                    )}
                  </div>
                )
              })()}
          </aside>

          {/* CENTER STAGE */}
          <section className="center-stage">
            <div className="player-block">
              <YouTubePlayer
                ref={playerRef}
                videoId={dataset.youtubeId}
                videoTitle={dataset.title}
                localMedia={activeVideoMeta?.localMedia ?? null}
                preferLocalMedia={preferLocalMedia}
                onToggleMediaSource={() => setPreferLocalMedia((v) => !v)}
                playbackRate={playbackRate}
                activeLoopRange={activeLoopRange}
                countdownValue={dubCountdown}
                dubOverlayBanner={dubOverlayBanner}
                isDemoMode={dataset.id === 'demo-welcome'}
                demoActiveText={activeSegment?.text || ''}
                demoPlaying={demoPlaying}
                onDemoPlayCurrent={() => void handleDemoSpeakSegment(activeSegment)}
                onTimeUpdate={handlePlayerTimeUpdate}
                onPlayingChange={setIsPlaying}
                onRateChange={(actual) => setPlaybackRate(actual)}
                onRangeEnded={() => {
                  const cb = rangeEndCallbackRef.current
                  rangeEndCallbackRef.current = null
                  cb?.()
                }}
              />

              <div className="control-bar">
                <div className="ctrl-group">
                  <button
                    className="btn btn-primary"
                    onClick={playFullSlice}
                    title={`从头完整播放当前 ${formatSliceDurationLabel(settings.targetSliceSeconds)} 切分（适合盲听）`}
                  >
                    <Volume2 size={15} /> 播整段 ({formatSliceDurationLabel(settings.targetSliceSeconds)})
                  </button>
                  <button
                    className="btn btn-ghost"
                    onClick={() => activeSegment && playSegment(activeSegment)}
                    title="重播当前句 (快捷键 R)"
                  >
                    <RotateCcw size={14} /> 重播本句 (R)
                  </button>
                  <button className="btn btn-ghost" onClick={() => stepSegment(-1)} title="上一句 (←)">
                    <SkipBack size={14} />
                  </button>
                  <button className="btn btn-ghost" onClick={() => stepSegment(1)} title="下一句 (→)">
                    <SkipForward size={14} />
                  </button>
                </div>

                <div className="ctrl-group">
                  <div className="speed-pills">
                    {SPEEDS.map((sp) => (
                      <button
                        key={sp}
                        className={playbackRate === sp ? 'pill active' : 'pill'}
                        onClick={() => {
                          setPlaybackRate(sp)
                          playerRef.current?.setRate(sp)
                          setActiveSpeechPlaybackRate(sp)
                        }}
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>

                  <button
                    className={loopMode === 'sentence' ? 'btn btn-toggle active' : 'btn btn-toggle'}
                    onClick={() => {
                      const next: LoopMode = loopMode === 'sentence' ? 'off' : 'sentence'
                      setLoopMode(next)
                      if (next === 'sentence' && activeSegment && isPlaying) {
                        playerRef.current?.playRange(
                          activeSegment.start,
                          activeSegment.end,
                          true,
                          playbackRate,
                          'sentence'
                        )
                      }
                    }}
                    title="单句循环：反复精听当前选中句，刷新与重播均自动保持 (快捷键 L)"
                  >
                    <Repeat1 size={14} /> 单句循环 (L)
                  </button>

                  <button
                    className={loopMode === 'slice' ? 'btn btn-toggle active' : 'btn btn-toggle'}
                    onClick={() => {
                      const next: LoopMode = loopMode === 'slice' ? 'off' : 'slice'
                      setLoopMode(next)
                      if (next === 'slice' && activeSlice) {
                        if (isPlaying) {
                          playerRef.current?.clearOneShot()
                        } else {
                          if (activeSlice.segmentIds[0]) setActiveSegId(activeSlice.segmentIds[0])
                          lastPlayerTimeRef.current = activeSlice.start
                          seekGuardUntilRef.current = Date.now() + 1100
                          playerRef.current?.playRange(
                            activeSlice.start,
                            activeSlice.end,
                            true,
                            playbackRate,
                            'slice'
                          )
                        }
                      }
                    }}
                    title="切片循环：整段反复循环播放，最适合配合盲听磨耳朵 (快捷键 S)"
                  >
                    <Repeat size={14} /> 切片循环 (S)
                  </button>

                  <button
                    className={blindMode ? 'btn btn-toggle active' : 'btn btn-toggle'}
                    onClick={() => {
                      setBlindMode((v) => !v)
                      setRevealedSegIds({})
                    }}
                    title="盲听模式：隐藏全部字幕与表达剧透，可逐句偷看验证 (快捷键 M)"
                  >
                    {blindMode ? <EyeOff size={14} /> : <Eye size={14} />}
                    {blindMode ? '盲听开 (M)' : '盲听 (M)'}
                  </button>
                </div>
              </div>

              {activeSlice && (
                <div className="slice-banner">
                  <div>
                    <strong>
                      {activeSlice.chapter} ({activeSlice.startTs} – {activeSlice.endTs})
                    </strong>
                    <span className="banner-sub">
                      {isPlaying ? `播放中 ${Math.floor(currentTime)}s` : '已暂停'} · 选中任意句即可点词一键加入词本，也可拖选多词短语
                    </span>
                  </div>
                  <button
                    className={isSliceDone ? 'btn btn-done' : 'btn btn-ghost'}
                    onClick={() =>
                      setCompletedSlices((prev) => ({
                        ...prev,
                        [activeSliceKey]: !prev[activeSliceKey],
                      }))
                    }
                  >
                    <CheckCircle2 size={14} /> {isSliceDone ? '本切片已过关' : '标记已过关'}
                  </button>
                </div>
              )}
            </div>

            <div
              className={`slice-expr-bar ${
                blindMode || (sliceExpressions.length === 0 && aiSliceIdioms.length === 0)
                  ? 'slice-expr-bar-compact'
                  : ''
              }`}
            >
              {blindMode ? (
                <span className="muted-sm" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <EyeOff size={13} className="brand-icon" />
                  盲听模式已开启：已隐藏本段字幕与地道表达剧透（可搭配「切片循环」或「单句循环」磨耳朵，按 M 或点单句「偷看本句」核对）
                </span>
              ) : (
                <>
                  <span className="bar-label">
                    <Filter size={13} /> 本段地道表达
                    {sliceExpressions.length + aiSliceIdioms.length > 0
                      ? ` (${sliceExpressions.length + aiSliceIdioms.length})`
                      : ''}
                    ：
                  </span>
                  {sliceExpressions.length === 0 &&
                    aiSliceIdioms.length === 0 &&
                    !miningSliceIdioms &&
                    preloadStatus.activeSliceId !== activeSlice?.id && (
                      <span className="muted-sm" style={{ margin: 0 }}>
                        本段暂无预置词库命中
                      </span>
                    )}
                  {sliceExpressions.map((ex) => (
                    <button
                      key={ex.term}
                      className={`expr-chip ${CATEGORY_META[ex.category].cls} ${
                        inspected?.term.toLowerCase() === ex.term.toLowerCase() ? 'selected' : ''
                      }`}
                      onClick={() => inspectExpression(ex)}
                    >
                      {ex.term} <span className="chip-zh">({ex.zh.split('/')[0].trim()})</span>
                    </button>
                  ))}
                  {aiSliceIdioms.map((aiEx) => (
                    <button
                      key={`ai-${aiEx.term}`}
                      className={`expr-chip expr-chip-ai ${CATEGORY_META[aiEx.category].cls} ${
                        inspected?.term.toLowerCase() === aiEx.term.toLowerCase() ? 'selected' : ''
                      }`}
                      title={aiEx.whyImportant || aiEx.en || aiEx.zh}
                      onClick={() => {
                        const rx = new RegExp(
                          `\\b${aiEx.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
                          'i'
                        )
                        const occSegs = dataset.segments.filter((s) => rx.test(s.text)).slice(0, 30)
                        const base = occSegs.length
                          ? occSegs
                          : sliceSegments.filter((s) =>
                              s.text.toLowerCase().includes(aiEx.term.toLowerCase())
                            )
                        const occs = (base.length ? base : activeSegment ? [activeSegment] : []).map(
                          (s) => ({
                            segId: s.id,
                            ts: s.ts,
                            start: s.start,
                            speaker: s.speaker,
                            chapter: s.chapter,
                            text: s.text,
                          })
                        )
                        inspectExpression({
                          term: aiEx.term,
                          category: aiEx.category,
                          zh: aiEx.zh,
                          en: aiEx.en,
                          count: occs.length,
                          occurrences: occs,
                        })
                      }}
                    >
                      ✦ {aiEx.term} <span className="chip-zh">({aiEx.zh.split('/')[0].trim()})</span>
                    </button>
                  ))}
                  {preloadStatus.running && preloadStatus.activeSliceId === activeSlice?.id && !miningSliceIdioms ? (
                    <span className="btn-ai-mine btn-ai-mine-bg">
                      <Loader2 size={12} className="spin" /> 后台提取中...
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn-ai-mine"
                      disabled={miningSliceIdioms}
                      onClick={() => void handleMineSliceIdioms()}
                      title={`用本机 ${settings.aiModel} 扫描本段字幕，提取隐藏地道表达`}
                    >
                      {miningSliceIdioms ? (
                        <Loader2 size={12} className="spin" />
                      ) : (
                        <Bot size={12} />
                      )}
                      {miningSliceIdioms
                        ? '本机模型提取中...'
                        : aiSliceIdioms.length > 0
                          ? '重新提取'
                          : 'AI 提取本段表达'}
                    </button>
                  )}
                  {miningSliceErr && <span className="mine-err">{miningSliceErr}</span>}
                </>
              )}
            </div>

            {/* Interactive Sentences with Click-Any-Word Token Bar on Active Row */}
            <div className="transcript-list">
              {sliceSegments.map((seg, idx) => {
                const isActive = seg.id === activeSegment?.id
                const isBlurred = blindMode && !revealedSegIds[seg.id]
                const clickableWords = isActive && !isBlurred ? extractClickableWords(seg.text) : []
                const activePace: DubCountdownState | null =
                  isActive && dubRecordingState
                    ? dubRecordingState.scope === 'sentence'
                      ? dubRecordingState
                      : computeDubCountdownState({
                          startSec: seg.start,
                          endSec: seg.end,
                          playbackRate,
                          elapsedWallMs:
                            (Math.max(0, currentTime - seg.start) / (playbackRate || 1)) * 1000,
                        })
                    : null

                return (
                  <div
                    key={seg.id}
                    ref={(node) => {
                      if (node) segRowRefs.current.set(seg.id, node)
                      else segRowRefs.current.delete(seg.id)
                    }}
                    className={`seg-row ${isActive ? 'active' : ''}`}
                    data-tutor-source="transcript"
                    data-seg-id={seg.id}
                    onClick={() => {
                      const sel = window.getSelection()?.toString().trim()
                      if (sel && sel.length >= 2) return
                      playSegment(seg)
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      const sel = window.getSelection()?.toString().trim()
                      if (sel) inspectAnyTerm(sel, seg, settings.quickClickAddsToWordbook)
                    }}
                    onMouseUp={() => {
                      const sel = window.getSelection()?.toString().trim()
                      if (sel && sel.length >= 2 && sel.split(/\s+/).length <= 5) {
                        inspectAnyTerm(sel, seg, false)
                      }
                    }}
                  >
                    <div className="seg-meta">
                      <span className="seg-idx">#{idx + 1}</span>
                      <span className="seg-ts">{seg.ts}</span>
                      <span className="seg-speaker">{seg.speaker}</span>
                      {(threadMsgCountBySeg.get(seg.id) ?? 0) > 0 && (
                        <button
                          type="button"
                          className="seg-tutor-badge"
                          title="此句有已保存的 AI 追问记录，点击展开继续聊"
                          onClick={(e) => {
                            e.stopPropagation()
                            setActiveSegId(seg.id)
                            setTutorQuoteOverride({ sourceKind: 'transcript', segId: seg.id })
                            setTutorTabActive(true)
                          }}
                        >
                          <MessageCircle size={10} /> {threadMsgCountBySeg.get(seg.id)}
                        </button>
                      )}
                      {(noteCountBySeg.get(seg.id) ?? 0) > 0 && (
                        <button
                          type="button"
                          className="seg-note-badge"
                          title="此句已收藏学习笔记，点击查看"
                          onClick={(e) => {
                            e.stopPropagation()
                            setLeftTab('notes')
                          }}
                        >
                          <StickyNote size={10} /> {noteCountBySeg.get(seg.id)}
                        </button>
                      )}
                      {activePace && (
                        <span
                          className={`seg-dub-pace-pill ${
                            activePace.isOvertime
                              ? 'overtime'
                              : activePace.isEndingSoon
                                ? 'ending-soon'
                                : ''
                          }`}
                        >
                          {activePace.isOvertime
                            ? `已到点 ${activePace.formattedRemaining}`
                            : `本句剩 ${activePace.formattedRemaining}`}
                        </span>
                      )}
                      {blindMode && (
                        <button
                          type="button"
                          className="peek-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            setRevealedSegIds((prev) => ({ ...prev, [seg.id]: !prev[seg.id] }))
                          }}
                        >
                          {isBlurred ? '偷看本句' : '重新遮住'}
                        </button>
                      )}
                    </div>

                    <div className={`seg-text ${isBlurred ? 'blurred' : ''}`}>
                      {renderHighlightedText(seg, exprMap, inspectExpression)}
                    </div>

                    {activePace && (
                      <div className="seg-dub-pace-track" aria-hidden="true">
                        <div
                          className={`seg-dub-pace-fill ${
                            activePace.isOvertime
                              ? 'overtime'
                              : activePace.isEndingSoon
                                ? 'ending-soon'
                                : ''
                          }`}
                          style={{
                            width: `${Math.max(0, Math.min(100, activePace.progressPct))}%`,
                          }}
                        />
                      </div>
                    )}

                    {/* Zero-friction Click-Any-Word Bar for the active sentence */}
                    {clickableWords.length > 0 && (
                      <div
                        className="word-chips-bar"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="word-chips-label">点词一键入本：</span>
                        {clickableWords.map((w) => {
                          const saved = wordbookTermSet.has(w.toLowerCase())
                          return (
                            <button
                              key={w}
                              type="button"
                              className={`word-chip ${saved ? 'saved' : ''}`}
                              onClick={() => inspectAnyTerm(w, seg, true)}
                              title={
                                saved
                                  ? '已在词本中，点击查看音标与全片语境'
                                  : '点击自动查音标、关联全片例句并加入当前词本分类'
                              }
                            >
                              {saved ? <Check size={11} /> : <Plus size={11} />}
                              {w}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </section>

          {/* RIGHT INSPECTOR */}
          <aside className="sidebar-right">
            <RecorderPanel
              videoId={dataset.id}
              segment={activeSegment}
              slice={activeSlice}
              sliceReferenceText={sliceReferenceText}
              settings={settings}
              playbackRate={playbackRate}
              speechLang={settings.speechLang}
              abPauseMs={settings.abPauseMs}
              hasLocalVideo={activeVideoMeta?.localMedia?.kind === 'video'}
              blindMaskActive={Boolean(blindMode && activeSegment && !revealedSegIds[activeSegment.id])}
              onPlayOriginal={(seg, onEnded) => playSegment(seg, onEnded)}
              onPlayOriginalRange={(start, end, rate, onEnded) => {
                lastPlayerTimeRef.current = start
                seekGuardUntilRef.current = Date.now() + 1100
                rangeEndCallbackRef.current = onEnded ?? null
                playerRef.current?.playRange(start, end, false, rate, 'ab')
              }}
              onStartSyncedDubRecord={(opts) => {
                lastPlayerTimeRef.current = opts.start
                seekGuardUntilRef.current = Date.now() + 1100
                rangeEndCallbackRef.current = null
                playerRef.current?.startSyncedDubRecordRange(opts)
              }}
              onPlayVideoWithDub={(opts) => {
                lastPlayerTimeRef.current = opts.start
                seekGuardUntilRef.current = Date.now() + 1100
                rangeEndCallbackRef.current = null
                playerRef.current?.playVideoWithDub(opts)
              }}
              onStopDubPlayback={() => playerRef.current?.stopDubPlayback()}
              onRestoreVideoAudio={() => playerRef.current?.restoreAudioState()}
              onPauseOriginal={() => playerRef.current?.pause()}
              onCountdownChange={setDubCountdown}
              onDubBannerChange={setDubOverlayBanner}
              onDubCountdownStateChange={setDubRecordingState}
              onOpenLibrary={() => setLibraryOpen(true)}
            />

            <InspectorPanel
              inspected={inspected}
              inspectorMode={inspectorMode}
              activeSegmentExpressions={activeSegmentExpressions}
              wordbookTermSet={wordbookTermSet}
              settings={settings}
              videoId={dataset.id}
              videoTitle={dataset.title}
              videoAiBundle={videoAiBundle}
              activeSegment={activeSegment}
              surroundingContext={surroundingContext}
              categoryMeta={CATEGORY_META}
              savedEntry={
                inspected
                  ? wordbook.find((w) => w.term.toLowerCase() === inspected.term.toLowerCase()) ??
                    null
                  : null
              }
              wordGroups={wordGroups}
              videoExpressions={dataset.expressions}
              noteInput={noteInput}
              saveGroup={saveGroup}
              savedToast={savedToast}
              onToggleFollowMode={() =>
                setInspectorMode((prev) =>
                  prev.kind === 'following' ? { kind: 'pinned' } : { kind: 'following' }
                )
              }
              onEditorOpenChange={(open) => {
                setInspectorMode((prev) => {
                  if (open) {
                    const returnTo = prev.kind === 'following' ? 'following' : 'pinned'
                    return { kind: 'editing', returnTo }
                  }
                  if (prev.kind === 'editing') {
                    return { kind: prev.returnTo }
                  }
                  return prev
                })
              }}
              onAiItemPersisted={(profileKey, itemType, itemKey, payload, summary) =>
                applyAiItemToBundleState(dataset.id, profileKey, itemType, itemKey, payload, summary)
              }
              onChangeNote={setNoteInput}
              onChangeSaveGroup={setSaveGroup}
              onAddGroup={(label) => handleAddWordGroup(label)}
              onSaveToWordbook={saveInspectedToWordbook}
              onRemoveFromWordbook={(entryId) => {
                setWordbook((prev) => prev.filter((w) => w.id !== entryId))
                showToast('已从词本移出')
              }}
              onJumpToSegment={(segId) => jumpToSegmentById(segId)}
              onInspectTerm={(term) => inspectAnyTerm(term, activeSegment, false)}
              onInspectExpression={(ex) => inspectExpression(ex, { pin: true })}
              onRetryLookup={triggerDictionaryLookup}
              onOpenSettings={() => setSettingsOpen(true)}
              tutorTabActive={tutorTabActive && tutorViewMode === 'inline'}
              tutorMessageCount={activeTutorMsgCount}
              onActivateTutorTab={(active) => {
                setTutorTabActive(active)
                if (active) setTutorViewMode('inline')
              }}
              onQuickAskTutor={(params) =>
                triggerTutorAsk({
                  quote: params.quote,
                  sourceKind: params.sourceKind,
                  prompt: params.prompt,
                  autoSend: params.autoSend,
                })
              }
              tutorSlot={
                tutorViewMode === 'inline' ? (
                  <TutorPanel
                    anchor={tutorAnchor}
                    settings={settings}
                    threads={tutorThreads}
                    pendingRequest={pendingTutorRequest}
                    viewMode="inline"
                    onChangeViewMode={(next) => {
                      setTutorViewMode(next)
                      if (next === 'inline') setTutorTabActive(true)
                    }}
                    onConsumePendingRequest={(id) =>
                      setPendingTutorRequest((cur) => (cur?.id === id ? null : cur))
                    }
                    onUpsertThread={handleUpsertTutorThread}
                    onDeleteThread={handleDeleteTutorThread}
                    onSaveNote={handleSaveStudyNote}
                    onAppendToWordbook={handleAppendTutorToWordbook}
                    onCreateFlashcard={handleCreateFlashcardFromTutor}
                    onJumpToSegment={(segId) => jumpToSegmentById(segId)}
                    onClearQuote={() => setTutorQuoteOverride(null)}
                    onOpenSettings={() => setSettingsOpen(true)}
                  />
                ) : null
              }
            />
          </aside>
        </main>
      )}

      {/* Global "Select Anything on Page -> Ask Local AI / Slow Read / Save Note" Floating Popover */}
      {dataset && (
        <SelectionAskPopover
          settings={settings}
          disabled={libraryOpen || reviewOpen || settingsOpen || dialogueOpen}
          onAskSelection={(params) =>
            triggerTutorAsk({
              quote: params.quote,
              sourceKind: params.sourceKind,
              segId: params.segId,
              prompt: params.prompt,
              autoSend: params.autoSend,
            })
          }
          onSaveSelectionAsNote={(params) => {
            const targetSeg = params.segId
              ? dataset.segments.find((s) => s.id === params.segId) ?? activeSegment
              : activeSegment
            void handleSaveStudyNote({
              anchor: {
                videoId: dataset.id,
                videoTitle: dataset.title,
                segId: targetSeg?.id,
                segTs: targetSeg?.ts,
                segStart: targetSeg?.start,
                sentence: targetSeg?.text,
                term: inspected?.term,
                quote: params.quote,
                sourceKind: params.sourceKind,
              },
              content: params.quote,
              tag: inferStudyNoteTag('', params.quote, params.sourceKind),
            })
          }}
        />
      )}

      {/* Expanded Tutor Window: Resizable Side Slide-Over Drawer OR Spacious Centered Modal (⌘J) */}
      {dataset && tutorViewMode !== 'inline' && (
        <div
          className={tutorViewMode === 'modal' ? 'tutor-modal-backdrop' : 'tutor-drawer-backdrop'}
          onClick={() => setTutorViewMode('inline')}
        >
          <div
            className={tutorViewMode === 'modal' ? 'tutor-modal-shell' : 'tutor-drawer-shell'}
            style={
              tutorViewMode === 'drawer'
                ? { width: `min(${tutorDrawerWidth}px, 94vw)` }
                : undefined
            }
            onClick={(e) => e.stopPropagation()}
          >
            {tutorViewMode === 'drawer' && (
              <div
                className="tutor-drawer-resize-handle"
                title="向左拖动可自由拉宽追问抽屉"
                onMouseDown={startResizeTutorDrawer}
              />
            )}
            <TutorPanel
              anchor={tutorAnchor}
              settings={settings}
              threads={tutorThreads}
              pendingRequest={pendingTutorRequest}
              viewMode={tutorViewMode}
              onChangeViewMode={(next) => {
                setTutorViewMode(next)
                if (next === 'inline') setTutorTabActive(true)
              }}
              onConsumePendingRequest={(id) =>
                setPendingTutorRequest((cur) => (cur?.id === id ? null : cur))
              }
              onUpsertThread={handleUpsertTutorThread}
              onDeleteThread={handleDeleteTutorThread}
              onSaveNote={handleSaveStudyNote}
              onAppendToWordbook={handleAppendTutorToWordbook}
              onCreateFlashcard={handleCreateFlashcardFromTutor}
              onJumpToSegment={(segId) => jumpToSegmentById(segId)}
              onClearQuote={() => setTutorQuoteOverride(null)}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          </div>
        </div>
      )}

      {/* Cmd+K Video Library Modal */}
      <LibraryModal
        open={libraryOpen}
        videos={allVideos}
        activeVideoId={activeVideoId}
        completedSlices={completedSlices}
        settings={settings}
        onClose={() => setLibraryOpen(false)}
        onSelectVideo={(id) => setActiveVideoId(id)}
        onAutoImportedVideo={handleAutoImportedVideo}
        onImportCustomVideo={handleImportCustomVideo}
        onDeleteVideo={handleDeleteVideo}
        onUpdateVideoMeta={handleUpdateVideoMeta}
        onLocalMediaChanged={(vid, localMedia) => {
          setBuiltinVideos((prev) =>
            prev.map((v) => (v.id === vid ? { ...v, localMedia } : v))
          )
          if (localMedia) setPreferLocalMedia(true)
        }}
      />

      {/* Context Flashcard Review Modal */}
      <FlashcardReviewModal
        open={reviewOpen}
        entries={wordbook}
        settings={settings}
        masteredGroupId={masteredGroupId}
        onClose={() => setReviewOpen(false)}
        onRate={handleRateFlashcard}
        onPlayContext={(videoId, segId) => {
          jumpToSegmentById(segId, videoId)
        }}
      />

      {/* Native Open-Ended Dialogue & 6-Dimension Real-Time Coaching Studio */}
      {dataset && (
        <DialogueStudioModal
          open={dialogueOpen}
          dataset={dataset}
          activeSlice={activeSlice}
          wordbook={wordbook}
          settings={settings}
          onClose={() => setDialogueOpen(false)}
          onSaveNote={handleSaveStudyNote}
          onCreateFlashcard={handleCreateFlashcardFromTutor}
          onOpenSettings={() => {
            setDialogueOpen(false)
            setSettingsOpen(true)
          }}
        />
      )}

      {/* Panoramic System Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        wordGroups={wordGroups}
        wordbook={wordbook}
        completedSlices={completedSlices}
        onClose={() => setSettingsOpen(false)}
        onChangeSettings={(next) => {
          setSettings(next)
          if (next.defaultPlaybackRate !== settings.defaultPlaybackRate) {
            setPlaybackRate(next.defaultPlaybackRate)
          }
          if (next.defaultLoopSentence !== settings.defaultLoopSentence) {
            setLoopMode(next.defaultLoopSentence ? 'sentence' : 'off')
          }
          if (next.defaultBlindMode !== settings.defaultBlindMode) {
            setBlindMode(next.defaultBlindMode)
          }
        }}
        onAddGroup={handleAddWordGroup}
        onRenameGroup={handleRenameGroup}
        onDeleteGroup={handleDeleteGroup}
        onRestoreBackup={handleRestoreBackup}
        onLexiconReindexed={() => {
          fetch('/data/videos.json')
            .then((r) => r.json())
            .then((data: { videos?: VideoMeta[] }) => {
              if (Array.isArray(data.videos)) setBuiltinVideos(data.videos)
            })
            .catch(() => {})
          setReloadNonce((n) => n + 1)
        }}
      />
    </div>
  )
}
