import type { ExpressionItem, Segment, Slice, VideoDataset, VideoMeta } from '../types'

const BUILTIN_IDIOMS: Array<[string, 'idiom' | 'phrasal' | 'tech' | 'slang', string, string]> = [
  ['choke point', 'idiom', '核心咽喉 / 必经瓶颈点', 'narrow point where all traffic passes'],
  ['under the hood', 'idiom', '底层原理 / 内部实现', 'how a system works internally'],
  ['trade-off', 'tech', '权衡取舍', 'giving up one benefit to gain another'],
  ['in hindsight', 'idiom', '事后复盘来看', 'looking back after knowing the outcome'],
  ['out of the box', 'idiom', '开箱即用', 'working immediately without extra setup'],
  ['rabbit hole', 'idiom', '越挖越深的坑', 'complex side topic pulling you deeper'],
  ['boil down to', 'phrasal', '归结为 / 核心就是', 'reduce to the essential point'],
  ['figure out', 'phrasal', '搞明白 / 定位出', 'understand or solve through effort'],
  ['end up', 'phrasal', '最终变成 / 结果落得', 'eventually reach an outcome'],
  ['fall back to', 'phrasal', '降级回退到', 'switch to a backup path on failure'],
  ['narrow down', 'phrasal', '缩小排查范围', 'reduce possibilities to find root cause'],
  ['rule out', 'phrasal', '排除某个可能', 'confirm something is not the cause'],
  ['walk through', 'phrasal', '逐步讲解 / 走一遍', 'explain step by step'],
  ['spin up', 'phrasal', '快速拉起（实例/服务）', 'quickly launch a service or container'],
  ['scale out', 'phrasal', '水平扩展', 'add more nodes to handle load'],
  ['scale up', 'phrasal', '扩大规模 / 纵向扩容', 'increase capacity of a system'],
  ['come up with', 'phrasal', '想出（方案/点子）', 'invent or produce a solution'],
  ['break down', 'phrasal', '拆解 / 分解', 'divide into smaller parts'],
  ['point out', 'phrasal', '指出 / 点明', 'draw attention to a specific fact'],
  ['bottleneck', 'tech', '瓶颈', 'slowest part limiting overall throughput'],
  ['edge case', 'tech', '边界场景', 'unusual or extreme input condition'],
  ['idempotent', 'tech', '幂等（重复执行结果一致）', 'safe to retry without duplicate side effects'],
  ['throughput', 'tech', '吞吐量', 'volume of work handled per unit time'],
  ['latency', 'tech', '延迟', 'time taken to respond to a request'],
  ['backpressure', 'tech', '背压（下游反压限速）', 'signaling upstream to slow down'],
  ['split-brain', 'tech', '脑裂', 'two nodes both thinking they are leader'],
]

function parseTimestampToSec(raw: string): number {
  const clean = raw.trim().replace(',', '.').split('.')[0]
  const parts = clean.split(':').map((n) => Number(n))
  if (parts.some((n) => Number.isNaN(n))) return 0
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return parts[0] || 0
}

