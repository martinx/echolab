import { describe, expect, test } from 'bun:test'
import type { VideoAiBundle } from '../types'
import {
  acquireInteractiveAiSlot,
  formatPreloadEta,
  getVideoOfflinePackExportStatus,
  isInteractiveAiBusy,
  makeAiProfileMeta,
  resolveSentenceFromBundle,
  resolveTermFromBundle,
  shouldDeepDiveSliceInBackground,
  subscribeInteractiveAiBusy,
  waitForInteractiveAiIdle,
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

  test('waitForInteractiveAiIdle resolves cleanly upon foreground GPU release without hanging', async () => {
    const release = acquireInteractiveAiSlot()
    expect(isInteractiveAiBusy()).toBe(true)

    let resolved = false
    const waitPromise = waitForInteractiveAiIdle(() => false, 10).then(() => {
      resolved = true
    })

    await new Promise((r) => setTimeout(r, 25))
    expect(resolved).toBe(false)

    release()
    await waitPromise
    expect(resolved).toBe(true)
    expect(isInteractiveAiBusy()).toBe(false)
  })

  test('acquireInteractiveAiSlot self-heals via TTL lease if a caller leaks without releasing', async () => {
    // Simulate a leaked slot (e.g. HMR reload or hung SSE stream) with a short 60ms TTL
    acquireInteractiveAiSlot(60)
    expect(isInteractiveAiBusy()).toBe(true)

    await waitForInteractiveAiIdle(() => false, 10)
    expect(isInteractiveAiBusy()).toBe(false)
  })

  test('getVideoOfflinePackExportStatus blocks empty or partial packs and allows only 100% completed profiles', () => {
    // 0 profiles -> blocked
    const empty = getVideoOfflinePackExportStatus({ sliceCount: 40, aiBundles: [] })
    expect(empty.ready).toBe(false)
    expect(empty.bestSlicesMined).toBe(0)
    expect(empty.expectedSlices).toBe(40)

    // Partial (1/40) -> blocked
    const partial = getVideoOfflinePackExportStatus({
      sliceCount: 40,
      aiBundles: [
        {
          profileKey: 'p1',
          provider: 'ollama',
          model: 'qwen3.5:9b',
          languageMode: 'bilingual',
          sliceSeconds: 120,
          slicesMined: 1,
          termsAnalyzed: 0,
          sentencesAnalyzed: 0,
          updatedAt: 1000,
        },
      ],
    })
    expect(partial.ready).toBe(false)
    expect(partial.bestSlicesMined).toBe(1)
    expect(partial.expectedSlices).toBe(40)

    // Multi-model: Model 1 complete (40/40) + Model 2 partial (2/40) -> allowed!
    const multi = getVideoOfflinePackExportStatus({
      sliceCount: 40,
      aiBundles: [
        {
          profileKey: 'p2',
          provider: 'ollama',
          model: 'gemma3:12b',
          languageMode: 'english',
          sliceSeconds: 120,
          slicesMined: 2,
          termsAnalyzed: 3,
          sentencesAnalyzed: 0,
          updatedAt: 2000,
        },
        {
          profileKey: 'p1',
          provider: 'ollama',
          model: 'qwen3.5:9b',
          languageMode: 'bilingual',
          sliceSeconds: 120,
          slicesMined: 40,
          termsAnalyzed: 90,
          sentencesAnalyzed: 0,
          updatedAt: 1000,
        },
      ],
    })
    expect(multi.ready).toBe(true)
    expect(multi.completedModels).toEqual(['qwen3.5:9b'])
  })

  test('formatPreloadEta formats remaining time and shouldDeepDiveSliceInBackground uses 2-tier fast full-video scan', () => {
    expect(formatPreloadEta(0, 8000)).toBe('')
    expect(formatPreloadEta(5, 8000)).toBe('约剩 40秒')
    expect(formatPreloadEta(30, 7500)).toBe('约剩 3分45秒')
    expect(formatPreloadEta(12, 5000)).toBe('约剩 1分钟')

    // Full-video mode only deep-dives immediate 2 slices; slices 2..39 run fast 1-call idiom scan
    expect(shouldDeepDiveSliceInBackground(0, true)).toBe(true)
    expect(shouldDeepDiveSliceInBackground(1, true)).toBe(true)
    expect(shouldDeepDiveSliceInBackground(2, true)).toBe(false)
    expect(shouldDeepDiveSliceInBackground(39, true)).toBe(false)
  })
})
