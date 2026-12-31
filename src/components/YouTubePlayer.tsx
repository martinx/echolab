import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { resolveSupportedPlaybackRate } from '../utils/playbackRate'

export interface YouTubePlayerHandle {
  playRange: (start: number, end: number, loop: boolean, rate?: number) => void
  seekTo: (sec: number, autoPlay?: boolean) => void
  pause: () => void
  togglePlay: () => void
  setRate: (rate: number) => void
}

interface Props {
  videoId: string
  playbackRate: number
  onTimeUpdate?: (sec: number, playing: boolean) => void
  onPlayingChange?: (playing: boolean) => void
  onRangeEnded?: () => void
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement,
        opts: {
          videoId: string
          playerVars?: Record<string, number | string>
          events?: {
            onReady?: () => void
            onStateChange?: (e: { data: number }) => void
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
  { videoId, playbackRate, onTimeUpdate, onPlayingChange, onRangeEnded },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const playerRef = useRef<YTPlayerInstance | null>(null)
  const readyRef = useRef(false)
  const desiredRateRef = useRef(playbackRate)
  desiredRateRef.current = playbackRate
  const rangeRef = useRef<{ start: number; end: number; loop: boolean } | null>(null)
  const callbacksRef = useRef({ onTimeUpdate, onPlayingChange, onRangeEnded })
  callbacksRef.current = { onTimeUpdate, onPlayingChange, onRangeEnded }

  const applyRateToPlayer = (p: YTPlayerInstance | null, rate: number) => {
    if (!p || !readyRef.current) return
    const available = p.getAvailablePlaybackRates?.()
    const target = resolveSupportedPlaybackRate(rate, available)
    if (p.getPlaybackRate?.() !== target) {
      p.setPlaybackRate(target)
    }
  }

  useEffect(() => {
    let cancelled = false
    ensureYouTubeApi().then(() => {
      if (cancelled || !containerRef.current || !window.YT) return
      containerRef.current.innerHTML = ''
      const mount = document.createElement('div')
      containerRef.current.appendChild(mount)

      playerRef.current = new window.YT.Player(mount, {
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
            applyRateToPlayer(playerRef.current, desiredRateRef.current)
          },
          onStateChange: (e) => {
            const playing = e.data === window.YT?.PlayerState.PLAYING
            if (playing) {
              // Re-apply rate on PLAYING because YouTube can reset rate on initial buffer
              applyRateToPlayer(playerRef.current, desiredRateRef.current)
            }
            callbacksRef.current.onPlayingChange?.(playing)
          },
        },
      })
    })

    const timer = window.setInterval(() => {
      const p = playerRef.current
      if (!p || !readyRef.current) return
      const state = p.getPlayerState?.()
      const playing = state === window.YT?.PlayerState.PLAYING
      let t = p.getCurrentTime?.() ?? 0

      const range = rangeRef.current
      if (range && playing) {
        // If the user manually scrubbed YouTube's timeline far outside the active range, release the range lock
        if (t < range.start - 1.5 || t > range.end + 2.5) {
          rangeRef.current = null
        } else if (t >= range.end) {
          if (range.loop) {
            // Seek back BEFORE reporting time so the transcript highlight never flickers to the next sentence
            p.seekTo(range.start, true)
            t = range.start
          } else {
            rangeRef.current = null
            p.pauseVideo()
            callbacksRef.current.onRangeEnded?.()
          }
        }
      }

      callbacksRef.current.onTimeUpdate?.(t, playing)
    }, 100)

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
  }, [videoId])

  useEffect(() => {
    applyRateToPlayer(playerRef.current, playbackRate)
  }, [playbackRate])

  useImperativeHandle(ref, () => ({
    playRange(start, end, loop, rate) {
      const p = playerRef.current
      if (!p || !readyRef.current) return
      const nextRate = rate ?? desiredRateRef.current
      desiredRateRef.current = nextRate
      applyRateToPlayer(p, nextRate)
      rangeRef.current = { start, end: Math.max(start + 1, end), loop }
      p.seekTo(start, true)
      p.playVideo()
    },
    seekTo(sec, autoPlay = true) {
      const p = playerRef.current
      if (!p || !readyRef.current) return
      rangeRef.current = null
      p.seekTo(sec, true)
      if (autoPlay) p.playVideo()
      else p.pauseVideo()
    },
    pause() {
      rangeRef.current = null
      playerRef.current?.pauseVideo()
    },
    togglePlay() {
      const p = playerRef.current
      if (!p || !readyRef.current) return
      if (p.getPlayerState() === window.YT?.PlayerState.PLAYING) {
        p.pauseVideo()
      } else {
        p.playVideo()
      }
    },
    setRate(rate) {
      desiredRateRef.current = rate
      applyRateToPlayer(playerRef.current, rate)
    },
  }))

  return (
    <div className="yt-shell">
      <div ref={containerRef} className="yt-mount" />
    </div>
  )
})
