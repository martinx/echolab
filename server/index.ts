import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AiDiscoveredExpression,
  AiSentenceAnalysis,
  AiTermAnalysis,
  DialogueMode,
  DialogueScope,
  DialogueSessionSummary,
  DialogueTurn,
  EchoLabOfflinePack,
  StudyNoteTag,
  TutorMessage,
  TutorSourceKind,
  VideoDataset,
  VideoMeta,
  VideoSourceMetadata,
} from '../src/types'
import { validateLexiconCandidate } from '../src/utils/lexiconValidator'
import {
  buildDatasetFromCues,
  buildSlicesFromSegments,
  parseTranscriptText,
  type LexiconMatchEntry,
  type StructuredCueInput,
} from '../src/utils/transcriptParser'
import type { AiItemType, StorageRepository } from './storage/repository'
import { SqliteStore } from './storage/sqliteStore'
import {
  buildFfmpegDubMuxArgs,
  buildMediaRangeResponse,
  buildYtDlpMediaArgs,
  cleanupStagedMediaDownloads,
  deleteLocalMediaForVideo,
  detectMediaExtAndKind,
  findLocalMediaForVideo,
  getMediaDir,
  parseYtDlpProgressLine,
  promoteStagedMediaDownload,
  type MediaCacheProgress,
} from './utils/localMedia'
import { buildZipFromDirectory } from './utils/zipBuilder'

const MAX_BODY_BYTES = 256 * 1024 // 256 KB default API body cap
const MAX_PACK_BODY_BYTES = 25 * 1024 * 1024 // 25 MB cap for importing offline course packs
const MAX_SUBPROCESS_OUTPUT_BYTES = 4 * 1024 * 1024

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  })
}

async function readJsonBody(
  req: Request,
  maxBytes = MAX_BODY_BYTES
): Promise<Record<string, unknown>> {
  const cl = Number(req.headers.get('content-length') || '0')
  if (Number.isFinite(cl) && cl > maxBytes) {
    throw new HttpError(413, `Request body exceeds ${Math.round(maxBytes / 1024)} KB limit`)
  }
  const buf = await req.arrayBuffer()
  if (buf.byteLength > maxBytes) {
    throw new HttpError(413, `Request body exceeds ${Math.round(maxBytes / 1024)} KB limit`)
  }
  if (buf.byteLength === 0) return {}
  try {
    const text = new TextDecoder().decode(buf)
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, 'Request body must be a JSON object')
    }
    return parsed as Record<string, unknown>
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw new HttpError(400, 'Invalid JSON request body')
  }
}

function normalizeBaseUrl(raw?: string): string {
  const base = (raw || 'http://127.0.0.1:11434/v1').trim().replace(/\/+$/, '')
  return base || 'http://127.0.0.1:11434/v1'
}

