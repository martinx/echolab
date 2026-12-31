import type {
  DictionaryDefinitionItem,
  DictionaryLookupResult,
  DictionaryMeaning,
  DictionaryPhonetic,
  ExpressionItem,
  ExpressionOccurrence,
} from '../types'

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

/**
 * Curated everyday + engineering idioms/collocations keyed by stem/keyword.
 * Gives learners immediate idiomatic extensions even when offline or beyond the video.
 */
const BUILTIN_IDIOM_BANK: Array<{ keys: string[]; term: string; zh: string; en: string }> = [
  { keys: ['harness'], term: 'agent harness', zh: 'Agent 运行脚手架 / 外壳框架', en: 'the orchestration loop, tools, and guardrails wrapped around an LLM' },
  { keys: ['harness'], term: 'test harness', zh: '测试框架 / 自动化测试脚手架', en: 'a collection of software and test data configured to test a program unit' },
  { keys: ['harness'], term: 'harness the power of', zh: '驾驭 / 充分利用……的力量', en: 'to bring under control and use the strength or potential of something' },
  { keys: ['harness'], term: 'in harness', zh: '在岗工作；携手合作', en: 'actively engaged in routine work, or working together smoothly' },
  { keys: ['set', 'set up'], term: 'set up', zh: '搭建 / 配置好 / 成立', en: 'to configure, establish, or arrange a system or environment' },
  { keys: ['set', 'set up'], term: 'set the bar', zh: '设定标准 / 树立标杆', en: 'to establish a level of quality or expectation to meet' },
  { keys: ['set', 'set up'], term: 'set out to', zh: '着手开始做某事', en: 'to begin a task with a clear intention or goal' },
  { keys: ['set', 'set up'], term: 'set off', zh: '触发 / 引发；出发', en: 'to trigger a chain reaction or start a journey' },
  { keys: ['bake', 'baked', 'bake in'], term: 'baked in', zh: '原生内置 / 写死在底层里', en: 'permanently built into a system or design so it is hard to separate' },
  { keys: ['bake', 'baked', 'bake in'], term: 'half-baked', zh: '考虑不周的 / 半成品的', en: 'not thoroughly planned or carefully thought out' },
  { keys: ['ship', 'shipping'], term: 'ship it', zh: '直接上线发布', en: 'to release a product or feature to users without further delay' },
  { keys: ['ship', 'shipping'], term: 'ship fast and iterate', zh: '快速上线并小步迭代', en: 'release an early working version quickly and improve based on feedback' },
  { keys: ['boil'], term: 'boil down to', zh: '归根结底在于', en: 'to reduce a complex situation to its most essential point' },
  { keys: ['boil'], term: 'boil the ocean', zh: '摊子铺太大 / 试图一次性做完不可能的事', en: 'to undertake an overly ambitious or impossible scope of work' },
  { keys: ['spin'], term: 'spin up', zh: '快速拉起 / 启动实例或环境', en: 'to quickly provision and start a server, container, or project' },
  { keys: ['spin'], term: 'spin off', zh: '拆分独立出去', en: 'to separate part of a product or company into an independent entity' },
  { keys: ['scale'], term: 'scale up / scale out', zh: '纵向扩容 / 横向扩展', en: 'add resources to one node (up) vs. add more nodes (out)' },
  { keys: ['scale'], term: 'at scale', zh: '在大规模生产环境下', en: 'operating reliably with large traffic, data volume, or user counts' },
  { keys: ['double'], term: 'double down on', zh: '加倍投入 / 坚定押注', en: 'to strengthen commitment to a chosen strategy or bet' },
  { keys: ['ramp'], term: 'ramp up', zh: '快速上手 / 产能或流量爬坡', en: 'to increase speed, output, or familiarity over a short period' },
  { keys: ['drill'], term: 'drill down into', zh: '深挖细究', en: 'to inspect finer details beneath a high-level summary' },
  { keys: ['push'], term: 'push back on', zh: '提出异议 / 顶回去（温和拒绝不合理需求）', en: 'to challenge or resist a proposal or timeline professionally' },
  { keys: ['lean'], term: 'lean into', zh: '顺势拥抱并放大优势', en: 'to embrace a trend or challenge proactively instead of resisting it' },
  { keys: ['trade', 'tradeoff', 'trade-off'], term: 'trade-off', zh: '权衡取舍', en: 'a balance achieved between two desirable but incompatible features' },
  { keys: ['figure'], term: 'figure out', zh: '搞明白 / 想出解决办法', en: 'to understand or solve something through reasoning or experimentation' },
  { keys: ['pan'], term: 'pan out', zh: '最终奏效 / 结果令人满意', en: 'to turn out well or succeed in the end' },
  { keys: ['scratch'], term: 'from scratch', zh: '从零开始 / 白手起家', en: 'starting from the very beginning without pre-built pieces' },
  { keys: ['scratch'], term: 'scratch your own itch', zh: '先解决自己的痛点', en: 'build a tool to solve a real problem you personally experience' },
  { keys: ['ground'], term: 'from the ground up', zh: '从底层彻底重构 / 从零搭建', en: 'designed and built completely from the foundational layer' },
  { keys: ['ground'], term: 'hit the ground running', zh: '一上来就进入高效状态', en: 'to start a new role or project energetically and productively right away' },
  { keys: ['loop'], term: 'in the loop / out of the loop', zh: '知情参与 / 蒙在鼓里', en: 'kept informed about ongoing decisions (or left uninformed)' },
  { keys: ['loop'], term: 'human in the loop', zh: '人机协同闭环', en: 'a workflow where a human reviews or steers automated decisions' },
  { keys: ['edge'], term: 'edge case', zh: '边界情况 / 极端异常场景', en: 'a rare or extreme operating condition that can break naive logic' },
  { keys: ['edge'], term: 'bleeding edge', zh: '最前沿但尚不稳定的技术', en: 'technology so new it carries high risk of bugs or breaking changes' },
  { keys: ['hook'], term: 'hook into', zh: '接入 / 挂钩到某个生命周期或接口', en: 'to connect custom logic into an existing system or event' },
  { keys: ['hook'], term: 'off the hook', zh: '免于追责 / 摆脱麻烦', en: 'relieved of responsibility or out of trouble' },
  { keys: ['cut'], term: 'cut corners', zh: '偷工减料 / 走捷径牺牲质量', en: 'to do something hastily or cheaply at the expense of quality' },
  { keys: ['cut'], term: 'cutting edge', zh: '业界最前沿', en: 'the latest and most advanced stage of development' },
  { keys: ['break'], term: 'break down', zh: '拆解问题；系统崩溃故障', en: 'to decompose into smaller parts, or to stop functioning' },
  { keys: ['break'], term: 'breaking change', zh: '破坏性变更（不向下兼容）', en: 'an API or behavior change that breaks existing callers' },
  { keys: ['roll'], term: 'roll out', zh: '逐步灰度发布 / 推广上线', en: 'to launch a new feature or system gradually' },
  { keys: ['roll'], term: 'roll back', zh: '回滚到上一稳定版本', en: 'to revert a deployment or database state to a prior safe version' },
  { keys: ['iron'], term: 'iron out', zh: '解决掉残余小毛病 / 磨平细节', en: 'to resolve minor remaining issues or rough edges' },
  { keys: ['wrap'], term: 'wrap your head around', zh: '彻底理解消化（复杂概念）', en: 'to fully comprehend something complex or unfamiliar' },
  { keys: ['wrap'], term: 'wrap up', zh: '收尾结束', en: 'to bring a meeting, task, or discussion to a close' },
  { keys: ['step'], term: 'step back', zh: '退一步从全局审视', en: 'to pause and view a problem from a broader perspective' },
  { keys: ['step'], term: 'step up', zh: '挺身而出承担更大责任', en: 'to take on greater responsibility when needed' },
  { keys: ['model'], term: 'mental model', zh: '心智模型 / 底层认知框架', en: 'an internal representation of how a system works' },
  { keys: ['prompt'], term: 'prompt engineering', zh: '提示词工程', en: 'designing structured inputs to steer LLM outputs reliably' },
  { keys: ['context'], term: 'context window', zh: '上下文窗口', en: 'the maximum amount of tokens a model can attend to at once' },
  { keys: ['context'], term: 'context switching', zh: '上下文切换（注意力损耗）', en: 'the cognitive or CPU overhead of shifting between unrelated tasks' },
  { keys: ['latency'], term: 'tail latency', zh: '长尾延迟（P95/P99）', en: 'the slowest percentile response times that hurt user experience' },
  { keys: ['bottle', 'bottleneck'], term: 'bottleneck', zh: '性能瓶颈', en: 'the narrowest constraint limiting overall system throughput' },
]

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

  // 2. Built-in idioms/collocations bank
  for (const item of BUILTIN_IDIOM_BANK) {
    const itemLow = item.term.toLowerCase()
    if (seen.has(itemLow)) continue
    const hit =
      item.keys.some((k) => k === low || (stem.length >= 3 && (k.includes(stem) || stem.includes(k)))) ||
      itemLow.includes(low)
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
