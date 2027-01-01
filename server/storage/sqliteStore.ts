import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AiBundleSummary,
  AiDiscoveredExpression,
  AiProfilePayload,
  AiSentenceAnalysis,
  AiTermAnalysis,
  DialogueMode,
  DialogueScope,
  DialogueSession,
  DialogueSessionSummary,
  DialogueTurn,
  EchoLabOfflinePack,
  StudyNote,
  StudyNoteTag,
  TutorMessage,
  TutorSourceKind,
  TutorThread,
  VideoAiBundle,
  VideoDataset,
  VideoMeta,
  VideoSourceMetadata,
} from '../../src/types'
import type {
  StorageRepository,
  UpsertAiItemInput,
  UpsertDialogueSessionInput,
  UpsertStudyNoteInput,
  UpsertTutorThreadInput,
} from './repository'
import { cleanCaptionText } from '../../src/utils/transcriptParser'

interface VideoRow {
  id: string
  youtube_id: string
  title: string
  speakers: string
  accent: string
  duration_ts: string
  slice_count: number
  segment_count: number
  expression_count: number
  tags_json: string
  recommended_start_slice: number
  source_meta_json?: string | null
  dataset_json: string
  sort_order: number
  created_at: number
  updated_at: number
}

interface AiProfileRow {
  video_id: string
  profile_key: string
  provider: string
  model: string
  language_mode: string
  slice_seconds: number
  updated_at: number
  slices_mined: number
  terms_analyzed: number
  sentences_analyzed: number
}

interface AiItemRow {
  profile_key: string
  item_type: string
  item_key: string
  payload_json: string
}

