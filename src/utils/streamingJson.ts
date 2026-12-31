import type { AiSentenceAnalysis, AiTermAnalysis } from '../types'

/**
 * Extracts a JSON string value for a named key even when the JSON payload is
 * still actively streaming and has not yet emitted its closing quote or brace.
 * Supports escaped quotes (\"), newlines (\n), tabs (\t), and unicode (\uXXXX).
 */
export function extractStreamingJsonString(raw: string, key: string): string {
  if (!raw) return ''
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '')
  const rx = new RegExp(`"${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*"`)
  const m = rx.exec(cleaned)
  if (!m) return ''

  let i = m.index + m[0].length
  let out = ''
  while (i < cleaned.length) {
    const ch = cleaned[i]
    if (ch === '\\') {
      if (i + 1 >= cleaned.length) break
      const next = cleaned[i + 1]
      if (next === '"') {
        out += '"'
        i += 2
      } else if (next === '\\') {
        out += '\\'
        i += 2
      } else if (next === 'n') {
        out += '\n'
        i += 2
      } else if (next === 't') {
        out += '\t'
        i += 2
      } else if (next === 'r') {
        out += '\r'
        i += 2
      } else if (next === '/') {
        out += '/'
        i += 2
      } else if (next === 'u' && i + 5 < cleaned.length) {
        const hex = cleaned.slice(i + 2, i + 6)
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16))
          i += 6
        } else {
          break
        }
      } else {
        out += next
        i += 2
      }
      continue
    }
    if (ch === '"') break
    out += ch
    i += 1
  }
  return out.trim()
}

/**
 * Extracts completed JSON objects inside a named array while the outer JSON
 * payload is still streaming.
 */
function extractStreamingArrayObjects<T>(raw: string, key: string): T[] {
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '')
  const rx = new RegExp(`"${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*\\[`)
  const m = rx.exec(cleaned)
  if (!m) return []

  const items: T[] = []
  let i = m.index + m[0].length
  let depth = 0
  let inString = false
  let escaped = false
  let objStart = -1

  while (i < cleaned.length) {
    const ch = cleaned[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
    } else {
      if (ch === '"') {
        inString = true
      } else if (ch === ']' && depth === 0) {
        break
      } else if (ch === '{') {
        if (depth === 0) objStart = i
        depth += 1
      } else if (ch === '}') {
        depth -= 1
        if (depth === 0 && objStart !== -1) {
          const slice = cleaned.slice(objStart, i + 1)
          try {
            items.push(JSON.parse(slice) as T)
          } catch {
            // ignore incomplete/malformed item
          }
          objStart = -1
        }
      }
    }
    i += 1
  }

  return items
}

/**
 * Progressive partial parser for `AiTermAnalysis` during live SSE streaming.
 * Returns null until at least the first meaningful field starts arriving.
 */
export function parsePartialAiTermAnalysis(
  raw: string,
  term: string,
  model: string
): AiTermAnalysis | null {
  const contextMeaningZh = extractStreamingJsonString(raw, 'contextMeaningZh')
  const coreMetaphorBridge = extractStreamingJsonString(raw, 'coreMetaphorBridge')
  const nuanceAndUsage = extractStreamingJsonString(raw, 'nuanceAndUsage')

  const rawIdioms = extractStreamingArrayObjects<{
    phrase?: string
    meaningZh?: string
    tip?: string
  }>(raw, 'sentenceIdioms')
  const rawAlts = extractStreamingArrayObjects<{ en?: string; zh?: string }>(
    raw,
    'nativeAlternatives'
  )

  if (!contextMeaningZh && !coreMetaphorBridge && !nuanceAndUsage) {
    return null
  }

  return {
    term,
    contextMeaningZh,
    coreMetaphorBridge,
    nuanceAndUsage,
    sentenceIdioms: rawIdioms
      .filter((x) => x && x.phrase)
      .slice(0, 4)
      .map((x) => ({
        phrase: String(x.phrase).trim(),
        meaningZh: String(x.meaningZh || '').trim(),
        tip: String(x.tip || '').trim(),
      })),
    nativeAlternatives: rawAlts
      .filter((x) => x && x.en)
      .slice(0, 3)
      .map((x) => ({
        en: String(x.en).trim(),
        zh: String(x.zh || '').trim(),
      })),
    generatedAt: Date.now(),
    model,
  }
}

/**
 * Progressive partial parser for `AiSentenceAnalysis` during live SSE streaming.
 */
export function parsePartialAiSentenceAnalysis(
  raw: string,
  segId: string,
  model: string
): AiSentenceAnalysis | null {
  const translationZh = extractStreamingJsonString(raw, 'translationZh')
  const structureBreakdown = extractStreamingJsonString(raw, 'structureBreakdown')
  const listeningTraps = extractStreamingJsonString(raw, 'listeningTraps')
  const rawChunks = extractStreamingArrayObjects<{ chunk?: string; meaning?: string }>(
    raw,
    'keyChunks'
  )

  if (!translationZh && !structureBreakdown && !listeningTraps) {
    return null
  }

  return {
    segId,
    translationZh,
    structureBreakdown,
    listeningTraps,
    keyChunks: rawChunks
      .filter((x) => x && x.chunk)
      .slice(0, 4)
      .map((x) => ({
        chunk: String(x.chunk).trim(),
        meaning: String(x.meaning || '').trim(),
      })),
    generatedAt: Date.now(),
    model,
  }
}
