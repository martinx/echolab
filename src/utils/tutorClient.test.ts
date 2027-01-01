import { describe, expect, test } from 'bun:test'
import {
  buildTutorAnchorKey,
  buildTutorQuickChips,
  buildTutorSystemPrompt,
  exportStudyNotesToMarkdown,
  formatDurationCompact,
  formatMessageTimestamp,
  formatSlowRateLabel,
  formatTutorMetricsSummary,
  inferStudyNoteTag,
  parseTutorReplySegments,
} from './tutorClient'
import type { StudyNote, TutorAnchorContext } from '../types'

describe('tutorClient (interactive follow-up, speakable phrase parsing, tagging & Markdown export)', () => {
  const sampleAnchor: TutorAnchorContext = {
    videoId: 'NYFGCESmikA',
    videoTitle: 'DHH: Future of Programming',
    segId: 's0012',
    segTs: '02:56',
    segStart: 176,
    sentence: "If we really go hog wild, it's gonna take me two hours.",
    term: 'go hog wild',
    quote: "it's gonna take me",
    sourceKind: 'pronunciation',
  }

  test('builds stable anchor keys for segment, term, and global scopes', () => {
    expect(buildTutorAnchorKey(sampleAnchor)).toBe('seg:s0012')
    expect(buildTutorAnchorKey({ ...sampleAnchor, segId: undefined })).toBe('term:go hog wild')
    expect(buildTutorAnchorKey({ ...sampleAnchor, segId: undefined, term: undefined })).toBe('global')
  })

  test('generates contextual quick chips tailored to pronunciation vs translation', () => {
    const pronChips = buildTutorQuickChips(sampleAnchor)
    expect(pronChips.some((c) => c.label.includes('连读'))).toBe(true)

    const transChips = buildTutorQuickChips({
      ...sampleAnchor,
      sourceKind: 'translation',
      quote: '拉远视角',
    })
    expect(transChips.some((c) => c.label.includes('为什么这样翻译'))).toBe(true)
  })

  test('parses [[English phrase]] and inline English code spans into speakable chips while skipping IPA & CJK', () => {
    const raw =
      '1. [[going to]] 连读缩读为 [[gonna]]（音标 `/ˈɡʌn.ə/`）\n2. 例句：`It is gonna take me two hours.` 注意 `中文说明` 不应变成英文点读芯片。'
    const segs = parseTutorReplySegments(raw)
    const speakables = segs.filter((s) => s.kind === 'speakable').map((s) => s.text)
    expect(speakables).toEqual(['going to', 'gonna', 'It is gonna take me two hours.'])
  })

  test('infers accurate study note tags from question, reply, and sourceKind', () => {
    expect(inferStudyNoteTag('这句话里的连读和吞音怎么读？', '', 'transcript')).toBe('连读发音')
    expect(inferStudyNoteTag('这个词和 scale up 有什么区别？', '', 'idiom')).toBe('易混辨析')
    expect(inferStudyNoteTag('这里的虚拟语气语法结构没看懂', '', 'transcript')).toBe('语法结构')
    expect(inferStudyNoteTag('给我几个地道例句', '', 'ai_explanation')).toBe('地道表达')
  })

  test('includes video, sentence, quote, and speakable-chip formatting instructions in system prompt', () => {
    const prompt = buildTutorSystemPrompt(sampleAnchor, 'bilingual')
    expect(prompt).toContain('DHH: Future of Programming')
    expect(prompt).toContain("it's gonna take me")
    expect(prompt).toContain('[[go hog wild]]')
    expect(prompt).toContain('Flap-T')
  })

  test('exports clean Markdown study notes with stripped [[ ]] markers and metadata', () => {
    const notes: StudyNote[] = [
      {
        id: 'n1',
        videoId: 'NYFGCESmikA',
        videoTitle: 'DHH Interview',
        segId: 's0012',
        segTs: '02:56',
        term: 'go hog wild',
        quote: "it's gonna take me two hours",
        question: '拆解这里的连读',
        content: '[[going to]] 缩读成 [[gonna]]，take me 中 k 失去爆破。',
        tag: '连读发音',
        model: 'qwen3.5:9b',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      },
    ]
    const md = exportStudyNotesToMarkdown(notes, 'DHH Interview')
    expect(md).toContain('# EchoLab 学习笔记 · DHH Interview')
    expect(md).toContain('#连读发音')
    expect(md).toContain('⏱ 02:56')
    expect(md).toContain('**going to** 缩读成 **gonna**')
    expect(md).not.toContain('[[')
  })

  test('formats timestamps, slow speech rate labels, and Ollama TTFT/throughput telemetry cleanly', () => {
    const base = new Date(2027, 0, 2, 14, 35, 10).getTime()
    const sameDay = new Date(2027, 0, 2, 9, 5, 0).getTime()
    const prevDay = new Date(2027, 0, 1, 22, 18, 0).getTime()
    expect(formatMessageTimestamp(sameDay, base)).toBe('09:05')
    expect(formatMessageTimestamp(prevDay, base)).toBe('01-01 22:18')
    expect(formatSlowRateLabel(0.75)).toBe('0.75x')
    expect(formatSlowRateLabel(0.7)).toBe('0.7x')
    expect(formatDurationCompact(840)).toBe('840ms')
    expect(formatDurationCompact(16420)).toBe('16.4s')
    expect(
      formatTutorMetricsSummary({
        ttftMs: 1320,
        totalMs: 16420,
        evalTokens: 214,
        tokensPerSec: 13.0,
      })
    ).toBe('首字 1.3s · 总计 16.4s · 214 tok · 13.0 tok/s')
  })
})
