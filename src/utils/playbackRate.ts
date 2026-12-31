/**
 * YouTube IFrame Player API only accepts discrete playback rates
 * (typically 0.25x increments). Passing unsupported rates like 0.85 or 1.15
 * causes YouTube to silently snap or ignore the call.
 */
export const YOUTUBE_SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25, 1.5] as const

export function resolveSupportedPlaybackRate(
  desired: number,
  available?: readonly number[]
): number {
  // YouTube IFrame API often returns a placeholder `[1]` before playback/metadata initializes.
  // Only restrict to `available` when it reports a real multi-rate list (length > 1).
  const pool = available && available.length > 1 ? available : YOUTUBE_SPEED_OPTIONS
  let best = pool[0]
  let bestDist = Math.abs(pool[0] - desired)
  for (let i = 1; i < pool.length; i++) {
    const d = Math.abs(pool[i] - desired)
    if (d < bestDist) {
      best = pool[i]
      bestDist = d
    }
  }
  return best
}