function buildCrossPlatformPath(): string {
  const home = process.env.HOME || process.env.USERPROFILE || ''
  const extra =
    process.platform === 'win32'
      ? [path.join(home, '.local', 'bin')]
      : [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
  return [...extra.filter(Boolean), process.env.PATH || ''].join(path.delimiter)
}

function resolveBinary(name: string): string | null {
  const home = process.env.HOME || process.env.USERPROFILE || ''
  const ext = process.platform === 'win32' ? '.exe' : ''
  const candidates = [
    path.join(home, '.local', 'bin', `${name}${ext}`),
    ...(process.platform === 'win32'
      ? []
      : [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`]),
  ]
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  const checker = process.platform === 'win32' ? 'where' : 'which'
  const probe = spawnSync(checker, [name], {
    env: { ...process.env, PATH: buildCrossPlatformPath() },
    encoding: 'utf-8',
    timeout: 2000,
  })
  if (probe.status === 0 && probe.stdout) {
    const first = probe.stdout.trim().split(/\r?\n/)[0]?.trim()
    if (first) return first
  }
  return null
}

function atomicWriteJsonFile(targetPath: string, data: unknown) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8')
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // ignore
    }
    throw err
  }
}

function runSubprocess(params: {
  bin: string
  args: string[]
  cwd: string
  env?: NodeJS.ProcessEnv
  timeoutMs: number
  onLine?: (line: string) => void
  onSpawn?: (child: ChildProcess) => void
}): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(params.bin, params.args, {
      cwd: params.cwd,
      env: params.env || { ...process.env, PATH: buildCrossPlatformPath() },
    })
    params.onSpawn?.(child)
    let stdout = ''
    let stderr = ''
    let stdoutLineBuf = ''
    let stderrLineBuf = ''
    let timedOut = false
    let settled = false

    const emitLines = (chunk: string, isStderr: boolean) => {
      if (!params.onLine) return
      const combined = (isStderr ? stderrLineBuf : stdoutLineBuf) + chunk
      const parts = combined.split(/\r?\n|\r/)
      const remainder = parts.pop() || ''
      if (isStderr) stderrLineBuf = remainder
      else stdoutLineBuf = remainder
      for (const line of parts) {
        if (line.trim()) params.onLine(line)
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGTERM')
        setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            // ignore
          }
        }, 1500)
      } catch {
        // ignore
      }
    }, params.timeoutMs)

    child.stdout.on('data', (d: Buffer) => {
      const s = d.toString('utf-8')
      if (stdout.length < MAX_SUBPROCESS_OUTPUT_BYTES) stdout += s
      emitLines(s, false)
    })
    child.stderr.on('data', (d: Buffer) => {
      const s = d.toString('utf-8')
      if (stderr.length < MAX_SUBPROCESS_OUTPUT_BYTES) stderr += s
      emitLines(s, true)
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (params.onLine) {
        if (stdoutLineBuf.trim()) params.onLine(stdoutLineBuf)
        if (stderrLineBuf.trim()) params.onLine(stderrLineBuf)
      }
      resolve({ code, stdout, stderr, timedOut })
    })
  })
}

interface StoredUserLexiconEntry {
  term: string
  category: string
  zh: string
  en: string
  addedAt?: string
  model?: string
  sourceVideoId?: string
  seenCount?: number
}

function readLexiconState(rootDir: string) {
  const packsDir = path.resolve(rootDir, 'lexicon/packs')
  const userPath = path.resolve(rootDir, 'lexicon/user-discovered.json')
  const packs: Array<{ id: string; name: string; count: number }> = []
  const builtinTerms = new Set<string>()

  if (fs.existsSync(packsDir)) {
    for (const file of fs.readdirSync(packsDir).sort()) {
      if (!file.endsWith('.json')) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(packsDir, file), 'utf-8')) as {
          id?: string
          name?: string
          entries?: Array<{ term?: string }>
        }
        const entries = Array.isArray(parsed.entries) ? parsed.entries : []
        packs.push({
          id: parsed.id || file.replace(/\.json$/, ''),
          name: parsed.name || file,
          count: entries.length,
        })
        for (const e of entries) {
          if (e?.term) builtinTerms.add(e.term.trim().toLowerCase())
        }
      } catch {
        // ignore invalid pack
      }
    }
  }

  let userEntries: StoredUserLexiconEntry[] = []
  if (fs.existsSync(userPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(userPath, 'utf-8')) as {
        entries?: StoredUserLexiconEntry[]
      }
      if (Array.isArray(parsed.entries)) userEntries = parsed.entries
    } catch {
      userEntries = []
    }
  }

  return { packs, builtinTerms, builtinCount: builtinTerms.size, userEntries, userPath }
}

function writeUserLexicon(userPath: string, entries: StoredUserLexiconEntry[]) {
  atomicWriteJsonFile(userPath, {
    id: 'user-discovered',
    name: 'Local AI Auto-Discovered Lexicon',
    description:
      'Automatically accumulated by your local LLM while studying videos. Ignored by Git so upstream updates never conflict.',
    entries,
  })
}

function resolveEdgeTtsPython(): string | null {
  const edgeBin = resolveBinary('edge-tts')
  if (edgeBin) {
    try {
      const head = fs.readFileSync(edgeBin, 'utf-8').slice(0, 260)
      const firstLine = head.split(/\r?\n/)[0]?.trim() || ''
      if (firstLine.startsWith('#!')) {
        let interp = firstLine.slice(2).trim()
        if (interp.startsWith('/usr/bin/env ')) {
          const name = interp.replace(/^\/usr\/bin\/env\s+(-S\s+)?/, '').trim().split(/\s+/)[0]
          const resolved = name ? resolveBinary(name) : null
          if (resolved) return resolved
        } else {
          interp = interp.split(/\s+/)[0]
          if (interp && fs.existsSync(interp)) return interp
        }
      }
    } catch {
      // Binary executable; fall through
    }
  }
  const py = process.env.PYTHON_BIN || resolveBinary('python3') || resolveBinary('python')
  if (py) {
    const probe = spawnSync(py, ['-c', 'import edge_tts, aiohttp'], { timeout: 2500 })
    if (probe.status === 0) return py
  }
  return null
}

function corsHeadersForExtension(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || ''
  if (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://') ||
    origin.startsWith('http://127.0.0.1:') ||
    origin.startsWith('http://localhost:')
  ) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      Vary: 'Origin',
    }
  }
  return {}
}

function inferMetadataFromRules(
  rootDir: string,
  title: string,
  channel: string,
  rawTags: string[]
): { accent: string; tags: string[] } {
  let rules: {
    defaultAccent?: string
    defaultTag?: string
    accentRules?: Array<{ label?: string; keywords?: string[] }>
    topicRules?: Array<{ tag?: string; keywords?: string[] }>
  } = {}
  try {
    const p = path.resolve(rootDir, 'lexicon/metadata-rules.json')
    if (fs.existsSync(p)) rules = JSON.parse(fs.readFileSync(p, 'utf-8'))
  } catch {
    rules = {}
  }
  const blob = ` ${title} ${channel} ${rawTags.join(' ')} `.toLowerCase()
  let accent = rules.defaultAccent || 'US / International English'
  for (const r of rules.accentRules || []) {
    if ((r.keywords || []).some((k) => blob.includes(String(k).toLowerCase()))) {
      accent = r.label || accent
      break
    }
  }
  const tags: string[] = []
  for (const r of rules.topicRules || []) {
    if (r.tag && (r.keywords || []).some((k) => blob.includes(String(k).toLowerCase()))) {
      if (!tags.includes(r.tag)) tags.push(r.tag)
      if (tags.length >= 4) break
    }
  }
  if (tags.length < 3) {
    for (const t of rawTags) {
      const clean = String(t || '').trim()
      if (clean.length >= 2 && clean.length <= 24 && !tags.some((x) => x.toLowerCase() === clean.toLowerCase())) {
        tags.push(clean)
      }
      if (tags.length >= 4) break
    }
  }
  return { accent, tags: tags.length > 0 ? tags : [rules.defaultTag || 'Podcast & Talk'] }
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

export interface EchoLabServerOptions {
  rootDir: string
  store: StorageRepository
  dbPathLabel?: string
  enableTtsDaemon?: boolean
  serveStaticDist?: boolean
}

export interface EchoLabServerController {
  handleRequest: (req: Request) => Promise<Response>
  shutdown: () => void
}

export function createEchoLabApp(opts: EchoLabServerOptions): EchoLabServerController {
  const { rootDir, store } = opts
  const dataDir = path.resolve(rootDir, 'public/data')
  const distDir = path.resolve(rootDir, 'dist')
  const inFlightTts = new Map<string, Promise<Buffer>>()
  const inFlightWarmup = new Map<string, Promise<{ ok: boolean; error?: string }>>()
  // Track in-flight background AI requests so foreground clicks or newer background jobs
  // immediately preempt & cancel them instead of piling up on Ollama's single GPU slot (-np 1).
  const activeBgAiControllers = new Set<AbortController>()
  const mediaCacheJobs = new Map<
    string,
    { progress: MediaCacheProgress; child?: ChildProcess; cancelled?: boolean }
  >()

  function preemptBackgroundAiRequests() {
    for (const bgCtrl of activeBgAiControllers) {
      bgCtrl.abort()
    }
    activeBgAiControllers.clear()
  }

  let edgeDaemonProc: ChildProcess | null = null
  let edgeDaemonPort: number | null = null
  let edgeDaemonStarting: Promise<number | null> | null = null

  function stopEdgeTtsDaemon() {
    const proc = edgeDaemonProc
    edgeDaemonProc = null
    edgeDaemonPort = null
    edgeDaemonStarting = null
    if (proc && !proc.killed) {
      try {
        proc.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
  }

  function ensureEdgeTtsDaemon(): Promise<number | null> {
    if (opts.enableTtsDaemon === false) return Promise.resolve(null)
    if (edgeDaemonProc && !edgeDaemonProc.killed && edgeDaemonPort) {
      return Promise.resolve(edgeDaemonPort)
    }
    if (edgeDaemonStarting) return edgeDaemonStarting

    const scriptPath = path.resolve(rootDir, 'scripts/tts_daemon.py')
    const pyBin = resolveEdgeTtsPython()
    if (!pyBin || !fs.existsSync(scriptPath)) {
      return Promise.resolve(null)
    }

    edgeDaemonStarting = new Promise<number | null>((resolve) => {
      let settled = false
      const finish = (port: number | null) => {
        if (settled) return
        settled = true
        edgeDaemonStarting = null
        resolve(port)
      }

      const child = spawn(pyBin, [scriptPath], {
        cwd: rootDir,
        env: { ...process.env, PATH: buildCrossPlatformPath(), PYTHONUNBUFFERED: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      edgeDaemonProc = child

      const bootTimer = setTimeout(() => {
        stopEdgeTtsDaemon()
        finish(null)
      }, 8000)

      let buf = ''
      child.stdout.on('data', (chunk: Buffer) => {
        if (settled) return
        buf += chunk.toString('utf-8')
        const nl = buf.indexOf('\n')
        if (nl !== -1) {
          const line = buf.slice(0, nl).trim()
          try {
            const parsed = JSON.parse(line) as { ok?: boolean; port?: number }
            if (parsed.ok && typeof parsed.port === 'number' && parsed.port > 0) {
              clearTimeout(bootTimer)
              edgeDaemonPort = parsed.port
              finish(parsed.port)
              return
            }
          } catch {
            // ignore
          }
        }
      })

      child.on('error', () => {
        clearTimeout(bootTimer)
        if (edgeDaemonProc === child) {
          edgeDaemonProc = null
          edgeDaemonPort = null
        }
        finish(null)
      })

      child.on('close', () => {
        clearTimeout(bootTimer)
        if (edgeDaemonProc === child) {
          edgeDaemonProc = null
          edgeDaemonPort = null
        }
        finish(null)
      })
    })

    return edgeDaemonStarting
  }

  if (opts.enableTtsDaemon !== false) {
    void ensureEdgeTtsDaemon()
  }

  async function handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const pathname = url.pathname
    const extCors = corsHeadersForExtension(req)

    if (req.method === 'OPTIONS' && pathname.startsWith('/api/')) {
      return new Response(null, { status: 204, headers: extCors })
    }

    try {
      // 0. Health diagnostics (includes SQLite storage info)
      if (pathname === '/api/health') {
        if (req.method !== 'GET') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, extCors)
        const pythonBin = process.env.PYTHON_BIN || resolveBinary('python3') || resolveBinary('python')
        const ytdlpBin = resolveBinary('yt-dlp')
        const uvxBin = resolveBinary('uvx')
        const edgeTtsBin = resolveBinary('edge-tts')

        let ollamaRunning = false
        let ollamaModels: string[] = []
        const ollamaBase = normalizeBaseUrl(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434')
          .replace(/\/v1$/i, '')
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 1500)
        try {
          const r = await fetch(`${ollamaBase}/api/tags`, { signal: ctrl.signal })
          if (r.ok) {
            const j = (await r.json()) as { models?: Array<{ name?: string }> }
            ollamaRunning = true
            ollamaModels = (j.models || []).map((m) => m.name || '').filter(Boolean)
          }
        } catch {
          ollamaRunning = false
        } finally {
          clearTimeout(timer)
        }

        return jsonResponse(
          {
            ok: true,
            platform: process.platform,
            storage: {
              engine: 'sqlite',
              dbPath: opts.dbPathLabel || 'data/echolab.db',
              videoCount: store.listVideos().length,
            },
            capabilities: {
              coreWorkspace: true,
              python: Boolean(pythonBin),
              youtubeImporter: Boolean(pythonBin && (ytdlpBin || uvxBin)),
              neuralTts: Boolean(edgeTtsBin || uvxBin),
              ollama: ollamaRunning,
              ollamaModels,
            },
          },
          200,
          extCors
        )
      }

      // 0a. Download browser companion extension as ready-to-unzip ZIP (works in dev & Docker without `zip` CLI)
      if (pathname === '/api/extension/download') {
        if (req.method !== 'GET') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const extDir = path.resolve(rootDir, 'extension')
        if (!fs.existsSync(path.join(extDir, 'manifest.json'))) {
          return jsonResponse({ ok: false, error: '未找到伴侣插件目录' }, 404)
        }
        const zipBytes = buildZipFromDirectory(extDir, 'echolab-companion')
        return new Response(zipBytes, {
          status: 200,
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': 'attachment; filename="echolab-companion-extension.zip"',
            'Content-Length': String(zipBytes.byteLength),
            'Cache-Control': 'no-cache',
          },
        })
      }

      // 0b. Direct Transcript Import API (used by EchoLab Chrome Companion Extension — zero cookies.txt / zero yt-dlp!)
      if (pathname === '/api/import-transcript') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, extCors)
        const payload = await readJsonBody(req, MAX_PACK_BODY_BYTES)
        const youtubeId = String(payload.youtubeId || '').trim()
        if (!/^[A-Za-z0-9_-]{11}$/.test(youtubeId)) {
          return jsonResponse({ ok: false, error: '无效的 11 位 YouTube 视频 ID' }, 400, extCors)
        }

        const title = String(payload.title || '').trim() || `YouTube Video ${youtubeId}`
        const channel = String(payload.channel || payload.speakers || 'Speaker').trim()
        const speakers = String(payload.speakers || payload.channel || 'Speaker').trim()
        const rawTags = Array.isArray(payload.tags) ? payload.tags.map(String) : []
        const category = String(payload.category || '').trim()
        const channelUrl = String(payload.channelUrl || '').trim()
        const publishDate = String(payload.publishDate || '').trim().slice(0, 10)
        const thumbnailUrl = String(payload.thumbnailUrl || '').trim()
        const description = String(payload.description || '').trim().slice(0, 1200)
        const viewCount = Math.max(0, Math.round(Number(payload.viewCount) || 0))
        const durationSec = Math.max(0, Math.round(Number(payload.durationSec) || 0))
        const rawCapType = String(payload.captionType || '').trim()
        const captionType = (
          ['manual-en', 'auto-en', 'other', 'dom', 'none'].includes(rawCapType)
            ? rawCapType
            : undefined
        ) as VideoSourceMetadata['captionType']
        const captionLanguage = String(payload.captionLanguage || '').trim()
        const sliceSec = Math.max(30, Math.min(1800, Math.round(Number(payload.sliceSec) || 120)))
        const chapters = Array.isArray(payload.chapters)
          ? (payload.chapters as Array<{ title?: string; startSec?: number }>)
              .filter((c) => c?.title && Number.isFinite(Number(c.startSec)))
              .map((c) => ({ title: String(c.title).trim(), startSec: Number(c.startSec) }))
          : []

        let cues: StructuredCueInput[] = []
        if (Array.isArray(payload.cues) && payload.cues.length > 0) {
          cues = (payload.cues as Array<Record<string, unknown>>).map((c) => ({
            start: Number(c.start) || 0,
            end: Number(c.end) || (Number(c.start) || 0) + 2,
            text: String(c.text || ''),
            speaker: c.speaker ? String(c.speaker) : undefined,
          }))
        } else if (typeof payload.rawTranscript === 'string' && payload.rawTranscript.trim()) {
          cues = parseTranscriptText(payload.rawTranscript, speakers.split(',')[0]?.trim() || 'Speaker')
        }

        if (cues.length === 0) {
          return jsonResponse(
            { ok: false, error: '未收到有效字幕片段（请确认该视频有英文字幕）' },
            400,
            extCors
          )
        }

        const tagSignals = category ? [...rawTags, category] : rawTags
        const inferred = inferMetadataFromRules(rootDir, title, speakers, tagSignals)
        const accent = String(payload.accent || '').trim() || inferred.accent
        const lexState = readLexiconState(rootDir)
        const extraLexicon: LexiconMatchEntry[] = lexState.userEntries.map((e) => ({
          term: e.term,
          category: (['idiom', 'phrasal', 'tech', 'slang'].includes(e.category)
            ? e.category
            : 'idiom') as LexiconMatchEntry['category'],
          zh: e.zh,
          en: e.en,
        }))

        const sourceMeta: VideoSourceMetadata = {
          channel,
          ...(channelUrl ? { channelUrl } : {}),
          ...(publishDate ? { publishDate } : {}),
          ...(category ? { category } : {}),
          ...(viewCount > 0 ? { viewCount } : {}),
          ...(thumbnailUrl ? { thumbnailUrl } : {}),
          ...(description ? { description } : {}),
          ...(captionType ? { captionType } : {}),
          ...(captionLanguage ? { captionLanguage } : {}),
          ...(chapters.length > 0 ? { chapterCount: chapters.length } : {}),
          ...(rawTags.length > 0 ? { keywords: rawTags.slice(0, 12) } : {}),
          importedVia: 'chrome-extension',
        }

        const { meta, dataset } = buildDatasetFromCues({
          youtubeId,
          title,
          speakers,
          accent,
          tags: inferred.tags,
          cues,
          chapters,
          targetSliceSeconds: sliceSec,
          extraLexicon,
          durationSec,
          sourceMeta,
        })

        const savedMeta = store.upsertVideo(meta, dataset)
        return jsonResponse(
          {
            ok: true,
            source: 'chrome-extension',
            meta: savedMeta,
            dataset,
          },
          200,
          extCors
        )
      }

      // 0c. Local YouTube Cookies Upload / Status / Delete (saved strictly inside gitignored data/, never exported)
      if (pathname === '/api/settings/cookies-status') {
        if (req.method !== 'GET') {
          return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, extCors)
        }
        const cookiesPath = path.resolve(rootDir, 'data', 'youtube-cookies.txt')
        const exists = fs.existsSync(cookiesPath) && fs.statSync(cookiesPath).size > 32
        return jsonResponse(
          {
            ok: true,
            configured: exists,
            updatedAt: exists ? fs.statSync(cookiesPath).mtimeMs : null,
          },
          200,
          extCors
        )
      }

      if (pathname === '/api/settings/cookies') {
        if (req.method === 'DELETE') {
          const cookiesPath = path.resolve(rootDir, 'data', 'youtube-cookies.txt')
          if (fs.existsSync(cookiesPath)) {
            try {
              fs.unlinkSync(cookiesPath)
            } catch {
              // ignore
            }
          }
          return jsonResponse({ ok: true, configured: false }, 200, extCors)
        }
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, extCors)
      }

      if (pathname === '/api/settings/upload-cookies') {
        if (req.method !== 'POST') {
          return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, extCors)
        }
        let text = ''
        const ct = req.headers.get('content-type') || ''
        if (ct.includes('multipart/form-data')) {
          const form = await req.formData()
          const file = form.get('file')
          if (!(file instanceof File) || file.size <= 0) {
            return jsonResponse({ ok: false, error: '请选择有效的 cookies.txt 文件' }, 400, extCors)
          }
          if (file.size > 2 * 1024 * 1024) {
            return jsonResponse(
              { ok: false, error: '文件过大（请确认选择的是纯文本 cookies.txt）' },
              413,
              extCors
            )
          }
          text = await file.text()
        } else {
          const payload = await readJsonBody(req, 2 * 1024 * 1024)
          text = String(payload.content || '')
        }

        const hasYoutubeCookie =
          /youtube\.com/i.test(text) &&
          text.split('\n').some((l) => !l.trim().startsWith('#') && l.includes('\t'))
        if (!hasYoutubeCookie) {
          return jsonResponse(
            {
              ok: false,
              error:
                '未检测到有效的 YouTube 登录 Cookie（请确认已在浏览器登录 youtube.com 后再通过 EchoLab 伴侣插件同步或上传标准 Netscape cookies.txt）。',
            },
            400,
            extCors
          )
        }

        const dataRoot = path.resolve(rootDir, 'data')
        fs.mkdirSync(dataRoot, { recursive: true })
        const destPath = path.join(dataRoot, 'youtube-cookies.txt')
        fs.writeFileSync(destPath, text, { encoding: 'utf-8', mode: 0o600 })
        return jsonResponse({ ok: true, configured: true }, 200, extCors)
      }

      // 1. Live Video Catalog & Datasets served straight from SQLite (/data/*)
      if (pathname === '/data/videos.json' && req.method === 'GET') {
        const videos = store.listVideos().map((v) => ({
          ...v,
          localMedia: findLocalMediaForVideo(rootDir, v.id)?.info ?? null,
        }))
        return jsonResponse({ videos })
      }
      if (pathname.startsWith('/data/') && pathname.endsWith('.json') && req.method === 'GET') {
        const rawId = decodeURIComponent(pathname.slice('/data/'.length, -'.json'.length))
        if (/^[A-Za-z0-9_-]{2,64}$/.test(rawId)) {
          const ds = store.getVideoDataset(rawId)
          if (ds) return jsonResponse(ds)
        }
        return jsonResponse({ ok: false, error: 'Dataset not found' }, 404)
      }

      // 1b. Local Offline Audio/Video Media APIs (HTTP 206 Range streaming, file bind/upload, 1-click yt-dlp cache + live progress)
      if (pathname === '/api/media/progress' && req.method === 'GET') {
        const now = Date.now()
        const jobs: Record<string, MediaCacheProgress> = {}
        for (const [vid, entry] of mediaCacheJobs.entries()) {
          if (
            (entry.progress.status === 'done' || entry.progress.status === 'error') &&
            now - entry.progress.updatedAt > 60_000
          ) {
            mediaCacheJobs.delete(vid)
            continue
          }
          jobs[vid] = entry.progress
        }
        return jsonResponse({ ok: true, jobs })
      }

      const mediaProgressMatch = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/media\/progress$/)
      if (mediaProgressMatch) {
        if (req.method !== 'GET') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const videoId = mediaProgressMatch[1]
        const entry = mediaCacheJobs.get(videoId)
        return jsonResponse({ ok: true, progress: entry?.progress ?? null })
      }

      const mediaCancelMatch = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/media\/cancel$/)
      if (mediaCancelMatch) {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const videoId = mediaCancelMatch[1]
        const entry = mediaCacheJobs.get(videoId)
        if (entry) {
          entry.cancelled = true
          try {
            entry.child?.kill('SIGTERM')
          } catch {
            // ignore
          }
          entry.progress = {
            ...entry.progress,
            status: 'error',
            error: '已取消下载',
            phaseLabel: '已取消下载',
            updatedAt: Date.now(),
          }
          cleanupStagedMediaDownloads(rootDir, videoId)
        }
        return jsonResponse({ ok: true, cancelled: Boolean(entry) })
      }

      const mediaStreamMatch = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/media$/)
      if (mediaStreamMatch) {
        const videoId = mediaStreamMatch[1]
        if (req.method === 'GET') {
          const found = findLocalMediaForVideo(rootDir, videoId)
          if (!found) return jsonResponse({ ok: false, error: '该视频尚未绑定本地离线音视频' }, 404)
          return buildMediaRangeResponse(found.filePath, found.info.mimeType, req.headers.get('range'))
        }
        if (req.method === 'DELETE') {
          const removed = deleteLocalMediaForVideo(rootDir, videoId)
          return jsonResponse({ ok: true, removed })
        }
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
      }

      const mediaExportDubMatch = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/media\/export-dub$/)
      if (mediaExportDubMatch) {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const videoId = mediaExportDubMatch[1]
        if (!store.getVideoDataset(videoId)) {
          return jsonResponse({ ok: false, error: `未找到视频：${videoId}` }, 404)
        }
        const local = findLocalMediaForVideo(rootDir, videoId)
        if (!local || local.info.kind !== 'video') {
          return jsonResponse(
            {
              ok: false,
              error:
                '导出配音版 MP4 需要先缓存该视频的本地离线视频（请打开视频库 ⌘K，点「缓存视频」或「升级视频」）。',
            },
            400
          )
        }
        const ffmpegBin = resolveBinary('ffmpeg')
        if (!ffmpegBin) {
          return jsonResponse(
            { ok: false, error: '本机未检测到 ffmpeg，无法合成导出配音 MP4（macOS 可运行 brew install ffmpeg）。' },
            503
          )
        }

        const form = await req.formData()
        const audio = form.get('audio')
        if (!(audio instanceof File) || audio.size <= 0) {
          return jsonResponse({ ok: false, error: '缺少用户配音录音文件' }, 400)
        }
        if (audio.size > 60 * 1024 * 1024) {
          return jsonResponse({ ok: false, error: '配音音频过大（上限 60 MB）' }, 413)
        }
        const startSec = Math.max(0, Number(form.get('startSec') || 0) || 0)
        const endSec = Number(form.get('endSec') || 0) || startSec + 5
        const durationSec = Math.max(0.5, Math.min(600, endSec - startSec + 0.35))
        const playbackRate = Number(form.get('playbackRate') || 1) || 1

        const tmpDir = path.resolve(rootDir, '.cache', 'dub-exports')
        fs.mkdirSync(tmpDir, { recursive: true })
        const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        const audioExt = audio.name.toLowerCase().endsWith('.mp4')
          ? '.m4a'
          : audio.name.toLowerCase().endsWith('.ogg')
            ? '.ogg'
            : audio.name.toLowerCase().endsWith('.wav')
              ? '.wav'
              : '.webm'
        const tmpAudioPath = path.join(tmpDir, `${videoId}-${stamp}${audioExt}`)
        const tmpOutPath = path.join(tmpDir, `${videoId}-${stamp}.mp4`)

        try {
          await Bun.write(tmpAudioPath, audio)
          const ffArgs = buildFfmpegDubMuxArgs({
            sourceVideoPath: local.filePath,
            dubAudioPath: tmpAudioPath,
            outputMp4Path: tmpOutPath,
            startSec,
            durationSec,
            playbackRate,
          })
          const res = await runSubprocess({
            bin: ffmpegBin,
            args: ffArgs,
            cwd: rootDir,
            timeoutMs: 180000,
          })
          if (res.timedOut) {
            return jsonResponse({ ok: false, error: 'ffmpeg 合成配音 MP4 超时，请尝试导出更短片段。' }, 504)
          }
          if (res.code !== 0 || !fs.existsSync(tmpOutPath) || fs.statSync(tmpOutPath).size < 256) {
            return jsonResponse(
              {
                ok: false,
                error: `ffmpeg 合成失败：${(res.stderr || res.stdout || '未知错误').trim().slice(-240)}`,
              },
              500
            )
          }
          const mp4Bytes = fs.readFileSync(tmpOutPath)
          const fmtTs = (s: number) => {
            const t = Math.max(0, Math.floor(s))
            return `${String(Math.floor(t / 60)).padStart(2, '0')}m${String(t % 60).padStart(2, '0')}s`
          }
          const downloadName = `echolab-dub-${videoId}-${fmtTs(startSec)}-${fmtTs(endSec)}.mp4`
          return new Response(new Uint8Array(mp4Bytes), {
            status: 200,
            headers: {
              'Content-Type': 'video/mp4',
              'Content-Disposition': `attachment; filename="${downloadName}"`,
              'Content-Length': String(mp4Bytes.byteLength),
              'Cache-Control': 'no-store',
            },
          })
        } finally {
          for (const p of [tmpAudioPath, tmpOutPath]) {
            if (fs.existsSync(p)) {
              try {
                fs.unlinkSync(p)
              } catch {
                // ignore
              }
            }
          }
        }
      }

      const mediaUploadMatch = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/media\/upload$/)
      if (mediaUploadMatch) {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const videoId = mediaUploadMatch[1]
        if (!store.getVideoDataset(videoId)) {
          return jsonResponse({ ok: false, error: `未找到视频：${videoId}` }, 404)
        }
        const form = await req.formData()
        const file = form.get('file')
        if (!(file instanceof File) || file.size <= 0) {
          return jsonResponse({ ok: false, error: '请选择有效的本地音频或视频文件（.mp4 / .m4a / .mp3 / .webm）' }, 400)
        }
        const detected = detectMediaExtAndKind(file.name, file.type)
        if (!detected) {
          return jsonResponse(
            { ok: false, error: `不支持的媒体格式：${file.name}（支持 .mp4 / .m4a / .mp3 / .webm / .wav / .ogg）` },
            400
          )
        }
        const mediaDir = getMediaDir(rootDir)
        fs.mkdirSync(mediaDir, { recursive: true })
        deleteLocalMediaForVideo(rootDir, videoId)
        const suffix = detected.ext === '.webm' && detected.kind === 'audio' ? '.audio.webm' : detected.ext
        const destPath = path.resolve(mediaDir, `${videoId}${suffix}`)
        if (!destPath.startsWith(mediaDir + path.sep)) {
          return jsonResponse({ ok: false, error: '无效的文件路径' }, 400)
        }
        await Bun.write(destPath, file)
        const found = findLocalMediaForVideo(rootDir, videoId)
        return jsonResponse({ ok: true, localMedia: found?.info ?? null })
      }

      const mediaCacheMatch = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/media\/cache$/)
      if (mediaCacheMatch) {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const videoId = mediaCacheMatch[1]
        const ds = store.getVideoDataset(videoId)
        if (!ds) return jsonResponse({ ok: false, error: `未找到视频：${videoId}` }, 404)
        const ytId = ds.youtubeId || videoId
        if (!/^[A-Za-z0-9_-]{11}$/.test(ytId)) {
          return jsonResponse({ ok: false, error: '该视频不是标准 YouTube 视频，请直接点击「绑定本地」' }, 400)
        }
        const payload = await readJsonBody(req)
        const mediaType: 'audio' | 'video' = payload.mediaType === 'video' ? 'video' : 'audio'
        const ytdlpBin = resolveBinary('yt-dlp')
        const uvxBin = resolveBinary('uvx')
        if (!ytdlpBin && !uvxBin) {
          return jsonResponse(
            { ok: false, error: '本机未检测到 yt-dlp，请先安装 yt-dlp，或直接点击「绑定本地」导入本地 .mp4 / .m4a。' },
            400
          )
        }

        const mediaDir = getMediaDir(rootDir)
        fs.mkdirSync(mediaDir, { recursive: true })
        // Download into a staging prefix so any existing offline audio/video remains
        // untouched until the new download completes and merges cleanly.
        const stageTag = `dl-${Date.now()}`
        cleanupStagedMediaDownloads(rootDir, videoId)

        // Resolve cookies file: explicit setting first, then uploaded data/youtube-cookies.txt & standard drop-in paths
        const homeDir = process.env.HOME || ''
        const candidateCookies = [
          payload.cookiesFile ? String(payload.cookiesFile).trim().replace(/^~\//, `${homeDir}/`) : '',
          path.join(rootDir, 'data', 'youtube-cookies.txt'),
          path.join(rootDir, 'youtube-cookies.txt'),
          path.join(rootDir, 'cookies.txt'),
          homeDir ? path.join(homeDir, 'Downloads', 'youtube-cookies.txt') : '',
          homeDir ? path.join(homeDir, 'Downloads', 'www.youtube.com_cookies.txt') : '',
          homeDir ? path.join(homeDir, '.echolab', 'youtube-cookies.txt') : '',
        ].filter(Boolean)
        const resolvedCookiesFile = candidateCookies.find((p) => fs.existsSync(p) && fs.statSync(p).isFile())

        const nodeBin = resolveBinary('node')
        const bunBin = resolveBinary('bun')
        const denoBin = resolveBinary('deno')
        const jsRuntime = nodeBin
          ? `node:${nodeBin}`
          : bunBin
            ? `bun:${bunBin}`
            : denoBin
              ? `deno:${denoBin}`
              : null

        const args = buildYtDlpMediaArgs({
          mediaType,
          outputTemplate: path.join(mediaDir, `${videoId}.${stageTag}.%(ext)s`),
          youtubeId: ytId,
          viaUvx: !ytdlpBin,
          proxy: payload.proxy ? String(payload.proxy) : undefined,
          cookiesFile: resolvedCookiesFile,
          cookiesBrowser: payload.cookies ? String(payload.cookies) : undefined,
          jsRuntime,
        })

        const jobEntry: { progress: MediaCacheProgress; child?: ChildProcess; cancelled?: boolean } = {
          progress: {
            videoId,
            mediaType,
            status: 'starting',
            percent: 0,
            streamIndex: 0,
            phaseLabel: `正在连接 YouTube 并准备${mediaType === 'video' ? '720p 视频' : '英文原声音频'}...`,
            updatedAt: Date.now(),
          },
        }
        mediaCacheJobs.set(videoId, jobEntry)

        const res = await runSubprocess({
          bin: ytdlpBin || uvxBin!,
          args,
          cwd: rootDir,
          env: { ...process.env, PATH: buildCrossPlatformPath() },
          timeoutMs: mediaType === 'video' ? 600000 : 300000,
          onSpawn: (child) => {
            jobEntry.child = child
          },
          onLine: (line) => {
            const patch = parseYtDlpProgressLine(line, mediaType, jobEntry.progress.streamIndex)
            if (!patch) return
            jobEntry.progress = {
              ...jobEntry.progress,
              ...patch,
              percent:
                typeof patch.percent === 'number'
                  ? Math.max(jobEntry.progress.percent, patch.percent)
                  : jobEntry.progress.percent,
              updatedAt: Date.now(),
            }
          },
        })
        if (jobEntry.cancelled) {
          cleanupStagedMediaDownloads(rootDir, videoId, stageTag)
          return jsonResponse({ ok: false, cancelled: true, error: '已取消下载' }, 499)
        }
        if (res.timedOut) {
          cleanupStagedMediaDownloads(rootDir, videoId, stageTag)
          jobEntry.progress = {
            ...jobEntry.progress,
            status: 'error',
            phaseLabel: '下载超时',
            error: `缓存本地${mediaType === 'video' ? '视频' : '音频'}超时，可先下载到本地后点「绑定本地」导入。`,
            updatedAt: Date.now(),
          }
          return jsonResponse(
            {
              ok: false,
              error: jobEntry.progress.error,
            },
            504
          )
        }
        const promoted = promoteStagedMediaDownload(rootDir, videoId, stageTag, mediaType)
        if (!promoted) {
          cleanupStagedMediaDownloads(rootDir, videoId, stageTag)
          const errTail = (res.stderr || res.stdout || '').trim().slice(-240)
          const needsAuth = /sign in|bot|cookies|operation not permitted/i.test(errTail)
          const errMsg = needsAuth
            ? `YouTube 需要验证登录态后才能后台缓存离线${mediaType === 'video' ? '视频' : '音频'}，请按上方引导用 EchoLab 伴侣插件 1 键同步或直接绑定本地文件。`
            : `缓存本地${mediaType === 'video' ? '视频' : '音频'}失败：${errTail || '未知错误'}`
          jobEntry.progress = {
            ...jobEntry.progress,
            status: 'error',
            needsAuth,
            phaseLabel: needsAuth ? '需要同步 YouTube 登录态' : '下载失败',
            error: errMsg,
            updatedAt: Date.now(),
          }
          return jsonResponse(
            {
              ok: false,
              needsAuth,
              error: errMsg,
            },
            400
          )
        }
        const resolvedInfo = promoted.info
        jobEntry.progress = {
          ...jobEntry.progress,
          status: 'done',
          percent: 100,
          phaseLabel: '离线媒体已就绪',
          localMedia: resolvedInfo,
          updatedAt: Date.now(),
        }
        return jsonResponse({ ok: true, localMedia: resolvedInfo })
      }

      // 2. Per-Video Multi-Model AI Bundle APIs (SQLite row-level UPSERT, zero file bloat)
      const aiBundleMatch = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/ai-bundle$/)
      if (aiBundleMatch) {
        if (req.method !== 'GET') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const videoId = aiBundleMatch[1]
        if (!store.getVideoDataset(videoId)) {
          return jsonResponse({ ok: false, error: `未找到视频：${videoId}` }, 404)
        }
        return jsonResponse({ ok: true, bundle: store.getVideoAiBundle(videoId) })
      }

      const aiItemMatch = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/ai-item$/)
      if (aiItemMatch) {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const videoId = aiItemMatch[1]
        if (!store.getVideoDataset(videoId)) {
          return jsonResponse({ ok: false, error: `未找到视频：${videoId}` }, 404)
        }
        const payload = await readJsonBody(req)
        const profile = payload.profile as {
          profileKey?: string
          provider?: string
          model?: string
          languageMode?: 'bilingual' | 'english'
          sliceSeconds?: number
        }
        const itemType = String(payload.itemType || '') as AiItemType
        const itemKey = String(payload.itemKey || '').trim()
        if (
          !profile?.profileKey ||
          !profile?.model ||
          !['slice_idioms', 'term', 'sentence'].includes(itemType) ||
          !itemKey ||
          payload.payload === undefined
        ) {
          return jsonResponse({ ok: false, error: 'AI 缓存写入参数不完整' }, 400)
        }
        const summary = store.upsertAiItem({
          videoId,
          profile: {
            profileKey: String(profile.profileKey).slice(0, 180),
            provider: String(profile.provider || 'ollama').slice(0, 64),
            model: String(profile.model).slice(0, 120),
            languageMode: profile.languageMode === 'english' ? 'english' : 'bilingual',
            sliceSeconds: Math.max(30, Math.min(1800, Math.round(Number(profile.sliceSeconds) || 120))),
          },
          itemType,
          itemKey: itemKey.slice(0, 200),
          contentHash: String(payload.contentHash || '').slice(0, 32),
          payload: payload.payload as
            | AiDiscoveredExpression[]
            | AiTermAnalysis
            | AiSentenceAnalysis,
        })
        return jsonResponse({ ok: true, summary })
      }

      const aiProfileDeleteMatch = pathname.match(
        /^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/ai-profile\/delete$/
      )
      if (aiProfileDeleteMatch) {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const videoId = aiProfileDeleteMatch[1]
        const payload = await readJsonBody(req)
        const profileKey = String(payload.profileKey || '').trim()
        if (!profileKey) return jsonResponse({ ok: false, error: '缺少 profileKey' }, 400)
        const deleted = store.deleteAiProfile(videoId, profileKey)
        return jsonResponse({ ok: true, deleted, summaries: store.listAiSummaries(videoId) })
      }

      // 3. Offline Course Pack Export / Import (.echolab-pack.json)
      const exportPackMatch = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{2,64})\/export-pack$/)
      if (exportPackMatch) {
        if (req.method !== 'GET') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const videoId = exportPackMatch[1]
        const profilesParam = url.searchParams.get('profiles')
        const profileKeys = profilesParam
          ? profilesParam
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined
        const pack = store.exportOfflinePack(videoId, profileKeys)
        if (!pack) {
          return jsonResponse({ ok: false, error: `未找到视频：${videoId}` }, 404)
        }

        // Enforce complete-only offline pack export: at least one AI profile must cover 100% of slices
        const profiles = Object.values(pack.aiProfiles || {})
        const totalSegments = pack.dataset.segments || []
        let hasCompleteProfile = false
        let bestMined = 0
        let bestExpected = Math.max(1, pack.meta.sliceCount || pack.dataset.slices.length || 1)

        for (const prof of profiles) {
          const sliceSec = prof.summary.sliceSeconds || 120
          const expected =
            sliceSec === 120 && pack.dataset.slices.length > 0
              ? pack.dataset.slices.length
              : Math.max(1, buildSlicesFromSegments(totalSegments, sliceSec).length)
          const mined = Object.keys(prof.sliceIdioms || {}).length
          if (mined >= expected) {
            hasCompleteProfile = true
            break
          }
          if (mined > bestMined) {
            bestMined = mined
            bestExpected = expected
          }
        }

        if (!hasCompleteProfile) {
          return jsonResponse(
            {
              ok: false,
              error: `该视频的 AI 离线包尚未完全生成（当前进度 ${bestMined}/${bestExpected} 段），请先在左侧底部点击「预热全片」完成全部切分后再导出。`,
            },
            409
          )
        }

        return jsonResponse(pack, 200, {
          'Content-Disposition': `attachment; filename="${videoId}.echolab-pack.json"`,
        })
      }

      if (pathname === '/api/videos/import-pack') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const payload = (await readJsonBody(req, MAX_PACK_BODY_BYTES)) as unknown as EchoLabOfflinePack
        try {
          const meta = store.importOfflinePack(payload)
          const dataset = store.getVideoDataset(meta.id)
          return jsonResponse({ ok: true, meta, dataset })
        } catch (err) {
          return jsonResponse(
            { ok: false, error: err instanceof Error ? err.message : '导入离线学习包失败' },
            400
          )
        }
      }

      // 4. YouTube Auto-Import (runs Python script, then persists immediately into SQLite)
      if (pathname === '/api/import-youtube') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const payload = await readJsonBody(req)
        const urlOrId = String(payload.urlOrId || '').trim()
        if (!urlOrId) {
          return jsonResponse({ ok: false, error: '请输入 YouTube 链接或 11 位视频 ID' }, 400)
        }

        const pythonBin = process.env.PYTHON_BIN || resolveBinary('python3') || 'python3'
        const scriptPath = path.resolve(rootDir, 'scripts/auto_import.py')
        const args = [scriptPath, urlOrId]
        if (payload.proxy) args.push('--proxy', String(payload.proxy))
        if (payload.cookies) args.push('--cookies', String(payload.cookies))
        if (payload.cookiesFile) args.push('--cookies-file', String(payload.cookiesFile))
        if (payload.sliceSec) args.push('--slice-sec', String(payload.sliceSec))
        if (payload.aiBaseUrl) args.push('--ai-base-url', String(payload.aiBaseUrl))
        if (payload.aiModel) args.push('--ai-model', String(payload.aiModel))

        const childEnv: NodeJS.ProcessEnv = {
          ...process.env,
          PATH: buildCrossPlatformPath(),
        }
        if (payload.aiApiKey) {
          childEnv.ECHOLAB_AI_API_KEY = String(payload.aiApiKey).trim()
        }

        const result = await runSubprocess({
          bin: pythonBin,
          args,
          cwd: rootDir,
          env: childEnv,
          timeoutMs: 180000,
        })

        if (result.timedOut) {
          return jsonResponse(
            { ok: false, error: 'YouTube 自动导入超时（180s），请检查网络或代理配置。' },
            504
          )
        }
        try {
          const parsed = JSON.parse(result.stdout.trim()) as {
            ok?: boolean
            needsAuth?: boolean
            meta?: VideoMeta
            dataset?: VideoDataset
            error?: string
            extensionDir?: string
          }
          if (parsed.ok && parsed.meta && parsed.dataset) {
            const savedMeta = store.upsertVideo(parsed.meta, parsed.dataset)
            return jsonResponse({ ok: true, meta: savedMeta, dataset: parsed.dataset }, 200)
          }
          if (parsed.needsAuth) {
            parsed.extensionDir = path.resolve(rootDir, 'extension')
          }
          return jsonResponse(parsed, parsed.ok ? 200 : 400)
        } catch {
          return jsonResponse(
            {
              ok: false,
              error: (
                result.stderr ||
                result.stdout ||
                '自动导入失败，请确认已安装 python3 与 yt-dlp'
              ).slice(-400),
            },
            result.code === 0 ? 200 : 500
          )
        }
      }

      // 5. Video Metadata Update & Safe Deletion (SQLite + optional disk JSON cleanup)
      if (pathname === '/api/videos/update-meta') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const payload = await readJsonBody(req)
        const id = String(payload.id || '').trim()
        if (!/^[A-Za-z0-9_-]{2,64}$/.test(id)) {
          return jsonResponse({ ok: false, error: '无效的视频 ID' }, 400)
        }
        const updated = store.updateVideoMeta(id, {
          title: payload.title ? String(payload.title) : undefined,
          speakers: payload.speakers ? String(payload.speakers) : undefined,
          accent: payload.accent ? String(payload.accent) : undefined,
          tags: Array.isArray(payload.tags) ? payload.tags.map(String) : undefined,
        })
        if (!updated) {
          return jsonResponse({ ok: false, error: `未找到视频元数据：${id}` }, 404)
        }
        return jsonResponse({ ok: true, meta: updated })
      }

      if (pathname === '/api/videos/delete') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const payload = await readJsonBody(req)
        const id = String(payload.id || '').trim()
        if (!/^[A-Za-z0-9_-]{2,64}$/.test(id)) {
          return jsonResponse({ ok: false, error: '无效的视频 ID' }, 400)
        }
        if (id === 'demo-welcome') {
          return jsonResponse({ ok: false, error: '内置 MIT 演练课程不支持删除' }, 400)
        }
        const deleted = store.deleteVideo(id)
        deleteLocalMediaForVideo(rootDir, id)
        // Also remove legacy flat file if it existed on disk so syncFromPublicDataDir won't re-import it
        const legacyDsPath = path.resolve(dataDir, `${id}.json`)
        if (legacyDsPath.startsWith(dataDir + path.sep) && fs.existsSync(legacyDsPath)) {
          try {
            fs.unlinkSync(legacyDsPath)
          } catch {
            // ignore
          }
        }
        const catPath = path.join(dataDir, 'videos.json')
        if (fs.existsSync(catPath)) {
          try {
            const cat = JSON.parse(fs.readFileSync(catPath, 'utf-8')) as {
              videos?: Array<{ id?: string }>
            }
            if (Array.isArray(cat.videos) && cat.videos.some((v) => v.id === id)) {
              atomicWriteJsonFile(catPath, {
                ...cat,
                videos: cat.videos.filter((v) => v.id !== id),
              })
            }
          } catch {
            // ignore
          }
        }
        if (!deleted) {
          return jsonResponse({ ok: false, error: `未找到要删除的视频：${id}` }, 404)
        }
        return jsonResponse({ ok: true, id, videos: store.listVideos() })
      }

      // 6. AI Model Discovery, Warm-Up, Streaming SSE & Non-Streaming Chat
      if (pathname === '/api/ai/models') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 8000)
        try {
          const payload = await readJsonBody(req)
          const baseUrl = normalizeBaseUrl(payload.baseUrl as string | undefined)
          const headers: Record<string, string> = {}
          if (payload.apiKey) headers.Authorization = `Bearer ${String(payload.apiKey).trim()}`
          const upstream = await fetch(`${baseUrl}/models`, {
            method: 'GET',
            headers,
            signal: ctrl.signal,
          })
          if (!upstream.ok) {
            const text = await upstream.text().catch(() => '')
            return jsonResponse(
              { ok: false, error: `模型服务返回 HTTP ${upstream.status}: ${text.slice(0, 200)}` },
              upstream.status
            )
          }
          const json = (await upstream.json()) as {
            data?: Array<{ id?: string }>
            models?: Array<{ name?: string; id?: string }>
          }
          const rawIds = Array.isArray(json.data)
            ? json.data.map((m) => m.id || '').filter(Boolean)
            : Array.isArray(json.models)
              ? json.models.map((m) => m.id || m.name || '').filter(Boolean)
              : []
          const models = rawIds.map((id) => ({
            id,
            isEmbedding: /embed|bge-|e5-|rerank/i.test(id),
          }))
          return jsonResponse({ ok: true, models })
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 502
          return jsonResponse(
            {
              ok: false,
              error: `无法连接本地或云端模型服务（请确认 Ollama 已启动，或检查 Base URL）：${e instanceof Error ? e.message : String(e)}`,
            },
            status
          )
        } finally {
          clearTimeout(timer)
        }
      }

      if (pathname === '/api/ai/warmup') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const payload = await readJsonBody(req)
        const baseUrl = normalizeBaseUrl(payload.baseUrl as string | undefined)
        const model = String(payload.model || 'qwen3.5:9b').trim()
        const keepAlive = String(payload.keepAlive || '30m').trim()
        const isOllamaProvider =
          payload.provider === 'ollama' || /127\.0\.0\.1:11434|localhost:11434|host\.docker\.internal:11434/i.test(baseUrl)
        if (!isOllamaProvider || !model) {
          return jsonResponse({ ok: true, skipped: true })
        }

        const key = `${baseUrl}|${model}`
        let job = inFlightWarmup.get(key)
        if (!job) {
          job = (async () => {
            const ctrl = new AbortController()
            const timer = setTimeout(() => ctrl.abort(), 45000)
            try {
              const ollamaOrigin = baseUrl.replace(/\/v1$/i, '')
              const upstream = await fetch(`${ollamaOrigin}/api/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model,
                  prompt: '',
                  stream: false,
                  keep_alive: keepAlive,
                }),
                signal: ctrl.signal,
              })
              if (!upstream.ok) {
                const errText = await upstream.text().catch(() => '')
                return { ok: false, error: `HTTP ${upstream.status}: ${errText.slice(0, 160)}` }
              }
              await upstream.text().catch(() => '')
              return { ok: true }
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : String(err) }
            } finally {
              clearTimeout(timer)
            }
          })()
          inFlightWarmup.set(key, job)
          job.finally(() => {
            if (inFlightWarmup.get(key) === job) inFlightWarmup.delete(key)
          })
        }
        const out = await job
        return jsonResponse(out, out.ok ? 200 : 502)
      }

      // Interactive Tutor Threads & Persistent Study Notes (SQLite)
      if (pathname === '/api/tutor/threads') {
        if (req.method === 'GET') {
          const videoId = String(url.searchParams.get('videoId') || '').trim()
          if (!videoId) return jsonResponse({ ok: false, error: '缺少 videoId 参数' }, 400)
          return jsonResponse({ ok: true, threads: store.listTutorThreads(videoId) })
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const payload = await readJsonBody(req)
          const videoId = String(payload.videoId || '').trim()
          const anchorKey = String(payload.anchorKey || '').trim()
          const messages = Array.isArray(payload.messages) ? (payload.messages as TutorMessage[]) : []
          if (!videoId || !anchorKey) {
            return jsonResponse({ ok: false, error: '缺少 videoId 或 anchorKey' }, 400)
          }
          const thread = store.upsertTutorThread({
            id: typeof payload.id === 'string' ? payload.id : undefined,
            videoId,
            anchorKey,
            segId: typeof payload.segId === 'string' ? payload.segId : undefined,
            segTs: typeof payload.segTs === 'string' ? payload.segTs : undefined,
            term: typeof payload.term === 'string' ? payload.term : undefined,
            title: String(payload.title || anchorKey).slice(0, 120),
            messages,
          })
          return jsonResponse({ ok: true, thread })
        }
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
      }

      const tutorThreadDelMatch = pathname.match(/^\/api\/tutor\/threads\/([^/]+)$/)
      if (tutorThreadDelMatch) {
        if (req.method !== 'DELETE') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const threadId = decodeURIComponent(tutorThreadDelMatch[1])
        const deleted = store.deleteTutorThread(threadId)
        return jsonResponse({ ok: true, deleted })
      }

      if (pathname === '/api/notes') {
        if (req.method === 'GET') {
          const videoId = String(url.searchParams.get('videoId') || '').trim() || undefined
          return jsonResponse({ ok: true, notes: store.listStudyNotes(videoId) })
        }
        if (req.method === 'POST' || req.method === 'PUT') {
          const payload = await readJsonBody(req)
          const videoId = String(payload.videoId || '').trim()
          const content = String(payload.content || '').trim()
          if (!videoId || !content) {
            return jsonResponse({ ok: false, error: '缺少 videoId 或笔记正文' }, 400)
          }
          const allowedTags: StudyNoteTag[] = [
            '连读发音',
            '地道表达',
            '语法结构',
            '文化语境',
            '易混辨析',
            '通用笔记',
          ]
          const rawTag = String(payload.tag || '通用笔记') as StudyNoteTag
          const tag = allowedTags.includes(rawTag) ? rawTag : '通用笔记'
          const note = store.upsertStudyNote({
            id: typeof payload.id === 'string' ? payload.id : undefined,
            videoId,
            videoTitle: typeof payload.videoTitle === 'string' ? payload.videoTitle.slice(0, 180) : undefined,
            segId: typeof payload.segId === 'string' ? payload.segId : undefined,
            segTs: typeof payload.segTs === 'string' ? payload.segTs : undefined,
            segStart: Number.isFinite(Number(payload.segStart)) ? Number(payload.segStart) : undefined,
            term: typeof payload.term === 'string' ? payload.term.slice(0, 100) : undefined,
            quote: typeof payload.quote === 'string' ? payload.quote.slice(0, 500) : undefined,
            question: typeof payload.question === 'string' ? payload.question.slice(0, 300) : undefined,
            content: content.slice(0, 8000),
            tag,
            sourceKind: typeof payload.sourceKind === 'string' ? (payload.sourceKind as TutorSourceKind) : undefined,
            model: typeof payload.model === 'string' ? payload.model.slice(0, 80) : undefined,
          })
          return jsonResponse({ ok: true, note })
        }
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
      }

      const noteDelMatch = pathname.match(/^\/api\/notes\/([^/]+)$/)
      if (noteDelMatch) {
        if (req.method !== 'DELETE') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const noteId = decodeURIComponent(noteDelMatch[1])
        const deleted = store.deleteStudyNote(noteId)
        return jsonResponse({ ok: true, deleted })
      }

      // Open-Ended Native Dialogue Sessions (SQLite)
      if (pathname === '/api/dialogue/sessions') {
        if (req.method === 'GET') {
          const videoId = String(url.searchParams.get('videoId') || '').trim() || undefined
          return jsonResponse({ ok: true, sessions: store.listDialogueSessions(videoId) })
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const payload = await readJsonBody(req)
          const videoId = String(payload.videoId || '').trim()
          if (!videoId) return jsonResponse({ ok: false, error: '缺少 videoId' }, 400)
          const rawMode = String(payload.mode || 'qa')
          const mode = (['qa', 'free', 'debate'].includes(rawMode) ? rawMode : 'qa') as DialogueMode
          const scope = (payload.scope === 'slice' ? 'slice' : 'video') as DialogueScope
          const turns = Array.isArray(payload.turns) ? (payload.turns as DialogueTurn[]) : []
          const summary =
            payload.summary && typeof payload.summary === 'object'
              ? (payload.summary as DialogueSessionSummary)
              : null
          const session = store.upsertDialogueSession({
            id: typeof payload.id === 'string' ? payload.id : undefined,
            videoId,
            videoTitle: String(payload.videoTitle || videoId).slice(0, 180),
            mode,
            scope,
            sliceId: typeof payload.sliceId === 'string' ? payload.sliceId : undefined,
            model: typeof payload.model === 'string' ? payload.model.slice(0, 80) : undefined,
            turns,
            summary,
          })
          return jsonResponse({ ok: true, session })
        }
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
      }

      const dialogueDelMatch = pathname.match(/^\/api\/dialogue\/sessions\/([^/]+)$/)
      if (dialogueDelMatch) {
        if (req.method !== 'DELETE') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const sessionId = decodeURIComponent(dialogueDelMatch[1])
        const deleted = store.deleteDialogueSession(sessionId)
        return jsonResponse({ ok: true, deleted })
      }

      if (pathname === '/api/ai/chat/stream') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const payload = await readJsonBody(req)
        const baseUrl = normalizeBaseUrl(payload.baseUrl as string | undefined)
        const model = String(payload.model || 'qwen3.5:9b').trim()
        const messages = Array.isArray(payload.messages) ? payload.messages : []
        if (!model || messages.length === 0) {
          return jsonResponse({ ok: false, error: '缺少模型名称或提示词消息' }, 400)
        }

        const isOllamaProvider =
          payload.provider === 'ollama' || /127\.0\.0\.1:11434|localhost:11434|host\.docker\.internal:11434/i.test(baseUrl)
        const isThinkingModel = /qwen3|deepseek-r1|qwq/i.test(model)
        const isBackground = req.headers.get('x-echolab-priority') === 'background'
        const maxTokens = Math.max(200, Math.min(1536, Math.round(Number(payload.maxTokens) || 768)))

        // Always preempt any previous background Ollama stream so single-slot GPU stays responsive
        preemptBackgroundAiRequests()

        const ctrl = new AbortController()
        if (isBackground) activeBgAiControllers.add(ctrl)
        const timer = setTimeout(() => ctrl.abort(), isBackground ? 45000 : 90000)
        req.signal.addEventListener('abort', () => ctrl.abort())

        let upstream: Response
        try {
          if (isOllamaProvider) {
            const ollamaOrigin = baseUrl.replace(/\/v1$/i, '')
            const nativeBody: Record<string, unknown> = {
              model,
              messages,
              stream: true,
              keep_alive: '30m',
              options: {
                temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
                num_predict: maxTokens,
              },
            }
            if (isThinkingModel) nativeBody.think = Boolean(payload.think)
            if (payload.jsonMode) nativeBody.format = 'json'
            upstream = await fetch(`${ollamaOrigin}/api/chat`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(nativeBody),
              signal: ctrl.signal,
            })
          } else {
            const headers: Record<string, string> = { 'Content-Type': 'application/json' }
            if (payload.apiKey) headers.Authorization = `Bearer ${String(payload.apiKey).trim()}`
            const reqBody: Record<string, unknown> = {
              model,
              messages,
              temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
              max_tokens: maxTokens,
              stream: true,
            }
            if (payload.jsonMode) reqBody.response_format = { type: 'json_object' }
            upstream = await fetch(`${baseUrl}/chat/completions`, {
              method: 'POST',
              headers,
              body: JSON.stringify(reqBody),
              signal: ctrl.signal,
            })
          }
        } catch (e) {
          clearTimeout(timer)
          activeBgAiControllers.delete(ctrl)
          return jsonResponse(
            {
              ok: false,
              error: `连接模型服务超时或失败（请确认 Ollama 正在运行）：${e instanceof Error ? e.message : String(e)}`,
            },
            502
          )
        }

        if (!upstream.ok || !upstream.body) {
          clearTimeout(timer)
          activeBgAiControllers.delete(ctrl)
          const text = await upstream.text().catch(() => '')
          return jsonResponse(
            { ok: false, error: `AI 模型流式调用失败 (HTTP ${upstream.status})：${text.slice(0, 260)}` },
            upstream.status || 502
          )
        }

        const reader = upstream.body.getReader()
        const encoder = new TextEncoder()
        const decoder = new TextDecoder()

        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            let buffer = ''
            let resolvedModel = model
            const startedAt = Date.now()
            let firstTokenAt: number | null = null
            let promptTokens: number | undefined
            let evalTokens: number | undefined
            let tokensPerSec: number | undefined
            let ollamaTotalMs: number | undefined
            const emit = (obj: Record<string, unknown>) => {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`))
            }
            try {
              while (true) {
                const { value, done } = await reader.read()
                if (done) break
                buffer += decoder.decode(value, { stream: true })
                const lines = buffer.split('\n')
                buffer = lines.pop() ?? ''
                for (const rawLine of lines) {
                  const line = rawLine.trim()
                  if (!line) continue
                  if (isOllamaProvider) {
                    try {
                      const obj = JSON.parse(line) as {
                        message?: { content?: string }
                        model?: string
                        done?: boolean
                        prompt_eval_count?: number
                        eval_count?: number
                        eval_duration?: number
                        total_duration?: number
                      }
                      if (obj.model) resolvedModel = obj.model
                      if (obj.message?.content) {
                        if (firstTokenAt === null) firstTokenAt = Date.now()
                        emit({ delta: obj.message.content })
                      }
                      if (obj.done) {
                        if (typeof obj.prompt_eval_count === 'number') {
                          promptTokens = obj.prompt_eval_count
                        }
                        if (typeof obj.eval_count === 'number') {
                          evalTokens = obj.eval_count
                        }
                        if (
                          typeof obj.eval_count === 'number' &&
                          typeof obj.eval_duration === 'number' &&
                          obj.eval_duration > 0
                        ) {
                          tokensPerSec =
                            Math.round((obj.eval_count / (obj.eval_duration / 1e9)) * 10) / 10
                        }
                        if (typeof obj.total_duration === 'number' && obj.total_duration > 0) {
                          ollamaTotalMs = Math.round(obj.total_duration / 1e6)
                        }
                      }
                    } catch {
                      // ignore partial line
                    }
                  } else if (line.startsWith('data:')) {
                    const payloadStr = line.slice(5).trim()
                    if (!payloadStr || payloadStr === '[DONE]') continue
                    try {
                      const obj = JSON.parse(payloadStr) as {
                        choices?: Array<{ delta?: { content?: string } }>
                        model?: string
                        usage?: { prompt_tokens?: number; completion_tokens?: number }
                      }
                      if (obj.model) resolvedModel = obj.model
                      if (obj.usage) {
                        if (typeof obj.usage.prompt_tokens === 'number') {
                          promptTokens = obj.usage.prompt_tokens
                        }
                        if (typeof obj.usage.completion_tokens === 'number') {
                          evalTokens = obj.usage.completion_tokens
                        }
                      }
                      const delta = obj.choices?.[0]?.delta?.content
                      if (delta) {
                        if (firstTokenAt === null) firstTokenAt = Date.now()
                        emit({ delta })
                      }
                    } catch {
                      // ignore
                    }
                  }
                }
              }
              const totalMs = ollamaTotalMs ?? Math.max(1, Date.now() - startedAt)
              const ttftMs = firstTokenAt !== null ? Math.max(1, firstTokenAt - startedAt) : undefined
              if (!tokensPerSec && evalTokens && totalMs > 0) {
                const genMs = Math.max(100, totalMs - (ttftMs ?? 0))
                tokensPerSec = Math.round((evalTokens / (genMs / 1000)) * 10) / 10
              }
              emit({
                done: true,
                model: resolvedModel,
                metrics: {
                  totalMs,
                  ...(ttftMs !== undefined ? { ttftMs } : {}),
                  ...(promptTokens !== undefined ? { promptTokens } : {}),
                  ...(evalTokens !== undefined ? { evalTokens } : {}),
                  ...(tokensPerSec !== undefined ? { tokensPerSec } : {}),
                  ...(Boolean(payload.think) ? { think: true } : {}),
                },
              })
            } catch (err) {
              if (!ctrl.signal.aborted) {
                emit({ error: err instanceof Error ? err.message : String(err) })
              }
            } finally {
              clearTimeout(timer)
              activeBgAiControllers.delete(ctrl)
              controller.close()
            }
          },
          cancel() {
            ctrl.abort()
            clearTimeout(timer)
            activeBgAiControllers.delete(ctrl)
            void reader.cancel().catch(() => {})
          },
        })

        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          },
        })
      }

      if (pathname === '/api/ai/chat') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const isBackground = req.headers.get('x-echolab-priority') === 'background'
        // Preempt any stale background request before starting so Ollama's -np 1 slot never piles up
        preemptBackgroundAiRequests()

        const ctrl = new AbortController()
        if (isBackground) activeBgAiControllers.add(ctrl)
        const timer = setTimeout(() => ctrl.abort(), isBackground ? 90000 : 120000)
        req.signal.addEventListener('abort', () => ctrl.abort())
        try {
          const payload = await readJsonBody(req)
          const baseUrl = normalizeBaseUrl(payload.baseUrl as string | undefined)
          const model = String(payload.model || 'qwen3.5:9b').trim()
          const messages = Array.isArray(payload.messages) ? payload.messages : []
          if (!model || messages.length === 0) {
            return jsonResponse({ ok: false, error: '缺少模型名称或提示词消息' }, 400)
          }

          const isOllamaProvider =
            payload.provider === 'ollama' || /127\.0\.0\.1:11434|localhost:11434|host\.docker\.internal:11434/i.test(baseUrl)
          const isThinkingModel = /qwen3|deepseek-r1|qwq/i.test(model)
          const maxTokens = Math.max(200, Math.min(1536, Math.round(Number(payload.maxTokens) || 768)))

          if (isOllamaProvider) {
            const ollamaOrigin = baseUrl.replace(/\/v1$/i, '')
            // Stream internally so aborting `ctrl` immediately cancels Metal GPU generation in Ollama
            const nativeBody: Record<string, unknown> = {
              model,
              messages,
              stream: true,
              keep_alive: '30m',
              options: {
                temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
                num_predict: maxTokens,
              },
            }
            if (isThinkingModel) nativeBody.think = Boolean(payload.think)
            if (payload.jsonMode) nativeBody.format = 'json'
            const upstream = await fetch(`${ollamaOrigin}/api/chat`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(nativeBody),
              signal: ctrl.signal,
            })
            if (!upstream.ok || !upstream.body) {
              const text = await upstream.text().catch(() => '')
              return jsonResponse(
                { ok: false, error: `Ollama 模型调用失败 (HTTP ${upstream.status})：${text.slice(0, 260)}` },
                upstream.status || 502
              )
            }
            const reader = upstream.body.getReader()
            const onAbortCancelReader = () => {
              void reader.cancel().catch(() => {})
            }
            ctrl.signal.addEventListener('abort', onAbortCancelReader, { once: true })
            const decoder = new TextDecoder()
            let buf = ''
            let content = ''
            let resolvedModel = model
            try {
              while (true) {
                if (ctrl.signal.aborted) {
                  await reader.cancel().catch(() => {})
                  return jsonResponse({ ok: false, error: '请求已取消或被前台任务抢占' }, 499)
                }
                const { value, done } = await reader.read()
                if (done) break
                buf += decoder.decode(value, { stream: true })
                const lines = buf.split('\n')
                buf = lines.pop() ?? ''
                for (const line of lines) {
                  const trimmed = line.trim()
                  if (!trimmed) continue
                  try {
                    const obj = JSON.parse(trimmed) as {
                      message?: { content?: string }
                      model?: string
                    }
                    if (obj.model) resolvedModel = obj.model
                    if (obj.message?.content) content += obj.message.content
                  } catch {
                    // ignore partial line
                  }
                }
              }
              if (buf.trim()) {
                try {
                  const obj = JSON.parse(buf.trim()) as {
                    message?: { content?: string }
                    model?: string
                  }
                  if (obj.model) resolvedModel = obj.model
                  if (obj.message?.content) content += obj.message.content
                } catch {
                  // ignore
                }
              }
            } finally {
              ctrl.signal.removeEventListener('abort', onAbortCancelReader)
              reader.releaseLock()
            }
            return jsonResponse({
              ok: true,
              content,
              model: resolvedModel,
            })
          }

          const headers: Record<string, string> = { 'Content-Type': 'application/json' }
          if (payload.apiKey) headers.Authorization = `Bearer ${String(payload.apiKey).trim()}`
          const reqBody: Record<string, unknown> = {
            model,
            messages,
            temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
            max_tokens: maxTokens,
            stream: false,
          }
          if (payload.jsonMode) reqBody.response_format = { type: 'json_object' }
          const upstream = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify(reqBody),
            signal: ctrl.signal,
          })
          if (!upstream.ok) {
            const text = await upstream.text().catch(() => '')
            return jsonResponse(
              { ok: false, error: `AI 模型调用失败 (HTTP ${upstream.status})：${text.slice(0, 260)}` },
              upstream.status
            )
          }
          const json = (await upstream.json()) as {
            choices?: Array<{ message?: { content?: string } }>
            model?: string
          }
          return jsonResponse({
            ok: true,
            content: json.choices?.[0]?.message?.content ?? '',
            model: json.model || model,
          })
        } catch (e) {
          const isAbort = e instanceof Error && e.name === 'AbortError'
          const status = e instanceof HttpError ? e.status : isAbort ? 504 : 502
          return jsonResponse(
            {
              ok: false,
              error: isAbort
                ? '本地模型生成超时或被前台任务抢占，请稍后重试'
                : `连接模型服务超时或失败（请确认 Ollama 正在运行）：${e instanceof Error ? e.message : String(e)}`,
            },
            status
          )
        } finally {
          clearTimeout(timer)
          activeBgAiControllers.delete(ctrl)
        }
      }

      // 7. Layered Extensible Lexicon APIs
      if (pathname === '/api/lexicon') {
        if (req.method !== 'GET') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const state = readLexiconState(rootDir)
        return jsonResponse({
          ok: true,
          packs: state.packs,
          builtinCount: state.builtinCount,
          userCount: state.userEntries.length,
          userEntries: state.userEntries,
        })
      }

      if (pathname === '/api/lexicon/upsert') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const payload = await readJsonBody(req)
        const state = readLexiconState(rootDir)
        const sourceText = String(payload.sourceText || '')
        const entries = Array.isArray(payload.entries)
          ? (payload.entries as Array<{ term?: string; category?: string; zh?: string; en?: string }>)
          : []
        const userMap = new Map<string, StoredUserLexiconEntry>()
        for (const e of state.userEntries) {
          if (e?.term) userMap.set(e.term.trim().toLowerCase(), e)
        }

        let added = 0
        let updated = 0
        let skipped = 0
        const nowIso = new Date().toISOString()

        for (const raw of entries) {
          const term = String(raw?.term || '').trim()
          const zh = String(raw?.zh || '').trim()
          const en = String(raw?.en || '').trim()
          const catRaw = String(raw?.category || 'idiom').toLowerCase()
          const category = ['idiom', 'phrasal', 'tech', 'slang'].includes(catRaw) ? catRaw : 'idiom'

          const check = validateLexiconCandidate({
            term,
            zh,
            sourceText,
            existingTerms: state.builtinTerms,
          })
          if (!check.ok) {
            skipped += 1
            continue
          }

          const key = term.toLowerCase()
          const existing = userMap.get(key)
          if (existing) {
            existing.seenCount = (existing.seenCount || 1) + 1
            if (zh && zh.length > (existing.zh || '').length) existing.zh = zh
            if (en && en.length > (existing.en || '').length) existing.en = en
            updated += 1
          } else {
            userMap.set(key, {
              term,
              category,
              zh,
              en,
              addedAt: nowIso,
              model: String(payload.model || ''),
              sourceVideoId: String(payload.videoId || ''),
              seenCount: 1,
            })
            added += 1
          }
        }

        const nextEntries = Array.from(userMap.values())
        if (added > 0 || updated > 0) writeUserLexicon(state.userPath, nextEntries)
        return jsonResponse({ ok: true, added, updated, skipped, userCount: nextEntries.length })
      }

      if (pathname === '/api/lexicon/delete') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const payload = await readJsonBody(req)
        const term = String(payload.term || '').trim().toLowerCase()
        if (!term) return jsonResponse({ ok: false, error: 'Missing term' }, 400)
        const state = readLexiconState(rootDir)
        const next = state.userEntries.filter((e) => e.term.trim().toLowerCase() !== term)
        writeUserLexicon(state.userPath, next)
        return jsonResponse({ ok: true, userCount: next.length })
      }

      if (pathname === '/api/lexicon/reindex') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const pythonBin = process.env.PYTHON_BIN || resolveBinary('python3') || 'python3'
        const scriptPath = path.resolve(rootDir, 'scripts/reindex_datasets.py')
        const result = await runSubprocess({
          bin: pythonBin,
          args: [scriptPath],
          cwd: rootDir,
          timeoutMs: 45000,
        })
        if (result.timedOut) {
          return jsonResponse({ ok: false, error: '词库全量重扫超时（45s）' }, 504)
        }
        // Re-import refreshed public/data JSONs back into SQLite
        if (fs.existsSync(dataDir)) {
          const catPath = path.join(dataDir, 'videos.json')
          if (fs.existsSync(catPath)) {
            try {
              const cat = JSON.parse(fs.readFileSync(catPath, 'utf-8')) as { videos?: VideoMeta[] }
              for (const meta of cat.videos || []) {
                const dsPath = path.join(dataDir, `${meta.id}.json`)
                if (fs.existsSync(dsPath)) {
                  const ds = JSON.parse(fs.readFileSync(dsPath, 'utf-8')) as VideoDataset
                  store.upsertVideo(meta, ds)
                }
              }
            } catch {
              // ignore
            }
          }
        }
        try {
          const parsed = JSON.parse(result.stdout.trim())
          return jsonResponse(parsed, parsed.ok ? 200 : 500)
        } catch {
          return jsonResponse(
            { ok: false, error: (result.stderr || result.stdout || '重扫失败').slice(-300) },
            500
          )
        }
      }

      // 8. Persistent Edge-TTS Daemon + Disk Cache + Deduplication (/api/tts)
      if (pathname === '/api/tts') {
        if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405)
        const payload = await readJsonBody(req)
        const text = String(payload.text || '').replace(/\s+/g, ' ').trim()
        if (!text || text.length > 1000) {
          return jsonResponse({ ok: false, error: '朗读文本不能为空且需在 1000 字符以内' }, 400)
        }

        const engine = payload.engine === 'openai-compat' ? 'openai-compat' : 'edge-neural'
        const voice =
          engine === 'openai-compat'
            ? String(payload.openaiVoice || 'af_heart').trim()
            : String(payload.voice || 'en-US-AndrewNeural').trim()
        const rate = /^[+-]\d{1,2}%$/.test(String(payload.rate || ''))
          ? String(payload.rate)
          : '+0%'
        const openaiModel = String(payload.openaiModel || 'kokoro').trim()
        const safeBase =
          engine === 'openai-compat'
            ? normalizeBaseUrl(
                String(payload.openaiBaseUrl || 'http://127.0.0.1:8880/v1')
              ).replace(/:\/\/[^/@]+@/, '://')
            : 'edge'

        const cacheDir = path.resolve(rootDir, '.cache/tts')
        fs.mkdirSync(cacheDir, { recursive: true })
        const hash = crypto
          .createHash('sha256')
          .update(`${engine}|${safeBase}|${openaiModel}|${voice}|${rate}|${text}`)
          .digest('hex')
          .slice(0, 24)
        const cacheFile = path.join(cacheDir, `${hash}.mp3`)

        if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).size > 256) {
          return new Response(fs.readFileSync(cacheFile), {
            status: 200,
            headers: { 'Content-Type': 'audio/mpeg', 'X-TTS-Cache': 'HIT' },
          })
        }

        let ttsMode = engine === 'openai-compat' ? 'OPENAI' : 'CLI'
        let pending = inFlightTts.get(hash)
        if (!pending) {
          pending = (async () => {
            if (engine === 'openai-compat') {
              const base = normalizeBaseUrl(
                String(payload.openaiBaseUrl || 'http://127.0.0.1:8880/v1')
              )
              const headers: Record<string, string> = { 'Content-Type': 'application/json' }
              if (payload.openaiApiKey) {
                headers.Authorization = `Bearer ${String(payload.openaiApiKey).trim()}`
              }
              const ctrl = new AbortController()
              const timer = setTimeout(() => ctrl.abort(), 25000)
              try {
                const upstream = await fetch(`${base}/audio/speech`, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify({
                    model: openaiModel,
                    voice,
                    input: text,
                    response_format: 'mp3',
                  }),
                  signal: ctrl.signal,
                })
                if (!upstream.ok) {
                  const errText = await upstream.text().catch(() => '')
                  throw new HttpError(
                    upstream.status,
                    `TTS 接口返回 HTTP ${upstream.status}: ${errText.slice(0, 200)}`
                  )
                }
                const buf = Buffer.from(await upstream.arrayBuffer())
                const tmp = `${cacheFile}.${process.pid}.${Date.now()}.tmp`
                try {
                  fs.writeFileSync(tmp, buf)
                  fs.renameSync(tmp, cacheFile)
                } finally {
                  if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
                }
                return buf
              } finally {
                clearTimeout(timer)
              }
            }

            const daemonPort = await ensureEdgeTtsDaemon()
            if (daemonPort) {
              const ctrl = new AbortController()
              const timer = setTimeout(() => ctrl.abort(), 22000)
              try {
                const upstream = await fetch(`http://127.0.0.1:${daemonPort}/synthesize`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    text,
                    voice,
                    rate,
                    proxy: payload.proxy ? String(payload.proxy).trim() : '',
                  }),
                  signal: ctrl.signal,
                })
                if (upstream.ok) {
                  const buf = Buffer.from(await upstream.arrayBuffer())
                  if (buf.length > 256) {
                    ttsMode = 'DAEMON'
                    const tmp = `${cacheFile}.${process.pid}.${Date.now()}.tmp`
                    try {
                      fs.writeFileSync(tmp, buf)
                      fs.renameSync(tmp, cacheFile)
                    } finally {
                      if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
                    }
                    return buf
                  }
                }
              } catch {
                // fall through to CLI
              } finally {
                clearTimeout(timer)
              }
            }

            const edgeBin = resolveBinary('edge-tts')
            const uvxBin = resolveBinary('uvx')
            if (!edgeBin && !uvxBin) {
              throw new HttpError(503, '未找到 edge-tts 或 uvx，请安装 edge-tts 或切换为浏览器内置语音')
            }
            const tmpFile = `${cacheFile}.${process.pid}.${Date.now()}.mp3`
            const ttsArgs = ['--voice', voice, `--rate=${rate}`, '--text', text, '--write-media', tmpFile]
            if (payload.proxy && String(payload.proxy).trim()) {
              ttsArgs.push('--proxy', String(payload.proxy).trim())
            }
            try {
              const sub = await runSubprocess({
                bin: edgeBin || uvxBin!,
                args: edgeBin ? ttsArgs : ['edge-tts', ...ttsArgs],
                cwd: rootDir,
                timeoutMs: 25000,
              })
              if (sub.timedOut) throw new HttpError(504, 'edge-tts 合成超时')
              if (sub.code !== 0 || !fs.existsSync(tmpFile) || fs.statSync(tmpFile).size <= 256) {
                throw new HttpError(502, sub.stderr.slice(-260) || `edge-tts exit ${sub.code}`)
              }
              fs.renameSync(tmpFile, cacheFile)
              return fs.readFileSync(cacheFile)
            } finally {
              if (fs.existsSync(tmpFile)) {
                try {
                  fs.unlinkSync(tmpFile)
                } catch {
                  // ignore
                }
              }
            }
          })()
          inFlightTts.set(hash, pending)
          pending.finally(() => {
            if (inFlightTts.get(hash) === pending) inFlightTts.delete(hash)
          })
        }

        const mp3 = await pending
        return new Response(new Uint8Array(mp3), {
          status: 200,
          headers: {
            'Content-Type': 'audio/mpeg',
            'X-TTS-Cache': 'MISS',
            'X-TTS-Mode': ttsMode,
          },
        })
      }

      // 9. Static Production / Docker Frontend Hosting (`dist/`)
      if (opts.serveStaticDist && fs.existsSync(distDir)) {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
        const candidate = path.resolve(distDir, rel)
        if (candidate.startsWith(distDir + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate).toLowerCase()
          return new Response(Bun.file(candidate), {
            headers: { 'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream' },
          })
        }
        // SPA fallback for client routes (never for /api/* or /data/*)
        if (!pathname.startsWith('/api/') && !pathname.startsWith('/data/')) {
          const indexFile = path.join(distDir, 'index.html')
          if (fs.existsSync(indexFile)) {
            return new Response(Bun.file(indexFile), {
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            })
          }
        }
      }

      return jsonResponse({ ok: false, error: `Not found: ${pathname}` }, 404)
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500
      return jsonResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }, status)
    }
  }

  return {
    handleRequest,
    shutdown() {
      stopEdgeTtsDaemon()
      store.close()
    },
  }
}

