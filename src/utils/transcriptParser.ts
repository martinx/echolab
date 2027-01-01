import type { ExpressionItem, Segment, Slice, VideoDataset, VideoMeta } from '../types'
import { getBuiltinLexiconEntries } from './lexicon'

function parseTimestampToSec(raw: string): number {
  const clean = raw.trim().replace(',', '.')
  const parts = clean.split(':').map((n) => Number(n))
  if (parts.some((n) => Number.isNaN(n))) return 0
  let val = 0
  if (parts.length === 3) val = parts[0] * 3600 + parts[1] * 60 + parts[2]
  else if (parts.length === 2) val = parts[0] * 60 + parts[1]
  else val = parts[0] || 0
  return Math.round(Math.max(0, val) * 1000) / 1000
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
      const rawEnd = parseTimestampToSec(endRaw)
      const end = Math.round(Math.max(start + 0.1, rawEnd) * 1000) / 1000
      // Only merge identical/rolling auto-caption cues when temporally adjacent (gap <= 1.5s)
      const prev = cues[cues.length - 1]
      if (
        prev &&
        start - prev.end <= 1.5 &&
        (prev.text === body || body.startsWith(prev.text))
      ) {
        prev.text = body
        prev.end = Math.max(prev.end, end)
        continue
      }
      cues.push({ start, end, speaker: defaultSpeaker, text: body })
    }
    return mergeShortCues(cues)
  }

  // Case 2: Timestamped lines `[03:18] text`, `03:18 text`, OR YouTube native 2-line copy-paste (`0:00\nText`)
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const parsed: RawCue[] = []
  const tsLineRe = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*(.*)$/
  let pendingStart: number | null = null
  for (const line of lines) {
    const m = line.match(tsLineRe)
    if (m) {
      const start = parseTimestampToSec(m[1])
      if (m[2] && m[2].trim()) {
        pendingStart = null
        parsed.push({ start, end: start + 8, speaker: defaultSpeaker, text: m[2].trim() })
      } else {
        // Standalone timestamp line from YouTube "Show transcript" panel; next non-timestamp line is its text
        pendingStart = start
      }
    } else if (pendingStart !== null) {
      parsed.push({ start: pendingStart, end: pendingStart + 8, speaker: defaultSpeaker, text: line })
      pendingStart = null
    } else if (parsed.length > 0) {
      // Continuation line for the previous cue
      parsed[parsed.length - 1].text = `${parsed[parsed.length - 1].text} ${line}`.trim()
    }
  }
  for (let i = 0; i < parsed.length - 1; i++) {
    parsed[i].end = Math.max(parsed[i].start + 1.5, parsed[i + 1].start)
  }
  return parsed
}

function mergeShortCues(cues: RawCue[]): RawCue[] {
  const merged: RawCue[] = []
  for (const cue of cues) {
    const prev = merged[merged.length - 1]
    if (
      prev &&
      cue.start - prev.end <= 1.5 &&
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

  // Match expressions from unified MIT lexicon packs
  const exprMap = new Map<string, ExpressionItem>()
  const compiled = getBuiltinLexiconEntries().map((entry) => ({
    term: entry.term,
    category: entry.category,
    zh: entry.zh,
    en: entry.en,
    rx: new RegExp(`\\b${entry.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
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
