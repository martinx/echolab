import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Globe, HardDrive, Headphones, Mic, Pause, Play } from 'lucide-react'
import type { LocalMediaInfo } from '../types'
import { computeExpectedDubAudioTime, shouldResyncDubAudio } from '../utils/dubbingSync'
import {
  evaluatePlaybackTick,
  shouldSnapToLoopStartOnPlay,
  type ActiveLoopRange,
  type OneShotPlaybackRange,
} from '../utils/playbackLoop'
import { resolveSupportedPlaybackRate } from '../utils/playbackRate'

export type PlaybackRangeMode = 'sentence' | 'slice' | 'ab'

export interface SyncedDubRecordOpts {
  start: number
  end: number
  rate?: number
  muted: boolean
  volumePercent?: number
  onVideoStarted?: (actualVideoSec: number) => void
  onRangeEnded?: () => void
}

export interface VideoWithDubPlaybackOpts {
  start: number
  end: number
  dubAudioUrl: string
  dubRate: number
  onEnded?: () => void
}

export interface YouTubePlayerHandle {
  playRange: (
    start: number,
    end: number,
    loop: boolean,
    rate?: number,
    mode?: PlaybackRangeMode
  ) => void
  startSyncedDubRecordRange: (opts: SyncedDubRecordOpts) => void
  playVideoWithDub: (opts: VideoWithDubPlaybackOpts) => void
  stopDubPlayback: () => void
  restoreAudioState: () => void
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
  countdownValue?: number | null
  dubOverlayBanner?: {
    kind: 'recording' | 'dub-playing'
    text: string
    progressPct?: number
    isEndingSoon?: boolean
    isOvertime?: boolean
  } | null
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
  mute?: () => void
  unMute?: () => void
  setVolume?: (volume: number) => void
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
    countdownValue = null,
    dubOverlayBanner = null,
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
  const pauseGuardUntilRef = useRef(0)
  const oneShotRangeRef = useRef<OneShotPlaybackRange | null>(null)
  const oneShotEndOverrideRef = useRef<(() => void) | null>(null)
  const pendingStartCallbackRef = useRef<{
    fired: boolean
    fire: (actualSec: number) => void
    fallbackTimer: number
  } | null>(null)
  const dubSessionRef = useRef<{
    audio: HTMLAudioElement
    start: number
    end: number
    dubRate: number
    started: boolean
    onEnded?: () => void
  } | null>(null)
  const pendingCommandRef = useRef<
    | { kind: 'playRange'; start: number; end: number; loop: boolean; rate?: number; mode: PlaybackRangeMode }
    | { kind: 'seekTo'; sec: number; autoPlay: boolean }
    | null
  >(null)
  const callbacksRef = useRef({ onTimeUpdate, onPlayingChange, onRateChange, onRangeEnded })
  callbacksRef.current = { onTimeUpdate, onPlayingChange, onRateChange, onRangeEnded }

  const setPlayerAudioOutput = (muted: boolean, volumePercent = 100) => {
    const clampedVol = Math.max(0, Math.min(100, Math.round(volumePercent)))
    if (useLocalMedia) {
      const el = localMediaElRef.current
      if (el) {
        el.muted = muted
        el.volume = clampedVol / 100
      }
      return
    }
    const p = playerRef.current
    if (!p || !readyRef.current) return
    try {
      if (muted) {
        p.mute?.()
      } else {
        p.unMute?.()
        p.setVolume?.(clampedVol)
      }
    } catch {
      // ignore iframe timing edge
    }
  }

  const clearPendingStartCallback = () => {
    const cur = pendingStartCallbackRef.current
    if (cur) {
      window.clearTimeout(cur.fallbackTimer)
      pendingStartCallbackRef.current = null
    }
  }

  const firePendingStartIfWaiting = (actualSec: number) => {
    const cur = pendingStartCallbackRef.current
    if (cur && !cur.fired) {
      cur.fired = true
      window.clearTimeout(cur.fallbackTimer)
      pendingStartCallbackRef.current = null
      cur.fire(actualSec)
    }
  }

  const stopActiveDubSession = (restoreAudio = true) => {
    clearPendingStartCallback()
    const sess = dubSessionRef.current
    dubSessionRef.current = null
    if (sess) {
      try {
        sess.audio.pause()
        sess.audio.currentTime = 0
      } catch {
        // ignore
      }
    }
    if (restoreAudio) {
      setPlayerAudioOutput(false, 100)
    }
  }

