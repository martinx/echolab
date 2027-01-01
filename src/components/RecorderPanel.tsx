import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  Bot,
  CircleStop,
  Download,
  Film,
  Hand,
  Headphones,
  Loader2,
  Mic,
  Play,
  Square,
  Timer,
  Volume2,
  VolumeX,
} from 'lucide-react'
import type { AiRetellFeedback, AppSettings, Segment, Slice, SpeechEvalResult } from '../types'
import { evaluateRetellWithAi } from '../utils/aiClient'
import {
  computeDubCountdownState,
  formatDubExportFilename,
  resolveDubRange,
  type DubCountdownState,
  type DubScope,
} from '../utils/dubbingSync'
import { evaluateSpeech } from '../utils/speechDiff'
import { getAiAssistantLabel } from '../utils/storage'
import { playNaturalSpeech } from '../utils/ttsPlayer'
import type { SyncedDubRecordOpts, VideoWithDubPlaybackOpts } from './YouTubePlayer'

interface SpeechRecognitionAlternativeLike {
  transcript: string
}

interface SpeechRecognitionResultLike {
  isFinal: boolean
  0: SpeechRecognitionAlternativeLike
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>
}

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null
  onerror: ((ev: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return w.SpeechRecognition || w.webkitSpeechRecognition || null
}

/** Play a brief soft studio cue beep during 3-2-1 countdown (finishes before MediaRecorder starts). */
function playCountdownTone(freq: number, durationMs = 90) {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0.08, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + durationMs / 1000)
    window.setTimeout(() => void ctx.close().catch(() => {}), durationMs + 120)
  } catch {
    // non-blocking
  }
}

interface RecordingData {
  audioUrl: string
  blob: Blob
  durationSec: number
  start: number
  end: number
  dubRate: number
  scope: DubScope
  evalResult: SpeechEvalResult | null
}

interface Props {
  videoId: string
  segment: Segment | null
  slice: Slice | null
  sliceReferenceText: string
  settings: AppSettings
  playbackRate: number
  speechLang: 'en-US' | 'en-GB' | 'en-IN'
  abPauseMs: number
  hasLocalVideo?: boolean
  blindMaskActive?: boolean
  onPlayOriginal: (seg: Segment, onEnded?: () => void) => void
  onPlayOriginalRange: (start: number, end: number, rate: number, onEnded?: () => void) => void
  onStartSyncedDubRecord: (opts: SyncedDubRecordOpts) => void
  onPlayVideoWithDub: (opts: VideoWithDubPlaybackOpts) => void
  onStopDubPlayback: () => void
  onRestoreVideoAudio: () => void
  onPauseOriginal: () => void
  onCountdownChange?: (count: number | null) => void
  onDubBannerChange?: (
    banner: {
      kind: 'recording' | 'dub-playing'
      text: string
      progressPct?: number
      isEndingSoon?: boolean
      isOvertime?: boolean
    } | null
  ) => void
  onDubCountdownStateChange?: (state: (DubCountdownState & { scope: DubScope }) | null) => void
  onOpenLibrary?: () => void
}

type PracticeMode = 'shadow' | 'retell'

