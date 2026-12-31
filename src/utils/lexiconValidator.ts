/**
 * Single shared lexicon candidate validation module (P2-02).
 * Imported identically by both frontend (`src/utils/lexicon.ts`) and local server (`vite.config.ts`)
 * so client and server promotion guardrails never drift.
 */

export const LEXICON_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'of', 'in', 'on', 'at', 'to', 'for', 'with',
  'by', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its', 'this',
  'that', 'these', 'those', 'i', 'you', 'he', 'she', 'we', 'they', 'me', 'him', 'her', 'us',
  'them', 'my', 'your', 'his', 'our', 'their', 'so', 'just', 'like', 'very', 'really',
  'actually', 'basically', 'well', 'yeah', 'yes', 'no', 'not', 'then', 'than', 'more', 'most',
  'some', 'any', 'all', 'one', 'two', 'have', 'has', 'had', 'do', 'does', 'did', 'will',
  'would', 'can', 'could', 'should', 'there', 'here', 'when', 'where', 'what', 'which',
  'who', 'how',
])

/** Well-known short technical acronyms / alphanumeric terms that ARE valuable to learn. */
const KNOWN_TECH_ACRONYMS = new Set([
  'api', 'cpu', 'gpu', 'tpu', 'npu', 'sql', 'cli', 'llm', 'rag', 'mcp', 'sdk', 'ide',
  'dns', 'tcp', 'udp', 'tls', 'ssl', 'ssh', 'rpc', 'cdn', 'orm', 'ttl', 'qps', 'tps',
  'slo', 'sla', 'sli', 'sre', 'wal', 'k8s', 's3', 'ec2', 'iam', 'vpc', 'jwt', 'sso',
  'ci', 'cd', 'ui', 'ux', 'pr', 'qa', 'db', 'io', 'os', 'vm', 'gc', 'ai', 'ml', 'rl',
])

export function validateLexiconCandidate(
  candidate: { term?: string; zh?: string },
  sourceText?: string
): { valid: boolean; reason?: string; normalizedTerm?: string } {
  const cleaned = String(candidate.term || '')
    .trim()
    .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9'-]+$/g, '')
    .replace(/\s+/g, ' ')

  if (cleaned.length < 2 || cleaned.length > 52) {
    return { valid: false, reason: 'length_out_of_range' }
  }
  if (!/[a-zA-Z]{2,}/.test(cleaned) && !KNOWN_TECH_ACRONYMS.has(cleaned.toLowerCase())) {
    return { valid: false, reason: 'non_alphabetic' }
  }

  const words = cleaned.split(/\s+/).filter(Boolean)
  if (words.length < 1 || words.length > 6) {
    return { valid: false, reason: 'too_many_words' }
  }

  const lowerWords = words.map((w) => w.toLowerCase())
  if (lowerWords.every((w) => LEXICON_STOPWORDS.has(w))) {
    return { valid: false, reason: 'stopwords_only' }
  }

  // Reject random alphanumeric gibberish like `1234abcd` unless it is a known tech term (k8s/s3/ec2)
  for (const w of words) {
    const low = w.toLowerCase()
    const hasDigit = /\d/.test(w)
    const hasLetter = /[a-zA-Z]/.test(w)
    if (hasDigit && hasLetter && !KNOWN_TECH_ACRONYMS.has(low) && !/^(http|web|es|l|p)\d+$/i.test(w)) {
      return { valid: false, reason: 'malformed_alphanumeric' }
    }
  }

  if (words.length === 1) {
    const w = words[0]
    const low = w.toLowerCase()
    const isKnownAcronym = KNOWN_TECH_ACRONYMS.has(low) || (/^[A-Z]{2,5}$/.test(w) && w.length >= 2)
    if (!isKnownAcronym && cleaned.length < 4) {
      return { valid: false, reason: 'single_word_too_short' }
    }
  }

  if (!String(candidate.zh || '').trim()) {
    return { valid: false, reason: 'missing_meaning' }
  }

  if (sourceText && sourceText.trim()) {
    const escaped = cleaned.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const rx = new RegExp(`\\b${escaped}\\b`, 'i')
    if (!rx.test(sourceText)) {
      return { valid: false, reason: 'not_found_in_source_text' }
    }
  }

  return { valid: true, normalizedTerm: cleaned }
}