  const syncDubAudioToVideoTime = (videoTime: number, playing: boolean) => {
    const sess = dubSessionRef.current
    if (!sess) return
    if (!playing) {
      if (!sess.audio.paused) sess.audio.pause()
      return
    }
    if (!sess.started) {
      sess.started = true
      const exp = computeExpectedDubAudioTime({
        videoTime,
        dubStartVideoSec: sess.start,
        dubRate: sess.dubRate,
      })
      try {
        sess.audio.currentTime = Math.max(0, exp)
      } catch {
        // ignore
      }
      void sess.audio.play().catch(() => {})
      return
    }
    const expected = computeExpectedDubAudioTime({
      videoTime,
      dubStartVideoSec: sess.start,
      dubRate: sess.dubRate,
    })
    if (
      !sess.audio.ended &&
      Number.isFinite(sess.audio.duration) &&
      expected < sess.audio.duration - 0.15 &&
      shouldResyncDubAudio(sess.audio.currentTime, expected, 0.16)
    ) {
      try {
        sess.audio.currentTime = Math.max(0, expected)
      } catch {
        // ignore
      }
    }
    if (sess.audio.paused && !sess.audio.ended && (!Number.isFinite(sess.audio.duration) || expected < sess.audio.duration - 0.1)) {
      void sess.audio.play().catch(() => {})
    }
  }

  const finishOneShotRange = () => {
    oneShotRangeRef.current = null
    const override = oneShotEndOverrideRef.current
    oneShotEndOverrideRef.current = null
    const dubEnded = dubSessionRef.current?.onEnded
    stopActiveDubSession(true)
    if (override) {
      override()
    } else if (dubEnded) {
      dubEnded()
    } else {
      callbacksRef.current.onRangeEnded?.()
    }
  }

