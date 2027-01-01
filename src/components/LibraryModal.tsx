import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  Film,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  Puzzle,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type { AppSettings, EchoLabOfflinePack, LocalMediaInfo, VideoDataset, VideoMeta } from '../types'
import {
  getVideoOfflinePackExportStatus,
  importOfflineCoursePack,
} from '../utils/aiBundleClient'
import { extractYouTubeId } from '../utils/dictionary'
import { buildCustomDataset, formatSliceDurationLabel } from '../utils/transcriptParser'

interface Props {
  open: boolean
  videos: VideoMeta[]
  activeVideoId: string
  completedSlices: Record<string, boolean>
  settings: AppSettings
  onClose: () => void
  onSelectVideo: (videoId: string) => void
  onAutoImportedVideo: (meta: VideoMeta, dataset: VideoDataset) => void
  onImportCustomVideo: (
    meta: VideoMeta,
    dataset: VideoDataset
  ) => { ok: boolean; error?: string }
  onDeleteVideo: (videoId: string) => Promise<{ ok: boolean; error?: string }>
  onUpdateVideoMeta: (
    videoId: string,
    patch: { title: string; speakers: string; accent: string; tags: string[] }
  ) => Promise<{ ok: boolean; error?: string }>
  onLocalMediaChanged?: (videoId: string, localMedia: LocalMediaInfo | null) => void
}

const CHROME_STORE_URL =
  'https://chromewebstore.google.com/detail/hfelfahdalkblfcpkkgpcgoceanankjl'

interface MediaDownloadProgress {
  videoId: string
  mediaType: 'audio' | 'video'
  status: 'starting' | 'downloading' | 'merging' | 'done' | 'error'
  percent: number
  downloaded?: string
  total?: string
  speed?: string
  eta?: string
  phaseLabel: string
  error?: string
  localMedia?: LocalMediaInfo | null
  updatedAt: number
}

const ACCENT_SUGGESTIONS = [
  'US English',
  'British English',
  'Indian English',
  'Australian English',
  'EU / International English',
]

/**
 * Dynamically fills the full available row width with as many filter pills as fit on 1 line,
 * collapsing only genuinely overflowing pills behind a compact `+N` expand toggle.
 */
function SingleRowFilterBar({
  label,
  items,
  selected,
  expanded,
  onSelect,
  onToggleExpand,
}: {
  label: string
  items: string[]
  selected: string
  expanded: boolean
  onSelect: (value: string) => void
  onToggleExpand: () => void
}) {
  const rowRef = useRef<HTMLDivElement | null>(null)
  const measureRef = useRef<HTMLDivElement | null>(null)
  const [fitCount, setFitCount] = useState<number>(items.length)

  useEffect(() => {
    const compute = () => {
      const row = rowRef.current
      const measure = measureRef.current
      if (!row || !measure) return
      const available = row.clientWidth
      if (available <= 0) return

      const labelEl = measure.querySelector('[data-measure-label]') as HTMLElement | null
      const pillEls = Array.from(measure.querySelectorAll('[data-measure-pill]')) as HTMLElement[]
      const gap = 5
      const labelW = (labelEl?.offsetWidth ?? 44) + gap
      const expandBtnReserve = 56 // space for "+N" pill when overflow occurs

      // First check if ALL pills fit on 1 row without any "+N" button
      let totalAll = labelW
      for (let i = 0; i < pillEls.length; i += 1) {
        totalAll += pillEls[i].offsetWidth + (i > 0 ? gap : 0)
      }
      if (totalAll <= available) {
        setFitCount(items.length)
        return
      }

      // Otherwise pack as many pills as fit alongside the "+N" button
      let used = labelW
      let count = 0
      for (let i = 0; i < pillEls.length; i += 1) {
        const w = pillEls[i].offsetWidth + (i > 0 ? gap : 0)
        if (used + w + gap + expandBtnReserve <= available) {
          used += w
          count += 1
        } else {
          break
        }
      }
      setFitCount(Math.max(2, count))
    }

    compute()
    const observer = new ResizeObserver(compute)
    if (rowRef.current) observer.observe(rowRef.current)
    return () => observer.disconnect()
  }, [items, expanded])

  const visibleItems = useMemo(() => {
    if (expanded || fitCount >= items.length) return items
    const base = items.slice(0, fitCount)
    if (selected !== '全部' && !base.includes(selected)) {
      return [...base.slice(0, Math.max(1, fitCount - 1)), selected]
    }
    return base
  }, [items, expanded, fitCount, selected])

  const hiddenCount = Math.max(0, items.length - visibleItems.length)

  return (
    <div ref={rowRef} className={`filter-group ${expanded ? '' : 'filter-group-single'}`} style={{ position: 'relative' }}>
      <span className="filter-label">{label}</span>
      {visibleItems.map((item) => (
        <button
          key={item}
          type="button"
          className={selected === item ? 'pill active' : 'pill'}
          onClick={() => onSelect(item)}
        >
          {item}
        </button>
      ))}
      {(hiddenCount > 0 || expanded) && items.length > fitCount && (
        <button
          type="button"
          className="pill pill-expand-btn"
          onClick={onToggleExpand}
          title={expanded ? `收起更多${label.replace('：', '')}` : `展开其余 ${hiddenCount} 项`}
        >
          {expanded ? (
            <>
              <ChevronUp size={12} /> 收起
            </>
          ) : (
            <>
              <Plus size={11} /> {hiddenCount}
            </>
          )}
        </button>
      )}
      {/* Offscreen measurement strip to pack the exact full row width */}
      <div
        ref={measureRef}
        aria-hidden="true"
        style={{
          position: 'absolute',
          visibility: 'hidden',
          pointerEvents: 'none',
          top: 0,
          left: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          whiteSpace: 'nowrap',
        }}
      >
        <span data-measure-label className="filter-label">
          {label}
        </span>
        {items.map((item) => (
          <span key={item} data-measure-pill className="pill">
            {item}
          </span>
        ))}
      </div>
    </div>
  )
}

