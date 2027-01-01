import { describe, expect, test } from 'bun:test'
import type { VideoAiBundle } from '../types'
import {
  acquireInteractiveAiSlot,
  isInteractiveAiBusy,
  makeAiProfileMeta,
  resolveSentenceFromBundle,
  resolveTermFromBundle,
  subscribeInteractiveAiBusy,
} from './aiBundleClient'
import { DEFAULT_SETTINGS } from './storage'

describe('aiBundleClient multi-model isolation, offline fallback & GPU preemption', () => {
  test('generates distinct profileKeys when model, languageMode, or targetSliceSeconds changes', () => {
    const p1 = makeAiProfileMeta(DEFAULT_SETTINGS)
    const p2 = makeAiProfileMeta({ ...DEFAULT_SETTINGS, aiModel: 'gemma3:12b' })
    const p3 = makeAiProfileMeta({ ...DEFAULT_SETTINGS, targetSliceSeconds: 300 })
    const p4 = makeAiProfileMeta({ ...DEFAULT_SETTINGS, aiLanguageMode: 'english' })

    expect(new Set([p1.profileKey, p2.profileKey, p3.profileKey, p4.profileKey]).size).toBe(4)
  })

  test('strictly isolates Model 1 vs Model 2 when AI is enabled, but falls back cleanly when offline', () => {
    const prof1 = makeAiProfileMeta({ ...DEFAULT_SETTINGS, aiModel: 'qwen3.5:9b' })
    const prof2 = makeAiProfileMeta({ ...DEFAULT_SETTINGS, aiModel: 'gemma3:12b' })

    const bundle: VideoAiBundle = {
      videoId: 'vid-1',
      profiles: {
        [prof1.profileKey]: {
          summary: {
            ...prof1,
            slicesMined: 1,
            termsAnalyzed: 1,
            sentencesAnalyzed: 1,
            updatedAt: 1000,
          },
          sliceIdioms: {},
          termAnalyses: {
            'seg-1::under the hood': {
              term: 'under the hood',
              contextMeaningZh: '底层实现',
              coreMetaphorBridge: '引擎盖下面',
              nuanceAndUsage: '工程高频',
              sentenceIdioms: [],
              nativeAlternatives: [],
              generatedAt: 1000,
              model: 'qwen3.5:9b',
            },
          },
          sentenceAnalyses: {
            'seg-1': {
              segId: 'seg-1',
              translationZh: '看看底层实现',
              structureBreakdown: 'look / under the hood',
              listeningTraps: 'weak form of the',
              keyChunks: [],
              generatedAt: 1000,
              model: 'qwen3.5:9b',
            },
          },
        },
      },
    }

    // Switching to Model 2 with AI enabled (allowOfflineFallback=false) does NOT hijack Model 1's result
    expect(resolveTermFromBundle(bundle, prof2.profileKey, 'seg-1', 'under the hood', false)).toBeNull()
    // Switching back to Model 1 restores Model 1's cached result instantly
    const hit1 = resolveTermFromBundle(bundle, prof1.profileKey, 'seg-1', 'under the hood', false)
    expect(hit1?.isOfflineFallback).toBe(false)
    expect(hit1?.value.model).toBe('qwen3.5:9b')

    // Offline / zero-AI user (allowOfflineFallback=true) seamlessly gets the precomputed offline analysis
    const offlineTerm = resolveTermFromBundle(bundle, prof2.profileKey, 'seg-1', 'under the hood', true)
    expect(offlineTerm?.isOfflineFallback).toBe(true)
    expect(offlineTerm?.sourceModel).toBe('qwen3.5:9b')

    const offlineSent = resolveSentenceFromBundle(bundle, prof2.profileKey, 'seg-1', true)
    expect(offlineSent?.isOfflineFallback).toBe(true)
    expect(offlineSent?.value.translationZh).toBe('看看底层实现')
  })

  test('interactive GPU slot notifies background preloader to yield immediately', () => {
    const events: boolean[] = []
    const unsub = subscribeInteractiveAiBusy((b) => events.push(b))
    expect(isInteractiveAiBusy()).toBe(false)

    const rel1 = acquireInteractiveAiSlot()
    expect(isInteractiveAiBusy()).toBe(true)
    const rel2 = acquireInteractiveAiSlot()
    rel1()
    expect(isInteractiveAiBusy()).toBe(true)
    rel2()
    expect(isInteractiveAiBusy()).toBe(false)
    expect(events).toEqual([true, false])
    unsub()
  })
})
