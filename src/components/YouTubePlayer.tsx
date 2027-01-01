import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Globe, HardDrive, Headphones, Pause, Play } from 'lucide-react'
import type { LocalMediaInfo } from '../types'
import {
  evaluatePlaybackTick,
  shouldSnapToLoopStartOnPlay,
  type ActiveLoopRange,
  type OneShotPlaybackRange,
} from '../utils/playbackLoop'
import { resolveSupportedPlaybackRate } from '../utils/playbackRate'

export type PlaybackRangeMode = 'sentence' | 'slice' | 'ab'

export interface YouTubePlayerHandle {
  playRange: (
    start: number,
    end: number,
    loop: boolean,
    rate?: number,
    mode?: PlaybackRangeMode
  ) => void
  clearOneShot: () => void
  seekTo: (sec: number, autoPlay?: boolean) => void
  pause: () => void
  togglePlay: () => void
  setRate: (rate: number) => void
}

interface Props {
  videoId: string
  videoTitle?: string
  localMedia?: LocalMediaInfo | null
  preferLocalMedia?: boolean
  onToggleMediaSource?: () => void
  playbackRate: number
  activeLoopRange?: ActiveLoopRange | null
  isDemoMode?: boolean
  demoActiveText?: string
  demoPlaying?: boolean
  onDemoPlayCurrent?: () => void
  onTimeUpdate?: (sec: number, playing: boolean) => void
  onPlayingChange?: (playing: boolean) => void
  onRateChange?: (actualRate: number) => void
  onRangeEnded?: () => void
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement,
        opts: {
          width?: string | number
          height?: string | number
          videoId: string
          playerVars?: Record<string, number | string>
          events?: {
            onReady?: () => void
            onStateChange?: (e: { data: number }) => void
            onPlaybackRateChange?: (e: { data: number }) => void
          }
        }
      ) => YTPlayerInstance
      PlayerState: { PLAYING: number; PAUSED: number; ENDED: number }
    }
    onYouTubeIframeAPIReady?: () => void
  }
}

interface YTPlayerInstance {
  loadVideoById: (videoId: string, startSeconds?: number) => void
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void
  playVideo: () => void
  pauseVideo: () => void
  getCurrentTime: () => number
  getPlayerState: () => number
  getPlaybackRate: () => number
  getAvailablePlaybackRates: () => number[]
  setPlaybackRate: (rate: number) => void
  destroy: () => void
}

let ytApiPromise: Promise<void> | null = null

function ensureYouTubeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve()
  if (ytApiPromise) return ytApiPromise
  ytApiPromise = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      prev?.()
      resolve()
    }
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.async = true
    document.head.appendChild(script)
  })
  return ytApiPromise
}