export function RecorderPanel({
  videoId,
  segment,
  slice,
  sliceReferenceText,
  settings,
  playbackRate,
  speechLang,
  abPauseMs,
  hasLocalVideo = false,
  blindMaskActive = false,
  onPlayOriginal,
  onPlayOriginalRange,
  onStartSyncedDubRecord,
  onPlayVideoWithDub,
  onStopDubPlayback,
  onRestoreVideoAudio,
  onPauseOriginal,
  onCountdownChange,
  onDubBannerChange,
  onDubCountdownStateChange,
  onOpenLibrary,
}: Props) {
  const [practiceMode, setPracticeMode] = useState<PracticeMode>('shadow')
  const [dubScope, setDubScope] = useState<DubScope>('sentence')
  const [countdownEnabled, setCountdownEnabled] = useState(true)
  const [headphoneOriginalAudio, setHeadphoneOriginalAudio] = useState(false)
  const [autoStopAtEnd, setAutoStopAtEnd] = useState(true)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [recording, setRecording] = useState(false)
  const [liveDubCountdown, setLiveDubCountdown] = useState<DubCountdownState | null>(null)
  const [dubPlaying, setDubPlaying] = useState(false)
  const [exportingMp4, setExportingMp4] = useState(false)
  const [exportNotice, setExportNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [liveTranscript, setLiveTranscript] = useState('')
  const [retellDraft, setRetellDraft] = useState('')
  const [retellBusy, setRetellBusy] = useState(false)
  const [retellErr, setRetellErr] = useState<string | null>(null)
  const [retellFeedback, setRetellFeedback] = useState<AiRetellFeedback | null>(null)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [abBusy, setAbBusy] = useState(false)
  const [recordings, setRecordings] = useState<Record<string, RecordingData>>({})

  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const finalTranscriptRef = useRef('')
  const startTimeRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const countdownTimerRef = useRef<number | null>(null)
  const autoStopTimerRef = useRef<number | null>(null)
  const abTimerRef = useRef<number | null>(null)
  const recordingRef = useRef(false)
  recordingRef.current = recording
  const autoStopAtEndRef = useRef(autoStopAtEnd)
  autoStopAtEndRef.current = autoStopAtEnd

  const assistantName = getAiAssistantLabel(settings)
  const dubRange = useMemo(
    () => resolveDubRange(dubScope, segment, slice),
    [dubScope, segment, slice]
  )
  const currentRec = dubRange ? recordings[dubRange.key] : undefined

  useEffect(() => {
    setErrorMsg(null)
    setExportNotice(null)
    setLiveTranscript('')
    setAbBusy(false)
    if (dubPlaying) {
      onStopDubPlayback()
      setDubPlaying(false)
      onDubBannerChange?.(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dubRange?.key, videoId])

  // Clear recordings when switching videos
  useEffect(() => {
    setRecordings((prev) => {
      Object.values(prev).forEach((r) => URL.revokeObjectURL(r.audioUrl))
      return {}
    })
  }, [videoId])

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current)
      if (countdownTimerRef.current) window.clearTimeout(countdownTimerRef.current)
      if (autoStopTimerRef.current) window.clearTimeout(autoStopTimerRef.current)
      if (abTimerRef.current) window.clearTimeout(abTimerRef.current)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      onCountdownChange?.(null)
      onDubBannerChange?.(null)
      onDubCountdownStateChange?.(null)
      onRestoreVideoAudio()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function clearCountdown() {
    if (countdownTimerRef.current) {
      window.clearTimeout(countdownTimerRef.current)
      countdownTimerRef.current = null
    }
    setCountdown(null)
    onCountdownChange?.(null)
  }

  function cancelCountdownAndStream() {
    clearCountdown()
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    onRestoreVideoAudio()
  }

  function beginMediaCapture(
    stream: MediaStream,
    targetKey: string,
    targetStart: number,
    targetEnd: number,
    targetScope: DubScope,
    targetRate: number,
    targetTextForDiff: string
  ) {
    const mr = new MediaRecorder(stream)
    chunksRef.current = []
    startTimeRef.current = Date.now()
    setElapsedSec(0)

    mr.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunksRef.current.push(ev.data)
    }

    mr.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' })
      const url = URL.createObjectURL(blob)
      const durationSec = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000))
      const spoken = finalTranscriptRef.current.trim()
      const evalResult =
        targetScope === 'sentence' && targetTextForDiff && getSpeechRecognitionCtor()
          ? evaluateSpeech(targetTextForDiff, spoken)
          : null
      if (spoken) {
        setRetellDraft(spoken)
      }

      setRecordings((prev) => {
        const old = prev[targetKey]
        if (old?.audioUrl) URL.revokeObjectURL(old.audioUrl)
        return {
          ...prev,
          [targetKey]: {
            audioUrl: url,
            blob,
            durationSec,
            start: targetStart,
            end: targetEnd,
            dubRate: targetRate,
            scope: targetScope,
            evalResult,
          },
        }
      })
      stream.getTracks().forEach((t) => t.stop())
      streamRef.current = null
      setLiveDubCountdown(null)
      onDubBannerChange?.(null)
      onDubCountdownStateChange?.(null)
      onRestoreVideoAudio()
    }

    mediaRecorderRef.current = mr
    mr.start()
    setRecording(true)

    const updateRecordingClock = () => {
      const elapsedMs = Date.now() - startTimeRef.current
      setElapsedSec(Math.floor(elapsedMs / 1000))
      if (practiceMode === 'shadow') {
        const st = computeDubCountdownState({
          startSec: targetStart,
          endSec: targetEnd,
          playbackRate: targetRate,
          elapsedWallMs: elapsedMs,
        })
        setLiveDubCountdown(st)
        onDubCountdownStateChange?.({ ...st, scope: targetScope })
        const modeHint = headphoneOriginalAudio ? '轻声原声' : '静音提词'
        const bannerText = st.isOvertime
          ? `已到点 (${st.formattedRemaining}) · 说完按 V 停止`
          : `录制中 · 剩 ${st.formattedRemaining}（${targetScope === 'slice' ? '整段' : '本句'} · ${modeHint}）`
        onDubBannerChange?.({
          kind: 'recording',
          text: bannerText,
          progressPct: st.progressPct,
          isEndingSoon: st.isEndingSoon,
          isOvertime: st.isOvertime,
        })
      }
    }

    updateRecordingClock()
    timerRef.current = window.setInterval(updateRecordingClock, 100)

    const SRCtor = getSpeechRecognitionCtor()
    if (SRCtor) {
      try {
        const rec = new SRCtor()
        rec.lang = speechLang
        rec.continuous = true
        rec.interimResults = true
        rec.onresult = (ev) => {
          let full = ''
          for (let i = 0; i < ev.results.length; i++) {
            full += ev.results[i][0].transcript + ' '
          }
          finalTranscriptRef.current = full.trim()
          setLiveTranscript(full.trim())
        }
        rec.onerror = () => {
          // Non-blocking: audio recording still succeeds cleanly
        }
        recognitionRef.current = rec
        rec.start()
      } catch {
        recognitionRef.current = null
      }
    }
  }

  function stopRecording(alsoPauseVideo = true) {
    if (countdown !== null) {
      cancelCountdownAndStream()
      return
    }
    if (autoStopTimerRef.current) {
      window.clearTimeout(autoStopTimerRef.current)
      autoStopTimerRef.current = null
    }
    if (!recordingRef.current) return
    setRecording(false)
    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    try {
      recognitionRef.current?.stop()
    } catch {
      // ignore
    }
    recognitionRef.current = null
    if (alsoPauseVideo) {
      onPauseOriginal()
    }
    setLiveDubCountdown(null)
    onRestoreVideoAudio()
    onDubBannerChange?.(null)
    onDubCountdownStateChange?.(null)
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop()
    }
  }

  async function startRecording() {
    if (!segment || !dubRange || recording || countdown !== null) return
    setErrorMsg(null)
    setExportNotice(null)
    setLiveTranscript('')
    finalTranscriptRef.current = ''
    if (dubPlaying) {
      onStopDubPlayback()
      setDubPlaying(false)
    }
    onPauseOriginal()

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      streamRef.current = stream
    } catch {
      setErrorMsg('无法访问麦克风，请在浏览器地址栏允许麦克风权限后再试。')
      return
    }

    const targetKey = dubRange.key
    const targetStart = dubRange.start
    const targetEnd = dubRange.end
    const targetScope = dubRange.scope
    const targetRate = playbackRate
    const targetText = segment.text

    // Free retell mode: record straight away without syncing video
    if (practiceMode === 'retell') {
      beginMediaCapture(stream, targetKey, targetStart, targetEnd, 'sentence', targetRate, targetText)
      return
    }

    const launchSyncedVideoAndMic = () => {
      onStartSyncedDubRecord({
        start: targetStart,
        end: targetEnd,
        rate: targetRate,
        muted: !headphoneOriginalAudio,
        volumePercent: headphoneOriginalAudio ? 30 : 0,
        onVideoStarted: () => {
          // Ensure user didn't cancel during seek startup
          if (!streamRef.current) return
          beginMediaCapture(
            stream,
            targetKey,
            targetStart,
            targetEnd,
            targetScope,
            targetRate,
            targetText
          )
        },
        onRangeEnded: () => {
          if (!autoStopAtEndRef.current) {
            // Manual-stop mode: video freezes at the end of the sentence/slice while mic waits for user to finish speaking!
            return
          }
          // Auto-stop mode: 500ms trailing pad so the final spoken syllable is never clipped while video stays stopped
          autoStopTimerRef.current = window.setTimeout(() => {
            stopRecording(false)
          }, 500)
        },
      })
    }

    if (!countdownEnabled) {
      launchSyncedVideoAndMic()
      return
    }

    // Studio 3-2-1 countdown overlay right on the video player!
    const runStep = (n: number) => {
      if (!streamRef.current) return
      setCountdown(n)
      onCountdownChange?.(n)
      playCountdownTone(620, 85)
      countdownTimerRef.current = window.setTimeout(() => {
        if (!streamRef.current) return
        if (n > 1) {
          runStep(n - 1)
        } else {
          clearCountdown()
          playCountdownTone(880, 70)
          // Brief 110ms pause after GO ping so the tone never leaks into the mic recording
          countdownTimerRef.current = window.setTimeout(() => {
            launchSyncedVideoAndMic()
          }, 110)
        }
      }, 750)
    }
    runStep(3)
  }

  function playMyDubWithVideo(onFinished?: () => void) {
    if (!currentRec) return
    if (dubPlaying && !onFinished) {
      onStopDubPlayback()
      setDubPlaying(false)
      onDubBannerChange?.(null)
      return
    }
    setDubPlaying(true)
    onDubBannerChange?.({
      kind: 'dub-playing',
      text: `正在播放：视频 + 我的配音 (${currentRec.dubRate}x)`,
    })
    onPlayVideoWithDub({
      start: currentRec.start,
      end: currentRec.end,
      dubAudioUrl: currentRec.audioUrl,
      dubRate: currentRec.dubRate,
      onEnded: () => {
        setDubPlaying(false)
        onDubBannerChange?.(null)
        onFinished?.()
      },
    })
  }

  function playOriginalForCurrentDub() {
    if (dubPlaying) {
      onStopDubPlayback()
      setDubPlaying(false)
      onDubBannerChange?.(null)
    }
    if (currentRec) {
      onPlayOriginalRange(currentRec.start, currentRec.end, currentRec.dubRate)
    } else if (dubRange) {
      onPlayOriginalRange(dubRange.start, dubRange.end, playbackRate)
    } else if (segment) {
      onPlayOriginal(segment)
    }
  }

  function playVideoSyncedABCompare() {
    if (!currentRec) return
    if (abBusy) {
      if (abTimerRef.current) window.clearTimeout(abTimerRef.current)
      onStopDubPlayback()
      setAbBusy(false)
      setDubPlaying(false)
      onDubBannerChange?.(null)
      return
    }
    setAbBusy(true)
    // Phase A: Video + Original Voice
    onPlayOriginalRange(currentRec.start, currentRec.end, currentRec.dubRate, () => {
      abTimerRef.current = window.setTimeout(() => {
        // Phase B: Same Video (muted) + Your Dubbed Voice!
        playMyDubWithVideo(() => {
          setAbBusy(false)
        })
      }, abPauseMs)
    })
  }

  async function handleExportDubbedMp4() {
    if (!currentRec || exportingMp4) return
    setExportNotice(null)
    if (!hasLocalVideo) {
      setExportNotice({
        ok: false,
        text: '导出配音 MP4 需要先缓存本地 720p 视频（点右侧「去缓存视频」即可一键离线）。',
      })
      return
    }
    setExportingMp4(true)
    try {
      const form = new FormData()
      const ext = currentRec.blob.type.includes('mp4') ? 'm4a' : 'webm'
      form.append('audio', new File([currentRec.blob], `dub.${ext}`, { type: currentRec.blob.type }))
      form.append('startSec', String(currentRec.start))
      form.append('endSec', String(currentRec.end))
      form.append('playbackRate', String(currentRec.dubRate))

      const res = await fetch(`/api/videos/${encodeURIComponent(videoId)}/media/export-dub`, {
        method: 'POST',
        body: form,
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        setExportNotice({ ok: false, text: data.error || `导出失败 (HTTP ${res.status})` })
        return
      }
      const mp4Blob = await res.blob()
      const url = URL.createObjectURL(mp4Blob)
      const a = document.createElement('a')
      a.href = url
      a.download = formatDubExportFilename(videoId, currentRec.start, currentRec.end)
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 5000)
      setExportNotice({
        ok: true,
        text: `已合成导出配音版 MP4（${(mp4Blob.size / (1024 * 1024)).toFixed(1)} MB）！`,
      })
    } catch {
      setExportNotice({ ok: false, text: '导出配音 MP4 失败，请检查本地服务是否运行。' })
    } finally {
      setExportingMp4(false)
    }
  }

  // Keyboard shortcut V for start/stop recording (including cancelling 3-2-1 countdown)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key.toLowerCase() === 'v' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        if (recording || countdown !== null) stopRecording(true)
        else void startRecording()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!segment) {
    return (
      <div className="panel-card recorder-card">
        <div className="panel-title">视频联动配音与对比</div>
        <p className="muted">点击左侧任意一句话即可开始同步配音与原声对比。</p>
      </div>
    )
  }

  async function handleRunAiRetellCoach() {
    const spoken = (retellDraft || liveTranscript).trim()
    if (!spoken) {
      setRetellErr('请先录音口述（或直接输入你的英文复述），再让本机 AI 教练润色。')
      return
    }
    if (!settings.aiEnabled) {
      setRetellErr('AI 助教已在设置中关闭，请先开启。')
      return
    }
    setRetellBusy(true)
    setRetellErr(null)
    try {
      const fb = await evaluateRetellWithAi({
        settings,
        referenceText: sliceReferenceText || segment?.text || '',
        spokenText: spoken,
      })
      setRetellFeedback(fb)
    } catch (e) {
      setRetellErr(e instanceof Error ? e.message : String(e))
    } finally {
      setRetellBusy(false)
    }
  }

  return (
    <div className="panel-card recorder-card">
      <div className="panel-header-row">
        <div className="rec-mode-switch">
          <button
            type="button"
            className={practiceMode === 'shadow' ? 'rec-mode-btn active' : 'rec-mode-btn'}
            onClick={() => setPracticeMode('shadow')}
          >
            🎬 视频配音对比
          </button>
          <button
            type="button"
            className={practiceMode === 'retell' ? 'rec-mode-btn active' : 'rec-mode-btn'}
            onClick={() => setPracticeMode('retell')}
            title={`让${assistantName}（${settings.aiModel}）润色你的自由英语复述`}
          >
            <Bot size={12} /> 自由复述 AI
          </button>
        </div>
        <span className="badge-mono">{dubRange?.label || segment.ts}</span>
      </div>

      {practiceMode === 'shadow' ? (
        <>
          {/* Scope selector + studio options (3-2-1 countdown & mute/headphone mode) */}
          <div className="dub-toolbar-row">
            <div className="dub-scope-pills">
              <button
                type="button"
                className={dubScope === 'sentence' ? 'pill active' : 'pill'}
                disabled={recording || countdown !== null}
                onClick={() => setDubScope('sentence')}
                title="只同步录制当前这一句，播完自动停止录制"
              >
                本句配音
              </button>
              <button
                type="button"
                className={dubScope === 'slice' ? 'pill active' : 'pill'}
                disabled={!slice || recording || countdown !== null}
                onClick={() => setDubScope('slice')}
                title="从头同步录制整个切片，字幕像提词器一样实时滚动高亮"
              >
                整段配音
              </button>
            </div>

            <div className="dub-option-toggles">
              <button
                type="button"
                className={`dub-icon-toggle ${countdownEnabled ? 'active' : ''}`}
                disabled={recording || countdown !== null}
                onClick={() => setCountdownEnabled((v) => !v)}
                aria-label="3-2-1 录制倒计时"
                title={
                  countdownEnabled
                    ? '3-2-1 倒计时：已开启（开录前在视频中央显示 3-2-1，点击关闭）'
                    : '3-2-1 倒计时：已关闭（点击开启开录倒计时）'
                }
              >
                <Timer size={13} />
              </button>
              <button
                type="button"
                className={`dub-icon-toggle ${headphoneOriginalAudio ? 'active' : ''}`}
                disabled={recording || countdown !== null}
                onClick={() => setHeadphoneOriginalAudio((v) => !v)}
                aria-label={headphoneOriginalAudio ? '轻声原声模式' : '静音配音模式'}
                title={
                  headphoneOriginalAudio
                    ? '轻声原声模式：戴耳机保留 30% 原声同声跟读（点击切回静音配音）'
                    : '静音配音模式：录制时视频自动静音防串音（戴耳机时可点此切为 30% 轻声原声）'
                }
              >
                {headphoneOriginalAudio ? <Headphones size={13} /> : <VolumeX size={13} />}
              </button>
              <button
                type="button"
                className={`dub-icon-toggle ${autoStopAtEnd ? 'active' : ''}`}
                disabled={recording || countdown !== null}
                onClick={() => setAutoStopAtEnd((v) => !v)}
                aria-label={autoStopAtEnd ? '句尾自动停录' : '手动按 V 停录'}
                title={
                  autoStopAtEnd
                    ? '自动停录：播到句尾自动结束（含 0.5s 尾音保护；点击切为手动停录）'
                    : '手动停录：视频句尾定格等你把最后几个词说完，按 V 手动结束（点击切回自动停录）'
                }
              >
                {autoStopAtEnd ? <CircleStop size={13} /> : <Hand size={13} />}
              </button>
            </div>
          </div>

          <div className={`rec-target-preview ${blindMaskActive ? 'blurred' : ''}`}>
            {blindMaskActive
              ? '盲听模式已开启：原句已隐藏（点左侧「偷看本句」或按 M 揭晓）'
              : dubScope === 'slice' && slice
                ? `整段提词 (${slice.startTs}–${slice.endTs}) · 当前句：${segment.text}`
                : segment.text}
          </div>

          <div className="rec-actions-grid">
            {countdown !== null ? (
              <button
                className="btn btn-stop btn-grid"
                onClick={() => stopRecording(true)}
                title="取消倒计时 (V)"
              >
                <Square size={14} /> 倒计时 {countdown}… 点此取消
              </button>
            ) : !recording ? (
              <button
                className="btn btn-danger btn-grid"
                onClick={() => void startRecording()}
                title="同步播放视频并开始配音录制，播完自动停止 (快捷键 V)"
              >
                <Mic size={15} /> 开始同步配音 (V)
              </button>
            ) : (
              <button
                className="btn btn-stop btn-grid"
                onClick={() => stopRecording(true)}
                title="立即停止录制 (快捷键 V)"
              >
                <Square size={14} />{' '}
                {liveDubCountdown
                  ? liveDubCountdown.isOvertime
                    ? `说完停止 (${liveDubCountdown.formattedRemaining})`
                    : `停止配音 · 剩 ${liveDubCountdown.formattedRemaining}`
                  : `停止配音 (${elapsedSec}s)`}
              </button>
            )}

            <button
              className="btn btn-primary btn-grid"
              disabled={!currentRec || recording || countdown !== null}
              onClick={playVideoSyncedABCompare}
              title="联动视频：先播「视频+原声」，短暂停顿后自动静音播「视频+我的配音」"
            >
              <ArrowLeftRight size={15} /> {abBusy ? '停止 AB 对比' : '视频联动 AB 对比'}
            </button>

            <button
              className="btn btn-ghost btn-grid"
              disabled={recording || countdown !== null}
              onClick={playOriginalForCurrentDub}
              title="播放本段原视频 + 原声"
            >
              <Volume2 size={15} /> 视频 + 原声
            </button>

            <button
              className={dubPlaying ? 'btn btn-toggle active btn-grid' : 'btn btn-ghost btn-grid'}
              disabled={!currentRec || recording || countdown !== null}
              onClick={() => playMyDubWithVideo()}
              title="原视频静音，用你的录音实时替换原声同步播放！"
            >
              {dubPlaying ? <Square size={13} /> : <Play size={15} />}
              {dubPlaying
                ? '停止配音回放'
                : `视频 + 我的配音${currentRec ? ` (${currentRec.durationSec}s)` : ''}`}
            </button>
          </div>

          {currentRec && !recording && (
            <div className="dub-export-row">
              <button
                type="button"
                className="btn btn-ghost btn-dub-export"
                disabled={exportingMp4}
                onClick={() => void handleExportDubbedMp4()}
                title={
                  hasLocalVideo
                    ? '使用本机 ffmpeg 将你的配音与本地 720p 视频帧级对齐合成导出为 MP4'
                    : '需要先在视频库缓存本地 720p 视频后才可合成导出 MP4'
                }
              >
                {exportingMp4 ? (
                  <Loader2 size={13} className="spin" />
                ) : hasLocalVideo ? (
                  <Download size={13} />
                ) : (
                  <Film size={13} />
                )}
                {exportingMp4
                  ? 'ffmpeg 合成配音 MP4 中...'
                  : hasLocalVideo
                    ? `导出配音视频 (.mp4 · ${currentRec.dubRate}x)`
                    : '导出配音 MP4（需先缓存本地视频）'}
              </button>
            </div>
          )}

          {exportNotice && (
            <div className={exportNotice.ok ? 'toast-ok' : 'error-banner'} style={{ marginTop: 6 }}>
              <span>{exportNotice.text}</span>
              {!exportNotice.ok && !hasLocalVideo && onOpenLibrary && (
                <button
                  type="button"
                  className="tiny-action-btn"
                  style={{ marginLeft: 8 }}
                  onClick={onOpenLibrary}
                >
                  去缓存视频
                </button>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="retell-panel">
          <div className="muted-sm" title={`当前引擎：${settings.aiModel}`}>
            听完本段切分后，用自己的英文口述总结（按 V 录音，或直接微调识别文本），由{' '}
            <strong>{assistantName}</strong> 做中式表达诊断与 Native 重写：
          </div>
          <textarea
            className="retell-textarea"
            rows={3}
            placeholder="点击下方录音说出你的英语复述，或直接输入英文句子..."
            value={recording ? liveTranscript : retellDraft}
            onChange={(e) => setRetellDraft(e.target.value)}
          />
          <div className="rec-actions-grid">
            {!recording ? (
              <button
                className="btn btn-danger btn-grid"
                onClick={() => void startRecording()}
                title="快捷键 V"
              >
                <Mic size={15} /> 录音复述 (V)
              </button>
            ) : (
              <button
                className="btn btn-stop btn-grid"
                onClick={() => stopRecording(true)}
                title="快捷键 V"
              >
                <Square size={14} /> 停止录音 ({elapsedSec}s)
              </button>
            )}
            <button
              className="btn btn-primary btn-grid"
              disabled={retellBusy || recording}
              onClick={() => void handleRunAiRetellCoach()}
            >
              {retellBusy ? <Loader2 size={14} className="spin" /> : <Bot size={14} />}
              {retellBusy ? 'AI 润色中...' : 'AI 工程师润色'}
            </button>
          </div>
          {retellErr && <div className="error-banner">{retellErr}</div>}

          {retellFeedback && !recording && (
            <div className="eval-box" data-tutor-source="retell">
              <div className="eval-score-row">
                <span>表达自然度 ({retellFeedback.model})</span>
                <strong
                  className={
                    retellFeedback.score >= 80
                      ? 'score-good'
                      : retellFeedback.score >= 60
                        ? 'score-mid'
                        : 'score-low'
                  }
                >
                  {retellFeedback.score} 分
                </strong>
              </div>

              <div className="native-rewrite-box">
                <div className="native-rewrite-head">
                  <span>Native Rewrite（推荐跟读）</span>
                  <button
                    type="button"
                    className="tiny-speak-btn"
                    title="神经拟真朗读母语改写"
                    onClick={() => void playNaturalSpeech({ text: retellFeedback.nativeRewrite, settings })}
                  >
                    <Volume2 size={11} />
                  </button>
                </div>
                <div className="native-rewrite-text">{retellFeedback.nativeRewrite}</div>
              </div>

              {retellFeedback.chinglishFixes.length > 0 && (
                <div className="fix-list">
                  {retellFeedback.chinglishFixes.map((f, idx) => (
                    <div key={idx} className="fix-item">
                      <div>
                        <span className="fix-orig">{f.original}</span> →{' '}
                        <strong className="fix-better">{f.better}</strong>
                      </div>
                      {f.reason && <div className="fix-reason">{f.reason}</div>}
                    </div>
                  ))}
                </div>
              )}

              {retellFeedback.keyTakeaway && (
                <div className="recognized-line">
                  <span className="muted-label">改进要点：</span>
                  {retellFeedback.keyTakeaway}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {errorMsg && <div className="error-banner">{errorMsg}</div>}

      {recording && practiceMode === 'shadow' && (
        <div className="live-box">
          <div className="live-dot-row">
            <span className="pulse-dot" />
            {dubScope === 'slice'
              ? '正在同步录制整段配音（跟随左侧字幕节奏自然朗读，段尾自动结束）...'
              : '正在同步录制本句配音（跟着视频节奏自然说，句尾自动停止）...'}
          </div>
          {liveTranscript && <div className="live-text">{liveTranscript}</div>}
        </div>
      )}

      {!recording && practiceMode === 'shadow' && currentRec?.evalResult && (
        <div className="eval-box">
          <div className="eval-score-row">
            <span>清晰度匹配</span>
            <strong
              className={
                currentRec.evalResult.score >= 80
                  ? 'score-good'
                  : currentRec.evalResult.score >= 60
                    ? 'score-mid'
                    : 'score-low'
              }
            >
              {currentRec.evalResult.score}% ({currentRec.evalResult.matchedCount}/
              {currentRec.evalResult.totalCount} 词)
            </strong>
          </div>

          <div className="diff-tokens">
            {currentRec.evalResult.tokens.map((tok, i) => (
              <span key={i} className={tok.status === 'match' ? 'tok-match' : 'tok-missed'}>
                {tok.word}{' '}
              </span>
            ))}
          </div>

          {currentRec.evalResult.transcript && (
            <div className="recognized-line">
              <span className="muted-label">识别结果：</span>
              {currentRec.evalResult.transcript}
            </div>
          )}

          <ul className="tips-list">
            {currentRec.evalResult.tips.map((tip, i) => (
              <li key={i}>{tip}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
