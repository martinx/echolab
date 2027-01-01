export type ExpressionCategory = 'idiom' | 'phrasal' | 'tech' | 'slang'

export interface ExpressionOccurrence {
  segId: string
  ts: string
  start: number
  speaker: string
  chapter: string
  text: string
}

export interface ExpressionItem {
  term: string
  category: ExpressionCategory
  zh: string
  en: string
  count: number
  occurrences: ExpressionOccurrence[]
}

export interface Segment {
  id: string
  chapter: string
  speaker: string
  start: number
  end: number
  ts: string
  text: string
  expressions: string[]
}

export interface Slice {
  id: string
  index: number
  chapter: string
  start: number
  end: number
  startTs: string
  endTs: string
  durationSec: number
  segmentIds: string[]
}

export interface AiBundleSummary {
  profileKey: string
  provider: string
  model: string
  languageMode: 'bilingual' | 'english'
  sliceSeconds: number
  slicesMined: number
  termsAnalyzed: number
  sentencesAnalyzed: number
  updatedAt: number
}

export interface LocalMediaInfo {
  kind: 'audio' | 'video'
  filename: string
  mimeType: string
  sizeBytes: number
  url: string
}

export interface VideoSourceMetadata {
  channel?: string
  channelUrl?: string
  publishDate?: string
  category?: string
  viewCount?: number
  thumbnailUrl?: string
  description?: string
  captionType?: 'manual-en' | 'auto-en' | 'other' | 'dom' | 'none'
  captionLanguage?: string
  chapterCount?: number
  keywords?: string[]
  importedVia?: 'chrome-extension' | 'yt-dlp' | 'manual' | 'pack'
}

export interface VideoMeta {
  id: string
  youtubeId: string
  title: string
  speakers: string
  accent: string
  durationTs: string
  sliceCount: number
  segmentCount: number
  expressionCount: number
  tags: string[]
  recommendedStartSlice?: number
  isCustom?: boolean
  aiBundles?: AiBundleSummary[]
  localMedia?: LocalMediaInfo | null
  sourceMeta?: VideoSourceMetadata | null
}

export interface VideoDataset {
  id: string
  youtubeId: string
  title: string
  speakers: string
  accent: string
  durationSec: number
  durationTs: string
  segmentCount: number
  sliceCount: number
  expressionCount: number
  slices: Slice[]
  segments: Segment[]
  expressions: ExpressionItem[]
  sourceMeta?: VideoSourceMetadata | null
}

/** Fully user-customizable wordbook group (no hardcoded union limits). */
export interface CustomWordGroup {
  id: string
  label: string
  color: string
  isMastered?: boolean
}

export interface WordbookContext {
  videoId: string
  segId: string
  ts: string
  start: number
  end?: number
  text: string
}

export interface WordbookEntry {
  id: string
  term: string
  group: string
  phonetic?: string
  audioUrl?: string
  zh: string
  en: string
  contexts: WordbookContext[]
  addedAt: number
  reviewCount: number
  intervalDays: number
  nextReviewAt: number
}

export interface AppSettings {
  defaultPlaybackRate: number
  slowSpeechRate: number
  defaultLoopSentence: boolean
  defaultBlindMode: boolean
  abPauseMs: number
  speechLang: 'en-US' | 'en-GB' | 'en-IN'
  autoDictionaryLookup: boolean
  quickClickAddsToWordbook: boolean
  importProxy: string
  importCookiesBrowser: 'auto' | 'chrome' | 'safari' | 'edge' | 'firefox' | 'disabled' | 'none'
  importCookiesFile: string
  targetSliceSeconds: number
  aiEnabled: boolean
  aiAssistantName: string
  aiProvider: 'ollama' | 'openai-compat'
  aiBaseUrl: string
  aiModel: string
  aiApiKey: string
  aiAutoMineSlice: boolean
  aiAutoPreload: boolean
  aiPreloadWindowSlices: number
  aiLanguageMode: 'bilingual' | 'english'
  ttsEngine: 'edge-neural' | 'openai-compat' | 'browser'
  ttsVoice: string
  ttsRate: string
  ttsOpenAiBaseUrl: string
  ttsOpenAiModel: string
  ttsOpenAiVoice: string
  ttsOpenAiApiKey: string
  strictLocalMode: boolean
}

export interface AiTermAnalysis {
  term: string
  contextMeaningZh: string
  coreMetaphorBridge: string
  nuanceAndUsage: string
  sentenceIdioms: Array<{ phrase: string; meaningZh: string; tip: string }>
  nativeAlternatives: Array<{ en: string; zh: string }>
  generatedAt: number
  model: string
}

export interface AiRetellFeedback {
  score: number
  strengths: string[]
  chinglishFixes: Array<{ original: string; better: string; reason: string }>
  nativeRewrite: string
  keyTakeaway: string
  model: string
}

export interface AiDiscoveredExpression {
  term: string
  category: ExpressionCategory
  zh: string
  en: string
  whyImportant?: string
}

export interface AiSentenceAnalysis {
  segId: string
  translationZh: string
  structureBreakdown: string
  listeningTraps: string
  keyChunks: Array<{ chunk: string; meaning: string }>
  generatedAt: number
  model: string
}

