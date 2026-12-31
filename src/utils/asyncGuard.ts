/**
 * Monotonic request-generation guard for preventing stale async responses from
 * overwriting newer UI state (P1-03 video switching, P1-05 AI deep-dives, P1-07 slice mining).
 */
export interface LatestRequestGuard {
  next: () => number
  isCurrent: (token: number) => boolean
  invalidate: () => void
  current: () => number
}

export function createLatestRequestGuard(): LatestRequestGuard {
  let seq = 0
  return {
    next() {
      seq += 1
      return seq
    },
    isCurrent(token: number) {
      return token === seq
    },
    invalidate() {
      seq += 1
    },
    current() {
      return seq
    },
  }
}

export type InspectorMode =
  | { kind: 'following' }
  | { kind: 'pinned' }
  | { kind: 'editing'; returnTo: 'following' | 'pinned' }

export function shouldAutoFollowSentence(mode: InspectorMode): boolean {
  return mode.kind === 'following'
}
