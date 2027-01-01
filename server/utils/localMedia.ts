import fs from 'node:fs'
import path from 'node:path'
import type { LocalMediaInfo } from '../../src/types'

const SAFE_ID_RE = /^[A-Za-z0-9_-]{2,64}$/

const MEDIA_EXT_MAP: Record<string, { mimeType: string; kind: 'audio' | 'video' }> = {
  '.mp4': { mimeType: 'video/mp4', kind: 'video' },
  '.mov': { mimeType: 'video/quicktime', kind: 'video' },
  '.mkv': { mimeType: 'video/x-matroska', kind: 'video' },
  '.webm': { mimeType: 'video/webm', kind: 'video' },
  '.m4a': { mimeType: 'audio/mp4', kind: 'audio' },
  '.mp3': { mimeType: 'audio/mpeg', kind: 'audio' },
  '.ogg': { mimeType: 'audio/ogg', kind: 'audio' },
  '.opus': { mimeType: 'audio/ogg', kind: 'audio' },
  '.wav': { mimeType: 'audio/wav', kind: 'audio' },
  '.aac': { mimeType: 'audio/aac', kind: 'audio' },
  '.flac': { mimeType: 'audio/flac', kind: 'audio' },
}

export function getMediaDir(rootDir: string): string {
  return path.resolve(rootDir, 'data', 'media')
}

export function isValidMediaVideoId(videoId: string): boolean {
  return SAFE_ID_RE.test(videoId)
}

export function detectMediaExtAndKind(
  filename: string,
  mimeHint?: string
): { ext: string; mimeType: string; kind: 'audio' | 'video' } | null {
  const lower = filename.trim().toLowerCase()
  const ext = path.extname(lower)
  const known = MEDIA_EXT_MAP[ext]
  if (known) {
    // Allow .webm audio files uploaded with audio/webm MIME to be recognized as audio
    if (ext === '.webm' && (mimeHint?.toLowerCase().startsWith('audio/') || lower.endsWith('.audio.webm'))) {
      return { ext: '.webm', mimeType: 'audio/webm', kind: 'audio' }
    }
    return { ext, ...known }
  }
  const hint = (mimeHint || '').toLowerCase()
  if (hint.includes('video/mp4')) return { ext: '.mp4', mimeType: 'video/mp4', kind: 'video' }
  if (hint.includes('video/webm')) return { ext: '.webm', mimeType: 'video/webm', kind: 'video' }
  if (hint.includes('audio/mp4') || hint.includes('audio/m4a') || hint.includes('audio/x-m4a')) {
    return { ext: '.m4a', mimeType: 'audio/mp4', kind: 'audio' }
  }
  if (hint.includes('audio/mpeg')) return { ext: '.mp3', mimeType: 'audio/mpeg', kind: 'audio' }
  if (hint.includes('audio/wav')) return { ext: '.wav', mimeType: 'audio/wav', kind: 'audio' }
  if (hint.includes('audio/ogg')) return { ext: '.ogg', mimeType: 'audio/ogg', kind: 'audio' }
  if (hint.includes('audio/webm')) return { ext: '.webm', mimeType: 'audio/webm', kind: 'audio' }
  return null
}

/**
 * Find the locally stored offline audio or video file for `videoId` inside `data/media/`.
 */
export function findLocalMediaForVideo(
  rootDir: string,
  videoId: string
): { filePath: string; info: LocalMediaInfo } | null {
  if (!isValidMediaVideoId(videoId)) return null
  const dir = getMediaDir(rootDir)
  if (!fs.existsSync(dir)) return null

  let entries: string[]
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return null
  }

  const prefix = `${videoId}.`
  const match = entries.find((name) => {
    if (!name.startsWith(prefix)) return false
    if (name.endsWith('.part') || name.endsWith('.tmp')) return false
    const ext = path.extname(name).toLowerCase()
    return ext in MEDIA_EXT_MAP
  })
  if (!match) return null

  const filePath = path.resolve(dir, match)
  if (!filePath.startsWith(dir + path.sep)) return null
  let stat: fs.Stats
  try {
    stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size <= 0) return null
  } catch {
    return null
  }

  const ext = path.extname(match).toLowerCase()
  const meta = MEDIA_EXT_MAP[ext]
  const isAudioWebm = ext === '.webm' && match.toLowerCase().includes('.audio.')
  const kind: 'audio' | 'video' = isAudioWebm ? 'audio' : meta.kind
  const mimeType = isAudioWebm ? 'audio/webm' : meta.mimeType

  return {
    filePath,
    info: {
      kind,
      filename: match,
      mimeType,
      sizeBytes: stat.size,
      url: `/api/videos/${encodeURIComponent(videoId)}/media?v=${Math.floor(stat.mtimeMs)}`,
    },
  }
}

export function deleteLocalMediaForVideo(rootDir: string, videoId: string): boolean {
  if (!isValidMediaVideoId(videoId)) return false
  const dir = getMediaDir(rootDir)
  if (!fs.existsSync(dir)) return false
  let removed = false
  const prefix = `${videoId}.`
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue
    const target = path.resolve(dir, name)
    if (!target.startsWith(dir + path.sep)) continue
    try {
      fs.unlinkSync(target)
      removed = true
    } catch {
      // ignore
    }
  }
  return removed
}

/**
 * Serves a local audio/video file with full RFC 7233 HTTP 206 Range streaming
 * so browser `<video>` / `<audio>` seeking and millisecond loops work smoothly.
 */
export function buildMediaRangeResponse(
  filePath: string,
  mimeType: string,
  rangeHeader: string | null
): Response {
  const stat = fs.statSync(filePath)
  const total = stat.size
  const baseHeaders: Record<string, string> = {
    'Content-Type': mimeType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
  }

  if (!rangeHeader) {
    return new Response(Bun.file(filePath), {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(total),
      },
    })
  }

  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!m) {
    return new Response('Invalid Range header', {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    })
  }

  let start = m[1] ? Number.parseInt(m[1], 10) : 0
  let end = m[2] ? Number.parseInt(m[2], 10) : total - 1
  if (!m[1] && m[2]) {
    // Suffix byte range: bytes=-500
    const suffix = Number.parseInt(m[2], 10)
    start = Math.max(0, total - suffix)
    end = total - 1
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    })
  }
  end = Math.min(end, total - 1)
  const chunkLength = end - start + 1

  return new Response(Bun.file(filePath).slice(start, end + 1), {
    status: 206,
    headers: {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(chunkLength),
    },
  })
}
