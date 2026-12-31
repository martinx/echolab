import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { validateLexiconCandidate } from './src/utils/lexiconValidator'

const MAX_BODY_BYTES = 256 * 1024 // 256 KB request body cap (P2-01)
const MAX_SUBPROCESS_OUTPUT_BYTES = 4 * 1024 * 1024 // 4 MB stdout/stderr cap

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function readJsonBody(req: NodeJS.ReadableStream): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = ''
    let bytes = 0
    let failed = false
    req.on('data', (chunk: Buffer | string) => {
      if (failed) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      bytes += buf.length
      if (bytes > MAX_BODY_BYTES) {
        failed = true
        reject(new HttpError(413, 'Request body exceeds 256 KB limit'))
        return
      }
      body += buf.toString('utf-8')
    })
    req.on('end', () => {
      if (failed) return
      try {
        resolve(body ? (JSON.parse(body) as Record<string, unknown>) : {})
      } catch {
        reject(new HttpError(400, 'Invalid JSON request body'))
      }
    })
    req.on('error', (err) => {
      if (!failed) {
        failed = true
        reject(err)
      }
    })
  })
}

function sendJson(
  res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (s: string) => void },
  status: number,
  data: unknown
) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(data))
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
      // ignore cleanup error
    }
    throw err
  }
}

/** Unified subprocess runner with startup error handling, hard timeout, and output bounds (P1-09). */
function runSubprocess(params: {
  bin: string
  args: string[]
  cwd: string
  env?: NodeJS.ProcessEnv
  timeoutMs: number
}): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(params.bin, params.args, {
      cwd: params.cwd,
      env: params.env || { ...process.env, PATH: buildCrossPlatformPath() },
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false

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
      if (stdout.length < MAX_SUBPROCESS_OUTPUT_BYTES) stdout += d.toString('utf-8')
    })
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < MAX_SUBPROCESS_OUTPUT_BYTES) stderr += d.toString('utf-8')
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
      resolve({ code, stdout, stderr, timedOut })
    })
  })
}

interface StoredUserLexiconEntry {
  term: string
  category: 'idiom' | 'phrasal' | 'tech' | 'slang'
  zh: string
  en: string
  source: 'ai' | 'user'
  model?: string
  seenCount: number
  firstSeenVideo?: string
  updatedAt: number
  whyImportant?: string
}

function readLexiconState(cwd: string) {
  const packsDir = path.resolve(cwd, 'lexicon/packs')
  const userPath = path.resolve(cwd, 'lexicon/user-discovered.json')
  const packs: Array<{
    id: string
    name: string
    description: string
    license: string
    count: number
  }> = []
  const builtinTerms = new Set<string>()

  if (fs.existsSync(packsDir)) {
    for (const file of fs.readdirSync(packsDir).filter((f) => f.endsWith('.json')).sort()) {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(packsDir, file), 'utf-8')) as {
          id?: string
          name?: string
          description?: string
          license?: string
          entries?: Array<{ term?: string }>
        }
        const entries = Array.isArray(raw.entries) ? raw.entries : []
        let uniqueInPack = 0
        for (const e of entries) {
          const t = String(e?.term || '').trim().toLowerCase()
          if (t && !builtinTerms.has(t)) {
            builtinTerms.add(t)
            uniqueInPack++
          }
        }
        packs.push({
          id: raw.id || file.replace(/\.json$/, ''),
          name: raw.name || file,
          description: raw.description || '',
          license: raw.license || 'MIT',
          count: uniqueInPack,
        })
      } catch {
        // skip malformed pack
      }
    }
  }

  let userEntries: StoredUserLexiconEntry[] = []
  if (fs.existsSync(userPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(userPath, 'utf-8')) as {
        entries?: StoredUserLexiconEntry[]
      }
      if (Array.isArray(raw.entries)) userEntries = raw.entries
    } catch {
      userEntries = []
    }
  }

  return { packs, builtinTerms, builtinCount: builtinTerms.size, userPath, userEntries }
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

