import type {
  AiBundleSummary,
  AiDiscoveredExpression,
  AiProfilePayload,
  AiSentenceAnalysis,
  AiTermAnalysis,
  EchoLabOfflinePack,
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

  exportOfflinePack(videoId: string, profileKeys?: string[]): EchoLabOfflinePack | null
  importOfflinePack(pack: EchoLabOfflinePack): VideoMeta

  syncFromPublicDataDir(dataDir: string): { importedVideos: number; importedProfiles: number }
  close(): void
}