if (import.meta.main) {
  const rootDir = process.cwd()
  const dbPath = process.env.ECHOLAB_DB_PATH || path.resolve(rootDir, 'data/echolab.db')
  const host = process.env.ECHOLAB_HOST || '127.0.0.1'
  const port = Number(process.env.ECHOLAB_PORT || process.env.PORT || '5175')
  const serveStaticDist = process.env.ECHOLAB_SERVE_DIST !== '0'

  const store = new SqliteStore(dbPath)
  const synced = store.syncFromPublicDataDir(path.resolve(rootDir, 'public/data'))
  const app = createEchoLabApp({
    rootDir,
    store,
    dbPathLabel: path.relative(rootDir, dbPath) || dbPath,
    enableTtsDaemon: true,
    serveStaticDist,
  })

  const server = Bun.serve({
    hostname: host,
    port,
    idleTimeout: 120,
    fetch: (req) => app.handleRequest(req),
  })

  console.log(
    `[EchoLab Server] http://${server.hostname}:${server.port} | SQLite: ${dbPath} (migrated ${synced.importedVideos} videos, ${synced.importedProfiles} AI packs)`
  )

  const cleanup = () => {
    server.stop(true)
    app.shutdown()
    process.exit(0)
  }
  process.on('SIGINT', cleanup)
  process.on('SIGTERM', cleanup)
}