export function LibraryModal({
  open,
  videos,
  activeVideoId,
  completedSlices,
  settings,
  onClose,
  onSelectVideo,
  onAutoImportedVideo,
  onImportCustomVideo,
  onDeleteVideo,
  onUpdateVideoMeta,
  onLocalMediaChanged,
}: Props) {
  const [mode, setMode] = useState<'browse' | 'import'>('browse')
  const [query, setQuery] = useState('')
  const [accentFilter, setAccentFilter] = useState<string>('全部')
  const [tagFilter, setTagFilter] = useState<string>('全部')
  const [expandAccents, setExpandAccents] = useState(false)
  const [expandTags, setExpandTags] = useState(false)
  const [cursor, setCursor] = useState(0)

  // Inline video metadata editor
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editSpeakers, setEditSpeakers] = useState('')
  const [editAccent, setEditAccent] = useState('')
  const [editTags, setEditTags] = useState('')
  const [editSaving, setEditSaving] = useState(false)
  const [editErr, setEditErr] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteErr, setDeleteErr] = useState<string | null>(null)
  const [packMsg, setPackMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [packImporting, setPackImporting] = useState(false)
  const [mediaBusyId, setMediaBusyId] = useState<string | null>(null)
  const [mediaProgressMap, setMediaProgressMap] = useState<Record<string, MediaDownloadProgress>>({})
  const [cookiesUploading, setCookiesUploading] = useState(false)
  const [mediaAuthGuide, setMediaAuthGuide] = useState<{
    videoId: string
    youtubeId: string
    title: string
    mediaType: 'audio' | 'video'
    openedAt: number
  } | null>(null)

  // One-input automatic import
  const [urlInput, setUrlInput] = useState('')
  const [autoLoading, setAutoLoading] = useState(false)
  const [importErr, setImportErr] = useState<string | null>(null)
  const [importStatus, setImportStatus] = useState<string | null>(null)
  const [authGuide, setAuthGuide] = useState<{
    videoId: string
    title?: string
    speakers?: string
    extensionDir?: string
  } | null>(null)
  const [copiedKey, setCopiedKey] = useState<'extUrl' | 'extPath' | null>(null)
  const [clipboardTip, setClipboardTip] = useState<string | null>(null)

  // Optional manual fallback accordion
  const [showManual, setShowManual] = useState(false)
  const [titleInput, setTitleInput] = useState('')
  const [speakersInput, setSpeakersInput] = useState('')
  const [accentInput, setAccentInput] = useState('US English')
  const [tagsInput, setTagsInput] = useState('')
  const [subInput, setSubInput] = useState('')

  const searchRef = useRef<HTMLInputElement | null>(null)
  const urlRef = useRef<HTMLInputElement | null>(null)
  const subRef = useRef<HTMLTextAreaElement | null>(null)
  const manualSubmitRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (open && mode === 'browse') {
      window.setTimeout(() => searchRef.current?.focus(), 20)
      setCursor(0)
    } else if (open && mode === 'import') {
      window.setTimeout(() => urlRef.current?.focus(), 20)
    }
  }, [open, mode])

  // Smart ranking: combine recency (newest imported videos) + usage frequency
  const allAccents = useMemo(() => {
    const stats = new Map<string, { count: number; firstIdx: number }>()
    videos.forEach((v, idx) => {
      const a = (v.accent || '').trim()
      if (!a) return
      const cur = stats.get(a)
      if (cur) cur.count += 1
      else stats.set(a, { count: 1, firstIdx: idx })
    })
    const sorted = Array.from(stats.entries())
      .sort((a, b) => {
        const scoreA = a[1].count + (a[1].firstIdx === 0 ? 3 : a[1].firstIdx === 1 ? 1 : 0)
        const scoreB = b[1].count + (b[1].firstIdx === 0 ? 3 : b[1].firstIdx === 1 ? 1 : 0)
        if (scoreB !== scoreA) return scoreB - scoreA
        return a[1].firstIdx - b[1].firstIdx
      })
      .map(([k]) => k)
    return ['全部', ...sorted]
  }, [videos])

  const allTags = useMemo(() => {
    const stats = new Map<string, { count: number; firstIdx: number }>()
    videos.forEach((v, idx) => {
      v.tags.forEach((raw) => {
        const t = raw.trim()
        if (!t) return
        const cur = stats.get(t)
        if (cur) cur.count += 1
        else stats.set(t, { count: 1, firstIdx: idx })
      })
    })
    const sorted = Array.from(stats.entries())
      .sort((a, b) => {
        const scoreA = a[1].count + (a[1].firstIdx === 0 ? 3 : a[1].firstIdx === 1 ? 1 : 0)
        const scoreB = b[1].count + (b[1].firstIdx === 0 ? 3 : b[1].firstIdx === 1 ? 1 : 0)
        if (scoreB !== scoreA) return scoreB - scoreA
        return a[1].firstIdx - b[1].firstIdx
      })
      .map(([k]) => k)
    return ['全部', ...sorted]
  }, [videos])

  const accentSuggestions = useMemo(() => {
    const s = new Set<string>(ACCENT_SUGGESTIONS)
    videos.forEach((v) => {
      if (v.accent?.trim()) s.add(v.accent.trim())
    })
    return Array.from(s)
  }, [videos])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return videos.filter((v) => {
      if (accentFilter !== '全部' && v.accent !== accentFilter) return false
      if (tagFilter !== '全部' && !v.tags.includes(tagFilter)) return false
      if (!q) return true
      return (
        v.title.toLowerCase().includes(q) ||
        v.speakers.toLowerCase().includes(q) ||
        v.accent.toLowerCase().includes(q) ||
        v.tags.some((t) => t.toLowerCase().includes(q))
      )
    })
  }, [videos, query, accentFilter, tagFilter])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (mode === 'browse' && !editingId && filtered.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setCursor((c) => (c + 1) % filtered.length)
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          setCursor((c) => (c - 1 + filtered.length) % filtered.length)
        } else if (e.key === 'Enter' && (e.target as HTMLElement)?.tagName !== 'BUTTON') {
          e.preventDefault()
          const target = filtered[cursor]
          if (target) {
            onSelectVideo(target.id)
            onClose()
          }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, mode, editingId, filtered, cursor, onClose, onSelectVideo])

  // Poll live yt-dlp download progress (works both during active clicks AND if modal was reopened mid-download)
  const hasActiveMediaJob = useMemo(
    () =>
      Boolean(mediaBusyId) ||
      Object.values(mediaProgressMap).some(
        (j) => j.status === 'starting' || j.status === 'downloading' || j.status === 'merging'
      ),
    [mediaBusyId, mediaProgressMap]
  )

  useEffect(() => {
    if (!open || mode !== 'browse') return
    let cancelled = false

    const pollProgress = async () => {
      try {
        const res = await fetch('/api/media/progress')
        if (!res.ok || cancelled) return
        const data = (await res.json()) as {
          ok?: boolean
          jobs?: Record<string, MediaDownloadProgress>
        }
        if (cancelled || !data.jobs) return
        const nextJobs = data.jobs
        setMediaProgressMap(nextJobs)
        for (const [vid, job] of Object.entries(nextJobs)) {
          if (job.status === 'done' && job.localMedia) {
            onLocalMediaChanged?.(vid, job.localMedia)
          }
        }
      } catch {
        // ignore transient poll errors
      }
    }

    void pollProgress()
    if (!hasActiveMediaJob) return
    const timer = window.setInterval(() => void pollProgress(), 500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [open, mode, hasActiveMediaJob, onLocalMediaChanged])

  // Auto-detect when the user clicks "一键同步 YouTube 登录态" in our EchoLab Companion Extension
  // and immediately resume caching without requiring any extra click.
  useEffect(() => {
    if (!open || !mediaAuthGuide) return
    let cancelled = false
    let triggered = false

    const checkSynced = async () => {
      if (cancelled || triggered) return
      try {
        const res = await fetch('/api/settings/cookies-status')
        if (!res.ok) return
        const data = (await res.json()) as { configured?: boolean; updatedAt?: number | null }
        if (
          !cancelled &&
          !triggered &&
          data.configured &&
          typeof data.updatedAt === 'number' &&
          data.updatedAt > mediaAuthGuide.openedAt
        ) {
          triggered = true
          const g = mediaAuthGuide
          setMediaAuthGuide(null)
          setPackMsg({
            ok: true,
            text: '✓ 已收到 EchoLab 伴侣插件同步的本机登录态，正在自动为你继续缓存离线媒体...',
          })
          void handleCacheYoutubeMedia(g.videoId, g.youtubeId, g.title, g.mediaType)
        }
      } catch {
        // ignore transient errors
      }
    }

    const timer = window.setInterval(() => void checkSynced(), 2500)
    const onFocus = () => void checkSynced()
    window.addEventListener('focus', onFocus)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mediaAuthGuide])

  if (!open) return null

  function getDoneCount(v: VideoMeta): number {
    let n = 0
    const prefix = `${v.id}:`
    Object.entries(completedSlices).forEach(([k, val]) => {
      if (val && k.startsWith(prefix)) n++
    })
    return n
  }

  async function copyGuideText(key: 'extUrl' | 'extPath', text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000)
    } catch {
      // Fallback: prompt user to copy manually
      window.prompt('请复制以下内容：', text)
    }
  }

  async function handlePasteTranscriptFromClipboard() {
    setShowManual(true)
    setClipboardTip(null)
    try {
      const text = await navigator.clipboard.readText()
      if (text && text.trim().length > 0) {
        setSubInput(text)
        setClipboardTip('已从剪贴板粘贴字幕，核对下方标题后点「解析手动字幕并入库」即可！')
        window.setTimeout(() => {
          manualSubmitRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }, 60)
        return
      }
      setClipboardTip('剪贴板为空：请先在 YouTube 视频页复制转录稿，再回来粘贴。')
    } catch {
      setClipboardTip('已展开字幕框，请直接在下方框内按 ⌘V / Ctrl+V 粘贴字幕。')
    }
    window.setTimeout(() => {
      subRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      subRef.current?.focus()
    }, 60)
  }

  async function handleAutoImport() {
    setImportErr(null)
    setImportStatus(null)
    setAuthGuide(null)
    setClipboardTip(null)
    const ytId = extractYouTubeId(urlInput)
    if (!ytId) {
      setImportErr('请输入有效的 YouTube 链接或 11 位视频 ID（例如 Ghu6Od2nCuA）。')
      return
    }

    setAutoLoading(true)
    setImportStatus(
      `正在自动拉取元数据、下载英文字幕（按 ${formatSliceDurationLabel(
        settings.targetSliceSeconds
      )} 切分）...`
    )
    try {
      const res = await fetch('/api/import-youtube', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          urlOrId: ytId,
          proxy: settings.importProxy,
          cookies:
            settings.importCookiesBrowser === 'none' ? 'auto' : settings.importCookiesBrowser,
          cookiesFile: settings.importCookiesFile,
          sliceSec: settings.targetSliceSeconds,
          ...(settings.aiEnabled
            ? {
                aiBaseUrl: settings.aiBaseUrl,
                aiModel: settings.aiModel,
                aiApiKey: settings.aiApiKey,
              }
            : {}),
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        if (data.suggestedMeta) {
          if (data.suggestedMeta.title) {
            setTitleInput(String(data.suggestedMeta.title))
          }
          if (data.suggestedMeta.speakers) {
            setSpeakersInput(String(data.suggestedMeta.speakers))
          }
        }
        if (data.needsAuth) {
          setAuthGuide({
            videoId: ytId,
            title: data.suggestedMeta?.title ? String(data.suggestedMeta.title) : undefined,
            speakers: data.suggestedMeta?.speakers ? String(data.suggestedMeta.speakers) : undefined,
            extensionDir: typeof data.extensionDir === 'string' ? data.extensionDir : undefined,
          })
          return
        }
        setImportErr(
          data.error ||
            '自动抓取字幕失败，系统已展开下方手动粘贴字幕框，粘贴字幕即可直接导入。'
        )
        setShowManual(true)
        return
      }
      onAutoImportedVideo(data.meta, data.dataset)
      setUrlInput('')
      setImportStatus(null)
      setAuthGuide(null)
      setMode('browse')
      onClose()
    } catch {
      setImportErr('无法连接本地自动导入服务，请确认通过 bun run dev 启动，或展开下方手动粘贴字幕。')
      setShowManual(true)
    } finally {
      setAutoLoading(false)
    }
  }

  async function handleUploadLocalMedia(videoId: string, file: File) {
    setMediaBusyId(videoId)
    setPackMsg(null)
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(`/api/videos/${encodeURIComponent(videoId)}/media/upload`, {
        method: 'POST',
        body: form,
      })
      const data = (await res.json()) as {
        ok?: boolean
        localMedia?: LocalMediaInfo | null
        error?: string
      }
      if (!res.ok || !data.ok || !data.localMedia) {
        setPackMsg({ ok: false, text: data.error || '绑定本地音视频失败' })
        return
      }
      onLocalMediaChanged?.(videoId, data.localMedia)
      const mb = (data.localMedia.sizeBytes / (1024 * 1024)).toFixed(1)
      setPackMsg({
        ok: true,
        text: `已绑定本地离线${data.localMedia.kind === 'video' ? '视频' : '音频'}（${mb} MB），现在断网也能零缓冲精准播放！`,
      })
    } catch {
      setPackMsg({ ok: false, text: '上传本地音视频失败，请检查本地服务是否运行。' })
    } finally {
      setMediaBusyId(null)
    }
  }

  async function handleUploadCookiesAndRetry(file: File) {
    const guide = mediaAuthGuide
    setCookiesUploading(true)
    setPackMsg(null)
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch('/api/settings/upload-cookies', {
        method: 'POST',
        body: form,
      })
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (!res.ok || !data.ok) {
        setPackMsg({ ok: false, text: data.error || '导入 cookies.txt 失败，请确认文件格式正确。' })
        return
      }
      setMediaAuthGuide(null)
      setPackMsg({
        ok: true,
        text: 'YouTube 登录凭证已安全保存在本机（不会上传或打包），正在自动为你继续缓存离线媒体...',
      })
      if (guide) {
        void handleCacheYoutubeMedia(guide.videoId, guide.youtubeId, guide.title, guide.mediaType)
      }
    } catch {
      setPackMsg({ ok: false, text: '上传 cookies.txt 失败，请检查本地服务是否正在运行。' })
    } finally {
      setCookiesUploading(false)
    }
  }

  async function handleCancelMediaCache(videoId: string) {
    try {
      await fetch(`/api/videos/${encodeURIComponent(videoId)}/media/cancel`, {
        method: 'POST',
      })
      setMediaProgressMap((prev) => {
        const next = { ...prev }
        delete next[videoId]
        return next
      })
      if (mediaBusyId === videoId) setMediaBusyId(null)
      setPackMsg({ ok: true, text: '已取消本地离线媒体下载。' })
    } catch {
      // ignore
    }
  }

  async function handleCacheYoutubeMedia(
    videoId: string,
    youtubeId: string,
    title: string,
    mediaType: 'audio' | 'video'
  ) {
    const label = mediaType === 'video' ? '视频 (720p MP4)' : '纯音频 (M4A)'
    setMediaBusyId(videoId)
    setMediaAuthGuide(null)
    setPackMsg(null)
    setMediaProgressMap((prev) => ({
      ...prev,
      [videoId]: {
        videoId,
        mediaType,
        status: 'starting',
        percent: 0,
        phaseLabel: `正在连接 YouTube 并准备${mediaType === 'video' ? '720p 视频' : '英文原声音频'}...`,
        updatedAt: Date.now(),
      },
    }))
    try {
      const res = await fetch(`/api/videos/${encodeURIComponent(videoId)}/media/cache`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mediaType,
          proxy: settings.importProxy,
          cookies: settings.importCookiesBrowser,
          cookiesFile: settings.importCookiesFile,
        }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        needsAuth?: boolean
        cancelled?: boolean
        localMedia?: LocalMediaInfo | null
        error?: string
      }
      if (!res.ok || !data.ok || !data.localMedia) {
        setMediaProgressMap((prev) => {
          const next = { ...prev }
          delete next[videoId]
          return next
        })
        if (data.cancelled) {
          setPackMsg({ ok: true, text: '已取消本地离线媒体下载。' })
          return
        }
        if (data.needsAuth) {
          setPackMsg(null)
          setMediaAuthGuide({ videoId, youtubeId, title, mediaType, openedAt: Date.now() })
          return
        }
        setPackMsg({ ok: false, text: data.error || `缓存本地${label}失败` })
        return
      }
      setMediaProgressMap((prev) => {
        const next = { ...prev }
        delete next[videoId]
        return next
      })
      onLocalMediaChanged?.(videoId, data.localMedia)
      const mb = (data.localMedia.sizeBytes / (1024 * 1024)).toFixed(1)
      setPackMsg({
        ok: true,
        text: `已缓存本地离线${data.localMedia.kind === 'video' ? '视频' : '音频'}（${mb} MB），该视频已实现 100% 离线播放！`,
      })
    } catch {
      setMediaProgressMap((prev) => {
        const next = { ...prev }
        delete next[videoId]
        return next
      })
      setPackMsg({ ok: false, text: `缓存本地${label}失败，请确认本机已安装 yt-dlp 或直接绑定本地文件。` })
    } finally {
      setMediaBusyId(null)
    }
  }

  async function handleDeleteLocalMedia(videoId: string) {
    setMediaBusyId(videoId)
    try {
      const res = await fetch(`/api/videos/${encodeURIComponent(videoId)}/media`, {
        method: 'DELETE',
      })
      if (res.ok) {
        onLocalMediaChanged?.(videoId, null)
        setPackMsg({ ok: true, text: '已清理该视频的本地缓存音视频文件，已自动切回在线播放。' })
      }
    } finally {
      setMediaBusyId(null)
    }
  }

  async function handleImportOfflinePackFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setPackImporting(true)
    setPackMsg(null)
    try {
      const raw = await file.text()
      const parsed = JSON.parse(raw) as EchoLabOfflinePack
      const res = await importOfflineCoursePack(parsed)
      if (!res.ok || !res.meta || !res.dataset) {
        setPackMsg({ ok: false, text: res.error || '导入离线学习包失败' })
        return
      }
      onAutoImportedVideo(res.meta, res.dataset)
      setPackMsg({
        ok: true,
        text: `已导入离线学习包「${res.meta.title}」（含 ${res.meta.aiBundles?.length ?? 0} 套预置 AI 解析），无需网络或模型即可直接学习。`,
      })
    } catch {
      setPackMsg({ ok: false, text: '文件不是合法的 .echolab-pack.json 离线学习包。' })
    } finally {
      setPackImporting(false)
    }
  }

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') setSubInput(reader.result)
    }
    reader.readAsText(file)
  }

  function handleManualSubmit() {
    setImportErr(null)
    const ytId = extractYouTubeId(urlInput)
    if (!ytId) {
      setImportErr('请先在上方填入 YouTube 链接或 11 位视频 ID。')
      return
    }
    try {
      const tags = tagsInput
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean)
      const { meta, dataset } = buildCustomDataset({
        youtubeId: ytId,
        title: titleInput.trim() || `YouTube Video ${ytId}`,
        speakers: speakersInput || 'Speaker',
        accent: accentInput,
        tags,
        rawTranscript: subInput,
        targetSliceSeconds: settings.targetSliceSeconds,
      })
      const result = onImportCustomVideo(meta, dataset)
      if (!result.ok) {
        setImportErr(result.error || '浏览器存储空间不足，无法保存该视频，请先导出备份并清理旧数据。')
        return
      }
      setUrlInput('')
      setTitleInput('')
      setSpeakersInput('')
      setSubInput('')
      setShowManual(false)
      setMode('browse')
      onClose()
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : '字幕解析失败')
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-shell modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-row">
            <Film size={18} className="brand-icon" />
            <strong>视频素材库 · Video Library</strong>
            <span className="kbd-hint">⌘K 唤起 · ↑↓ 选择 · Enter 切换</span>
          </div>
          <div className="modal-header-actions">
            <button
              className={mode === 'browse' ? 'btn btn-toggle active' : 'btn btn-ghost'}
              onClick={() => setMode('browse')}
            >
              全部视频 ({videos.length})
            </button>
            <label
              className="btn btn-ghost"
              title="导入 .echolab-pack.json 离线学习包（含字幕与预置 AI 解析，无模型也可直接用）"
            >
              {packImporting ? <Loader2 size={14} className="spin" /> : <Upload size={14} />} 导入离线包
              <input
                type="file"
                accept=".json,.echolab-pack.json"
                onChange={(e) => void handleImportOfflinePackFile(e)}
                hidden
              />
            </label>
            <button
              className={mode === 'import' ? 'btn btn-primary' : 'btn btn-ghost'}
              onClick={() => setMode('import')}
            >
              <Plus size={14} /> 一键导入视频
            </button>
            <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
              <X size={18} />
            </button>
          </div>
        </div>

        {mode === 'browse' ? (
          <div className="modal-body">
            {packMsg && (
              <div
                className={packMsg.ok ? 'toast-ok' : 'error-banner'}
                style={{ marginBottom: 10 }}
              >
                {packMsg.text}
              </div>
            )}

            {mediaAuthGuide && (
              <div className="auth-wizard" style={{ marginBottom: 12 }}>
                <div className="auth-wizard-head">
                  <div>
                    <strong>
                      YouTube 需要验证登录态后才能下载离线
                      {mediaAuthGuide.mediaType === 'video' ? '视频' : '音频'}
                    </strong>
                    <div className="muted-sm" style={{ margin: '2px 0 0' }}>
                      无需命令行、无需找文件夹——直接在网页里按下面任一方案点按钮即可完成《
                      {mediaAuthGuide.title}》的离线缓存：
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    title="关闭向导"
                    onClick={() => setMediaAuthGuide(null)}
                  >
                    <X size={15} />
                  </button>
                </div>

                <div className="auth-wizard-grid">
                  <div className="wizard-card wizard-card-recommended">
                    <div className="wizard-card-header">
                      <span className="wizard-badge wizard-badge-primary">
                        <Sparkles size={12} /> 推荐 · 自家插件 1 键解锁，无需第三方工具
                      </span>
                      <strong>方案一：在 EchoLab 伴侣插件中一键同步登录态</strong>
                    </div>
                    <p className="wizard-desc">
                      无需安装任何第三方导出工具、无需找文件！EchoLab 伴侣插件（v1.1.0+）支持直接把本机浏览器的 YouTube 登录态安全同步到本机 EchoLab（绝不上传云端、绝不进备份），配完一次以后永久可用。
                    </p>
                    <ol className="wizard-steps">
                      <li>
                        <span>
                          确保已安装最新版 <strong>EchoLab 伴侣插件 (v1.1.0+)</strong>（如本地已加载，在{' '}
                          <code>chrome://extensions/</code> 点一下刷新图标即可）
                        </span>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          <a
                            className="wizard-inline-btn wizard-inline-primary"
                            href="/api/extension/download"
                            download="echolab-companion-extension.zip"
                          >
                            <Download size={12} /> 下载最新插件包 (.zip)
                          </a>
                          <a
                            className="wizard-inline-btn wizard-inline-link"
                            href={CHROME_STORE_URL}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <Puzzle size={12} /> Chrome 商店 ↗
                          </a>
                        </div>
                      </li>
                      <li>
                        <span>
                          点浏览器右上角 <strong>EchoLab 伴侣插件图标</strong> → 点{' '}
                          <strong>「一键同步 YouTube 登录态到本机」</strong> → 在弹窗点「允许」
                        </span>
                        <a
                          className="wizard-inline-btn wizard-inline-link"
                          href={`https://www.youtube.com/watch?v=${mediaAuthGuide.youtubeId}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <ExternalLink size={12} /> 确认浏览器已登录 YouTube ↗
                        </a>
                      </li>
                      <li>
                        <span>同步后本页会自动检测并立刻开始缓存，也可手动点下方按钮重试：</span>
                        <button
                          type="button"
                          className="wizard-inline-btn wizard-inline-primary"
                          onClick={() =>
                            void handleCacheYoutubeMedia(
                              mediaAuthGuide.videoId,
                              mediaAuthGuide.youtubeId,
                              mediaAuthGuide.title,
                              mediaAuthGuide.mediaType
                            )
                          }
                        >
                          <Sparkles size={12} /> 我已同步，立即缓存
                          {mediaAuthGuide.mediaType === 'video' ? '视频' : '音频'}
                        </button>
                      </li>
                    </ol>
                    <details style={{ marginTop: 8, fontSize: 11.5, color: 'var(--muted)' }}>
                      <summary style={{ cursor: 'pointer', userSelect: 'none' }}>
                        已有本地 cookies.txt？点此直接手动上传
                      </summary>
                      <div style={{ marginTop: 6 }}>
                        <label className="wizard-inline-btn">
                          {cookiesUploading ? (
                            <Loader2 size={12} className="spin" />
                          ) : (
                            <Upload size={12} />
                          )}
                          {cookiesUploading ? '正在配置并启动缓存...' : '选择本地 cookies.txt 文件'}
                          <input
                            type="file"
                            accept=".txt,text/plain"
                            disabled={cookiesUploading}
                            hidden
                            onChange={(e) => {
                              const f = e.target.files?.[0]
                              e.target.value = ''
                              if (f) void handleUploadCookiesAndRetry(f)
                            }}
                          />
                        </label>
                      </div>
                    </details>
                  </div>

                  <div className="wizard-card">
                    <div className="wizard-card-header">
                      <span className="wizard-badge">免配置 · 直接绑定本地文件</span>
                      <strong>方案二：选择已下载的 .mp4 / .m4a 文件</strong>
                    </div>
                    <p className="wizard-desc">
                      如果电脑里已经下载好了该视频或音频，直接点下方按钮选中即可立即切到本地离线播放器（断网可用、零缓冲）。
                    </p>
                    <ol className="wizard-steps">
                      <li>
                        <span>用常用下载工具保存该视频（.mp4）或纯音频（.m4a / .mp3）</span>
                        <a
                          className="wizard-inline-btn wizard-inline-link"
                          href={`https://www.youtube.com/watch?v=${mediaAuthGuide.youtubeId}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <ExternalLink size={12} /> 打开原视频页 ↗
                        </a>
                      </li>
                      <li>
                        <span>点下方按钮直接选中本地文件绑定到本视频</span>
                        <label className="wizard-inline-btn wizard-inline-primary">
                          <HardDrive size={12} /> 选择本地 .mp4 / .m4a 立即绑定
                          <input
                            type="file"
                            accept="video/*,audio/*,.mp4,.mov,.mkv,.m4a,.mp3,.webm,.wav,.ogg"
                            hidden
                            onChange={(e) => {
                              const f = e.target.files?.[0]
                              e.target.value = ''
                              if (f) {
                                setMediaAuthGuide(null)
                                void handleUploadLocalMedia(mediaAuthGuide.videoId, f)
                              }
                            }}
                          />
                        </label>
                      </li>
                    </ol>
                  </div>
                </div>
              </div>
            )}
            <div className="lib-search-bar">
              <Search size={16} />
              <input
                ref={searchRef}
                placeholder="搜索视频标题、演讲者、口音或技术主题..."
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setCursor(0)
                }}
              />
            </div>

            <div className="lib-filters">
              <SingleRowFilterBar
                label="口音："
                items={allAccents}
                selected={accentFilter}
                expanded={expandAccents}
                onSelect={setAccentFilter}
                onToggleExpand={() => setExpandAccents((v) => !v)}
              />
              <SingleRowFilterBar
                label="主题："
                items={allTags}
                selected={tagFilter}
                expanded={expandTags}
                onSelect={setTagFilter}
                onToggleExpand={() => setExpandTags((v) => !v)}
              />
            </div>

            <div className="lib-grid">
              {filtered.length === 0 ? (
                <div className="empty-hint">
                  没有匹配的视频。点右上角「+ 一键导入视频」，只需输入 YouTube 链接或 ID 即可自动解析入库。
                </div>
              ) : (
                filtered.map((v, idx) => {
                  const done = getDoneCount(v)
                  const pct = v.sliceCount > 0 ? Math.round((done / v.sliceCount) * 100) : 0
                  const isActive = v.id === activeVideoId
                  const isFocused = idx === cursor
                  const isEditing = editingId === v.id
                  return (
                    <div
                      key={v.id}
                      className={`lib-card ${isActive ? 'active' : ''} ${isFocused ? 'focused' : ''}`}
                      onClick={() => {
                        if (isEditing || confirmDeleteId === v.id) return
                        onSelectVideo(v.id)
                        onClose()
                      }}
                      onMouseEnter={() => setCursor(idx)}
                    >
                      {v.id === 'demo-welcome' ? (
                        <div className="lib-thumb lib-thumb-demo">
                          <Sparkles size={22} />
                          <span>MIT Demo</span>
                        </div>
                      ) : (
                        <img
                          className="lib-thumb"
                          src={`https://i.ytimg.com/vi/${v.youtubeId}/mqdefault.jpg`}
                          alt={v.title}
                          loading="lazy"
                        />
                      )}
                      <div className="lib-info">
                        {isEditing ? (
                          <div className="lib-meta-editor" onClick={(e) => e.stopPropagation()}>
                            <input
                              placeholder="视频标题"
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                            />
                            <div className="split-inputs">
                              <input
                                placeholder="演讲者"
                                value={editSpeakers}
                                onChange={(e) => setEditSpeakers(e.target.value)}
                              />
                              <input
                                list="accent-suggestions"
                                placeholder="口音（自由输入）"
                                value={editAccent}
                                onChange={(e) => setEditAccent(e.target.value)}
                              />
                            </div>
                            <div className="save-row">
                              <input
                                style={{ flex: 1 }}
                                placeholder="主题标签（逗号分隔）"
                                value={editTags}
                                onChange={(e) => setEditTags(e.target.value)}
                              />
                              <button
                                type="button"
                                className="btn btn-primary"
                                disabled={editSaving}
                                onClick={async () => {
                                  const nextTags = editTags
                                    .split(/[,，]/)
                                    .map((t) => t.trim())
                                    .filter(Boolean)
                                  setEditSaving(true)
                                  setEditErr(null)
                                  try {
                                    const res = await onUpdateVideoMeta(v.id, {
                                      title: editTitle.trim() || v.title,
                                      speakers: editSpeakers.trim() || v.speakers,
                                      accent: editAccent.trim() || v.accent,
                                      tags: nextTags.length ? nextTags : v.tags,
                                    })
                                    if (!res.ok) {
                                      setEditErr(res.error || '保存视频信息失败，请重试。')
                                      return
                                    }
                                    setEditingId(null)
                                  } finally {
                                    setEditSaving(false)
                                  }
                                }}
                              >
                                {editSaving ? (
                                  <Loader2 size={13} className="spin" />
                                ) : (
                                  <Check size={13} />
                                )}{' '}
                                保存
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost"
                                disabled={editSaving}
                                onClick={() => {
                                  setEditErr(null)
                                  setEditingId(null)
                                }}
                              >
                                取消
                              </button>
                            </div>
                            {editErr && (
                              <div className="error-banner" style={{ marginTop: 6 }}>
                                {editErr}
                              </div>
                            )}
                          </div>
                        ) : (
                          <>
                            <div className="lib-card-top">
                              <span className="lib-title">{v.title}</span>
                              <div className="wb-card-actions">
                                {!v.isCustom && v.id !== 'demo-welcome' && (
                                  v.localMedia ? (
                                    <>
                                      <span
                                        className="tiny-action-btn local-media-bound-badge"
                                        onClick={(e) => e.stopPropagation()}
                                        title={`已绑定本地离线${v.localMedia.kind === 'video' ? '视频' : '音频'} (${(v.localMedia.sizeBytes / (1024 * 1024)).toFixed(1)} MB)`}
                                      >
                                        <HardDrive size={11} /> 离线{v.localMedia.kind === 'video' ? '视频' : '音频'} {(v.localMedia.sizeBytes / (1024 * 1024)).toFixed(0)}MB
                                        <button
                                          type="button"
                                          className="inline-x-btn"
                                          disabled={mediaBusyId === v.id}
                                          title="移除本地缓存音视频"
                                          onClick={() => void handleDeleteLocalMedia(v.id)}
                                        >
                                          <X size={10} />
                                        </button>
                                      </span>
                                      {v.localMedia.kind === 'audio' && (
                                        <button
                                          type="button"
                                          className="tiny-action-btn"
                                          disabled={mediaBusyId === v.id}
                                          title="直接升级为 720p MP4 离线视频（下载完成前自动保留当前离线音频，取消或失败无损回滚）"
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            void handleCacheYoutubeMedia(v.id, v.youtubeId, v.title, 'video')
                                          }}
                                        >
                                          {mediaBusyId === v.id ? (
                                            <Loader2 size={11} className="spin" />
                                          ) : (
                                            <Film size={11} />
                                          )}{' '}
                                          升级视频
                                        </button>
                                      )}
                                    </>
                                  ) : (
                                    <>
                                      <label
                                        className="tiny-action-btn"
                                        title="直接选择本地 .mp4 / .mov / .m4a / .mp3 文件绑定离线播放（支持视频与音频，断网可用）"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        {mediaBusyId === v.id ? (
                                          <Loader2 size={11} className="spin" />
                                        ) : (
                                          <HardDrive size={11} />
                                        )}{' '}
                                        绑定本地
                                        <input
                                          type="file"
                                          accept="video/*,audio/*,.mp4,.mov,.mkv,.m4a,.mp3,.webm,.wav,.ogg"
                                          disabled={mediaBusyId === v.id}
                                          hidden
                                          onChange={(e) => {
                                            const f = e.target.files?.[0]
                                            e.target.value = ''
                                            if (f) void handleUploadLocalMedia(v.id, f)
                                          }}
                                        />
                                      </label>
                                      <button
                                        type="button"
                                        className="tiny-action-btn"
                                        disabled={mediaBusyId === v.id}
                                        title="用本机 yt-dlp 缓存 720p MP4 离线视频到 data/media/（自动复用本地 youtube-cookies.txt）"
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          void handleCacheYoutubeMedia(v.id, v.youtubeId, v.title, 'video')
                                        }}
                                      >
                                        {mediaBusyId === v.id ? (
                                          <Loader2 size={11} className="spin" />
                                        ) : (
                                          <Film size={11} />
                                        )}{' '}
                                        缓存视频
                                      </button>
                                      <button
                                        type="button"
                                        className="tiny-action-btn"
                                        disabled={mediaBusyId === v.id}
                                        title="用本机 yt-dlp 缓存轻量纯音频 (.m4a) 到 data/media/（1小时约 40MB）"
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          void handleCacheYoutubeMedia(v.id, v.youtubeId, v.title, 'audio')
                                        }}
                                      >
                                        {mediaBusyId === v.id ? (
                                          <Loader2 size={11} className="spin" />
                                        ) : (
                                          <Download size={11} />
                                        )}{' '}
                                        缓存音频
                                      </button>
                                    </>
                                  )
                                )}
                                {!v.isCustom &&
                                  (() => {
                                    const exp = getVideoOfflinePackExportStatus(v)
                                    return exp.ready ? (
                                      <a
                                        className="tiny-action-btn"
                                        href={`/api/videos/${encodeURIComponent(v.id)}/export-pack`}
                                        download={`${v.id}.echolab-pack.json`}
                                        title={`已完整生成离线包（${exp.completedModels.join(', ')}），点击导出整片字幕与全部 AI 解析`}
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <Download size={12} /> 导出离线包
                                      </a>
                                    ) : (
                                      <button
                                        type="button"
                                        className="tiny-action-btn"
                                        disabled
                                        title={`离线包尚未完全生成（当前最高进度 ${exp.bestSlicesMined}/${exp.expectedSlices} 段），请先在左侧底部点击「预热全片」完成全片生成后再导出`}
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <Download size={12} /> 未生成完 ({exp.bestSlicesMined}/{exp.expectedSlices})
                                      </button>
                                    )
                                  })()}
                                <button
                                  type="button"
                                  className="icon-btn"
                                  title="编辑视频标题、演讲者、口音或主题标签"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setEditErr(null)
                                    setEditingId(v.id)
                                    setEditTitle(v.title)
                                    setEditSpeakers(v.speakers)
                                    setEditAccent(v.accent)
                                    setEditTags(v.tags.join(', '))
                                  }}
                                >
                                  <Pencil size={13} />
                                </button>
                                {v.id !== 'demo-welcome' && (
                                  confirmDeleteId === v.id ? (
                                    <div
                                      className="lib-delete-confirm"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <button
                                        type="button"
                                        className="btn btn-danger"
                                        disabled={deleteBusy}
                                        onClick={async () => {
                                          setDeleteBusy(true)
                                          setDeleteErr(null)
                                          try {
                                            const res = await onDeleteVideo(v.id)
                                            if (!res.ok) {
                                              setDeleteErr(res.error || '删除失败，请重试。')
                                              return
                                            }
                                            setConfirmDeleteId(null)
                                          } finally {
                                            setDeleteBusy(false)
                                          }
                                        }}
                                      >
                                        {deleteBusy ? (
                                          <Loader2 size={12} className="spin" />
                                        ) : (
                                          <Trash2 size={12} />
                                        )}
                                        确认删除
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn-ghost"
                                        disabled={deleteBusy}
                                        onClick={() => {
                                          setConfirmDeleteId(null)
                                          setDeleteErr(null)
                                        }}
                                      >
                                        取消
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      className="icon-btn"
                                      title="删除此视频及本地字幕数据（词本不受影响）"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        setDeleteErr(null)
                                        setConfirmDeleteId(v.id)
                                      }}
                                    >
                                      <Trash2 size={14} />
                                    </button>
                                  )
                                )}
                              </div>
                            </div>
                            {confirmDeleteId === v.id && deleteErr && (
                              <div
                                className="error-banner"
                                style={{ marginTop: 4, marginBottom: 4 }}
                                onClick={(e) => e.stopPropagation()}
                              >
                                {deleteErr}
                              </div>
                            )}
                            <div className="lib-meta" title={v.sourceMeta?.description || undefined}>
                              <span>{v.speakers}</span> · <span>{v.accent}</span> ·{' '}
                              <span>{v.durationTs}</span>
                              {v.sourceMeta?.publishDate && (
                                <>
                                  {' '}· <span>{v.sourceMeta.publishDate}</span>
                                </>
                              )}
                              {v.sourceMeta?.category && (
                                <>
                                  {' '}· <span>{v.sourceMeta.category}</span>
                                </>
                              )}
                              {(v.sourceMeta?.chapterCount ?? 0) >= 2 && (
                                <>
                                  {' '}· <span>{v.sourceMeta?.chapterCount} 章节</span>
                                </>
                              )}
                              {v.sourceMeta?.captionType === 'manual-en' && (
                                <>
                                  {' '}· <span>人工字幕</span>
                                </>
                              )}
                              {v.sourceMeta?.captionType === 'auto-en' && (
                                <>
                                  {' '}· <span>自动字幕</span>
                                </>
                              )}
                            </div>
                            <div className="lib-tags">
                              {v.tags.map((t) => (
                                <span key={t} className="tag-mini cat-tech">
                                  {t}
                                </span>
                              ))}
                              <span className="tag-mini cat-idiom">习语 {v.expressionCount}</span>
                              {v.aiBundles &&
                                v.aiBundles.slice(0, 3).map((b) => (
                                  <span
                                    key={b.profileKey}
                                    className="tag-mini ai-bundle-pill"
                                    title={`已本地持久化：${b.model} (${b.languageMode}, ${Math.round(b.sliceSeconds / 60)}分钟切分) — ${b.slicesMined} 切分 / ${b.termsAnalyzed} 词精讲 / ${b.sentencesAnalyzed} 整句`}
                                  >
                                    <Bot size={10} /> {b.model} · {b.slicesMined}段/{b.termsAnalyzed}词
                                  </span>
                                ))}
                            </div>
                            {(() => {
                              const dl = mediaProgressMap[v.id]
                              if (
                                !dl ||
                                (dl.status !== 'starting' &&
                                  dl.status !== 'downloading' &&
                                  dl.status !== 'merging')
                              ) {
                                return null
                              }
                              const metrics = [
                                dl.downloaded && dl.total
                                  ? `${dl.downloaded} / ${dl.total}`
                                  : dl.total || dl.downloaded || '',
                                dl.speed || '',
                                dl.eta ? `剩余 ${dl.eta}` : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')
                              return (
                                <div
                                  className="media-dl-progress-box"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="media-dl-progress-head">
                                    <span className="media-dl-phase">
                                      <Loader2 size={12} className="spin" />
                                      <strong>{dl.phaseLabel}</strong>
                                      {metrics && <span className="media-dl-metrics">{metrics}</span>}
                                    </span>
                                    <button
                                      type="button"
                                      className="media-dl-cancel-btn"
                                      onClick={() => void handleCancelMediaCache(v.id)}
                                    >
                                      取消
                                    </button>
                                  </div>
                                  <div className="media-dl-track">
                                    <div
                                      className={`media-dl-fill ${dl.status === 'starting' && dl.percent <= 0 ? 'indeterminate' : ''}`}
                                      style={{
                                        width:
                                          dl.status === 'starting' && dl.percent <= 0
                                            ? '28%'
                                            : `${Math.max(2, Math.min(100, dl.percent))}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                              )
                            })()}
                            <div className="lib-progress-row">
                              <div className="progress-track">
                                <div className="progress-fill" style={{ width: `${pct}%` }} />
                              </div>
                              <span className="progress-label">
                                {isActive && <CheckCircle2 size={12} className="icon-done" />} {done}/
                                {v.sliceCount} 切分 ({pct}%)
                              </span>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
            <datalist id="accent-suggestions">
              {accentSuggestions.map((a) => (
                <option key={a} value={a} />
              ))}
            </datalist>
          </div>
        ) : (
          <div className="modal-body import-form">
            <div className="auto-import-hero">
              <div className="auto-import-title">
                <Sparkles size={16} className="brand-icon" />
                <strong>全自动导入：只需粘贴 YouTube 链接或 11 位 ID</strong>
              </div>
              <p className="muted-sm">
                系统将自动抓取标题/演讲者/章节、下载英文字幕、识别口音与技术标签、按{' '}
                {Math.round(settings.targetSliceSeconds / 60 * 10) / 10} 分钟自动切片并高亮习语短语。
                <br />
                提示：也可在 Chrome / Arc 扩展程序加载项目内 <code>extension/</code> 伴侣插件，在任意 YouTube 页面点一下图标一键直传（免 <code>cookies.txt</code> 与系统权限）。
              </p>

              <div className="auto-import-row">
                <input
                  ref={urlRef}
                  placeholder="粘贴 YouTube 链接或 ID，例如：Ghu6Od2nCuA 或 https://www.youtube.com/watch?v=..."
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !autoLoading && urlInput.trim()) {
                      handleAutoImport()
                    }
                  }}
                />
                <button
                  className="btn btn-primary btn-import-go"
                  disabled={autoLoading || !urlInput.trim()}
                  onClick={handleAutoImport}
                >
                  {autoLoading ? (
                    <>
                      <Loader2 size={14} className="spin" /> 自动解析中...
                    </>
                  ) : (
                    <>
                      <Sparkles size={14} /> 一键自动导入
                    </>
                  )}
                </button>
              </div>

              {importStatus && autoLoading && <div className="status-info">{importStatus}</div>}
              {importErr && <div className="error-banner">{importErr}</div>}

              {authGuide && (
                <div className="auth-wizard">
                  <div className="auth-wizard-head">
                    <div>
                      <strong>YouTube 要求登录后才能获取该视频字幕</strong>
                      <div className="muted-sm" style={{ margin: '2px 0 0' }}>
                        {authGuide.title
                          ? `已自动识别：《${authGuide.title}》${authGuide.speakers ? ` · ${authGuide.speakers}` : ''}，任选下方一种方式即可完成导入：`
                          : '任选下方一种方式，30 秒内即可完成导入：'}
                      </div>
                    </div>
                  </div>

                  <div className="auth-wizard-grid">
                    <div className="wizard-card wizard-card-recommended">
                      <div className="wizard-card-header">
                        <span className="wizard-badge wizard-badge-primary">
                          <Puzzle size={12} /> 推荐 · 永久一键导入
                        </span>
                        <strong>方案一：安装 EchoLab 浏览器伴侣插件</strong>
                      </div>
                      <p className="wizard-desc">
                        直接复用你已登录的 Chrome / Arc / Edge 页面，以后逛任意 YouTube 点一下图标 1 秒入库，免 Cookie、免系统授权。
                      </p>
                      <ol className="wizard-steps">
                        <li>
                          <span>下载插件包并双击解压（或等商店过审后直接从 Chrome 商店安装）</span>
                          <div className="wizard-btn-row">
                            <a
                              className="wizard-inline-btn wizard-inline-primary"
                              href="/api/extension/download"
                              download="echolab-companion-extension.zip"
                            >
                              <Download size={12} /> 下载插件包 (.zip)
                            </a>
                            <a
                              className="wizard-inline-btn wizard-inline-link"
                              href={CHROME_STORE_URL}
                              target="_blank"
                              rel="noreferrer"
                              title="Chrome Web Store 审核通过后可直接一键安装"
                            >
                              <ExternalLink size={12} /> Chrome 商店
                            </a>
                          </div>
                        </li>
                        <li>
                          <span>打开扩展页开启右上角「开发者模式」→ 点「加载已解压的扩展程序」选中解压后的文件夹</span>
                          <button
                            type="button"
                            className="wizard-inline-btn"
                            onClick={() => void copyGuideText('extUrl', 'chrome://extensions/')}
                          >
                            {copiedKey === 'extUrl' ? <Check size={12} /> : <Copy size={12} />}
                            {copiedKey === 'extUrl'
                              ? '已复制，去地址栏粘贴回车'
                              : '复制 chrome://extensions/'}
                          </button>
                        </li>
                        <li>
                          <span>打开下方视频页，点浏览器右上角 EchoLab 图标 →「一键发送到 EchoLab」</span>
                          <a
                            className="wizard-inline-btn wizard-inline-link"
                            href={`https://www.youtube.com/watch?v=${authGuide.videoId}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <ExternalLink size={12} /> 打开该 YouTube 视频
                          </a>
                        </li>
                      </ol>
                    </div>

                    <div className="wizard-card">
                      <div className="wizard-card-header">
                        <span className="wizard-badge">免安装 · 30 秒搞定</span>
                        <strong>方案二：直接复制 YouTube 字幕粘贴</strong>
                      </div>
                      <p className="wizard-desc">
                        标题与演讲者已自动填好，直接复制 YouTube 自带的转录稿粘贴进来，原生换行时间戳会自动解析。
                      </p>
                      <ol className="wizard-steps">
                        <li>
                          <span>点击打开这个 YouTube 视频页面</span>
                          <a
                            className="wizard-inline-btn wizard-inline-link"
                            href={`https://www.youtube.com/watch?v=${authGuide.videoId}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <ExternalLink size={12} /> 打开原视频页
                          </a>
                        </li>
                        <li>
                          <span>在视频简介区点「…更多」→「显示转录稿 (Show transcript)」，按 ⌘A 全选、⌘C 复制</span>
                        </li>
                        <li>
                          <span>回到这里点下方按钮，自动读取剪贴板填好字幕</span>
                          <button
                            type="button"
                            className="wizard-inline-btn wizard-inline-primary"
                            onClick={() => void handlePasteTranscriptFromClipboard()}
                          >
                            <ClipboardPaste size={12} /> 一键粘贴剪贴板字幕
                          </button>
                        </li>
                      </ol>
                    </div>
                  </div>

                  {clipboardTip && <div className="toast-ok">{clipboardTip}</div>}
                </div>
              )}
            </div>

            <button
              type="button"
              className="manual-toggle-btn"
              onClick={() => setShowManual((v) => !v)}
            >
              {showManual ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              手动粘贴字幕（网络受限或离线备选）
            </button>

            {showManual && (
              <div className="manual-box">
                {extractYouTubeId(urlInput) && (
                  <div className="field-label-row" style={{ marginBottom: 8 }}>
                    <span className="muted-sm" style={{ margin: 0 }}>
                      支持直接从 YouTube 简介「显示转录稿」全选复制粘贴（自动识别换行时间戳 0:00）
                    </span>
                    <a
                      className="tiny-action-btn"
                      href={`https://www.youtube.com/watch?v=${extractYouTubeId(urlInput)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      打开原视频复制字幕 ↗
                    </a>
                  </div>
                )}
                <div className="form-grid-2">
                  <label className="field">
                    <span>视频标题（可选）</span>
                    <input
                      placeholder="留空则按视频 ID 命名"
                      value={titleInput}
                      onChange={(e) => setTitleInput(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>口音分类（自由输入或选择）</span>
                    <input
                      list="accent-suggestions-manual"
                      placeholder="如：US English / British English / Indian English"
                      value={accentInput}
                      onChange={(e) => setAccentInput(e.target.value)}
                    />
                    <datalist id="accent-suggestions-manual">
                      {accentSuggestions.map((o) => (
                        <option key={o} value={o} />
                      ))}
                    </datalist>
                  </label>
                  <label className="field">
                    <span>演讲者</span>
                    <input
                      placeholder="如：Host, Guest"
                      value={speakersInput}
                      onChange={(e) => setSpeakersInput(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>主题标签（逗号分隔）</span>
                    <input
                      placeholder="如：Podcast, Engineering, Product"
                      value={tagsInput}
                      onChange={(e) => setTagsInput(e.target.value)}
                    />
                  </label>
                </div>

                <div className="field">
                  <div className="field-label-row">
                    <span>英文字幕内容（.vtt / .srt / [00:15] 文本）</span>
                    <label className="btn-upload">
                      <Upload size={13} /> 上传 .vtt / .srt 文件
                      <input type="file" accept=".vtt,.srt,.txt" onChange={handleFileUpload} hidden />
                    </label>
                  </div>
                  <textarea
                    ref={subRef}
                    rows={5}
                    placeholder={'支持直接粘贴 YouTube 转录稿（0:00 换行格式）或 .vtt / .srt 字幕...'}
                    value={subInput}
                    onChange={(e) => setSubInput(e.target.value)}
                  />
                </div>

                <div className="modal-footer-row">
                  <button
                    ref={manualSubmitRef}
                    className="btn btn-primary"
                    onClick={handleManualSubmit}
                  >
                    <Plus size={14} /> 解析手动字幕并入库
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
