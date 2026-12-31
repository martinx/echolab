import type {
  DictionaryDefinitionItem,
  DictionaryLookupResult,
  DictionaryMeaning,
  DictionaryPhonetic,
  ExpressionItem,
  ExpressionOccurrence,
} from '../types'
import { getBuiltinLexiconEntries } from './lexicon'

const lookupCache = new Map<string, DictionaryLookupResult | null>()

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'of', 'in', 'on', 'at', 'to', 'for', 'with',
  'by', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its', 'this',
  'that', 'these', 'those', 'i', 'you', 'he', 'she', 'we', 'they', 'me', 'him', 'her', 'us',
  'them', 'my', 'your', 'his', 'our', 'their', 'so', 'just', 'like', 'kind', 'sort', 'very',
  'really', 'actually', 'basically', 'know', 'think', 'mean', 'well', 'yeah', 'um', 'uh',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'can', 'could', 'should',
  'about', 'into', 'out', 'up', 'down', 'there', 'here', 'when', 'where', 'what', 'which',
  'who', 'how', 'not', 'no', 'yes', 'then', 'than', 'more', 'some', 'any', 'all', 'one',
])

export interface RelatedIdiomItem {
  term: string
  zh: string
  en: string
  source: 'video' | 'builtin'
  expr?: ExpressionItem
}

function detectAccentLabel(audioUrl: string): string | undefined {
  const low = audioUrl.toLowerCase()
  if (low.includes('-us.') || low.includes('-us-')) return '美音 US'
  if (low.includes('-uk.') || low.includes('-uk-')) return '英音 UK'
  if (low.includes('-au.') || low.includes('-au-')) return '澳音 AU'
  return undefined
}

function pickHeadwordForPhrase(term: string): string | null {
  const words = term
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^a-z]+|[^a-z'-]+$/gi, ''))
    .filter((w) => w.length >= 2)
  if (words.length <= 1) return words[0] ?? null
  // Pick first non-stopword (or first word for phrasal verbs like "set up", "bake in")
  const firstMeaningful = words.find((w) => !STOPWORDS.has(w))
  return firstMeaningful || words[0]
}

/**
 * Rich client-side English dictionary lookup via dictionaryapi.dev.
 * Extracts ALL parts of speech, definitions, example sentences, US/UK phonetics,
 * and synonyms/antonyms. For multi-word phrases, automatically looks up the core headword.
 */
