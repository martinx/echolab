import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, Bot, Loader2, Mic, Play, Square, Volume2 } from 'lucide-react'
import type { AiRetellFeedback, AppSettings, Segment, SpeechEvalResult } from '../types'
import { evaluateRetellWithAi } from '../utils/aiClient'
import { evaluateSpeech } from '../utils/speechDiff'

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

interface RecordingData {
  audioUrl: string
  durationSec: number
  evalResult: SpeechEvalResult | null
}

interface Props {
  segment: Segment | null
  sliceReferenceText: string
  settings: AppSettings
  speechLang: 'en-US' | 'en-GB' | 'en-IN'
  abPauseMs: number
  onPlayOriginal: (seg: Segment, onEnded?: () => void) => void
  onPauseOriginal: () => void
}

type PracticeMode = 'shadow' | 'retell'

function speakTts(text: string) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
  try {
    window.speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'en-US'
    u.rate = 0.95
    window.speechSynthesis.speak(u)
  } catch {
    // ignore
  }
}

export function RecorderPanel({
  segment,
  sliceReferenceText,
  settings,
  speechLang,
  abPauseMs,
  onPlayOriginal,
  onPauseOriginal,
}: Props) {
  const [practiceMode, setPracticeMode] = useState<PracticeMode>('shadow')
  const [recording, setRecording] = useState(false)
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
  const audioElRef = useRef<HTMLAudioElement | null>(null)

  const currentRec = segment ? recordings[segment.id] : undefined

  // Clean up when switching segments while recording
  useEffect(() => {
    setErrorMsg(null)
    setLiveTranscript('')
    setAbBusy(false)
  }, [segment?.id])

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current)
      streamRef.current?.getTracks().forEach((t) => t.stop())
    }
  }, [])

  async function startRecording() {
    if (!segment || recording) return
    setErrorMsg(null)
    setLiveTranscript('')
    finalTranscriptRef.current = ''
    onPauseOriginal()

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const mr = new MediaRecorder(stream)
      chunksRef.current = []
      startTimeRef.current = Date.now()
      setElapsedSec(0)

      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data)
      }

      const targetSeg = segment
      mr.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' })
        const url = URL.createObjectURL(blob)
        const durationSec = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000))
        const spoken = finalTranscriptRef.current.trim()
        const evalResult = getSpeechRecognitionCtor() ? evaluateSpeech(targetSeg.text, spoken) : null
        if (spoken) {
          setRetellDraft(spoken)
        }

        setRecordings((prev) => {
          const old = prev[targetSeg.id]
          if (old?.audioUrl) URL.revokeObjectURL(old.audioUrl)
          return {
            ...prev,
            [targetSeg.id]: { audioUrl: url, durationSec, evalResult },
          }
        })
        stream.getTracks().forEach((t) => t.stop())
        streamRef.current = null
      }

      mediaRecorderRef.current = mr
      mr.start()
      setRecording(true)

      timerRef.current = window.setInterval(() => {
        setElapsedSec(Math.floor((Date.now() - startTimeRef.current) / 1000))
      }, 250)

      // Optional browser speech recognition for word-level clarity diff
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
    } catch {
      setErrorMsg('无法访问麦克风，请在浏览器地址栏允许麦克风权限后再试。')
    }
  }

  function stopRecording() {
    if (!recording) return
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
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop()
    }
  }

  function playMyVoice() {
    if (!currentRec) return
    onPauseOriginal()
    if (!audioElRef.current) {
      audioElRef.current = new Audio()
    }
    audioElRef.current.src = currentRec.audioUrl
    audioElRef.current.play().catch(() => {})
  }

  function playABCompare() {
    if (!segment || !currentRec) return
    setAbBusy(true)
    onPlayOriginal(segment, () => {
      window.setTimeout(() => {
        playMyVoice()
        setAbBusy(false)
      }, abPauseMs)
    })
  }

  // Expose keyboard shortcut V for start/stop recording
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key.toLowerCase() === 'v' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        if (recording) stopRecording()
        else startRecording()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!segment) {
    return (
      <div className="panel-card recorder-card">
        <div className="panel-title">跟读录音与对比</div>
        <p className="muted">点击左侧任意一句话即可开始跟读录音与原声对比。</p>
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
            跟读 AB 对比
          </button>
          <button
            type="button"
            className={practiceMode === 'retell' ? 'rec-mode-btn active' : 'rec-mode-btn'}
            onClick={() => setPracticeMode('retell')}
            title={`用本机 ${settings.aiModel} 润色你的自由英语复述`}
          >
            <Bot size={12} /> 自由复述 AI
          </button>
        </div>
        <span className="badge-mono">{segment.ts}</span>
      </div>

      {practiceMode === 'shadow' ? (
        <>
          <div className="rec-target-preview">{segment.text}</div>

          <div className="rec-actions-grid">
            {!recording ? (
              <button className="btn btn-danger btn-grid" onClick={startRecording} title="快捷键 V">
                <Mic size={15} /> 开始跟读录音 (V)
              </button>
            ) : (
              <button className="btn btn-stop btn-grid" onClick={stopRecording} title="快捷键 V">
                <Square size={14} /> 停止录音 ({elapsedSec}s)
              </button>
            )}

            <button
              className="btn btn-primary btn-grid"
              disabled={!currentRec || abBusy}
              onClick={playABCompare}
            >
              <ArrowLeftRight size={15} /> {abBusy ? '正在 AB 对比...' : '原声 / 自录 AB 对比'}
            </button>

            <button className="btn btn-ghost btn-grid" onClick={() => onPlayOriginal(segment)}>
              <Volume2 size={15} /> 只听原声
            </button>

            <button className="btn btn-ghost btn-grid" disabled={!currentRec} onClick={playMyVoice}>
              <Play size={15} /> 只听我的声音 {currentRec ? `(${currentRec.durationSec}s)` : ''}
            </button>
          </div>
        </>
      ) : (
        <div className="retell-panel">
          <div className="muted-sm">
            听完本段切分后，用自己的英文口述总结（按 V 录音，或直接微调识别文本），由本机{' '}
            <strong>{settings.aiModel}</strong> 做中式表达诊断与 Native 重写：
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
              <button className="btn btn-danger btn-grid" onClick={startRecording} title="快捷键 V">
                <Mic size={15} /> 录音复述 (V)
              </button>
            ) : (
              <button className="btn btn-stop btn-grid" onClick={stopRecording} title="快捷键 V">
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
            <div className="eval-box">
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
                    title="朗读母语地道改写"
                    onClick={() => speakTts(retellFeedback.nativeRewrite)}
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
            <span className="pulse-dot" /> 正在录音与识别（大声自然读即可）...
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
