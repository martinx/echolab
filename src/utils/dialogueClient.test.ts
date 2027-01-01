import { describe, expect, test } from 'bun:test'
import type { DialogueSession, DialogueTurn, VideoDataset, WordbookEntry } from '../types'
import {
  aggregateSessionProgress,
  buildVideoBriefingContext,
  computeSpeechFluencyStats,
  detectUsedTargetTerms,
  exportDialogueToMarkdown,
  normalizeDialogueCoaching,
} from './dialogueClient'

function makeSampleDataset(): VideoDataset {
  return {
    id: 'vid-dlg-1',
    youtubeId: 'vid-dlg-1',
    title: 'Small Teams & Technical Craft',
    speakers: 'Alex, Maya',
    accent: 'US English',
    durationSec: 180,
    durationTs: '03:00',
    segmentCount: 3,
    sliceCount: 2,
    expressionCount: 2,
    slices: [
      {
        id: 'slice-01',
        index: 0,
        chapter: 'Craftsmanship',
        start: 0,
        end: 90,
        startTs: '00:00',
        endTs: '01:30',
        durationSec: 90,
        segmentIds: ['seg-1', 'seg-2'],
      },
      {
        id: 'slice-02',
        index: 1,
        chapter: 'Trade-offs',
        start: 90,
        end: 180,
        startTs: '01:30',
        endTs: '03:00',
        durationSec: 90,
        segmentIds: ['seg-3'],
      },
    ],
    segments: [
      {
        id: 'seg-1',
        chapter: 'Craftsmanship',
        speaker: 'Alex',
        start: 0,
        end: 20,
        ts: '00:00',
        text: 'When you look under the hood, simplicity scales surprisingly well.',
        expressions: ['under the hood'],
      },
      {
        id: 'seg-2',
        chapter: 'Craftsmanship',
        speaker: 'Maya',
        start: 20,
        end: 45,
        ts: '00:20',
        text: 'Teams often move the needle faster when they own the whole stack.',
        expressions: ['move the needle'],
      },
      {
        id: 'seg-3',
        chapter: 'Trade-offs',
        speaker: 'Alex',
        start: 90,
        end: 120,
        ts: '01:30',
        text: 'At the end of the day, latency budgets keep everyone honest.',
        expressions: [],
      },
    ],
    expressions: [
      {
        term: 'under the hood',
        category: 'idiom',
        zh: '底层原理',
        en: 'internally',
        count: 1,
        occurrences: [],
      },
      {
        term: 'move the needle',
        category: 'idiom',
        zh: '产生显著影响',
        en: 'make a noticeable difference',
        count: 1,
        occurrences: [],
      },
    ],
  }
}

