import type {
  ExpressionItem,
  Segment,
  Slice,
  VideoDataset,
  VideoMeta,
  VideoSourceMetadata,
} from '../types'
import { getBuiltinLexiconEntries } from './lexicon'

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
}

/**
 * Decodes HTML entities (including double-encoded `&amp;gt;&amp;gt;` from YouTube VTT/XML),
 * strips inline caption tags, and removes YouTube speaker-turn `>>` chevrons.
 */
export function cleanCaptionText(raw: string): string {
  if (!raw) return ''
  let text = raw
  for (let pass = 0; pass < 2; pass += 1) {
    text = text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, code: string) => {
      const lower = code.toLowerCase()
      if (lower.startsWith('#x')) {
        const cp = Number.parseInt(lower.slice(2), 16)
        return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : full
      }
      if (lower.startsWith('#')) {
        const cp = Number.parseInt(lower.slice(1), 10)
        return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : full
      }
      return NAMED_HTML_ENTITIES[lower] ?? full
    })
  }
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/(^|\s)>>+\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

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
      const body = cleanCaptionText(lines.slice(timeLineIdx + 1).join(' '))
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
        const body = cleanCaptionText(m[2])
        if (body) parsed.push({ start, end: start + 8, speaker: defaultSpeaker, text: body })
      } else {
        // Standalone timestamp line from YouTube "Show transcript" panel; next non-timestamp line is its text
        pendingStart = start
      }
    } else if (pendingStart !== null) {
      const body = cleanCaptionText(line)
      if (body) parsed.push({ start: pendingStart, end: pendingStart + 8, speaker: defaultSpeaker, text: body })
      pendingStart = null
    } else if (parsed.length > 0) {
      // Continuation line for the previous cue
      const cont = cleanCaptionText(line)
      if (cont) parsed[parsed.length - 1].text = `${parsed[parsed.length - 1].text} ${cont}`.trim()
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

export interface StructuredCueInput {
  start: number
  end: number
  text: string
  speaker?: string
}

export interface LexiconMatchEntry {
  term: string
  category: ExpressionItem['category']
  zh: string
  en: string
}

export function buildDatasetFromCues(params: {
  youtubeId: string
  title: string
  speakers: string
  accent: string
  tags: string[]
  cues: StructuredCueInput[]
  chapters?: Array<{ title: string; startSec: number }>
  targetSliceSeconds?: number
  extraLexicon?: LexiconMatchEntry[]
  durationSec?: number
  sourceMeta?: VideoSourceMetadata | null
}): { meta: VideoMeta; dataset: VideoDataset } {
  const defaultSpeaker = params.speakers.split(',')[0]?.trim() || 'Speaker'
  const normalized: RawCue[] = []
  for (const raw of params.cues) {
    const cleanText = cleanCaptionText(String(raw?.text || ''))
    if (!cleanText) continue
    const start = Math.round(Math.max(0, Number(raw.start) || 0) * 1000) / 1000
    const rawEnd = Math.round(Math.max(start + 0.1, Number(raw.end) || start + 2) * 1000) / 1000
    const prev = normalized[normalized.length - 1]
    if (
      prev &&
      start - prev.end <= 1.5 &&
      (prev.text === cleanText || cleanText.startsWith(prev.text))
    ) {
      prev.text = cleanText
      prev.end = Math.max(prev.end, rawEnd)
      continue
    }
    normalized.push({
      start,
      end: rawEnd,
      speaker: raw.speaker?.trim() || defaultSpeaker,
      text: cleanText,
    })
  }

  const mergedCues = mergeShortCues(normalized)
  if (mergedCues.length === 0) {
    throw new Error('未能解析出带时间戳的字幕内容。')
  }

  const chapters = (params.chapters || [])
    .filter((c) => c && typeof c.title === 'string' && Number.isFinite(c.startSec))
    .sort((a, b) => a.startSec - b.startSec)

  const chapterFor = (sec: number): string => {
    if (chapters.length === 0) return 'Main Talk'
    let cur = chapters[0].title
    for (const ch of chapters) {
      if (sec >= ch.startSec) cur = ch.title
    }
    return cur
  }

  const segments: Segment[] = mergedCues.map((c, idx) => ({
    id: `s${String(idx).padStart(4, '0')}`,
    chapter: chapterFor(c.start),
    speaker: c.speaker,
    start: c.start,
    end: c.end,
    ts: formatSecToTs(c.start),
    text: c.text,
    expressions: [],
  }))

  const seenTerms = new Set<string>()
  const combinedLexicon: LexiconMatchEntry[] = []
  for (const entry of [...getBuiltinLexiconEntries(), ...(params.extraLexicon || [])]) {
    const key = entry.term.trim().toLowerCase()
    if (!key || seenTerms.has(key)) continue
    seenTerms.add(key)
    combinedLexicon.push(entry)
  }

  const exprMap = new Map<string, ExpressionItem>()
  const compiled = combinedLexicon.map((entry) => ({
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
          entry = {
            term: c.term,
            category: c.category,
            zh: c.zh,
            en: c.en,
            count: 0,
            occurrences: [],
          }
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

  const slices = buildSlicesFromSegments(segments, params.targetSliceSeconds ?? 120, 'slice')
  const expressions = Array.from(exprMap.values()).sort((a, b) => b.count - a.count)
  const lastCueEnd = segments[segments.length - 1]?.end ?? 0
  const durationSec = Math.max(lastCueEnd, Number(params.durationSec) || 0)
  const durationTs = formatSecToTs(durationSec)

  const dataset: VideoDataset = {
    id: params.youtubeId,
    youtubeId: params.youtubeId,
    title: params.title.trim() || `YouTube Video ${params.youtubeId}`,
    speakers: params.speakers.trim() || 'Speaker',
    accent: params.accent || 'US / International English',
    durationSec,
    durationTs,
    segmentCount: segments.length,
    sliceCount: slices.length,
    expressionCount: expressions.length,
    slices,
    segments,
    expressions,
    ...(params.sourceMeta ? { sourceMeta: params.sourceMeta } : {}),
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
    tags: params.tags.length ? params.tags : [dataset.accent],
    recommendedStartSlice: 0,
    ...(params.sourceMeta ? { sourceMeta: params.sourceMeta } : {}),
  }

  return { meta, dataset }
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
  const cues = parseTranscriptText(
    params.rawTranscript,
    params.speakers.split(',')[0]?.trim() || 'Speaker'
  )
  if (cues.length === 0) {
    throw new Error('未能解析出带时间戳的字幕，请粘贴 .vtt / .srt 内容或 [00:15] 文本格式。')
  }
  const built = buildDatasetFromCues({
    youtubeId: params.youtubeId,
    title: params.title,
    speakers: params.speakers,
    accent: params.accent,
    tags: params.tags,
    cues,
    targetSliceSeconds: params.targetSliceSeconds,
  })
  return {
    meta: { ...built.meta, isCustom: true },
    dataset: built.dataset,
  }
}