export const YouTubePlayer = forwardRef<YouTubePlayerHandle, Props>(function YouTubePlayer(
  {
    videoId,
    videoTitle = '',
    localMedia = null,
    preferLocalMedia = true,
    onToggleMediaSource,
    playbackRate,
    activeLoopRange = null,
    isDemoMode = false,
    demoActiveText = '',
    demoPlaying = false,
    onDemoPlayCurrent,
    onTimeUpdate,
    onPlayingChange,
    onRateChange,
    onRangeEnded,
  },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const playerRef = useRef<YTPlayerInstance | null>(null)
  const localMediaElRef = useRef<HTMLMediaElement | null>(null)
  const readyRef = useRef(false)
  const useLocalMedia = !isDemoMode && Boolean(localMedia) && preferLocalMedia
  const desiredRateRef = useRef(playbackRate)
  desiredRateRef.current = playbackRate
  const activeLoopRangeRef = useRef<ActiveLoopRange | null>(activeLoopRange)
  activeLoopRangeRef.current = activeLoopRange
  const lastRequestedRateAtRef = useRef(0)
  const seekGraceUntilRef = useRef(0)
  const oneShotRangeRef = useRef<OneShotPlaybackRange | null>(null)
  const pendingCommandRef = useRef<
    | { kind: 'playRange'; start: number; end: number; loop: boolean; rate?: number; mode: PlaybackRangeMode }
    | { kind: 'seekTo'; sec: number; autoPlay: boolean }
    | null
  >(null)
  const callbacksRef = useRef({ onTimeUpdate, onPlayingChange, onRateChange, onRangeEnded })
  callbacksRef.current = { onTimeUpdate, onPlayingChange, onRateChange, onRangeEnded }

  const applyRateToPlayer = (p: YTPlayerInstance | null, rate: number, force = false) => {
    if (!p || !readyRef.current) return
    const available = p.getAvailablePlaybackRates?.()
    const target = resolveSupportedPlaybackRate(rate, available)
    lastRequestedRateAtRef.current = Date.now()
    if (force || p.getPlaybackRate?.() !== target) {
      p.setPlaybackRate(target)
    }
  }

  const executeYouTubePlayRange = (
    p: YTPlayerInstance,
    start: number,
    end: number,
    loop: boolean,
    rate: number | undefined,
    mode: PlaybackRangeMode
  ) => {
    const nextRate = rate ?? desiredRateRef.current
    desiredRateRef.current = nextRate
    const safeEnd = Math.max(start + 0.25, end)
    // Only non-looping playback (e.g., AB compare or one-shot Play Full Slice) uses oneShotRangeRef.
    // Looping playback is enforced live from activeLoopRangeRef so refresh / re-click / Play button always loop!
    oneShotRangeRef.current = loop ? null : { start, end: safeEnd, mode }
    seekGraceUntilRef.current = Date.now() + 1200
    p.seekTo(start, true)
    p.playVideo()
    applyRateToPlayer(p, nextRate, true)
  }

  // Native local audio/video playback loop & millisecond-precision time reporting (100% offline!)
  useEffect(() => {
    if (!useLocalMedia) return
    const timer = window.setInterval(() => {
      const el = localMediaElRef.current
      if (!el) return
      const playing = !el.paused && !el.ended
      const now = Date.now()
      const t = el.currentTime || 0

      const action = evaluatePlaybackTick({
        currentTime: t,
        isPlaying: playing,
        nowMs: now,
        seekGraceUntilMs: seekGraceUntilRef.current,
        oneShotRange: oneShotRangeRef.current,
        activeLoopRange: activeLoopRangeRef.current,
      })

      if (action.kind === 'clear_one_shot') {
        oneShotRangeRef.current = null
      } else if (action.kind === 'end_one_shot') {
        oneShotRangeRef.current = null
        el.pause()
        callbacksRef.current.onRangeEnded?.()
      } else if (action.kind === 'seek_loop') {
        seekGraceUntilRef.current = now + 700
        el.currentTime = action.seekTo
        if (el.paused) void el.play().catch(() => {})
      }

      callbacksRef.current.onTimeUpdate?.(action.reportTime, playing)
    }, 60)
    return () => window.clearInterval(timer)
  }, [useLocalMedia, localMedia?.url])

  useEffect(() => {
    if (isDemoMode || useLocalMedia) {
      readyRef.current = false
      playerRef.current = null
      return
    }
    let cancelled = false
    ensureYouTubeApi().then(() => {
      if (cancelled || !containerRef.current || !window.YT) return
      containerRef.current.innerHTML = ''
      const mount = document.createElement('div')
      containerRef.current.appendChild(mount)

      playerRef.current = new window.YT.Player(mount, {
        width: '100%',
        height: '100%',
        videoId,
        playerVars: {
          rel: 0,
          modestbranding: 1,
          cc_load_policy: 0,
          playsinline: 1,
        },
        events: {
          onReady: () => {
            readyRef.current = true
            const p = playerRef.current
            if (!p) return
            applyRateToPlayer(p, desiredRateRef.current, true)
            // Replay any playRange/seekTo clicked while the YouTube iframe was still booting after refresh
            const pending = pendingCommandRef.current
            pendingCommandRef.current = null
            if (pending?.kind === 'playRange') {
              executeYouTubePlayRange(p, pending.start, pending.end, pending.loop, pending.rate, pending.mode)
            } else if (pending?.kind === 'seekTo') {
              oneShotRangeRef.current = null
              seekGraceUntilRef.current = Date.now() + 1200
              p.seekTo(pending.sec, true)
              if (pending.autoPlay) p.playVideo()
              else p.pauseVideo()
            }
          },
          onStateChange: (e) => {
            const playing = e.data === window.YT?.PlayerState.PLAYING
            const ended = e.data === window.YT?.PlayerState.ENDED
            const p = playerRef.current
            if (playing && p) {
              // Re-apply rate on PLAYING because YouTube resets rate to 1x on initial buffer/seek
              applyRateToPlayer(p, desiredRateRef.current, true)
              // If user clicked YouTube's native Play button while a loop mode is selected and playhead is outside/at end
              const loopRange = activeLoopRangeRef.current
              if (
                !oneShotRangeRef.current &&
                loopRange &&
                Date.now() >= seekGraceUntilRef.current &&
                shouldSnapToLoopStartOnPlay(p.getCurrentTime?.() ?? 0, loopRange)
              ) {
                seekGraceUntilRef.current = Date.now() + 1200
                p.seekTo(loopRange.start, true)
              }
            } else if (ended && p && !oneShotRangeRef.current && activeLoopRangeRef.current) {
              // If the active loop range is at the very end of the video, loop smoothly instead of stopping!
              seekGraceUntilRef.current = Date.now() + 1200
              p.seekTo(activeLoopRangeRef.current.start, true)
              p.playVideo()
            }
            callbacksRef.current.onPlayingChange?.(playing)
          },
          onPlaybackRateChange: (e) => {
            if (typeof e?.data === 'number' && Number.isFinite(e.data)) {
              // Ignore YouTube's transient 1x reset right after our own programmatic rate/seek call;
              // only sync back to UI when the user manually changes speed inside YouTube's gear menu.
              if (Date.now() - lastRequestedRateAtRef.current > 1200) {
                desiredRateRef.current = e.data
                callbacksRef.current.onRateChange?.(e.data)
              }
            }
          },
        },
      })
    })

    const timer = window.setInterval(() => {
      const p = playerRef.current
      if (!p || !readyRef.current) return
      const state = p.getPlayerState?.()
      const playing = state === window.YT?.PlayerState.PLAYING
      const now = Date.now()
      const t = p.getCurrentTime?.() ?? 0

      // Guard against YouTube silently dropping playbackRate back to 1x right after seek/buffer
      if (playing && now - lastRequestedRateAtRef.current <= 1200) {
        const expected = resolveSupportedPlaybackRate(
          desiredRateRef.current,
          p.getAvailablePlaybackRates?.()
        )
        if (Math.abs((p.getPlaybackRate?.() ?? expected) - expected) > 0.01) {
          p.setPlaybackRate(expected)
        }
      }

      const action = evaluatePlaybackTick({
        currentTime: t,
        isPlaying: playing,
        nowMs: now,
        seekGraceUntilMs: seekGraceUntilRef.current,
        oneShotRange: oneShotRangeRef.current,
        activeLoopRange: activeLoopRangeRef.current,
      })

      if (action.kind === 'clear_one_shot') {
        oneShotRangeRef.current = null
      } else if (action.kind === 'end_one_shot') {
        oneShotRangeRef.current = null
        p.pauseVideo()
        callbacksRef.current.onRangeEnded?.()
      } else if (action.kind === 'seek_loop') {
        // Set grace window + seek back BEFORE reporting time so highlight never flickers!
        seekGraceUntilRef.current = now + 900
        p.seekTo(action.seekTo, true)
      }

      callbacksRef.current.onTimeUpdate?.(action.reportTime, playing)
    }, 80)

    return () => {
      cancelled = true
      window.clearInterval(timer)
      readyRef.current = false
      try {
        playerRef.current?.destroy()
      } catch {
        // Ignore teardown errors
      }
      playerRef.current = null
    }
  }, [videoId, isDemoMode, useLocalMedia])

  useEffect(() => {
    if (useLocalMedia) {
      const el = localMediaElRef.current
      if (el) el.playbackRate = playbackRate
      return
    }
    if (!isDemoMode) {
      applyRateToPlayer(playerRef.current, playbackRate, true)
    }
  }, [playbackRate, isDemoMode, useLocalMedia])

  useImperativeHandle(ref, () => ({
    playRange(start, end, loop, rate, mode = 'sentence') {
      if (isDemoMode) {
        onDemoPlayCurrent?.()
        return
      }
      const nextRate = rate ?? desiredRateRef.current
      desiredRateRef.current = nextRate
      const safeEnd = Math.max(start + 0.25, end)
      if (useLocalMedia) {
        const el = localMediaElRef.current
        if (!el) return
        oneShotRangeRef.current = loop ? null : { start, end: safeEnd, mode }
        seekGraceUntilRef.current = Date.now() + 900
        el.currentTime = start
        el.playbackRate = nextRate
        void el.play().catch(() => {})
        return
      }
      const p = playerRef.current
      if (!p || !readyRef.current) {
        pendingCommandRef.current = { kind: 'playRange', start, end: safeEnd, loop, rate: nextRate, mode }
        return
      }
      pendingCommandRef.current = null
      executeYouTubePlayRange(p, start, safeEnd, loop, nextRate, mode)
    },
    clearOneShot() {
      oneShotRangeRef.current = null
    },
    seekTo(sec, autoPlay = true) {
      if (isDemoMode) return
      if (useLocalMedia) {
        const el = localMediaElRef.current
        if (!el) return
        oneShotRangeRef.current = null
        seekGraceUntilRef.current = Date.now() + 900
        el.currentTime = sec
        el.playbackRate = desiredRateRef.current
        if (autoPlay) void el.play().catch(() => {})
        else el.pause()
        return
      }
      const p = playerRef.current
      if (!p || !readyRef.current) {
        pendingCommandRef.current = { kind: 'seekTo', sec, autoPlay }
        return
      }
      pendingCommandRef.current = null
      oneShotRangeRef.current = null
      seekGraceUntilRef.current = Date.now() + 1200
      p.seekTo(sec, true)
      if (autoPlay) p.playVideo()
      else p.pauseVideo()
    },
    pause() {
      oneShotRangeRef.current = null
      if (useLocalMedia) {
        localMediaElRef.current?.pause()
        return
      }
      playerRef.current?.pauseVideo()
    },
    togglePlay() {
      if (isDemoMode) {
        onDemoPlayCurrent?.()
        return
      }
      if (useLocalMedia) {
        const el = localMediaElRef.current
        if (!el) return
        if (el.paused) {
          const loopRange = activeLoopRangeRef.current
          if (!oneShotRangeRef.current && loopRange && shouldSnapToLoopStartOnPlay(el.currentTime || 0, loopRange)) {
            seekGraceUntilRef.current = Date.now() + 900
            el.currentTime = loopRange.start
          }
          el.playbackRate = desiredRateRef.current
          void el.play().catch(() => {})
        } else {
          el.pause()
        }
        return
      }
      const p = playerRef.current
      if (!p || !readyRef.current) return
      if (p.getPlayerState() === window.YT?.PlayerState.PLAYING) {
        p.pauseVideo()
      } else {
        const loopRange = activeLoopRangeRef.current
        if (
          !oneShotRangeRef.current &&
          loopRange &&
          shouldSnapToLoopStartOnPlay(p.getCurrentTime?.() ?? 0, loopRange)
        ) {
          seekGraceUntilRef.current = Date.now() + 1200
          p.seekTo(loopRange.start, true)
        }
        p.playVideo()
      }
    },
    setRate(rate) {
      desiredRateRef.current = rate
      if (useLocalMedia) {
        const el = localMediaElRef.current
        if (el) el.playbackRate = rate
        return
      }
      applyRateToPlayer(playerRef.current, rate, true)
    },
  }))

  if (isDemoMode) {
    return (
      <div className="yt-shell demo-player-shell">
        <div className="demo-player-badge">
          <Headphones size={15} /> 内置原创 MIT 演练课程（无需 YouTube / 无需任何外部依赖即可体验）
        </div>
        <div className="demo-player-quote">“{demoActiveText || '点击下方任意一句即可朗读演练'}”</div>
        <button type="button" className="btn btn-primary" onClick={onDemoPlayCurrent}>
          {demoPlaying ? <Pause size={14} /> : <Play size={14} />}
          {demoPlaying ? '朗读中...' : '朗读当前演练句'}
        </button>
      </div>
    )
  }

  if (useLocalMedia && localMedia) {
    const sizeMb = (localMedia.sizeBytes / (1024 * 1024)).toFixed(1)
    return (
      <div
        className={`yt-shell local-media-shell ${localMedia.kind === 'audio' ? 'local-audio-mode' : ''}`}
      >
        <div className="local-media-badge-bar">
          <span className="local-media-pill">
            <HardDrive size={12} /> 离线本地{localMedia.kind === 'video' ? '视频' : '音频'} · {sizeMb} MB
          </span>
          {onToggleMediaSource && (
            <button
              type="button"
              className="tiny-action-btn"
              onClick={onToggleMediaSource}
              title="切换回 YouTube 在线播放器"
            >
              <Globe size={11} /> 切回 YouTube 在线
            </button>
          )}
        </div>
        {localMedia.kind === 'video' ? (
          <video
            key={localMedia.url}
            ref={(el) => {
              localMediaElRef.current = el
            }}
            className="local-video-el"
            src={localMedia.url}
            controls
            playsInline
            onLoadedMetadata={(e) => {
              e.currentTarget.playbackRate = desiredRateRef.current
            }}
            onPlay={(e) => {
              const el = e.currentTarget
              const loopRange = activeLoopRangeRef.current
              if (
                !oneShotRangeRef.current &&
                loopRange &&
                Date.now() >= seekGraceUntilRef.current &&
                shouldSnapToLoopStartOnPlay(el.currentTime || 0, loopRange)
              ) {
                seekGraceUntilRef.current = Date.now() + 900
                el.currentTime = loopRange.start
              }
              callbacksRef.current.onPlayingChange?.(true)
            }}
            onPause={() => callbacksRef.current.onPlayingChange?.(false)}
            onEnded={(e) => {
              const el = e.currentTarget
              const loopRange = activeLoopRangeRef.current
              if (!oneShotRangeRef.current && loopRange) {
                seekGraceUntilRef.current = Date.now() + 900
                el.currentTime = loopRange.start
                void el.play().catch(() => {})
                return
              }
              callbacksRef.current.onPlayingChange?.(false)
            }}
            onRateChange={(e) => {
              const r = e.currentTarget.playbackRate
              if (Number.isFinite(r) && Math.abs(r - desiredRateRef.current) > 0.01) {
                desiredRateRef.current = r
                callbacksRef.current.onRateChange?.(r)
              }
            }}
          />
        ) : (
          <div className="local-audio-stage">
            <div className="local-audio-title">
              <Headphones size={18} className="brand-icon" />
              <span>{videoTitle || localMedia.filename}</span>
            </div>
            <p className="muted-sm" style={{ margin: 0 }}>
              100% 离线本地音频流播放（支持毫秒级单句循环、任意倍速、零缓冲）
            </p>
            <audio
              key={localMedia.url}
              ref={(el) => {
                localMediaElRef.current = el
              }}
              className="local-audio-el"
              src={localMedia.url}
              controls
              onLoadedMetadata={(e) => {
                e.currentTarget.playbackRate = desiredRateRef.current
              }}
              onPlay={() => callbacksRef.current.onPlayingChange?.(true)}
              onPause={() => callbacksRef.current.onPlayingChange?.(false)}
              onEnded={() => callbacksRef.current.onPlayingChange?.(false)}
              onRateChange={(e) => {
                const r = e.currentTarget.playbackRate
                if (Number.isFinite(r) && Math.abs(r - desiredRateRef.current) > 0.01) {
                  desiredRateRef.current = r
                  callbacksRef.current.onRateChange?.(r)
                }
              }}
            />
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="yt-shell" style={{ position: 'relative' }}>
      {localMedia && onToggleMediaSource && (
        <button
          type="button"
          className="tiny-action-btn yt-switch-local-btn"
          onClick={onToggleMediaSource}
          title="切换到已绑定的本地离线音视频（断网可用、零缓冲）"
        >
          <HardDrive size={11} /> 切回离线本地{localMedia.kind === 'video' ? '视频' : '音频'}
        </button>
      )}
      <div ref={containerRef} className="yt-mount" />
    </div>
  )
})
