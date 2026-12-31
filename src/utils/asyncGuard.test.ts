import { describe, expect, it } from 'bun:test'
import { createLatestRequestGuard, shouldAutoFollowSentence, type InspectorMode } from './asyncGuard'

describe('async request guard & InspectorMode state machine (P1-03, P1-04, P1-05)', () => {
  it('discards out-of-order stale response A when newer request B already started', () => {
    const guard = createLatestRequestGuard()
    const tokenA = guard.next()
    const tokenB = guard.next()
    expect(guard.isCurrent(tokenB)).toBe(true)
    expect(guard.isCurrent(tokenA)).toBe(false)
    guard.invalidate()
    expect(guard.isCurrent(tokenB)).toBe(false)
  })

  it('blocks auto-follow while user is actively editing wordbook notes (P1-04)', () => {
    const following: InspectorMode = { kind: 'following' }
    const pinned: InspectorMode = { kind: 'pinned' }
    const editing: InspectorMode = { kind: 'editing', returnTo: 'following' }
    expect(shouldAutoFollowSentence(following)).toBe(true)
    expect(shouldAutoFollowSentence(pinned)).toBe(false)
    expect(shouldAutoFollowSentence(editing)).toBe(false)
  })
})