export async function lookupEnglishWord(rawTerm: string): Promise<DictionaryLookupResult | null> {
  const trimmed = rawTerm.trim().toLowerCase()
  const isPhrase = /\s+/.test(trimmed)
  const queryWord = isPhrase
    ? pickHeadwordForPhrase(trimmed)
    : trimmed.replace(/^[^a-z]+|[^a-z'-]+$/gi, '')

  if (!queryWord || queryWord.length < 2) return null

  const cacheKey = `${queryWord}::${isPhrase ? 'phrase' : 'word'}`
  if (lookupCache.has(cacheKey)) return lookupCache.get(cacheKey) ?? null

  try {
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), 4500)
    const res = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(queryWord)}`,
      { signal: ctrl.signal }
    )
    window.clearTimeout(timer)
    if (!res.ok) {
      lookupCache.set(cacheKey, null)
      return null
    }
    const data = await res.json()
    if (!Array.isArray(data) || data.length === 0) {
      lookupCache.set(cacheKey, null)
      return null
    }

    const primaryEntry = data[0]

    // Merge phonetics across entries
    const phoneticList: DictionaryPhonetic[] = []
    const seenPhonetic = new Set<string>()
    for (const entry of data) {
      const phs: Array<{ text?: string; audio?: string }> = Array.isArray(entry.phonetics)
        ? entry.phonetics
        : []
      for (const p of phs) {
        const text = (p.text || '').trim()
        const audio = (p.audio || '').trim()
        if (!text && !audio) continue
        const key = `${text}|${audio}`
        if (seenPhonetic.has(key)) continue
        seenPhonetic.add(key)
        phoneticList.push({
          text,
          audio,
          accentLabel: audio ? detectAccentLabel(audio) : undefined,
        })
      }
    }

    const bestPhonetic =
      primaryEntry.phonetic || phoneticList.find((p) => p.text)?.text || ''
    const bestAudio =
      phoneticList.find((p) => p.audio && p.audio.includes('-us'))?.audio ||
      phoneticList.find((p) => p.audio)?.audio ||
      ''

    // Merge all meanings grouped by partOfSpeech
    const meaningMap = new Map<string, DictionaryMeaning>()
    const allSyns = new Set<string>()
    const allAnts = new Set<string>()

    for (const entry of data) {
      const rawMeanings = Array.isArray(entry.meanings) ? entry.meanings : []
      for (const m of rawMeanings) {
        const pos = String(m.partOfSpeech || 'other').toLowerCase()
        if (!meaningMap.has(pos)) {
          meaningMap.set(pos, {
            partOfSpeech: pos,
            definitions: [],
            synonyms: [],
            antonyms: [],
          })
        }
        const bucket = meaningMap.get(pos)!

        const mSyns: string[] = Array.isArray(m.synonyms) ? m.synonyms : []
        const mAnts: string[] = Array.isArray(m.antonyms) ? m.antonyms : []
        mSyns.forEach((s) => {
          allSyns.add(s)
          if (!bucket.synonyms.includes(s)) bucket.synonyms.push(s)
        })
        mAnts.forEach((a) => {
          allAnts.add(a)
          if (!bucket.antonyms.includes(a)) bucket.antonyms.push(a)
        })

        const rawDefs = Array.isArray(m.definitions) ? m.definitions : []
        for (const d of rawDefs) {
          if (!d?.definition) continue
          const defText = String(d.definition).trim()
          if (bucket.definitions.some((existing) => existing.definition === defText)) continue
          const dSyns: string[] = Array.isArray(d.synonyms) ? d.synonyms : []
          const dAnts: string[] = Array.isArray(d.antonyms) ? d.antonyms : []
          dSyns.forEach((s) => allSyns.add(s))
          dAnts.forEach((a) => allAnts.add(a))

          const defItem: DictionaryDefinitionItem = {
            definition: defText,
            example: d.example ? String(d.example).trim() : undefined,
            synonyms: dSyns,
            antonyms: dAnts,
          }
          bucket.definitions.push(defItem)
        }
      }
    }

    const meanings = Array.from(meaningMap.values()).filter((m) => m.definitions.length > 0)
    const firstMeaning = meanings[0]
    const firstDef = firstMeaning?.definitions[0]

    const result: DictionaryLookupResult = {
      word: primaryEntry.word || queryWord,
      phonetic: bestPhonetic,
      audioUrl: bestAudio,
      partOfSpeech: firstMeaning?.partOfSpeech || '',
      definition: firstDef?.definition || '',
      example: firstDef?.example || '',
      phonetics: phoneticList.slice(0, 4),
      meanings,
      synonyms: Array.from(allSyns).slice(0, 16),
      antonyms: Array.from(allAnts).slice(0, 12),
      sourceUrl: Array.isArray(primaryEntry.sourceUrls) ? primaryEntry.sourceUrls[0] : undefined,
      queriedHeadword: isPhrase ? queryWord : undefined,
    }
    lookupCache.set(cacheKey, result)
    return result
  } catch {
    return null
  }
}

/**
 * Extract recurring 2-3 word real collocations around `term` directly from video occurrences.
 */
export function extractTranscriptCollocations(
  term: string,
  occurrences: ExpressionOccurrence[]
): Array<{ phrase: string; count: number }> {
  const cleanTerm = term.trim().toLowerCase()
  if (!cleanTerm || occurrences.length === 0) return []
  const termWords = cleanTerm.split(/\s+/)
  const counts = new Map<string, number>()

  for (const occ of occurrences) {
    const tokens = occ.text
      .replace(/[“”"()[\],.!?;:]/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean)

    for (let i = 0; i < tokens.length; i++) {
      let matched = true
      for (let k = 0; k < termWords.length; k++) {
        const tok = (tokens[i + k] || '').toLowerCase().replace(/^'+|'+$/g, '')
        if (tok !== termWords[k] && !tok.startsWith(termWords[k])) {
          matched = false
          break
        }
      }
      if (!matched) continue

      const prev = tokens[i - 1]?.toLowerCase().replace(/^'+|'+$/g, '')
      const next = tokens[i + termWords.length]?.toLowerCase().replace(/^'+|'+$/g, '')
      const next2 = tokens[i + termWords.length + 1]?.toLowerCase().replace(/^'+|'+$/g, '')

      if (prev && prev.length >= 2 && !STOPWORDS.has(prev)) {
        const ph = `${prev} ${cleanTerm}`
        counts.set(ph, (counts.get(ph) || 0) + 1)
      }
      if (next && next.length >= 2 && !STOPWORDS.has(next)) {
        const ph = `${cleanTerm} ${next}`
        counts.set(ph, (counts.get(ph) || 0) + 1)
      } else if (next && next2 && next2.length >= 2 && !STOPWORDS.has(next2)) {
        // e.g., "harness for [the] model" -> "harness for model" or "harness of ..."
        if (['of', 'for', 'to', 'in', 'on', 'with', 'into', 'around'].includes(next)) {
          const ph = `${cleanTerm} ${next} ${next2}`
          counts.set(ph, (counts.get(ph) || 0) + 1)
        }
      }
    }
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([phrase, count]) => ({ phrase, count }))
}

/**
 * Find related idioms and expressions from both the current video's expression library
 * and our built-in everyday/engineering idiom bank.
 */
export function findRelatedIdiomsAndPhrases(
  term: string,
  videoExpressions: ExpressionItem[]
): RelatedIdiomItem[] {
  const low = term.trim().toLowerCase()
  if (!low) return []
  const words = low.split(/\s+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w))
  const stem = words[0] ? words[0].replace(/(ing|ed|es|s)$/, '') : low

  const out: RelatedIdiomItem[] = []
  const seen = new Set<string>()

  // 1. Related expressions in current video
  for (const ex of videoExpressions) {
    const exLow = ex.term.toLowerCase()
    if (exLow === low) continue
    const hit =
      exLow.includes(low) ||
      low.includes(exLow) ||
      (stem.length >= 3 && exLow.includes(stem))
    if (hit && !seen.has(exLow)) {
      seen.add(exLow)
      out.push({
        term: ex.term,
        zh: ex.zh,
        en: ex.en,
        source: 'video',
        expr: ex,
      })
    }
  }

  // 2. Unified MIT lexicon packs (single source of truth across Python & frontend)
  for (const item of getBuiltinLexiconEntries()) {
    const itemLow = item.term.toLowerCase()
    if (itemLow === low || seen.has(itemLow)) continue
    const itemWords = itemLow.split(/\s+/)
    const hit =
      itemLow.includes(low) ||
      (stem.length >= 3 && itemWords.some((w) => w === stem || w.startsWith(stem)))
    if (hit) {
      seen.add(itemLow)
      out.push({
        term: item.term,
        zh: item.zh,
        en: item.en,
        source: 'builtin',
      })
    }
  }

  return out.slice(0, 12)
}

export interface WordStructureAnalysis {
  prefixes: Array<{ affix: string; meaning: string }>
  suffixes: Array<{ affix: string; meaning: string }>
  linkingTips: string[]
  usageTips: string[]
}

const PREFIX_RULES: Array<{ affix: string; meaning: string; minRest: number }> = [
  { affix: 'inter', meaning: '相互 / 在……之间 (between)', minRest: 3 },
  { affix: 'micro', meaning: '微小的 / 微服务级 (small)', minRest: 3 },
  { affix: 'multi', meaning: '多…… / 多重的 (many)', minRest: 3 },
  { affix: 'under', meaning: '在下方 / 不足 (below / insufficient)', minRest: 3 },
  { affix: 'over', meaning: '过度 / 超出 (excessive / above)', minRest: 3 },
  { affix: 'auto', meaning: '自动 / 自身 (self)', minRest: 3 },
  { affix: 'anti', meaning: '反 / 抗 (against)', minRest: 3 },
  { affix: 'non', meaning: '非 / 无 (not)', minRest: 3 },
  { affix: 'sub', meaning: '子 / 次级 / 下层 (under / sub-)', minRest: 3 },
  { affix: 'pre', meaning: '预先 / 在……之前 (before)', minRest: 3 },
  { affix: 'dis', meaning: '否定 / 分离 / 解除 (not / apart)', minRest: 3 },
  { affix: 'mis', meaning: '错误地 (wrongly)', minRest: 3 },
  { affix: 'out', meaning: '超出 / 胜过 / 向外 (beyond / out)', minRest: 3 },
  { affix: 're', meaning: '重新 / 再次 / 回退 (again / back)', minRest: 4 },
  { affix: 'de', meaning: '去除 / 反向 / 向下 (remove / reverse)', minRest: 4 },
  { affix: 'un', meaning: '否定 / 反向动作 (not / undo)', minRest: 4 },
]

const SUFFIX_RULES: Array<{ affix: string; meaning: string; minRest: number }> = [
  { affix: 'ation', meaning: '名词后缀：过程 / 结果', minRest: 3 },
  { affix: 'ition', meaning: '名词后缀：行为 / 状态', minRest: 3 },
  { affix: 'tion', meaning: '名词后缀：动作 / 抽象概念', minRest: 3 },
  { affix: 'sion', meaning: '名词后缀：动作 / 状态', minRest: 3 },
  { affix: 'ment', meaning: '名词后缀：结果 / 机制', minRest: 3 },
  { affix: 'ness', meaning: '名词后缀：性质 / 状态', minRest: 3 },
  { affix: 'able', meaning: '形容词后缀：可……的 / 具备……能力的', minRest: 3 },
  { affix: 'ible', meaning: '形容词后缀：可……的', minRest: 3 },
  { affix: 'ize', meaning: '动词后缀：使……化', minRest: 3 },
  { affix: 'ise', meaning: '动词后缀：使……化（英式）', minRest: 3 },
  { affix: 'ify', meaning: '动词后缀：使变成……', minRest: 3 },
  { affix: 'ity', meaning: '名词后缀：特性 / 程度', minRest: 3 },
  { affix: 'ive', meaning: '形容词后缀：具有……倾向的', minRest: 3 },
  { affix: 'ous', meaning: '形容词后缀：充满……的', minRest: 3 },
  { affix: 'ing', meaning: '动名词 / 进行态（口语常弱读为 /ɪn/）', minRest: 3 },
  { affix: 'ed', meaning: '过去分词 / 被动修饰（注意 /t/ /d/ /ɪd/ 尾音）', minRest: 3 },
  { affix: 'ly', meaning: '副词后缀：以……方式地', minRest: 3 },
  { affix: 'er', meaning: '名词后缀：执行者 / 工具，或比较级', minRest: 3 },
]

/**
 * Analyze English word morphology, spoken linking patterns, and listening tips.
 */
export function analyzeWordStructure(term: string): WordStructureAnalysis {
  const clean = term.trim().toLowerCase()
  const words = clean.split(/\s+/).filter(Boolean)
  const prefixes: Array<{ affix: string; meaning: string }> = []
  const suffixes: Array<{ affix: string; meaning: string }> = []
  const linkingTips: string[] = []
  const usageTips: string[] = []

  // Morphology on primary word (single word or main content word)
  const primary = words.length === 1 ? words[0] : pickHeadwordForPhrase(clean) || words[0] || ''
  if (primary) {
    for (const rule of PREFIX_RULES) {
      if (primary.startsWith(rule.affix) && primary.length - rule.affix.length >= rule.minRest) {
        prefixes.push({ affix: `${rule.affix}-`, meaning: rule.meaning })
        break
      }
    }
    for (const rule of SUFFIX_RULES) {
      if (primary.endsWith(rule.affix) && primary.length - rule.affix.length >= rule.minRest) {
        suffixes.push({ affix: `-${rule.affix}`, meaning: rule.meaning })
        break
      }
    }
  }

  // Spoken linking tips for multi-word phrases
  if (words.length >= 2) {
    for (let i = 0; i < words.length - 1; i++) {
      const a = words[i]
      const b = words[i + 1]
      const lastChar = a[a.length - 1]
      const firstChar = b[0]
      const isConsonant = /[bcdfghjklmnpqrstvwxyz]/.test(lastChar)
      const isVowel = /[aeiou]/.test(firstChar)
      if (isConsonant && isVowel) {
        if (lastChar === 't') {
          linkingTips.push(
            `连读 + 美音闪音 (Flap T)：「${a} ${b}」在母语者快速口语中常连成类似 "${a.slice(0, -1)}d-${b}"，不要逐词停顿。`
          )
        } else {
          linkingTips.push(
            `辅音 + 元音连读：「${a} ${b}」尾辅音 "${lastChar}" 会直接拼到 "${b}" 开头，听起来像一个整词。`
          )
        }
      } else if (lastChar === firstChar) {
        linkingTips.push(
          `同音合并：「${a} ${b}」中间两个 "${lastChar}" 只发一次较长的音，不会断开重发。`
        )
      }
    }
    usageTips.push('动词短语/习语请按“整块语块 (chunk)”记忆和跟读，重音通常落在后半部分的副词/介词上（如 set UP、bake IN）。')
  } else if (primary) {
    if (/[td]$/.test(primary)) {
      linkingTips.push(`词尾爆破音「-${primary.slice(-1)}」在后面接辅音时常做“不完全爆破（只做口型不送气）”，接元音时直接连读。`)
    }
    if (primary.includes('th')) {
      linkingTips.push('包含「th」音，跟读时舌尖轻触上齿背；印度口音中常听起来偏像 /t/ 或 /d/，注意结合上下文识别。')
    }
    usageTips.push('不要死背单一中文翻译：先看「多维释义」理解核心意象，再回到「语境」听它在真实工程对话里的用法。')
  }

  return { prefixes, suffixes, linkingTips, usageTips }
}

export function extractYouTubeId(input: string): string | null {
  const trimmed = input.trim()
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed
  try {
    const url = new URL(trimmed)
    if (url.hostname.includes('youtu.be')) {
      const id = url.pathname.replace(/^\//, '').slice(0, 11)
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null
    }
    const v = url.searchParams.get('v')
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v
    const m = url.pathname.match(/\/(?:embed|shorts)\/([a-zA-Z0-9_-]{11})/)
    return m ? m[1] : null
  } catch {
    return null
  }
}