// Server-side in-flight TTS deduplication (P1-08) & catalog mutex (P0-01)
const inFlightTts = new Map<string, Promise<Buffer>>()
const inFlightWarmup = new Map<string, Promise<{ ok: boolean; error?: string }>>()
let catalogWriteChain: Promise<void> = Promise.resolve()

function withCatalogWriteLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = catalogWriteChain.then(() => fn())
  catalogWriteChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/**
 * Resolve the exact Python interpreter that has `edge_tts` + `aiohttp` installed
 * by reading the `#!` shebang of the `edge-tts` executable (works for uv tool,
 * pipx, brew, venv, pyenv) or falling back to system python3.
 */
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
      // Binary executable (e.g. Windows .exe) or unreadable; fall through
    }
  }
  const py = process.env.PYTHON_BIN || resolveBinary('python3') || resolveBinary('python')
  if (py) {
    const probe = spawnSync(py, ['-c', 'import edge_tts, aiohttp'], { timeout: 2500 })
    if (probe.status === 0) return py
  }
  return null
}

// Persistent Edge-TTS daemon state (eliminates cold Python startup & IPv6 stalls)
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

function ensureEdgeTtsDaemon(cwd: string): Promise<number | null> {
  if (edgeDaemonProc && !edgeDaemonProc.killed && edgeDaemonPort) {
    return Promise.resolve(edgeDaemonPort)
  }
  if (edgeDaemonStarting) return edgeDaemonStarting

  const scriptPath = path.resolve(cwd, 'scripts/tts_daemon.py')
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
      cwd,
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
          // ignore non-JSON line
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

function localApiPlugin(): Plugin {
  return {
    name: 'echolab-local-api',
    configureServer(server) {
      // Pre-warm the persistent Edge-TTS daemon quietly on Vite startup so the very first click is instant
      void ensureEdgeTtsDaemon(process.cwd())
      server.httpServer?.once('close', () => stopEdgeTtsDaemon())
      process.once('exit', () => stopEdgeTtsDaemon())
      // 0. Environment Health Diagnostics Endpoint (P1-11)
      server.middlewares.use('/api/health', async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        const pythonBin = process.env.PYTHON_BIN || resolveBinary('python3') || resolveBinary('python')
        const ytdlpBin = resolveBinary('yt-dlp')
        const uvxBin = resolveBinary('uvx')
        const edgeTtsBin = resolveBinary('edge-tts')

        let ollamaRunning = false
        let ollamaModels: string[] = []
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 1500)
        try {
          const r = await fetch('http://127.0.0.1:11434/api/tags', { signal: ctrl.signal })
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

        sendJson(res, 200, {
          ok: true,
          platform: process.platform,
          capabilities: {
            coreWorkspace: true,
            python: Boolean(pythonBin),
            youtubeImporter: Boolean(pythonBin && (ytdlpBin || uvxBin)),
            neuralTts: Boolean(edgeTtsBin || uvxBin),
            ollama: ollamaRunning,
            ollamaModels,
          },
        })
      })

      // 1. Local YouTube Auto-Import API
      server.middlewares.use('/api/import-youtube', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const payload = (await readJsonBody(req)) as {
            urlOrId?: string
            proxy?: string
            cookies?: string
            cookiesFile?: string
            sliceSec?: number
            aiBaseUrl?: string
            aiModel?: string
            aiApiKey?: string
          }
          const urlOrId = (payload.urlOrId || '').trim()
          if (!urlOrId) {
            sendJson(res, 400, { ok: false, error: '请输入 YouTube 链接或 11 位视频 ID' })
            return
          }

          const pythonBin = process.env.PYTHON_BIN || resolveBinary('python3') || 'python3'
          const scriptPath = path.resolve(process.cwd(), 'scripts/auto_import.py')
          const args = [scriptPath, urlOrId]
          if (payload.proxy) args.push('--proxy', payload.proxy)
          if (payload.cookies) args.push('--cookies', payload.cookies)
          if (payload.cookiesFile) args.push('--cookies-file', payload.cookiesFile)
          if (payload.sliceSec) args.push('--slice-sec', String(payload.sliceSec))
          if (payload.aiBaseUrl) args.push('--ai-base-url', payload.aiBaseUrl)
          if (payload.aiModel) args.push('--ai-model', payload.aiModel)

          // Pass API key strictly via process env, never via CLI argv (P0-02)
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
            cwd: process.cwd(),
            env: childEnv,
            timeoutMs: 180000,
          })

          if (result.timedOut) {
            sendJson(res, 504, { ok: false, error: 'YouTube 自动导入超时（180s），请检查网络或代理配置。' })
            return
          }
          try {
            const parsed = JSON.parse(result.stdout.trim())
            sendJson(res, parsed.ok ? 200 : 400, parsed)
          } catch {
            sendJson(res, result.code === 0 ? 200 : 500, {
              ok: false,
              error: (result.stderr || result.stdout || '自动导入失败，请确认已安装 python3 与 yt-dlp').slice(-400),
            })
          }
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 500
          sendJson(res, status, { ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      })

      // 2. Local / OpenAI-Compatible AI Model Discovery Endpoint
      server.middlewares.use('/api/ai/models', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 8000)
        try {
          const payload = (await readJsonBody(req)) as { baseUrl?: string; apiKey?: string }
          const baseUrl = normalizeBaseUrl(payload.baseUrl)
          const headers: Record<string, string> = {}
          if (payload.apiKey) headers.Authorization = `Bearer ${payload.apiKey.trim()}`

          const upstream = await fetch(`${baseUrl}/models`, {
            method: 'GET',
            headers,
            signal: ctrl.signal,
          })

          if (!upstream.ok) {
            const text = await upstream.text().catch(() => '')
            sendJson(res, upstream.status, {
              ok: false,
              error: `模型服务返回 HTTP ${upstream.status}: ${text.slice(0, 200)}`,
            })
            return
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

          sendJson(res, 200, { ok: true, models })
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 502
          const msg = e instanceof Error ? e.message : String(e)
          sendJson(res, status, {
            ok: false,
            error: `无法连接本地或云端模型服务（请确认 Ollama 已启动，或检查 Base URL）：${msg}`,
          })
        } finally {
          clearTimeout(timer)
        }
      })

      // 3a. Ollama Model Warm-Up Endpoint (eliminates ~11s cold model load into unified memory)
      server.middlewares.use('/api/ai/warmup', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const payload = (await readJsonBody(req)) as {
            provider?: 'ollama' | 'openai-compat'
            baseUrl?: string
            model?: string
            keepAlive?: string
          }
          const baseUrl = normalizeBaseUrl(payload.baseUrl)
          const model = String(payload.model || 'qwen3.5:9b').trim()
          const keepAlive = String(payload.keepAlive || '30m').trim()
          const isOllamaProvider =
            payload.provider === 'ollama' || /127\.0\.0\.1:11434|localhost:11434/i.test(baseUrl)
          if (!isOllamaProvider || !model) {
            sendJson(res, 200, { ok: true, skipped: true })
            return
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
          sendJson(res, out.ok ? 200 : 502, out)
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 500
          sendJson(res, status, { ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      })

      // 3b. End-to-End Streaming AI Chat SSE Endpoint (progressive token rendering, zero feature loss)
      server.middlewares.use('/api/ai/chat/stream', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 120000)
        // NOTE: in Node http, `req` emits 'close' right after body is read; listen on `res` for client disconnect!
        res.on('close', () => {
          if (!res.writableEnded) ctrl.abort()
        })

        const writeSse = (obj: Record<string, unknown>) => {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(obj)}\n\n`)
          }
        }

        try {
          const payload = (await readJsonBody(req)) as {
            provider?: 'ollama' | 'openai-compat'
            baseUrl?: string
            apiKey?: string
            model?: string
            messages?: Array<{ role: string; content: string }>
            temperature?: number
            jsonMode?: boolean
          }

          const baseUrl = normalizeBaseUrl(payload.baseUrl)
          const model = (payload.model || 'qwen3.5:9b').trim()
          const messages = Array.isArray(payload.messages) ? payload.messages : []
          if (!model || messages.length === 0) {
            sendJson(res, 400, { ok: false, error: '缺少模型名称或提示词消息' })
            return
          }

          const isOllamaProvider =
            payload.provider === 'ollama' || /127\.0\.0\.1:11434|localhost:11434/i.test(baseUrl)
          const isThinkingModel = /qwen3|deepseek-r1|qwq/i.test(model)

          let upstream: Response
          let ollamaNativeMode = false

          if (isOllamaProvider) {
            ollamaNativeMode = true
            const ollamaOrigin = baseUrl.replace(/\/v1$/i, '')
            const nativeBody: Record<string, unknown> = {
              model,
              messages,
              stream: true,
              keep_alive: '30m',
              options: {
                temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
              },
            }
            if (isThinkingModel) nativeBody.think = false
            if (payload.jsonMode) nativeBody.format = 'json'

            upstream = await fetch(`${ollamaOrigin}/api/chat`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(nativeBody),
              signal: ctrl.signal,
            })
          } else {
            const headers: Record<string, string> = { 'Content-Type': 'application/json' }
            if (payload.apiKey) headers.Authorization = `Bearer ${payload.apiKey.trim()}`
            const reqBody: Record<string, unknown> = {
              model,
              messages,
              temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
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

          if (!upstream.ok || !upstream.body) {
            const text = await upstream.text().catch(() => '')
            sendJson(res, upstream.status || 502, {
              ok: false,
              error: `AI 模型流式调用失败 (HTTP ${upstream.status})：${text.slice(0, 260)}`,
            })
            return
          }

          res.statusCode = 200
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
          res.setHeader('Cache-Control', 'no-cache, no-transform')
          res.setHeader('Connection', 'keep-alive')

          const reader = upstream.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          let resolvedModel = model

          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split('\n')
            buffer = lines.pop() ?? ''

            for (const rawLine of lines) {
              const line = rawLine.trim()
              if (!line) continue
              if (ollamaNativeMode) {
                try {
                  const obj = JSON.parse(line) as {
                    message?: { content?: string }
                    model?: string
                    done?: boolean
                  }
                  if (obj.model) resolvedModel = obj.model
                  if (obj.message?.content) {
                    writeSse({ delta: obj.message.content })
                  }
                } catch {
                  // ignore malformed partial line
                }
              } else if (line.startsWith('data:')) {
                const payloadStr = line.slice(5).trim()
                if (!payloadStr || payloadStr === '[DONE]') continue
                try {
                  const obj = JSON.parse(payloadStr) as {
                    choices?: Array<{ delta?: { content?: string } }>
                    model?: string
                  }
                  if (obj.model) resolvedModel = obj.model
                  const delta = obj.choices?.[0]?.delta?.content
                  if (delta) writeSse({ delta })
                } catch {
                  // ignore malformed partial line
                }
              }
            }
          }

          writeSse({ done: true, model: resolvedModel })
          if (!res.writableEnded) res.end()
        } catch (e) {
          if (ctrl.signal.aborted) {
            if (!res.writableEnded) res.end()
            return
          }
          const msg = e instanceof Error ? e.message : String(e)
          if (res.headersSent) {
            writeSse({ error: `连接模型服务超时或中断：${msg}` })
            if (!res.writableEnded) res.end()
          } else {
            const status = e instanceof HttpError ? e.status : 502
            sendJson(res, status, {
              ok: false,
              error: `连接模型服务超时或失败（请确认 Ollama 正在运行）：${msg}`,
            })
          }
        } finally {
          clearTimeout(timer)
        }
      })

      // 3c. Local / OpenAI-Compatible AI Chat Completions Proxy (non-streaming JSON endpoints)
      server.middlewares.use('/api/ai/chat', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 120000)
        try {
          const payload = (await readJsonBody(req)) as {
            provider?: 'ollama' | 'openai-compat'
            baseUrl?: string
            apiKey?: string
            model?: string
            messages?: Array<{ role: string; content: string }>
            temperature?: number
            jsonMode?: boolean
          }

          const baseUrl = normalizeBaseUrl(payload.baseUrl)
          const model = (payload.model || 'qwen3.5:9b').trim()
          const messages = Array.isArray(payload.messages) ? payload.messages : []
          if (!model || messages.length === 0) {
            sendJson(res, 400, { ok: false, error: '缺少模型名称或提示词消息' })
            return
          }

          const isOllamaProvider =
            payload.provider === 'ollama' || /127\.0\.0\.1:11434|localhost:11434/i.test(baseUrl)
          const isThinkingModel = /qwen3|deepseek-r1|qwq/i.test(model)

          if (isOllamaProvider) {
            const ollamaOrigin = baseUrl.replace(/\/v1$/i, '')
            const nativeBody: Record<string, unknown> = {
              model,
              messages,
              stream: false,
              keep_alive: '30m',
              options: {
                temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
              },
            }
            if (isThinkingModel) nativeBody.think = false
            if (payload.jsonMode) nativeBody.format = 'json'

            const upstream = await fetch(`${ollamaOrigin}/api/chat`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(nativeBody),
              signal: ctrl.signal,
            })
            if (!upstream.ok) {
              const text = await upstream.text().catch(() => '')
              sendJson(res, upstream.status, {
                ok: false,
                error: `Ollama 模型调用失败 (HTTP ${upstream.status})：${text.slice(0, 260)}`,
              })
              return
            }
            const json = (await upstream.json()) as {
              message?: { content?: string }
              model?: string
            }
            sendJson(res, 200, {
              ok: true,
              content: json.message?.content ?? '',
              model: json.model || model,
            })
            return
          }

          const headers: Record<string, string> = { 'Content-Type': 'application/json' }
          if (payload.apiKey) headers.Authorization = `Bearer ${payload.apiKey.trim()}`

          const reqBody: Record<string, unknown> = {
            model,
            messages,
            temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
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
            sendJson(res, upstream.status, {
              ok: false,
              error: `AI 模型调用失败 (HTTP ${upstream.status})：${text.slice(0, 260)}`,
            })
            return
          }

          const json = (await upstream.json()) as {
            choices?: Array<{ message?: { content?: string } }>
            model?: string
          }
          sendJson(res, 200, {
            ok: true,
            content: json.choices?.[0]?.message?.content ?? '',
            model: json.model || model,
          })
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 502
          const msg = e instanceof Error ? e.message : String(e)
          sendJson(res, status, {
            ok: false,
            error: `连接模型服务超时或失败（请确认 Ollama 正在运行）：${msg}`,
          })
        } finally {
          clearTimeout(timer)
        }
      })

      // 4. Local Extensible Lexicon API (uses shared validateLexiconCandidate from src/utils/lexiconValidator.ts)
      server.middlewares.use('/api/lexicon/upsert', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const payload = (await readJsonBody(req)) as {
            entries?: Array<{
              term?: string
              category?: string
              zh?: string
              en?: string
              whyImportant?: string
            }>
            sourceText?: string
            videoId?: string
            model?: string
          }
          const incoming = Array.isArray(payload.entries) ? payload.entries : []
          const sourceText = String(payload.sourceText || '')
          const videoId = String(payload.videoId || '')
          const model = String(payload.model || 'local-llm')

          const summary = await withCatalogWriteLock(() => {
            const state = readLexiconState(process.cwd())
            const userMap = new Map<string, StoredUserLexiconEntry>()
            state.userEntries.forEach((e) => userMap.set(e.term.toLowerCase(), e))

            let added = 0
            let updated = 0
            let skipped = 0
            const now = Date.now()

            for (const raw of incoming) {
              const check = validateLexiconCandidate(
                { term: raw?.term, zh: raw?.zh },
                sourceText
              )
              if (!check.valid || !check.normalizedTerm) {
                skipped++
                continue
              }
              const cleaned = check.normalizedTerm
              const key = cleaned.toLowerCase()
              if (state.builtinTerms.has(key)) {
                skipped++
                continue
              }

              const zh = String(raw?.zh || '').trim()
              const en = String(raw?.en || '').trim()
              const rawCat = String(raw?.category || 'idiom').toLowerCase()
              const category =
                rawCat === 'idiom' || rawCat === 'phrasal' || rawCat === 'tech' || rawCat === 'slang'
                  ? rawCat
                  : 'idiom'

              const existing = userMap.get(key)
              if (existing) {
                existing.seenCount = (existing.seenCount || 1) + 1
                existing.updatedAt = now
                if (!existing.en && en) existing.en = en
                updated++
              } else {
                userMap.set(key, {
                  term: cleaned,
                  category,
                  zh,
                  en,
                  source: 'ai',
                  model,
                  seenCount: 1,
                  firstSeenVideo: videoId || undefined,
                  updatedAt: now,
                  whyImportant: raw?.whyImportant ? String(raw.whyImportant).trim() : undefined,
                })
                added++
              }
            }

            const nextEntries = Array.from(userMap.values()).sort(
              (a, b) => (b.seenCount || 1) - (a.seenCount || 1) || b.updatedAt - a.updatedAt
            )
            if (added > 0 || updated > 0) {
              writeUserLexicon(state.userPath, nextEntries)
            }
            return { added, updated, skipped, userCount: nextEntries.length }
          })

          sendJson(res, 200, { ok: true, ...summary })
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 400
          sendJson(res, status, { ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      })

      server.middlewares.use('/api/lexicon/delete', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const payload = (await readJsonBody(req)) as { term?: string }
          const key = String(payload.term || '').trim().toLowerCase()
          const userCount = await withCatalogWriteLock(() => {
            const state = readLexiconState(process.cwd())
            const nextEntries = state.userEntries.filter((e) => e.term.toLowerCase() !== key)
            writeUserLexicon(state.userPath, nextEntries)
            return nextEntries.length
          })
          sendJson(res, 200, { ok: true, userCount })
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 400
          sendJson(res, status, { ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      })

      server.middlewares.use('/api/lexicon/reindex', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const pythonBin = process.env.PYTHON_BIN || resolveBinary('python3') || 'python3'
          const scriptPath = path.resolve(process.cwd(), 'scripts/reindex_datasets.py')
          const result = await runSubprocess({
            bin: pythonBin,
            args: [scriptPath],
            cwd: process.cwd(),
            timeoutMs: 45000,
          })
          if (result.timedOut) {
            sendJson(res, 504, { ok: false, error: '重扫视频索引超时（45s）' })
            return
          }
          try {
            const parsed = JSON.parse(result.stdout.trim())
            sendJson(res, parsed.ok ? 200 : 500, parsed)
          } catch {
            sendJson(res, result.code === 0 ? 200 : 500, {
              ok: false,
              error: (result.stderr || result.stdout || '重扫索引失败').slice(-300),
            })
          }
        } catch (e) {
          sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      })

      // 5. Update video metadata atomically with 404 on missing video (P0-01, P1-10)
      server.middlewares.use('/api/videos/update-meta', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const payload = (await readJsonBody(req)) as {
            id?: string
            title?: string
            speakers?: string
            accent?: string
            tags?: string[]
          }
          const id = String(payload.id || '').trim()
          if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) {
            sendJson(res, 400, { ok: false, error: '无效的视频 ID' })
            return
          }

          const result = await withCatalogWriteLock(() => {
            const dataDir = path.resolve(process.cwd(), 'public/data')
            const catPath = path.join(dataDir, 'videos.json')
            const dsPath = path.join(dataDir, `${id}.json`)

            const cleanTitle = String(payload.title || '').trim()
            const cleanSpeakers = String(payload.speakers || '').trim()
            const cleanAccent = String(payload.accent || '').trim()
            const cleanTags = Array.isArray(payload.tags)
              ? payload.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
              : []

            let updatedMeta: Record<string, unknown> | null = null
            if (fs.existsSync(catPath)) {
              const cat = JSON.parse(fs.readFileSync(catPath, 'utf-8')) as {
                videos?: Array<Record<string, unknown>>
              }
              if (Array.isArray(cat.videos)) {
                cat.videos = cat.videos.map((v) => {
                  if (v.id !== id) return v
                  updatedMeta = {
                    ...v,
                    title: cleanTitle || v.title,
                    speakers: cleanSpeakers || v.speakers,
                    accent: cleanAccent || v.accent,
                    tags: cleanTags.length ? cleanTags : v.tags,
                  }
                  return updatedMeta
                })
                if (updatedMeta) {
                  atomicWriteJsonFile(catPath, cat)
                }
              }
            }

            if (!updatedMeta) {
              return null
            }

            if (fs.existsSync(dsPath)) {
              const ds = JSON.parse(fs.readFileSync(dsPath, 'utf-8')) as Record<string, unknown>
              if (cleanTitle) ds.title = cleanTitle
              if (cleanSpeakers) ds.speakers = cleanSpeakers
              if (cleanAccent) ds.accent = cleanAccent
              atomicWriteJsonFile(dsPath, ds)
            }

            return updatedMeta
          })

          if (!result) {
            sendJson(res, 404, { ok: false, error: `未找到视频元数据：${id}` })
            return
          }
          sendJson(res, 200, { ok: true, meta: result })
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 500
          sendJson(res, status, { ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      })

      // 5b. Delete Video from Local Catalog & Dataset Files (/api/videos/delete)
      server.middlewares.use('/api/videos/delete', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const payload = (await readJsonBody(req)) as { id?: string }
          const id = String(payload.id || '').trim()
          if (!/^[A-Za-z0-9_-]{2,64}$/.test(id)) {
            sendJson(res, 400, { ok: false, error: '无效的视频 ID' })
            return
          }
          if (id === 'demo-welcome') {
            sendJson(res, 400, { ok: false, error: '内置 MIT 演练课程不支持删除' })
            return
          }

          const outcome = await withCatalogWriteLock(() => {
            const dataDir = path.resolve(process.cwd(), 'public/data')
            const catPath = path.join(dataDir, 'videos.json')
            const dsPath = path.resolve(dataDir, `${id}.json`)

            if (!dsPath.startsWith(dataDir + path.sep)) {
              throw new HttpError(400, '非法的视频文件路径')
            }

            let found = false
            let remaining: Array<Record<string, unknown>> = []
            if (fs.existsSync(catPath)) {
              const cat = JSON.parse(fs.readFileSync(catPath, 'utf-8')) as {
                videos?: Array<Record<string, unknown>>
              }
              if (Array.isArray(cat.videos)) {
                found = cat.videos.some((v) => v.id === id)
                remaining = cat.videos.filter((v) => v.id !== id)
                if (found) {
                  atomicWriteJsonFile(catPath, { ...cat, videos: remaining })
                }
              }
            }

            const hadDatasetFile = fs.existsSync(dsPath)
            if (hadDatasetFile) {
              fs.unlinkSync(dsPath)
            }

            if (!found && !hadDatasetFile) {
              return null
            }
            return remaining
          })

          if (!outcome) {
            sendJson(res, 404, { ok: false, error: `未找到要删除的视频：${id}` })
            return
          }
          sendJson(res, 200, { ok: true, id, videos: outcome })
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 500
          sendJson(res, status, { ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      })

      // 6. Local Neural TTS Gateway (/api/tts) with provider-isolated cache, in-flight dedup & temp cleanup (P1-08, P1-09)
      server.middlewares.use('/api/tts', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const payload = (await readJsonBody(req)) as {
            text?: string
            engine?: string
            voice?: string
            rate?: string
            proxy?: string
            openaiBaseUrl?: string
            openaiModel?: string
            openaiVoice?: string
            openaiApiKey?: string
          }
          const text = String(payload.text || '').replace(/\s+/g, ' ').trim()
          if (!text || text.length > 1000) {
            sendJson(res, 400, { ok: false, error: '朗读文本不能为空且需在 1000 字符以内' })
            return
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
              ? normalizeBaseUrl(payload.openaiBaseUrl || 'http://127.0.0.1:8880/v1').replace(
                  /:\/\/[^/@]+@/,
                  '://'
                )
              : 'edge'

          const cacheDir = path.resolve(process.cwd(), '.cache/tts')
          fs.mkdirSync(cacheDir, { recursive: true })
          const hash = crypto
            .createHash('sha256')
            .update(`${engine}|${safeBase}|${openaiModel}|${voice}|${rate}|${text}`)
            .digest('hex')
            .slice(0, 24)
          const cacheFile = path.join(cacheDir, `${hash}.mp3`)

          if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).size > 256) {
            res.statusCode = 200
            res.setHeader('Content-Type', 'audio/mpeg')
            res.setHeader('X-TTS-Cache', 'HIT')
            res.end(fs.readFileSync(cacheFile))
            return
          }

          let ttsSourceMode: 'DAEMON' | 'CLI' | 'OPENAI' = engine === 'openai-compat' ? 'OPENAI' : 'CLI'
          let pending = inFlightTts.get(hash)
          if (!pending) {
            pending = (async () => {
              if (engine === 'openai-compat') {
                ttsSourceMode = 'OPENAI'
                const base = normalizeBaseUrl(payload.openaiBaseUrl || 'http://127.0.0.1:8880/v1')
                const headers: Record<string, string> = { 'Content-Type': 'application/json' }
                if (payload.openaiApiKey) {
                  headers.Authorization = `Bearer ${payload.openaiApiKey.trim()}`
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
                    if (fs.existsSync(tmp)) {
                      try {
                        fs.unlinkSync(tmp)
                      } catch {
                        // ignore
                      }
                    }
                  }
                  return buf
                } finally {
                  clearTimeout(timer)
                }
              }

              // Tier 1: Persistent async Edge-TTS daemon (0ms cold start + IPv4-first DNS cache -> ~0.6s vs 12s)
              const daemonPort = await ensureEdgeTtsDaemon(process.cwd())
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
                      ttsSourceMode = 'DAEMON'
                      const tmp = `${cacheFile}.${process.pid}.${Date.now()}.tmp`
                      try {
                        fs.writeFileSync(tmp, buf)
                        fs.renameSync(tmp, cacheFile)
                      } finally {
                        if (fs.existsSync(tmp)) {
                          try {
                            fs.unlinkSync(tmp)
                          } catch {
                            // ignore
                          }
                        }
                      }
                      return buf
                    }
                  }
                } catch {
                  // Fall through to CLI fallback cleanly if daemon call failed
                } finally {
                  clearTimeout(timer)
                }
              }

              // Tier 2 fallback: Edge Neural TTS CLI with guaranteed tmp cleanup in finally
              const edgeBin = resolveBinary('edge-tts')
              const uvxBin = resolveBinary('uvx')
              if (!edgeBin && !uvxBin) {
                throw new HttpError(503, '未找到 edge-tts 或 uvx，请安装 edge-tts 或切换为浏览器内置语音')
              }

              const tmpFile = `${cacheFile}.${process.pid}.${Date.now()}.mp3`
              const ttsArgs = [
                '--voice',
                voice,
                `--rate=${rate}`,
                '--text',
                text,
                '--write-media',
                tmpFile,
              ]
              if (payload.proxy && String(payload.proxy).trim()) {
                ttsArgs.push('--proxy', String(payload.proxy).trim())
              }

              try {
                const sub = await runSubprocess({
                  bin: edgeBin || uvxBin!,
                  args: edgeBin ? ttsArgs : ['edge-tts', ...ttsArgs],
                  cwd: process.cwd(),
                  timeoutMs: 25000,
                })
                if (sub.timedOut) {
                  throw new HttpError(504, 'edge-tts 合成超时')
                }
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
          res.statusCode = 200
          res.setHeader('Content-Type', 'audio/mpeg')
          res.setHeader('X-TTS-Cache', 'MISS')
          res.setHeader('X-TTS-Mode', ttsSourceMode)
          res.end(mp3)
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 502
          const msg = e instanceof Error ? e.message : String(e)
          sendJson(res, status, { ok: false, error: `神经语音合成失败：${msg}` })
        }
      })

      server.middlewares.use('/api/lexicon', (req, res, next) => {
        if (req.url && req.url !== '/' && req.url !== '') {
          next()
          return
        }
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        const state = readLexiconState(process.cwd())
        sendJson(res, 200, {
          ok: true,
          packs: state.packs,
          builtinCount: state.builtinCount,
          userCount: state.userEntries.length,
          userEntries: state.userEntries,
        })
      })
    },
  }
}

export default defineConfig({
  server: {
    host: '127.0.0.1',
  },
  plugins: [react(), localApiPlugin()],
})