export class SqliteStore implements StorageRepository {
  private db: Database

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true })
    }
    this.db = new Database(dbPath, { create: true })
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec('PRAGMA synchronous = NORMAL;')
    this.initSchema()
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS videos (
        id TEXT PRIMARY KEY,
        youtube_id TEXT NOT NULL,
        title TEXT NOT NULL,
        speakers TEXT NOT NULL,
        accent TEXT NOT NULL,
        duration_ts TEXT NOT NULL,
        slice_count INTEGER NOT NULL DEFAULT 0,
        segment_count INTEGER NOT NULL DEFAULT 0,
        expression_count INTEGER NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL DEFAULT '[]',
        recommended_start_slice INTEGER NOT NULL DEFAULT 0,
        dataset_json TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_profiles (
        video_id TEXT NOT NULL,
        profile_key TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        language_mode TEXT NOT NULL,
        slice_seconds INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (video_id, profile_key),
        FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_items (
        video_id TEXT NOT NULL,
        profile_key TEXT NOT NULL,
        item_type TEXT NOT NULL,
        item_key TEXT NOT NULL,
        content_hash TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (video_id, profile_key, item_type, item_key),
        FOREIGN KEY (video_id, profile_key) REFERENCES ai_profiles(video_id, profile_key) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_ai_items_lookup
        ON ai_items(video_id, profile_key, item_type);

      CREATE TABLE IF NOT EXISTS ai_threads (
        id TEXT PRIMARY KEY,
        video_id TEXT NOT NULL,
        anchor_key TEXT NOT NULL,
        seg_id TEXT,
        seg_ts TEXT,
        term TEXT,
        title TEXT NOT NULL,
        messages_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL,
        UNIQUE(video_id, anchor_key)
      );

      CREATE INDEX IF NOT EXISTS idx_ai_threads_video
        ON ai_threads(video_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS study_notes (
        id TEXT PRIMARY KEY,
        video_id TEXT NOT NULL,
        video_title TEXT,
        seg_id TEXT,
        seg_ts TEXT,
        seg_start REAL,
        term TEXT,
        quote TEXT,
        question TEXT,
        content TEXT NOT NULL,
        tag TEXT NOT NULL DEFAULT '通用笔记',
        source_kind TEXT,
        model TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_study_notes_video
        ON study_notes(video_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS dialogue_sessions (
        id TEXT PRIMARY KEY,
        video_id TEXT NOT NULL,
        video_title TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'qa',
        scope TEXT NOT NULL DEFAULT 'video',
        slice_id TEXT,
        model TEXT,
        turns_json TEXT NOT NULL DEFAULT '[]',
        summary_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_dialogue_sessions_video
        ON dialogue_sessions(video_id, updated_at DESC);
    `)

    // Safe additive migration for rich source metadata (channel, publishDate, category, chapters, etc.)
    const cols = this.db.query<{ name: string }, []>('PRAGMA table_info(videos)').all()
    if (!cols.some((c) => c.name === 'source_meta_json')) {
      this.db.exec('ALTER TABLE videos ADD COLUMN source_meta_json TEXT;')
    }
  }

  private mapProfileSummary(row: AiProfileRow): AiBundleSummary {
    return {
      profileKey: row.profile_key,
      provider: row.provider,
      model: row.model,
      languageMode: row.language_mode === 'english' ? 'english' : 'bilingual',
      sliceSeconds: row.slice_seconds,
      slicesMined: Number(row.slices_mined || 0),
      termsAnalyzed: Number(row.terms_analyzed || 0),
      sentencesAnalyzed: Number(row.sentences_analyzed || 0),
      updatedAt: row.updated_at,
    }
  }

  listAiSummaries(videoId: string): AiBundleSummary[] {
    const rows = this.db
      .query<AiProfileRow, [string]>(
        `
        SELECT
          p.video_id,
          p.profile_key,
          p.provider,
          p.model,
          p.language_mode,
          p.slice_seconds,
          p.updated_at,
          COALESCE(SUM(CASE WHEN i.item_type = 'slice_idioms' THEN 1 ELSE 0 END), 0) AS slices_mined,
          COALESCE(SUM(CASE WHEN i.item_type = 'term' THEN 1 ELSE 0 END), 0) AS terms_analyzed,
          COALESCE(SUM(CASE WHEN i.item_type = 'sentence' THEN 1 ELSE 0 END), 0) AS sentences_analyzed
        FROM ai_profiles p
        LEFT JOIN ai_items i
          ON i.video_id = p.video_id AND i.profile_key = p.profile_key
        WHERE p.video_id = ?
        GROUP BY p.video_id, p.profile_key
        ORDER BY p.updated_at DESC
        `
      )
      .all(videoId)
    return rows.map((r) => this.mapProfileSummary(r))
  }

  private rowToMeta(row: VideoRow, aiBundles?: AiBundleSummary[]): VideoMeta {
    let tags: string[] = []
    try {
      const parsed = JSON.parse(row.tags_json)
      if (Array.isArray(parsed)) tags = parsed.map(String)
    } catch {
      tags = []
    }
    let sourceMeta: VideoSourceMetadata | undefined
    if (row.source_meta_json) {
      try {
        const parsed = JSON.parse(row.source_meta_json)
        if (parsed && typeof parsed === 'object') sourceMeta = parsed as VideoSourceMetadata
      } catch {
        sourceMeta = undefined
      }
    }
    const bundles = aiBundles ?? this.listAiSummaries(row.id)
    return {
      id: row.id,
      youtubeId: row.youtube_id,
      title: row.title,
      speakers: row.speakers,
      accent: row.accent,
      durationTs: row.duration_ts,
      sliceCount: row.slice_count,
      segmentCount: row.segment_count,
      expressionCount: row.expression_count,
      tags,
      recommendedStartSlice: row.recommended_start_slice,
      ...(bundles.length > 0 ? { aiBundles: bundles } : {}),
      ...(sourceMeta ? { sourceMeta } : {}),
    }
  }

  listVideos(): VideoMeta[] {
    const rows = this.db
      .query<VideoRow, []>(
        `
        SELECT * FROM videos
        ORDER BY
          CASE WHEN id = 'demo-welcome' THEN 1 ELSE 0 END ASC,
          sort_order ASC,
          updated_at DESC
        `
      )
      .all()

    const allSummaryRows = this.db
      .query<AiProfileRow, []>(
        `
        SELECT
          p.video_id,
          p.profile_key,
          p.provider,
          p.model,
          p.language_mode,
          p.slice_seconds,
          p.updated_at,
          COALESCE(SUM(CASE WHEN i.item_type = 'slice_idioms' THEN 1 ELSE 0 END), 0) AS slices_mined,
          COALESCE(SUM(CASE WHEN i.item_type = 'term' THEN 1 ELSE 0 END), 0) AS terms_analyzed,
          COALESCE(SUM(CASE WHEN i.item_type = 'sentence' THEN 1 ELSE 0 END), 0) AS sentences_analyzed
        FROM ai_profiles p
        LEFT JOIN ai_items i
          ON i.video_id = p.video_id AND i.profile_key = p.profile_key
        GROUP BY p.video_id, p.profile_key
        ORDER BY p.updated_at DESC
        `
      )
      .all()

    const summaryByVideo = new Map<string, AiBundleSummary[]>()
    for (const r of allSummaryRows) {
      const list = summaryByVideo.get(r.video_id) ?? []
      list.push(this.mapProfileSummary(r))
      summaryByVideo.set(r.video_id, list)
    }

    return rows.map((row) => this.rowToMeta(row, summaryByVideo.get(row.id) ?? []))
  }

  getVideoDataset(videoId: string): VideoDataset | null {
    const row = this.db
      .query<{ dataset_json: string }, [string]>('SELECT dataset_json FROM videos WHERE id = ?')
      .get(videoId)
    if (!row) return null
    try {
      const ds = JSON.parse(row.dataset_json) as VideoDataset
      // Normalize any legacy HTML entities (e.g. &gt;&gt;, &#39;, &amp;) in stored segments/slices on read
      if (Array.isArray(ds.segments)) {
        for (const seg of ds.segments) {
          if (seg.text && (seg.text.includes('&') || seg.text.includes('>>'))) {
            seg.text = cleanCaptionText(seg.text)
          }
        }
      }
      if (Array.isArray(ds.slices)) {
        for (const sl of ds.slices) {
          if (sl.preview && (sl.preview.includes('&') || sl.preview.includes('>>'))) {
            sl.preview = cleanCaptionText(sl.preview)
          }
        }
      }
      return ds
    } catch {
      return null
    }
  }

  upsertVideo(meta: VideoMeta, dataset: VideoDataset): VideoMeta {
    const now = Date.now()
    const existing = this.db
      .query<{ created_at: number; sort_order: number }, [string]>(
        'SELECT created_at, sort_order FROM videos WHERE id = ?'
      )
      .get(meta.id)
    const createdAt = existing?.created_at ?? now
    const sortOrder = existing?.sort_order ?? (meta.id === 'demo-welcome' ? 100000 : 0)

    const sourceMeta = meta.sourceMeta ?? dataset.sourceMeta ?? null
    const sourceMetaJson = sourceMeta ? JSON.stringify(sourceMeta) : null

    this.db
      .query(
        `
        INSERT INTO videos (
          id, youtube_id, title, speakers, accent, duration_ts,
          slice_count, segment_count, expression_count, tags_json,
          recommended_start_slice, source_meta_json, dataset_json, sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          youtube_id = excluded.youtube_id,
          title = excluded.title,
          speakers = excluded.speakers,
          accent = excluded.accent,
          duration_ts = excluded.duration_ts,
          slice_count = excluded.slice_count,
          segment_count = excluded.segment_count,
          expression_count = excluded.expression_count,
          tags_json = excluded.tags_json,
          recommended_start_slice = excluded.recommended_start_slice,
          source_meta_json = COALESCE(excluded.source_meta_json, videos.source_meta_json),
          dataset_json = excluded.dataset_json,
          updated_at = excluded.updated_at
        `
      )
      .run(
        meta.id,
        meta.youtubeId || dataset.youtubeId || meta.id,
        meta.title || dataset.title || meta.id,
        meta.speakers || dataset.speakers || 'Speaker',
        meta.accent || dataset.accent || 'US / International English',
        meta.durationTs || dataset.durationTs || '00:00',
        meta.sliceCount ?? dataset.sliceCount ?? dataset.slices.length,
        meta.segmentCount ?? dataset.segmentCount ?? dataset.segments.length,
        meta.expressionCount ?? dataset.expressionCount ?? dataset.expressions.length,
        JSON.stringify(Array.isArray(meta.tags) ? meta.tags : []),
        meta.recommendedStartSlice ?? 0,
        sourceMetaJson,
        JSON.stringify(dataset),
        sortOrder,
        createdAt,
        now
      )

    const saved = this.db.query<VideoRow, [string]>('SELECT * FROM videos WHERE id = ?').get(meta.id)!
    return this.rowToMeta(saved)
  }

  updateVideoMeta(
    videoId: string,
    patch: { title?: string; speakers?: string; accent?: string; tags?: string[] }
  ): VideoMeta | null {
    const row = this.db.query<VideoRow, [string]>('SELECT * FROM videos WHERE id = ?').get(videoId)
    if (!row) return null

    const cleanTitle = String(patch.title || '').trim() || row.title
    const cleanSpeakers = String(patch.speakers || '').trim() || row.speakers
    const cleanAccent = String(patch.accent || '').trim() || row.accent
    const cleanTags =
      Array.isArray(patch.tags) && patch.tags.length > 0
        ? patch.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
        : (JSON.parse(row.tags_json) as string[])

    let nextDatasetJson = row.dataset_json
    try {
      const ds = JSON.parse(row.dataset_json) as VideoDataset
      ds.title = cleanTitle
      ds.speakers = cleanSpeakers
      ds.accent = cleanAccent
      nextDatasetJson = JSON.stringify(ds)
    } catch {
      // keep existing JSON if unparseable
    }

    const now = Date.now()
    this.db
      .query(
        `
        UPDATE videos
        SET title = ?, speakers = ?, accent = ?, tags_json = ?, dataset_json = ?, updated_at = ?
        WHERE id = ?
        `
      )
      .run(cleanTitle, cleanSpeakers, cleanAccent, JSON.stringify(cleanTags), nextDatasetJson, now, videoId)

    const updated = this.db.query<VideoRow, [string]>('SELECT * FROM videos WHERE id = ?').get(videoId)!
    return this.rowToMeta(updated)
  }

  deleteVideo(videoId: string): boolean {
    const res = this.db.query('DELETE FROM videos WHERE id = ?').run(videoId)
    return res.changes > 0
  }

  getVideoAiBundle(videoId: string): VideoAiBundle {
    const summaries = this.listAiSummaries(videoId)
    const profiles: Record<string, AiProfilePayload> = {}
    for (const s of summaries) {
      profiles[s.profileKey] = {
        summary: s,
        sliceIdioms: {},
        termAnalyses: {},
        sentenceAnalyses: {},
      }
    }

    const items = this.db
      .query<AiItemRow, [string]>(
        `
        SELECT profile_key, item_type, item_key, payload_json
        FROM ai_items
        WHERE video_id = ?
        `
      )
      .all(videoId)

    for (const row of items) {
      const bucket = profiles[row.profile_key]
      if (!bucket) continue
      try {
        const parsed = JSON.parse(row.payload_json)
        if (row.item_type === 'slice_idioms') {
          bucket.sliceIdioms[row.item_key] = parsed as AiDiscoveredExpression[]
        } else if (row.item_type === 'term') {
          bucket.termAnalyses[row.item_key] = parsed as AiTermAnalysis
        } else if (row.item_type === 'sentence') {
          bucket.sentenceAnalyses[row.item_key] = parsed as AiSentenceAnalysis
        }
      } catch {
        // skip corrupted row
      }
    }

    return { videoId, profiles }
  }

  upsertAiItem(input: UpsertAiItemInput): AiBundleSummary {
    const now = Date.now()
    const tx = this.db.transaction(() => {
      this.db
        .query(
          `
          INSERT INTO ai_profiles (
            video_id, profile_key, provider, model, language_mode, slice_seconds, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(video_id, profile_key) DO UPDATE SET
            provider = excluded.provider,
            model = excluded.model,
            language_mode = excluded.language_mode,
            slice_seconds = excluded.slice_seconds,
            updated_at = excluded.updated_at
          `
        )
        .run(
          input.videoId,
          input.profile.profileKey,
          input.profile.provider,
          input.profile.model,
          input.profile.languageMode,
          input.profile.sliceSeconds,
          now
        )

      this.db
        .query(
          `
          INSERT INTO ai_items (
            video_id, profile_key, item_type, item_key, content_hash, payload_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(video_id, profile_key, item_type, item_key) DO UPDATE SET
            content_hash = excluded.content_hash,
            payload_json = excluded.payload_json,
            updated_at = excluded.updated_at
          `
        )
        .run(
          input.videoId,
          input.profile.profileKey,
          input.itemType,
          input.itemKey,
          input.contentHash || '',
          JSON.stringify(input.payload),
          now
        )
    })
    tx()

    const list = this.listAiSummaries(input.videoId)
    return (
      list.find((s) => s.profileKey === input.profile.profileKey) ?? {
        ...input.profile,
        slicesMined: 0,
        termsAnalyzed: 0,
        sentencesAnalyzed: 0,
        updatedAt: now,
      }
    )
  }

  deleteAiProfile(videoId: string, profileKey: string): boolean {
    const res = this.db
      .query('DELETE FROM ai_profiles WHERE video_id = ? AND profile_key = ?')
      .run(videoId, profileKey)
    return res.changes > 0
  }

  exportOfflinePack(videoId: string, profileKeys?: string[]): EchoLabOfflinePack | null {
    const row = this.db.query<VideoRow, [string]>('SELECT * FROM videos WHERE id = ?').get(videoId)
    if (!row) return null
    const dataset = this.getVideoDataset(videoId)
    if (!dataset) return null

    const bundle = this.getVideoAiBundle(videoId)
    const selected: Record<string, AiProfilePayload> = {}
    const filterSet =
      Array.isArray(profileKeys) && profileKeys.length > 0 ? new Set(profileKeys) : null

    for (const [k, prof] of Object.entries(bundle.profiles)) {
      if (!filterSet || filterSet.has(k)) {
        selected[k] = prof
      }
    }

    const meta = this.rowToMeta(row, Object.values(selected).map((p) => p.summary))
    return {
      format: 'echolab-offline-pack',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      meta,
      dataset,
      aiProfiles: selected,
    }
  }

  importOfflinePack(pack: EchoLabOfflinePack): VideoMeta {
    if (
      !pack ||
      pack.format !== 'echolab-offline-pack' ||
      pack.schemaVersion !== 1 ||
      !pack.meta?.id ||
      !pack.dataset?.id ||
      !Array.isArray(pack.dataset.segments)
    ) {
      throw new Error('无效的 EchoLab 离线学习包格式（需为 echolab-offline-pack v1）')
    }

    const tx = this.db.transaction(() => {
      this.upsertVideo(pack.meta, pack.dataset)
      const profiles = pack.aiProfiles && typeof pack.aiProfiles === 'object' ? pack.aiProfiles : {}
      for (const [profileKey, prof] of Object.entries(profiles)) {
        if (!prof || !prof.summary) continue
        const profileMeta = {
          profileKey,
          provider: String(prof.summary.provider || 'offline-pack'),
          model: String(prof.summary.model || 'precomputed'),
          languageMode: (prof.summary.languageMode === 'english' ? 'english' : 'bilingual') as
            | 'bilingual'
            | 'english',
          sliceSeconds: Number(prof.summary.sliceSeconds) || 120,
        }
        for (const [sliceId, items] of Object.entries(prof.sliceIdioms || {})) {
          if (Array.isArray(items)) {
            this.upsertAiItem({
              videoId: pack.meta.id,
              profile: profileMeta,
              itemType: 'slice_idioms',
              itemKey: sliceId,
              payload: items,
            })
          }
        }
        for (const [termKey, analysis] of Object.entries(prof.termAnalyses || {})) {
          if (analysis && typeof analysis === 'object') {
            this.upsertAiItem({
              videoId: pack.meta.id,
              profile: profileMeta,
              itemType: 'term',
              itemKey: termKey,
              payload: analysis,
            })
          }
        }
        for (const [segId, analysis] of Object.entries(prof.sentenceAnalyses || {})) {
          if (analysis && typeof analysis === 'object') {
            this.upsertAiItem({
              videoId: pack.meta.id,
              profile: profileMeta,
              itemType: 'sentence',
              itemKey: segId,
              payload: analysis,
            })
          }
        }
      }
    })
    tx()

    const row = this.db.query<VideoRow, [string]>('SELECT * FROM videos WHERE id = ?').get(pack.meta.id)!
    return this.rowToMeta(row)
  }

  /**
   * Auto-migrates existing JSON videos (`public/data/videos.json`, `<id>.json`)
   * and companion AI bundles (`<id>.ai.json`, e.g. MIT demo-welcome.ai.json)
   * into SQLite without overwriting newer DB rows.
   */
  syncFromPublicDataDir(dataDir: string): { importedVideos: number; importedProfiles: number } {
    let importedVideos = 0
    let importedProfiles = 0
    if (!fs.existsSync(dataDir)) return { importedVideos, importedProfiles }

    const catPath = path.join(dataDir, 'videos.json')
    const catalogMap = new Map<string, VideoMeta>()
    if (fs.existsSync(catPath)) {
      try {
        const cat = JSON.parse(fs.readFileSync(catPath, 'utf-8')) as { videos?: VideoMeta[] }
        if (Array.isArray(cat.videos)) {
          for (const v of cat.videos) {
            if (v && v.id) catalogMap.set(v.id, v)
          }
        }
      } catch {
        // ignore invalid videos.json
      }
    }

    const existingIds = new Set(
      this.db
        .query<{ id: string }, []>('SELECT id FROM videos')
        .all()
        .map((r) => r.id)
    )

    // 1. Import any video JSON not yet in SQLite
    for (const [vid, meta] of catalogMap.entries()) {
      if (existingIds.has(vid)) continue
      const dsPath = path.join(dataDir, `${vid}.json`)
      if (!fs.existsSync(dsPath)) continue
      try {
        const ds = JSON.parse(fs.readFileSync(dsPath, 'utf-8')) as VideoDataset
        if (ds && ds.id && Array.isArray(ds.segments)) {
          this.upsertVideo(meta, ds)
          existingIds.add(vid)
          importedVideos += 1
        }
      } catch {
        // ignore corrupt dataset file
      }
    }

    // 2. Also ensure demo-welcome.json is always available if present on disk
    const demoDsPath = path.join(dataDir, 'demo-welcome.json')
    if (!existingIds.has('demo-welcome') && fs.existsSync(demoDsPath)) {
      try {
        const ds = JSON.parse(fs.readFileSync(demoDsPath, 'utf-8')) as VideoDataset
        this.upsertVideo(
          {
            id: ds.id,
            youtubeId: ds.youtubeId,
            title: ds.title,
            speakers: ds.speakers,
            accent: ds.accent,
            durationTs: ds.durationTs,
            sliceCount: ds.sliceCount,
            segmentCount: ds.segmentCount,
            expressionCount: ds.expressionCount,
            tags: ['Interactive Demo', 'Distributed Systems', 'API Design'],
            recommendedStartSlice: 0,
          },
          ds
        )
        existingIds.add('demo-welcome')
        importedVideos += 1
      } catch {
        // ignore
      }
    }

    // 3. Seed any companion `<id>.ai.json` prebuilt offline AI packs (e.g. demo-welcome.ai.json)
    for (const vid of existingIds) {
      const aiPath = path.join(dataDir, `${vid}.ai.json`)
      if (!fs.existsSync(aiPath)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(aiPath, 'utf-8')) as {
          profiles?: Record<string, AiProfilePayload>
        }
        if (!parsed?.profiles || typeof parsed.profiles !== 'object') continue
        const existingProfiles = new Set(this.listAiSummaries(vid).map((s) => s.profileKey))
        for (const [profileKey, prof] of Object.entries(parsed.profiles)) {
          if (existingProfiles.has(profileKey) || !prof?.summary) continue
          const profileMeta = {
            profileKey,
            provider: String(prof.summary.provider || 'offline-seed'),
            model: String(prof.summary.model || 'EchoLab MIT Curated'),
            languageMode: (prof.summary.languageMode === 'english' ? 'english' : 'bilingual') as
              | 'bilingual'
              | 'english',
            sliceSeconds: Number(prof.summary.sliceSeconds) || 120,
          }
          for (const [sliceId, items] of Object.entries(prof.sliceIdioms || {})) {
            this.upsertAiItem({
              videoId: vid,
              profile: profileMeta,
              itemType: 'slice_idioms',
              itemKey: sliceId,
              payload: items,
            })
          }
          for (const [termKey, analysis] of Object.entries(prof.termAnalyses || {})) {
            this.upsertAiItem({
              videoId: vid,
              profile: profileMeta,
              itemType: 'term',
              itemKey: termKey,
              payload: analysis,
            })
          }
          for (const [segId, analysis] of Object.entries(prof.sentenceAnalyses || {})) {
            this.upsertAiItem({
              videoId: vid,
              profile: profileMeta,
              itemType: 'sentence',
              itemKey: segId,
              payload: analysis,
            })
          }
          importedProfiles += 1
        }
      } catch {
        // ignore invalid companion AI file
      }
    }

    return { importedVideos, importedProfiles }
  }

  listTutorThreads(videoId: string): TutorThread[] {
    const rows = this.db
      .query<
        {
          id: string
          video_id: string
          anchor_key: string
          seg_id: string | null
          seg_ts: string | null
          term: string | null
          title: string
          messages_json: string
          updated_at: number
        },
        [string]
      >(
        `
        SELECT id, video_id, anchor_key, seg_id, seg_ts, term, title, messages_json, updated_at
        FROM ai_threads
        WHERE video_id = ?
        ORDER BY updated_at DESC
        `
      )
      .all(videoId)

    return rows.map((r) => {
      let messages: TutorMessage[] = []
      try {
        const parsed = JSON.parse(r.messages_json)
        if (Array.isArray(parsed)) messages = parsed as TutorMessage[]
      } catch {
        messages = []
      }
      return {
        id: r.id,
        videoId: r.video_id,
        anchorKey: r.anchor_key,
        ...(r.seg_id ? { segId: r.seg_id } : {}),
        ...(r.seg_ts ? { segTs: r.seg_ts } : {}),
        ...(r.term ? { term: r.term } : {}),
        title: r.title,
        messages,
        updatedAt: r.updated_at,
      }
    })
  }

  upsertTutorThread(input: UpsertTutorThreadInput): TutorThread {
    const now = Date.now()
    const existing = this.db
      .query<{ id: string }, [string, string]>(
        'SELECT id FROM ai_threads WHERE video_id = ? AND anchor_key = ?'
      )
      .get(input.videoId, input.anchorKey)
    const id = existing?.id || input.id || `thr_${now}_${Math.random().toString(36).slice(2, 8)}`
    const safeMessages = Array.isArray(input.messages) ? input.messages.slice(-40) : []

    this.db
      .query(
        `
        INSERT INTO ai_threads (
          id, video_id, anchor_key, seg_id, seg_ts, term, title, messages_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(video_id, anchor_key) DO UPDATE SET
          seg_id = COALESCE(excluded.seg_id, ai_threads.seg_id),
          seg_ts = COALESCE(excluded.seg_ts, ai_threads.seg_ts),
          term = COALESCE(excluded.term, ai_threads.term),
          title = excluded.title,
          messages_json = excluded.messages_json,
          updated_at = excluded.updated_at
        `
      )
      .run(
        id,
        input.videoId,
        input.anchorKey,
        input.segId ?? null,
        input.segTs ?? null,
        input.term ?? null,
        input.title || input.anchorKey,
        JSON.stringify(safeMessages),
        now
      )

    return {
      id,
      videoId: input.videoId,
      anchorKey: input.anchorKey,
      ...(input.segId ? { segId: input.segId } : {}),
      ...(input.segTs ? { segTs: input.segTs } : {}),
      ...(input.term ? { term: input.term } : {}),
      title: input.title || input.anchorKey,
      messages: safeMessages,
      updatedAt: now,
    }
  }

  deleteTutorThread(threadId: string): boolean {
    const res = this.db.query('DELETE FROM ai_threads WHERE id = ?').run(threadId)
    return res.changes > 0
  }

  listStudyNotes(videoId?: string): StudyNote[] {
    type NoteRow = {
      id: string
      video_id: string
      video_title: string | null
      seg_id: string | null
      seg_ts: string | null
      seg_start: number | null
      term: string | null
      quote: string | null
      question: string | null
      content: string
      tag: string
      source_kind: string | null
      model: string | null
      created_at: number
      updated_at: number
    }
    const rows = videoId
      ? this.db
          .query<NoteRow, [string]>(
            'SELECT * FROM study_notes WHERE video_id = ? ORDER BY updated_at DESC'
          )
          .all(videoId)
      : this.db
          .query<NoteRow, []>('SELECT * FROM study_notes ORDER BY updated_at DESC LIMIT 500')
          .all()

    return rows.map((r) => ({
      id: r.id,
      videoId: r.video_id,
      ...(r.video_title ? { videoTitle: r.video_title } : {}),
      ...(r.seg_id ? { segId: r.seg_id } : {}),
      ...(r.seg_ts ? { segTs: r.seg_ts } : {}),
      ...(typeof r.seg_start === 'number' ? { segStart: r.seg_start } : {}),
      ...(r.term ? { term: r.term } : {}),
      ...(r.quote ? { quote: r.quote } : {}),
      ...(r.question ? { question: r.question } : {}),
      content: r.content,
      tag: (r.tag || '通用笔记') as StudyNoteTag,
      ...(r.source_kind ? { sourceKind: r.source_kind as TutorSourceKind } : {}),
      ...(r.model ? { model: r.model } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }))
  }

  upsertStudyNote(input: UpsertStudyNoteInput): StudyNote {
    const now = Date.now()
    const id = input.id || `note_${now}_${Math.random().toString(36).slice(2, 8)}`
    const existing = this.db
      .query<{ created_at: number }, [string]>('SELECT created_at FROM study_notes WHERE id = ?')
      .get(id)
    const createdAt = existing?.created_at ?? now

    this.db
      .query(
        `
        INSERT INTO study_notes (
          id, video_id, video_title, seg_id, seg_ts, seg_start,
          term, quote, question, content, tag, source_kind, model,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          video_title = COALESCE(excluded.video_title, study_notes.video_title),
          seg_id = COALESCE(excluded.seg_id, study_notes.seg_id),
          seg_ts = COALESCE(excluded.seg_ts, study_notes.seg_ts),
          seg_start = COALESCE(excluded.seg_start, study_notes.seg_start),
          term = COALESCE(excluded.term, study_notes.term),
          quote = COALESCE(excluded.quote, study_notes.quote),
          question = COALESCE(excluded.question, study_notes.question),
          content = excluded.content,
          tag = excluded.tag,
          source_kind = COALESCE(excluded.source_kind, study_notes.source_kind),
          model = COALESCE(excluded.model, study_notes.model),
          updated_at = excluded.updated_at
        `
      )
      .run(
        id,
        input.videoId,
        input.videoTitle ?? null,
        input.segId ?? null,
        input.segTs ?? null,
        typeof input.segStart === 'number' ? input.segStart : null,
        input.term ?? null,
        input.quote ?? null,
        input.question ?? null,
        input.content,
        input.tag || '通用笔记',
        input.sourceKind ?? null,
        input.model ?? null,
        createdAt,
        now
      )

    return {
      id,
      videoId: input.videoId,
      ...(input.videoTitle ? { videoTitle: input.videoTitle } : {}),
      ...(input.segId ? { segId: input.segId } : {}),
      ...(input.segTs ? { segTs: input.segTs } : {}),
      ...(typeof input.segStart === 'number' ? { segStart: input.segStart } : {}),
      ...(input.term ? { term: input.term } : {}),
      ...(input.quote ? { quote: input.quote } : {}),
      ...(input.question ? { question: input.question } : {}),
      content: input.content,
      tag: input.tag || '通用笔记',
      ...(input.sourceKind ? { sourceKind: input.sourceKind } : {}),
      ...(input.model ? { model: input.model } : {}),
      createdAt,
      updatedAt: now,
    }
  }

  deleteStudyNote(noteId: string): boolean {
    const res = this.db.query('DELETE FROM study_notes WHERE id = ?').run(noteId)
    return res.changes > 0
  }

  listDialogueSessions(videoId?: string): DialogueSession[] {
    type Row = {
      id: string
      video_id: string
      video_title: string
      mode: string
      scope: string
      slice_id: string | null
      model: string | null
      turns_json: string
      summary_json: string | null
      created_at: number
      updated_at: number
    }
    const rows = videoId
      ? this.db
          .query<Row, [string]>(
            'SELECT * FROM dialogue_sessions WHERE video_id = ? ORDER BY updated_at DESC LIMIT 50'
          )
          .all(videoId)
      : this.db
          .query<Row, []>('SELECT * FROM dialogue_sessions ORDER BY updated_at DESC LIMIT 80')
          .all()

    return rows.map((r) => {
      let turns: DialogueTurn[] = []
      try {
        const parsed = JSON.parse(r.turns_json)
        if (Array.isArray(parsed)) turns = parsed as DialogueTurn[]
      } catch {
        turns = []
      }
      let summary: DialogueSessionSummary | null = null
      if (r.summary_json) {
        try {
          summary = JSON.parse(r.summary_json) as DialogueSessionSummary
        } catch {
          summary = null
        }
      }
      return {
        id: r.id,
        videoId: r.video_id,
        videoTitle: r.video_title,
        mode: (['qa', 'free', 'debate'].includes(r.mode) ? r.mode : 'qa') as DialogueMode,
        scope: (r.scope === 'slice' ? 'slice' : 'video') as DialogueScope,
        ...(r.slice_id ? { sliceId: r.slice_id } : {}),
        ...(r.model ? { model: r.model } : {}),
        turns,
        summary,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }
    })
  }

  upsertDialogueSession(input: UpsertDialogueSessionInput): DialogueSession {
    const now = Date.now()
    const id = input.id || `dlg_${now}_${Math.random().toString(36).slice(2, 8)}`
    const existing = this.db
      .query<{ created_at: number }, [string]>('SELECT created_at FROM dialogue_sessions WHERE id = ?')
      .get(id)
    const createdAt = existing?.created_at ?? now
    const safeTurns = Array.isArray(input.turns) ? input.turns.slice(-60) : []
    const summaryJson = input.summary ? JSON.stringify(input.summary) : null

    this.db
      .query(
        `
        INSERT INTO dialogue_sessions (
          id, video_id, video_title, mode, scope, slice_id, model,
          turns_json, summary_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          video_title = excluded.video_title,
          mode = excluded.mode,
          scope = excluded.scope,
          slice_id = COALESCE(excluded.slice_id, dialogue_sessions.slice_id),
          model = COALESCE(excluded.model, dialogue_sessions.model),
          turns_json = excluded.turns_json,
          summary_json = COALESCE(excluded.summary_json, dialogue_sessions.summary_json),
          updated_at = excluded.updated_at
        `
      )
      .run(
        id,
        input.videoId,
        input.videoTitle || input.videoId,
        input.mode || 'qa',
        input.scope || 'video',
        input.sliceId ?? null,
        input.model ?? null,
        JSON.stringify(safeTurns),
        summaryJson,
        createdAt,
        now
      )

    return {
      id,
      videoId: input.videoId,
      videoTitle: input.videoTitle || input.videoId,
      mode: input.mode || 'qa',
      scope: input.scope || 'video',
      ...(input.sliceId ? { sliceId: input.sliceId } : {}),
      ...(input.model ? { model: input.model } : {}),
      turns: safeTurns,
      summary: input.summary ?? null,
      createdAt,
      updatedAt: now,
    }
  }

  deleteDialogueSession(sessionId: string): boolean {
    const res = this.db.query('DELETE FROM dialogue_sessions WHERE id = ?').run(sessionId)
    return res.changes > 0
  }

  close(): void {
    this.db.close()
  }
}
