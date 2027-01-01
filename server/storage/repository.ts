import type {
  AiBundleSummary,
  AiDiscoveredExpression,
  AiProfilePayload,
  AiSentenceAnalysis,
  AiTermAnalysis,
  DialogueSession,
  EchoLabOfflinePack,
  StudyNote,
  TutorMessage,
  TutorThread,
  VideoAiBundle,
  VideoDataset,
  VideoMeta,
} from '../../src/types'

export type AiItemType = 'slice_idioms' | 'term' | 'sentence'

export interface AiProfileMetaInput {
  profileKey: string
  provider: string
  model: string
  languageMode: 'bilingual' | 'english'
  sliceSeconds: number
}

export interface UpsertAiItemInput {
  videoId: string
  profile: AiProfileMetaInput
  itemType: AiItemType
  itemKey: string
  contentHash?: string
  payload: AiDiscoveredExpression[] | AiTermAnalysis | AiSentenceAnalysis
}

export interface UpsertTutorThreadInput {
  id?: string
  videoId: string
  anchorKey: string
  segId?: string
  segTs?: string
  term?: string
  title: string
  messages: TutorMessage[]
}

export interface UpsertStudyNoteInput {
  id?: string
  videoId: string
  videoTitle?: string
  segId?: string
  segTs?: string
  segStart?: number
  term?: string
  quote?: string
  question?: string
  content: string
  tag: StudyNote['tag']
  sourceKind?: StudyNote['sourceKind']
  model?: string
}

export interface UpsertDialogueSessionInput {
  id?: string
  videoId: string
  videoTitle: string
  mode: DialogueSession['mode']
  scope: DialogueSession['scope']
  sliceId?: string
  model?: string
  turns: DialogueSession['turns']
  summary?: DialogueSession['summary']
}

/**
 * Backend-agnostic persistence contract for EchoLab.
 * Current implementation: SqliteStore (`bun:sqlite`, zero external dependencies).
 * Future implementations (e.g., PostgreSQL) only need to implement this interface.
 */
export interface StorageRepository {
  listVideos(): VideoMeta[]
  getVideoDataset(videoId: string): VideoDataset | null
  upsertVideo(meta: VideoMeta, dataset: VideoDataset): VideoMeta
  updateVideoMeta(
    videoId: string,
    patch: { title?: string; speakers?: string; accent?: string; tags?: string[] }
  ): VideoMeta | null
  deleteVideo(videoId: string): boolean

  getVideoAiBundle(videoId: string): VideoAiBundle
  listAiSummaries(videoId: string): AiBundleSummary[]
  upsertAiItem(input: UpsertAiItemInput): AiBundleSummary
  deleteAiProfile(videoId: string, profileKey: string): boolean

  listTutorThreads(videoId: string): TutorThread[]
  upsertTutorThread(input: UpsertTutorThreadInput): TutorThread
  deleteTutorThread(threadId: string): boolean

  listStudyNotes(videoId?: string): StudyNote[]
  upsertStudyNote(input: UpsertStudyNoteInput): StudyNote
  deleteStudyNote(noteId: string): boolean

  listDialogueSessions(videoId?: string): DialogueSession[]
  upsertDialogueSession(input: UpsertDialogueSessionInput): DialogueSession
  deleteDialogueSession(sessionId: string): boolean

  exportOfflinePack(videoId: string, profileKeys?: string[]): EchoLabOfflinePack | null
  importOfflinePack(pack: EchoLabOfflinePack): VideoMeta

  syncFromPublicDataDir(dataDir: string): { importedVideos: number; importedProfiles: number }
  close(): void
}
