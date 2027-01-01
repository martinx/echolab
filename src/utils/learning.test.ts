import { describe, expect, test } from 'bun:test'
import { extractYouTubeId } from './dictionary'
import { applySrsRating, normalizeWordbookEntry } from './storage'
import {
  buildCustomDataset,
  buildDatasetFromCues,
  buildSlicesFromSegments,
  cleanCaptionText,
  formatSliceDurationLabel,
  parseTranscriptText,
} from './transcriptParser'

describe('extractYouTubeId', () => {
  test('parses standard watch URLs, short URLs, and raw IDs', () => {
    expect(extractYouTubeId('https://www.youtube.com/watch?v=Ghu6Od2nCuA&t=198')).toBe('Ghu6Od2nCuA')
    expect(extractYouTubeId('https://youtu.be/Ghu6Od2nCuA?t=10')).toBe('Ghu6Od2nCuA')
    expect(extractYouTubeId('Ghu6Od2nCuA')).toBe('Ghu6Od2nCuA')
    expect(extractYouTubeId('not-a-valid-url')).toBeNull()
  })
})

describe('parseTranscriptText & buildCustomDataset', () => {
  test('parses WebVTT cues and matches engineering idioms automatically', () => {
    const vtt = `WEBVTT

00:00:01.000 --> 00:00:05.000
Let us figure out the main choke point under the hood.

00:00:06.000 --> 00:00:11.000
If the cache misses, we fall back to the primary database.`

    const cues = parseTranscriptText(vtt, 'Engineer')
    expect(cues.length).toBe(2)
    const { meta, dataset } = buildCustomDataset({
      youtubeId: 'AbCdEfGhIjK',
      title: 'Test System Design',
      speakers: 'Engineer',
      accent: 'Indian Tech (IN)',
      tags: ['System Design'],
      rawTranscript: vtt,
    })
    expect(meta.segmentCount).toBe(2)
    expect(dataset.expressions.map((e) => e.term)).toContain('choke point')
    expect(dataset.expressions.map((e) => e.term)).toContain('under the hood')
  })

  test('preserves sub-second VTT timestamps and does not merge distant identical cues (P1-01)', () => {
    const vtt = `WEBVTT

00:00:01.900 --> 00:00:02.450
Test.

00:00:20.300 --> 00:00:21.120
Test.`
    const cues = parseTranscriptText(vtt)
    expect(cues.length).toBe(2)
    expect(cues[0].start).toBe(1.9)
    expect(cues[0].end).toBe(2.45)
    expect(cues[1].start).toBe(20.3)
    expect(cues[1].end).toBe(21.12)
  })

  test('parses [MM:SS] timestamp lines', () => {
    const raw = `[00:05] First sentence here.\n[00:12] Second sentence here.`
    const cues = parseTranscriptText(raw)
    expect(cues.length).toBe(2)
    expect(cues[0].start).toBe(5)
    expect(cues[0].end).toBe(12)
  })

  test('parses YouTube native 2-line Show Transcript copy-paste format (0:00 newline text)', () => {
    const pasted =
      '0:00\nDario Amodei is TIME Person of the Year.\n0:04\nHe leads Anthropic under the hood.'
    const cues = parseTranscriptText(pasted)
    expect(cues.length).toBe(2)
    expect(cues[0].start).toBe(0)
    expect(cues[0].end).toBe(4)
    expect(cues[0].text).toBe('Dario Amodei is TIME Person of the Year.')
    expect(cues[1].start).toBe(4)
    expect(cues[1].text).toBe('He leads Anthropic under the hood.')
  })

  test('decodes HTML entities (&gt;&gt;, &#39;, &amp;) and strips YouTube speaker chevrons', () => {
    expect(cleanCaptionText('&gt;&gt; It&#39;s &quot;A &amp; B&quot;&nbsp;now.')).toBe(
      'It\'s "A & B" now.'
    )
    expect(cleanCaptionText('&amp;gt;&amp;gt; Hello >> world')).toBe('Hello world')

    const vtt = `WEBVTT

00:00:01.000 --> 00:00:04.000
&gt;&gt; Dario&#39;s team builds &quot;Claude&quot; &amp; safety tools.`
    const cues = parseTranscriptText(vtt)
    expect(cues[0].text).toBe('Dario\'s team builds "Claude" & safety tools.')

    const built = buildDatasetFromCues({
      youtubeId: 'owfR2IAV-dk',
      title: 'Test',
      speakers: 'TIME',
      accent: 'US English',
      tags: [],
      cues: [{ start: 0, end: 3, text: '&gt;&gt; We&#x27;re scaling fast.' }],
    })
    expect(built.dataset.segments[0].text).toBe("We're scaling fast.")
  })

  test('buildSlicesFromSegments dynamically re-slices according to configured minutes', () => {
    const segments = Array.from({ length: 30 }, (_, i) => ({
      id: `s${i}`,
      chapter: 'Intro',
      speaker: 'Host',
      start: i * 10,
      end: (i + 1) * 10,
      ts: `00:${String(i * 10).padStart(2, '0')}`,
      text: `Sentence number ${i}`,
      expressions: [],
    }))
    const oneMin = buildSlicesFromSegments(segments, 60)
    const twoMin = buildSlicesFromSegments(segments, 120)
    const fiveMin = buildSlicesFromSegments(segments, 300)
    expect(oneMin.length).toBeGreaterThan(twoMin.length)
    expect(twoMin.length).toBeGreaterThan(fiveMin.length)
    expect(fiveMin.length).toBe(1)
    expect(formatSliceDurationLabel(60)).toBe('1分钟')
    expect(formatSliceDurationLabel(90)).toBe('1.5分钟')
    expect(formatSliceDurationLabel(300)).toBe('5分钟')
  })
})

describe('applySrsRating', () => {
  test('advances intervals for good/mastered and resets on again', () => {
    const base = normalizeWordbookEntry({ term: 'choke point', group: 'idioms' })
    const now = 1_700_000_000_000
    const good1 = applySrsRating(base, 'good', now)
    expect(good1.intervalDays).toBe(3)
    const good2 = applySrsRating(good1, 'good', now)
    expect(good2.intervalDays).toBeGreaterThan(3)
    const mastered = applySrsRating(good2, 'mastered', now)
    expect(mastered.group).toBe('mastered')
    const again = applySrsRating(mastered, 'again', now)
    expect(again.intervalDays).toBe(0)
    expect(again.group).toBe('listening_traps')
  })
})