export function formatSecToTs(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`
}

interface RawCue {
  start: number
  end: number
  speaker: string
  text: string
}

/**
 * Parses WebVTT (.vtt), SubRip (.srt), or timestamped lines like `[01:23] Hello world`.
 */
export function parseTranscriptText(rawInput: string, defaultSpeaker = 'Speaker'): RawCue[] {
  const text = rawInput.replace(/\r\n/g, '\n').trim()
  if (!text) return []

  // Case 1: VTT / SRT cues containing `-->`
  if (text.includes('-->')) {
    const blocks = text.split(/\n{2,}/)
    const cues: RawCue[] = []
    for (const block of blocks) {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
      const timeLineIdx = lines.findIndex((l) => l.includes('-->'))
      if (timeLineIdx === -1) continue
      const [startRaw, endRaw] = lines[timeLineIdx].split('-->').map((p) => p.trim().split(' ')[0])
      const body = lines
        .slice(timeLineIdx + 1)
        .join(' ')
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim()
      if (!body) continue
      const start = parseTimestampToSec(startRaw)
      const end = Math.max(start + 1, parseTimestampToSec(endRaw))
      // Merge identical consecutive auto-sub duplicates
      if (cues.length > 0 && cues[cues.length - 1].text === body) {
        cues[cues.length - 1].end = end
        continue
      }
      cues.push({ start, end, speaker: defaultSpeaker, text: body })
    }
    return mergeShortCues(cues)
  }

  // Case 2: Timestamped lines `[03:18] text` or `03:18 text`
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const parsed: RawCue[] = []
  const tsLineRe = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*(.*)$/
  for (const line of lines) {
    const m = line.match(tsLineRe)
    if (m && m[2]) {
      const start = parseTimestampToSec(m[1])
      parsed.push({ start, end: start + 8, speaker: defaultSpeaker, text: m[2].trim() })
    }
  }
  for (let i = 0; i < parsed.length - 1; i++) {
    parsed[i].end = Math.max(parsed[i].start + 2, parsed[i + 1].start)
  }
  return parsed
}

function mergeShortCues(cues: RawCue[]): RawCue[] {
  const merged: RawCue[] = []
  for (const cue of cues) {
    const prev = merged[merged.length - 1]
    if (
      prev &&
      cue.start - prev.start <= 10 &&
      prev.text.length < 110 &&
      !/[.!?]$/.test(prev.text)
    ) {
      prev.text = `${prev.text} ${cue.text}`.replace(/\s+/g, ' ').trim()
      prev.end = Math.max(prev.end, cue.end)
    } else {
      merged.push({ ...cue })
    }
  }
  return merged
}

export function formatSliceDurationLabel(seconds: number): string {
  const safe = Math.max(30, Math.min(1800, Math.round(seconds || 120)))
  const mins = safe / 60
  const formatted = Number.isInteger(mins) ? String(mins) : mins.toFixed(1).replace(/\.0$/, '')
  return `${formatted}分钟`
}

/**
 * Dynamically groups transcript segments into study slices targeting `targetSliceSeconds`
 * while respecting chapter transitions.
 */
export function buildSlicesFromSegments(
  segments: Segment[],
  targetSliceSeconds = 120,
  idPrefix = 'slice'
): Slice[] {
  if (segments.length === 0) return []
  const target = Math.max(30, Math.min(1800, Math.round(targetSliceSeconds || 120)))
  const minBeforeChapterSplit = Math.max(20, Math.round(target * 0.25))

  const slices: Slice[] = []
  let i = 0
  let slIdx = 0

  while (i < segments.length) {
    const start = segments[i].start
    const startChapter = segments[i].chapter
    const ids: string[] = []

    while (i < segments.length) {
      const seg = segments[i]
      if (
        ids.length > 0 &&
        seg.chapter !== startChapter &&
        seg.start - start >= minBeforeChapterSplit
      ) {
        break
      }
      ids.push(seg.id)
      const end = seg.end
      i++
      if (end - start >= target - 5 && ids.length >= 2) break
    }

    const end = segments[i - 1].end
    const chapter = startChapter || `Part ${slIdx + 1}`
    slices.push({
      id: `${idPrefix}-${String(slIdx).padStart(2, '0')}`,
      index: slIdx,
      chapter,
      start,
      end,
      startTs: formatSecToTs(start),
      endTs: formatSecToTs(end),
      durationSec: Math.max(1, end - start),
      segmentIds: ids,
    })
    slIdx++
  }

  return slices
}

export function buildCustomDataset(params: {
  youtubeId: string
  title: string
  speakers: string
  accent: string
  tags: string[]
  rawTranscript: string
  targetSliceSeconds?: number
}): { meta: VideoMeta; dataset: VideoDataset } {
  const cues = parseTranscriptText(params.rawTranscript, params.speakers.split(',')[0]?.trim() || 'Speaker')
  if (cues.length === 0) {
    throw new Error('未能解析出带时间戳的字幕，请粘贴 .vtt / .srt 内容或 [00:15] 文本格式。')
  }

  const segments: Segment[] = cues.map((c, idx) => ({
    id: `s${String(idx).padStart(4, '0')}`,
    chapter: 'Transcript',
    speaker: c.speaker,
    start: c.start,
    end: c.end,
    ts: formatSecToTs(c.start),
    text: c.text,
    expressions: [],
  }))

  // Match expressions
  const exprMap = new Map<string, ExpressionItem>()
  const compiled = BUILTIN_IDIOMS.map(([term, category, zh, en]) => ({
    term,
    category,
    zh,
    en,
    rx: new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
  }))

  for (const seg of segments) {
    for (const c of compiled) {
      if (c.rx.test(seg.text)) {
        seg.expressions.push(c.term)
        let entry = exprMap.get(c.term)
        if (!entry) {
          entry = { term: c.term, category: c.category, zh: c.zh, en: c.en, count: 0, occurrences: [] }
          exprMap.set(c.term, entry)
        }
        entry.count += 1
        entry.occurrences.push({
          segId: seg.id,
          ts: seg.ts,
          start: seg.start,
          speaker: seg.speaker,
          chapter: seg.chapter,
          text: seg.text,
        })
      }
    }
  }

  // Group into configurable target-duration slices
  const slices = buildSlicesFromSegments(segments, params.targetSliceSeconds ?? 120, 'slice')

  const expressions = Array.from(exprMap.values()).sort((a, b) => b.count - a.count)
  const durationSec = segments[segments.length - 1]?.end ?? 0
  const durationTs = formatSecToTs(durationSec)

  const dataset: VideoDataset = {
    id: params.youtubeId,
    youtubeId: params.youtubeId,
    title: params.title.trim(),
    speakers: params.speakers.trim() || 'Speaker',
    accent: params.accent,
    durationSec,
    durationTs,
    segmentCount: segments.length,
    sliceCount: slices.length,
    expressionCount: expressions.length,
    slices,
    segments,
    expressions,
  }

  const meta: VideoMeta = {
    id: params.youtubeId,
    youtubeId: params.youtubeId,
    title: dataset.title,
    speakers: dataset.speakers,
    accent: dataset.accent,
    durationTs,
    sliceCount: slices.length,
    segmentCount: segments.length,
    expressionCount: expressions.length,
    tags: params.tags.length ? params.tags : [params.accent],
    recommendedStartSlice: 0,
    isCustom: true,
  }

  return { meta, dataset }
}