  useEffect(() => {
    return () => {
      stopActiveDubSession(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId, useLocalMedia])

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
    pauseGuardUntilRef.current = 0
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

      if (now < pauseGuardUntilRef.current) {
        if (!el.paused) el.pause()
        callbacksRef.current.onTimeUpdate?.(t, false)
        return
      }

      // As soon as playhead visibly lands inside the target range, end seek grace early
      // so short sentences (<1.2s) still stop right at `end` with zero overrun!
      const activeTarget = oneShotRangeRef.current ?? activeLoopRangeRef.current
      if (
        playing &&
        activeTarget &&
        now < seekGraceUntilRef.current &&
        t >= activeTarget.start - 0.35 &&
        t <= activeTarget.end - 0.15
      ) {
        seekGraceUntilRef.current = 0
      }

      const action = evaluatePlaybackTick({
        currentTime: t,
        isPlaying: playing,
        nowMs: now,
        seekGraceUntilMs: seekGraceUntilRef.current,
        oneShotRange: oneShotRangeRef.current,
        activeLoopRange: activeLoopRangeRef.current,
      })

      let reportPlaying = playing
      if (action.kind === 'clear_one_shot') {
        oneShotRangeRef.current = null
        oneShotEndOverrideRef.current = null
        stopActiveDubSession(true)
      } else if (action.kind === 'end_one_shot') {
        pauseGuardUntilRef.current = now + 900
        reportPlaying = false
        el.pause()
        finishOneShotRange()
      } else if (action.kind === 'seek_loop') {
        seekGraceUntilRef.current = now + 700
        el.currentTime = action.seekTo
        if (el.paused) void el.play().catch(() => {})
      }

      if (reportPlaying && Date.now() >= seekGraceUntilRef.current - 700) {
        firePendingStartIfWaiting(t)
      }
      if (dubSessionRef.current) {
        syncDubAudioToVideoTime(action.reportTime, reportPlaying)
      }

      callbacksRef.current.onTimeUpdate?.(action.reportTime, reportPlaying)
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
              firePendingStartIfWaiting(p.getCurrentTime?.() ?? 0)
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
            } else if (ended && p && oneShotRangeRef.current) {
              finishOneShotRange()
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

      // Suppress stale PLAYING ticks right after programmatic pauseVideo() at end of a sentence/clip
      // so the transcript highlight never jumps to the next sentence after stopping!
      if (now < pauseGuardUntilRef.current) {
        if (playing) p.pauseVideo()
        callbacksRef.current.onTimeUpdate?.(t, false)
        return
      }

      // As soon as playhead visibly lands inside the target range, end seek grace early
      // so short sentences (<1.2s) still stop right at `end` with zero overrun!
      const activeTarget = oneShotRangeRef.current ?? activeLoopRangeRef.current
      if (
        playing &&
        activeTarget &&
        now < seekGraceUntilRef.current &&
        t >= activeTarget.start - 0.35 &&
        t <= activeTarget.end - 0.15
      ) {
        seekGraceUntilRef.current = 0
      }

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

      let reportPlaying = playing
      if (action.kind === 'clear_one_shot') {
        oneShotRangeRef.current = null
        oneShotEndOverrideRef.current = null
        stopActiveDubSession(true)
      } else if (action.kind === 'end_one_shot') {
        pauseGuardUntilRef.current = now + 900
        reportPlaying = false
        p.pauseVideo()
        finishOneShotRange()
      } else if (action.kind === 'seek_loop') {
        // Set grace window + seek back BEFORE reporting time so highlight never flickers!
        seekGraceUntilRef.current = now + 900
        p.seekTo(action.seekTo, true)
      }

      if (dubSessionRef.current) {
        syncDubAudioToVideoTime(action.reportTime, reportPlaying)
      }

      callbacksRef.current.onTimeUpdate?.(action.reportTime, reportPlaying)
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
      stopActiveDubSession(true)
      oneShotEndOverrideRef.current = null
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
        pauseGuardUntilRef.current = 0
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
    startSyncedDubRecordRange(opts) {
      stopActiveDubSession(false)
      if (isDemoMode) {
        opts.onVideoStarted?.(opts.start)
        return
      }
      const nextRate = opts.rate ?? desiredRateRef.current
      desiredRateRef.current = nextRate
      const safeEnd = Math.max(opts.start + 0.35, opts.end)
      oneShotEndOverrideRef.current = opts.onRangeEnded ?? null
      setPlayerAudioOutput(opts.muted, opts.volumePercent ?? 30)

      if (opts.onVideoStarted) {
        const fallbackTimer = window.setTimeout(() => {
          firePendingStartIfWaiting(opts.start)
        }, 1200)
        pendingStartCallbackRef.current = {
          fired: false,
          fire: opts.onVideoStarted,
          fallbackTimer,
        }
      }

      if (useLocalMedia) {
        const el = localMediaElRef.current
        if (!el) {
          firePendingStartIfWaiting(opts.start)
          return
        }
        pauseGuardUntilRef.current = 0
        oneShotRangeRef.current = { start: opts.start, end: safeEnd, mode: 'ab' }
        seekGraceUntilRef.current = Date.now() + 900
        el.muted = opts.muted
        el.volume = Math.max(0, Math.min(1, (opts.volumePercent ?? 30) / 100))
        el.currentTime = opts.start
        el.playbackRate = nextRate
        void el
          .play()
          .then(() => firePendingStartIfWaiting(opts.start))
          .catch(() => firePendingStartIfWaiting(opts.start))
        return
      }

      const p = playerRef.current
      if (!p || !readyRef.current) {
        firePendingStartIfWaiting(opts.start)
        return
      }
      executeYouTubePlayRange(p, opts.start, safeEnd, false, nextRate, 'ab')
    },
    playVideoWithDub(opts) {
      stopActiveDubSession(false)
      oneShotEndOverrideRef.current = null
      const safeEnd = Math.max(opts.start + 0.35, opts.end)
      const audio = new Audio(opts.dubAudioUrl)
      audio.preload = 'auto'
      audio.playbackRate = 1

      if (isDemoMode) {
        audio.onended = () => {
          dubSessionRef.current = null
          opts.onEnded?.()
        }
        dubSessionRef.current = {
          audio,
          start: opts.start,
          end: safeEnd,
          dubRate: opts.dubRate || 1,
          started: true,
          onEnded: opts.onEnded,
        }
        void audio.play().catch(() => opts.onEnded?.())
        return
      }

      dubSessionRef.current = {
        audio,
        start: opts.start,
        end: safeEnd,
        dubRate: opts.dubRate || 1,
        started: false,
        onEnded: opts.onEnded,
      }

      // Mute original video track completely so user's recorded voice replaces it cleanly
      setPlayerAudioOutput(true, 0)
      desiredRateRef.current = opts.dubRate || desiredRateRef.current

      if (useLocalMedia) {
        const el = localMediaElRef.current
        if (!el) {
          void audio.play().catch(() => opts.onEnded?.())
          return
        }
        pauseGuardUntilRef.current = 0
        oneShotRangeRef.current = { start: opts.start, end: safeEnd, mode: 'ab' }
        seekGraceUntilRef.current = Date.now() + 900
        el.muted = true
        el.currentTime = opts.start
        el.playbackRate = opts.dubRate || 1
        void el
          .play()
          .then(() => {
            if (dubSessionRef.current?.audio === audio) {
              dubSessionRef.current.started = true
              audio.currentTime = 0
              void audio.play().catch(() => {})
            }
          })
          .catch(() => {})
        return
      }

      const p = playerRef.current
      if (!p || !readyRef.current) {
        void audio.play().catch(() => opts.onEnded?.())
        return
      }
      const fallbackTimer = window.setTimeout(() => {
        if (dubSessionRef.current?.audio === audio && !dubSessionRef.current.started) {
          dubSessionRef.current.started = true
          audio.currentTime = 0
          void audio.play().catch(() => {})
        }
      }, 1000)
      pendingStartCallbackRef.current = {
        fired: false,
        fire: () => {
          if (dubSessionRef.current?.audio === audio && !dubSessionRef.current.started) {
            dubSessionRef.current.started = true
            audio.currentTime = 0
            void audio.play().catch(() => {})
          }
        },
        fallbackTimer,
      }
      executeYouTubePlayRange(p, opts.start, safeEnd, false, opts.dubRate || 1, 'ab')
    },
    stopDubPlayback() {
      oneShotRangeRef.current = null
      oneShotEndOverrideRef.current = null
      stopActiveDubSession(true)
      if (useLocalMedia) {
        localMediaElRef.current?.pause()
      } else {
        playerRef.current?.pauseVideo()
      }
    },
    restoreAudioState() {
      clearPendingStartCallback()
      setPlayerAudioOutput(false, 100)
    },
    clearOneShot() {
      oneShotRangeRef.current = null
      oneShotEndOverrideRef.current = null
      stopActiveDubSession(true)
    },
    seekTo(sec, autoPlay = true) {
      stopActiveDubSession(true)
      oneShotEndOverrideRef.current = null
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
      oneShotEndOverrideRef.current = null
      stopActiveDubSession(true)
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
          pauseGuardUntilRef.current = 0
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
        pauseGuardUntilRef.current = 0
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

  const renderStudioOverlays = () => (
    <>
      {dubOverlayBanner && (
        <div
          className={`player-dub-badge ${dubOverlayBanner.kind} ${
            dubOverlayBanner.isOvertime
              ? 'overtime'
              : dubOverlayBanner.isEndingSoon
                ? 'ending-soon'
                : ''
          }`}
        >
          <Mic size={12} />
          <span>{dubOverlayBanner.text}</span>
        </div>
      )}
      {dubOverlayBanner && typeof dubOverlayBanner.progressPct === 'number' && (
        <div className="player-dub-progress-track" aria-hidden="true">
          <div
            className={`player-dub-progress-fill ${
              dubOverlayBanner.isOvertime
                ? 'overtime'
                : dubOverlayBanner.isEndingSoon
                  ? 'ending-soon'
                  : ''
            }`}
            style={{ width: `${Math.max(0, Math.min(100, dubOverlayBanner.progressPct))}%` }}
          />
        </div>
      )}
      {countdownValue !== null && countdownValue > 0 && (
        <div className="player-countdown-overlay" aria-live="assertive">
          <div key={countdownValue} className="player-countdown-ring">
            <span className="player-countdown-num">{countdownValue}</span>
            <span className="player-countdown-label">准备开口配音...</span>
          </div>
        </div>
      )}
    </>
  )

  if (isDemoMode) {
    return (
      <div className="yt-shell demo-player-shell" style={{ position: 'relative' }}>
        {renderStudioOverlays()}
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
        {renderStudioOverlays()}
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
      {renderStudioOverlays()}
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
