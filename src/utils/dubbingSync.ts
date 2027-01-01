import type { Segment, Slice } from '../types'

export type DubScope = 'sentence' | 'slice'

export interface DubRange {
  start: number
  end: number
  scope: DubScope
  key: string
  label: string
}

/**
 * Resolve the exact video time range and storage key for either single-sentence
 * or whole-slice video-synced dubbing.
 */
export function resolveDubRange(
  scope: DubScope,
  segment: Pick<Segment, 'id' | 'start' | 'end' | 'ts'> | null,
  slice: Pick<Slice, 'id' | 'start' | 'end' | 'startTs' | 'endTs'> | null
): DubRange | null {
  if (scope === 'slice' && slice) {
    return {
      start: Math.max(0, slice.start),
      end: Math.max(slice.start + 0.5, slice.end),
      scope: 'slice',
      key: `slice:${slice.id}`,
      label: `整段 ${slice.startTs}–${slice.endTs}`,
    }
  }
  if (segment) {
    return {
      start: Math.max(0, segment.start),
      end: Math.max(segment.start + 0.35, segment.end),
      scope: 'sentence',
      key: `seg:${segment.id}`,
      label: `本句 ${segment.ts}`,
    }
  }
  return null
}

/**
 * Compute expected audio timestamp inside the user's recorded dub blob
 * given the current video timestamp, recording start anchor, and speed ratio.
 */
export function computeExpectedDubAudioTime(params: {
  videoTime: number
  dubStartVideoSec: number
  dubRate: number
}): number {
  const safeDubRate = params.dubRate > 0 ? params.dubRate : 1
  const videoElapsed = Math.max(0, params.videoTime - params.dubStartVideoSec)
  // If recorded at 0.75x, 3s of video progress took 4s of wall-clock recording time
  return videoElapsed / safeDubRate
}

/**
 * Decide whether the dubbed audio track drifted far enough from the video clock
 * to warrant gently re-seeking `<audio>` for crisp lip/subtitle sync.
 */
export function shouldResyncDubAudio(
  actualAudioTime: number,
  expectedAudioTime: number,
  thresholdSec = 0.16
): boolean {
  if (!Number.isFinite(actualAudioTime) || !Number.isFinite(expectedAudioTime)) return false
  return Math.abs(actualAudioTime - expectedAudioTime) > thresholdSec
}

/**
 * Scale the user's recorded dub audio playbackRate when the video plays at a different speed
 * than the speed used during recording.
 */
export function computeDubAudioPlaybackRate(videoRate: number, dubRecordedRate: number): number {
  const v = videoRate > 0 ? videoRate : 1
  const d = dubRecordedRate > 0 ? dubRecordedRate : 1
  const ratio = v / d
  return Math.max(0.5, Math.min(2.0, Math.round(ratio * 100) / 100))
}

/**
 * Build a clean, safe download filename for exported dubbed MP4 clips.
 */
export function formatDubExportFilename(videoId: string, startSec: number, endSec: number): string {
  const safeId = videoId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'video'
  const fmt = (s: number) => {
    const t = Math.max(0, Math.floor(s))
    const m = Math.floor(t / 60)
    const sec = t % 60
    return `${String(m).padStart(2, '0')}m${String(sec).padStart(2, '0')}s`
  }
  return `echolab-dub-${safeId}-${fmt(startSec)}-${fmt(endSec)}.mp4`
}