export interface AiProfilePayload {
  summary: AiBundleSummary
  sliceIdioms: Record<string, AiDiscoveredExpression[]>
  termAnalyses: Record<string, AiTermAnalysis>
  sentenceAnalyses: Record<string, AiSentenceAnalysis>
}

export interface VideoAiBundle {
  videoId: string
  profiles: Record<string, AiProfilePayload>
}

export interface EchoLabOfflinePack {
  format: 'echolab-offline-pack'
  schemaVersion: 1
  exportedAt: string
  meta: VideoMeta
  dataset: VideoDataset
  aiProfiles: Record<string, AiProfilePayload>
}

export interface DictionaryDefinitionItem {
  definition: string
  example?: string
  synonyms: string[]
  antonyms: string[]
}

export interface DictionaryMeaning {
  partOfSpeech: string
  definitions: DictionaryDefinitionItem[]
  synonyms: string[]
  antonyms: string[]
}

export interface DictionaryPhonetic {
  text: string
  audio: string
  accentLabel?: string
}

export interface DictionaryLookupResult {
  word: string
  phonetic: string
  audioUrl: string
  partOfSpeech: string
  definition: string
  example: string
  phonetics: DictionaryPhonetic[]
  meanings: DictionaryMeaning[]
  synonyms: string[]
  antonyms: string[]
  sourceUrl?: string
  queriedHeadword?: string
}

export interface DiffToken {
  word: string
  status: 'match' | 'missed'
}

export interface SpeechEvalResult {
  transcript: string
  score: number
  matchedCount: number
  totalCount: number
  tokens: DiffToken[]
  missedWords: string[]
  tips: string[]
}

export type TutorSourceKind =
  | 'transcript'
  | 'translation'
  | 'ai_explanation'
  | 'pronunciation'
  | 'dictionary'
  | 'idiom'
  | 'retell'
  | 'general'

export interface TutorAnchorContext {
  videoId: string
  videoTitle: string
  segId?: string
  segTs?: string
  segStart?: number
  sentence?: string
  surroundingContext?: string
  term?: string
  quote?: string
  sourceKind: TutorSourceKind
  sourceLabel?: string
}

export interface TutorMessageMetrics {
  totalMs: number
  ttftMs?: number
  promptTokens?: number
  evalTokens?: number
  tokensPerSec?: number
  think?: boolean
}

export interface TutorMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  model?: string
  createdAt: number
  quote?: string
  sourceKind?: TutorSourceKind
  metrics?: TutorMessageMetrics
}

export interface TutorThread {
  id: string
  videoId: string
  anchorKey: string
  segId?: string
  segTs?: string
  term?: string
  title: string
  messages: TutorMessage[]
  updatedAt: number
}

export type StudyNoteTag =
  | '连读发音'
  | '地道表达'
  | '语法结构'
  | '文化语境'
  | '易混辨析'
  | '通用笔记'

export interface StudyNote {
  id: string
  videoId: string
  videoTitle?: string
  segId?: string
  segTs?: string
  segStart?: number
  term?: string
  quote?: string
  question?: string
  content: string
  tag: StudyNoteTag
  sourceKind?: TutorSourceKind
  model?: string
  createdAt: number
  updatedAt: number
}

export type DialogueMode = 'qa' | 'free' | 'debate'
export type DialogueScope = 'video' | 'slice'

export interface DialogueScores6D {
  pronunciation: number
  spoken: number
  grammar: number
  semantics: number
  logic: number
  accuracy: number
  overall: number
}

export interface DialogueFixItem {
  category: 'pronunciation' | 'spoken' | 'grammar' | 'semantics' | 'logic' | 'accuracy'
  original: string
  better: string
  reason: string
}

export interface DialogueSpeechStats {
  inputMethod: 'voice' | 'text'
  durationSec?: number
  wordCount: number
  wpm?: number
  fillerWords: string[]
  avgConfidence?: number
  lowConfidenceWords: string[]
}

export interface DialogueTurnCoaching {
  scores: DialogueScores6D
  strengths: string[]
  pronunciationNotes: string
  spokenNotes: string
  grammarNotes: string
  semanticsNotes: string
  logicNotes: string
  accuracyNotes: string
  nativeUpgrade: string
  fixes: DialogueFixItem[]
  topAdvice: string
  recurringIssueDetected?: string
}

export interface DialogueTurn {
  id: string
  role: 'assistant' | 'user'
  contentEn: string
  contentZh?: string
  nextTurnHints?: string[]
  usedTargetTerms?: string[]
  speechStats?: DialogueSpeechStats
  coaching?: DialogueTurnCoaching
  model?: string
  durationMs?: number
  createdAt: number
}

export interface DialogueSessionSummary {
  overallScore: number
  strengths: string[]
  recurringWeaknesses: string[]
  nextStepPlan: string[]
  model?: string
  generatedAt: number
}

export interface DialogueSession {
  id: string
  videoId: string
  videoTitle: string
  mode: DialogueMode
  scope: DialogueScope
  sliceId?: string
  model?: string
  turns: DialogueTurn[]
  summary?: DialogueSessionSummary | null
  createdAt: number
  updatedAt: number
}