describe('dialogueClient helpers', () => {
  test('buildVideoBriefingContext prioritizes video wordbook terms and respects video vs slice scope', () => {
    const ds = makeSampleDataset()
    const wordbook: WordbookEntry[] = [
      {
        id: 'wb-1',
        term: 'latency budget',
        group: 'idioms',
        zh: '延迟预算',
        en: 'time allowance for latency',
        contexts: [
          {
            videoId: ds.id,
            segId: 'seg-3',
            ts: '01:30',
            start: 90,
            text: ds.segments[2].text,
          },
        ],
        addedAt: 1000,
        reviewCount: 0,
        intervalDays: 1,
        nextReviewAt: 1000,
      },
      {
        id: 'wb-other',
        term: 'unrelated term',
        group: 'idioms',
        zh: '无关词',
        en: 'other video',
        contexts: [{ videoId: 'other-vid', segId: 's1', ts: '00:00', start: 0, text: 'other' }],
        addedAt: 1001,
        reviewCount: 0,
        intervalDays: 1,
        nextReviewAt: 1001,
      },
    ]

    const fullBriefing = buildVideoBriefingContext(ds, ds.slices[0], 'video', wordbook)
    expect(fullBriefing.targetTerms[0]).toBe('latency budget')
    expect(fullBriefing.targetTerms).toContain('under the hood')
    expect(fullBriefing.targetTerms).not.toContain('unrelated term')
    expect(fullBriefing.summaryBlock).toContain('全片范围')
    expect(fullBriefing.summaryBlock).toContain('Trade-offs')

    const sliceBriefing = buildVideoBriefingContext(ds, ds.slices[0], 'slice', wordbook)
    expect(sliceBriefing.summaryBlock).toContain('当前切片：Craftsmanship')
    expect(sliceBriefing.summaryBlock).toContain('under the hood')
    expect(sliceBriefing.summaryBlock).not.toContain('latency budgets keep everyone honest')
  })

  test('computeSpeechFluencyStats computes voice WPM, fillers, low-confidence spans, and text mode stats', () => {
    const voiceStats = computeSpeechFluencyStats({
      transcript: 'Um I think like small teams like really move the needle fast.',
      inputMethod: 'voice',
      durationMs: 6000,
      confidenceSamples: [
        { text: 'Um I think', confidence: 0.92 },
        { text: 'really move the needle', confidence: 0.65 },
        { text: 'really move the needle', confidence: 0.7 },
      ],
    })
    expect(voiceStats.inputMethod).toBe('voice')
    expect(voiceStats.wordCount).toBe(12)
    expect(voiceStats.durationSec).toBe(6)
    expect(voiceStats.wpm).toBe(120)
    expect(voiceStats.fillerWords).toContain('um×1')
    expect(voiceStats.fillerWords).toContain('like×2')
    expect(voiceStats.avgConfidence).toBe(0.76)
    expect(voiceStats.lowConfidenceWords).toEqual(['really move the needle'])

    const textStats = computeSpeechFluencyStats({
      transcript: 'I like simplicity because it scales well.',
      inputMethod: 'text',
      durationMs: 8000,
    })
    expect(textStats.inputMethod).toBe('text')
    expect(textStats.durationSec).toBeUndefined()
    expect(textStats.wpm).toBeUndefined()
    // Single "like" as a real verb should NOT be flagged as a filler
    expect(textStats.fillerWords).toEqual([])
  })

  test('detectUsedTargetTerms matches whole-word boundaries case-insensitively', () => {
    const hits = detectUsedTargetTerms(
      'Looking UNDER THE HOOD really helped us move the needle without hoodwink.',
      ['under the hood', 'move the needle', 'hood']
    )
    expect(hits).toEqual(['under the hood', 'move the needle', 'hood'])

    const partialOnly = detectUsedTargetTerms('They hoodwinked the audience.', ['hood'])
    expect(partialOnly).toEqual([])
  })

  test('normalizeDialogueCoaching clamps scores, computes fallback overall, and sanitizes fixes', () => {
    const coaching = normalizeDialogueCoaching({
      scores: {
        pronunciation: 120,
        spoken: -10,
        grammar: 80,
        semantics: 90,
        logic: 80,
        accuracy: 70,
        overall: 'invalid',
      },
      fixes: [
        { category: 'grammar', original: 'he go', better: 'he goes', reason: '三单一致' },
        { category: 'unknown_cat', original: 'very big', better: 'massive', reason: '更地道' },
        { category: 'spoken', original: '', better: '', reason: 'empty should drop' },
      ],
      nativeUpgrade: 'When you look under the hood, he goes much faster.',
    })

    expect(coaching.scores.pronunciation).toBe(100)
    expect(coaching.scores.spoken).toBe(0)
    expect(coaching.scores.overall).toBe(70) // (100+0+80+90+80+70)/6 = 70
    expect(coaching.fixes.length).toBe(2)
    expect(coaching.fixes[1].category).toBe('spoken')
    expect(coaching.topAdvice.length).toBeGreaterThan(0)
  })

  test('aggregateSessionProgress tracks 6D averages, trend delta, weakest dim, recurring issues & target terms', () => {
    expect(aggregateSessionProgress([]).evaluatedTurns).toBe(0)

    const turns: DialogueTurn[] = [
      {
        id: 't1',
        role: 'assistant',
        contentEn: 'What stood out to you?',
        createdAt: 1000,
      },
      {
        id: 't2',
        role: 'user',
        contentEn: 'I think small teams can move the needle.',
        createdAt: 2000,
        usedTargetTerms: ['move the needle'],
        coaching: normalizeDialogueCoaching({
          scores: {
            pronunciation: 70,
            spoken: 68,
            grammar: 74,
            semantics: 80,
            logic: 84,
            accuracy: 86,
            overall: 76,
          },
          fixes: [{ category: 'grammar', original: 'can moves', better: 'can move', reason: '情态动词+原形' }],
          recurringIssueDetected: '动词时态偶尔遗漏',
        }),
      },
      {
        id: 't3',
        role: 'user',
        contentEn: 'Looking under the hood keeps simplicity intact.',
        createdAt: 3000,
        usedTargetTerms: ['under the hood', 'move the needle'],
        coaching: normalizeDialogueCoaching({
          scores: {
            pronunciation: 80,
            spoken: 82,
            grammar: 86,
            semantics: 88,
            logic: 92,
            accuracy: 94,
            overall: 88,
          },
          fixes: [{ category: 'spoken', original: 'keeps intact', better: 'keeps things clean', reason: '更口语' }],
          recurringIssueDetected: '动词时态偶尔遗漏',
        }),
      },
    ]

    const snap = aggregateSessionProgress(turns)
    expect(snap.evaluatedTurns).toBe(2)
    expect(snap.avgScores.overall).toBe(82)
    expect(snap.overallTrendDelta).toBe(12)
    expect(snap.weakestKey).toBe('pronunciation') // 75 avg vs spoken 75 -> first min is pronunciation
    expect(snap.strongestKey).toBe('accuracy') // 90 avg
    expect(snap.fixCountByCategory.grammar).toBe(1)
    expect(snap.fixCountByCategory.spoken).toBe(1)
    expect(snap.recurringIssues).toEqual(['动词时态偶尔遗漏'])
    expect(snap.usedTargetTerms).toEqual(['move the needle', 'under the hood'])
  })

  test('exportDialogueToMarkdown formats full session summary and per-turn 6D coaching', () => {
    const session: DialogueSession = {
      id: 'dlg-test-1',
      videoId: 'vid-dlg-1',
      videoTitle: 'Small Teams & Technical Craft',
      mode: 'debate',
      scope: 'video',
      title: '观点辩论 · Small Teams',
      turns: [
        {
          id: 'a1',
          role: 'assistant',
          contentEn: 'Do small teams really beat larger organizations?',
          contentZh: '小团队真的能赢过大组织吗？',
          createdAt: 1000,
        },
        {
          id: 'u1',
          role: 'user',
          contentEn: 'Yes, under the hood they communicate much faster.',
          createdAt: 2000,
          usedTargetTerms: ['under the hood'],
          coaching: normalizeDialogueCoaching({
            scores: {
              pronunciation: 84,
              spoken: 82,
              grammar: 88,
              semantics: 86,
              logic: 85,
              accuracy: 90,
              overall: 86,
            },
            nativeUpgrade: 'Under the hood, small teams just cut out communication overhead.',
            topAdvice: '加入一个具体反例增强说服力',
            fixes: [
              {
                category: 'spoken',
                original: 'communicate much faster',
                better: 'cut out communication overhead',
                reason: '更像母语工程师表达',
              },
            ],
          }),
        },
      ],
      summary: {
        overallScore: 86,
        strengths: ['自然融入了 under the hood'],
        recurringWeaknesses: ['论证可以增加真实案例'],
        nextStepPlan: ['跟读 Native Upgrade 3 遍'],
        model: 'qwen3.5:9b',
        generatedAt: 3000,
      },
      createdAt: 1000,
      updatedAt: 3000,
    }

    const md = exportDialogueToMarkdown(session)
    expect(md).toContain('# EchoLab Native 自由对谈复盘 · Small Teams & Technical Craft')
    expect(md).toContain('观点辩论 (Friendly Debate)')
    expect(md).toContain('`under the hood`')
    expect(md).toContain('## 本场总复盘报告')
    expect(md).toContain('Under the hood, small teams just cut out communication overhead.')
    expect(md).toContain('`communicate much faster` → **cut out communication overhead**')
  })
})
