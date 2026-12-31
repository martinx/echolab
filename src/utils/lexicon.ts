import coreIdiomsPack from '../../lexicon/packs/core-idioms.json'
import corePhrasalPack from '../../lexicon/packs/core-phrasal-verbs.json'
import techEngPack from '../../lexicon/packs/tech-engineering.json'
import type { AiDiscoveredExpression, ExpressionCategory } from '../types'
import { validateLexiconCandidate } from './lexiconValidator'

export interface LexiconEntry {
  term: string
  category: ExpressionCategory
  zh: string
  en: string
  packId?: string
  source?: 'builtin' | 'ai' | 'user'
  model?: string
  seenCount?: number
  firstSeenVideo?: string
  updatedAt?: number
  whyImportant?: string
}

export interface LexiconPackMeta {
  id: string
  name: string
  description: string
  license: string
  count: number
}

export interface LexiconStatusPayload {
  ok: boolean
  packs: LexiconPackMeta[]
  builtinCount: number
  userCount: number
  userEntries: LexiconEntry[]
  error?: string
}

interface RawPackJson {
  id: string
  name: string
  description: string
  license: string
  entries: Array<{
    term: string
    category: string
    zh: string
    en: string
  }>
}

const PACKS: RawPackJson[] = [
  corePhrasalPack as RawPackJson,
  coreIdiomsPack as RawPackJson,
  techEngPack as RawPackJson,
]

function normalizeCategory(raw: string): ExpressionCategory {
  const s = (raw || '').toLowerCase()
  if (s === 'idiom' || s === 'phrasal' || s === 'tech' || s === 'slang') return s
  return 'idiom'
}

let cachedBuiltinEntries: LexiconEntry[] | null = null
let cachedBuiltinTermSet: Set<string> | null = null

export function getBuiltinLexiconPacks(): LexiconPackMeta[] {
  return PACKS.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    license: p.license,
    count: p.entries.length,
  }))
}

/**
 * Single source of truth for all built-in MIT lexicon entries (deduplicated, longest-first).
 */
export function getBuiltinLexiconEntries(): LexiconEntry[] {
  if (cachedBuiltinEntries) return cachedBuiltinEntries
  const seen = new Set<string>()
  const out: LexiconEntry[] = []

  for (const pack of PACKS) {
    for (const raw of pack.entries) {
      const term = raw.term.trim()
      const key = term.toLowerCase()
      if (!term || seen.has(key)) continue
      seen.add(key)
      out.push({
        term,
        category: normalizeCategory(raw.category),
        zh: raw.zh.trim(),
        en: raw.en.trim(),
        packId: pack.id,
        source: 'builtin',
      })
    }
  }

  out.sort((a, b) => b.term.length - a.term.length)
  cachedBuiltinEntries = out
  cachedBuiltinTermSet = seen
  return out
}

export function isBuiltinLexiconTerm(term: string): boolean {
  if (!cachedBuiltinTermSet) getBuiltinLexiconEntries()
  return cachedBuiltinTermSet!.has(term.trim().toLowerCase())
}

/**
 * Strict guardrail check before auto-promoting an LLM-discovered expression into
 * the private local user lexicon (`lexicon/user-discovered.json`).
 */
export function validateCandidateExpression(
  candidate: Pick<AiDiscoveredExpression, 'term' | 'zh'>,
  sourceText?: string
): { valid: boolean; reason?: string; normalizedTerm?: string } {
  return validateLexiconCandidate(candidate, sourceText)
}

export async function fetchLexiconStatus(): Promise<LexiconStatusPayload> {
  try {
    const res = await fetch('/api/lexicon')
    const data = (await res.json()) as LexiconStatusPayload
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${res.status}`)
    }
    return data
  } catch (e) {
    const packs = getBuiltinLexiconPacks()
    return {
      ok: false,
      packs,
      builtinCount: getBuiltinLexiconEntries().length,
      userCount: 0,
      userEntries: [],
      error: e instanceof Error ? e.message : String(e),
    }
  }
}

export async function upsertDiscoveredExpressions(params: {
  entries: AiDiscoveredExpression[]
  sourceText: string
  videoId: string
  model: string
}): Promise<{ ok: boolean; added: number; updated: number; skipped: number; userCount: number }> {
  try {
    const res = await fetch('/api/lexicon/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    })
    const data = (await res.json()) as {
      ok?: boolean
      added?: number
      updated?: number
      skipped?: number
      userCount?: number
    }
    return {
      ok: Boolean(res.ok && data.ok),
      added: data.added || 0,
      updated: data.updated || 0,
      skipped: data.skipped || 0,
      userCount: data.userCount || 0,
    }
  } catch {
    return { ok: false, added: 0, updated: 0, skipped: params.entries.length, userCount: 0 }
  }
}

export async function deleteUserLexiconEntry(term: string): Promise<boolean> {
  try {
    const res = await fetch('/api/lexicon/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ term }),
    })
    const data = (await res.json()) as { ok?: boolean }
    return Boolean(res.ok && data.ok)
  } catch {
    return false
  }
}

export async function triggerReindexDatasets(): Promise<{
  ok: boolean
  summary?: string
  error?: string
}> {
  try {
    const res = await fetch('/api/lexicon/reindex', { method: 'POST' })
    const data = (await res.json()) as { ok?: boolean; summary?: string; error?: string }
    return {
      ok: Boolean(res.ok && data.ok),
      summary: data.summary,
      error: data.error,
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
