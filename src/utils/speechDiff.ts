import type { DiffToken, SpeechEvalResult } from '../types'

const FILLERS = new Set(['uh', 'um', 'ah', 'er'])

function normalizeWord(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z0-9'-]/g, '')
    .replace(/^'+|'+$/g, '')
}

function tokenizeDisplay(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean)
}

function tokenizeNorm(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .map(normalizeWord)
    .filter((w) => w.length > 0 && !FILLERS.has(w))
}

/**
 * Word-level LCS alignment between original sentence and speech-recognized text.
 * Helps highlight which words were clear vs. swallowed/missed when speaking aloud.
 */
export function evaluateSpeech(targetText: string, spokenText: string): SpeechEvalResult {
  const displayTarget = tokenizeDisplay(targetText)
  const normTarget = displayTarget.map(normalizeWord)
  const normSpoken = tokenizeNorm(spokenText)

  // Map non-empty normalized indices from target
  const targetIndices: number[] = []
  const cleanTarget: string[] = []
  normTarget.forEach((w, idx) => {
    if (w.length > 0 && !FILLERS.has(w)) {
      targetIndices.push(idx)
      cleanTarget.push(w)
    }
  })

  const n = cleanTarget.length
  const m = normSpoken.length

  // Standard LCS DP table
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (cleanTarget[i - 1] === normSpoken[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1])
      }
    }
  }

  const matchedCleanPos = new Set<number>()
  let i = n
  let j = m
  while (i > 0 && j > 0) {
    if (cleanTarget[i - 1] === normSpoken[j - 1]) {
      matchedCleanPos.add(targetIndices[i - 1])
      i--
      j--
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i--
    } else {
      j--
    }
  }

  const tokens: DiffToken[] = displayTarget.map((word, idx) => ({
    word,
    status: matchedCleanPos.has(idx) || normTarget[idx].length === 0 ? 'match' : 'missed',
  }))

  const matchedCount = matchedCleanPos.size
  const totalCount = Math.max(1, n)
  const score = Math.round((matchedCount / totalCount) * 100)

  const missedWords = Array.from(
    new Set(
      tokens
        .filter((t) => t.status === 'missed')
        .map((t) => t.word.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, ''))
        .filter((w) => w.length >= 3)
    )
  ).slice(0, 8)

  const tips: string[] = []
  if (m === 0) {
    tips.push('未检测到清晰的英文语音输入：可检查麦克风权限，或用上方「原声 vs 我的录音」AB 回放自行对比。')
  } else if (score >= 85) {
    tips.push('整体清晰度很棒！建议切到 1.0x 原速，重点模仿原句的重音起伏和停顿节奏。')
  } else if (score >= 65) {
    tips.push('主干词已比较清晰，可把上方橙色标出的漏词/连读词单独慢读两遍，再整句重录一次。')
  } else {
    tips.push('先调到 0.85x 放原声听一遍意群停顿，按短意群分半句跟读，不要贪快一口气念完。')
  }

  if (missedWords.length > 0 && m > 0) {
    tips.push(`重点回听并刻意重读这些词：${missedWords.slice(0, 5).join('、')}`)
  }

  return {
    transcript: spokenText.trim(),
    score,
    matchedCount,
    totalCount: n,
    tokens,
    missedWords,
    tips,
  }
}
