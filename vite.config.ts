import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const LEXICON_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'of', 'in', 'on', 'at', 'to', 'for', 'with',
  'by', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its', 'this',
  'that', 'these', 'those', 'i', 'you', 'he', 'she', 'we', 'they', 'me', 'him', 'her', 'us',
  'them', 'my', 'your', 'his', 'our', 'their', 'so', 'just', 'like', 'very', 'really',
  'actually', 'basically', 'well', 'yeah', 'yes', 'no', 'not', 'then', 'than', 'more', 'some',
  'any', 'all', 'one', 'two', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would',
  'can', 'could', 'should', 'there', 'here', 'when', 'where', 'what', 'which', 'who', 'how',
])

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
  const packs: Array<{ id: string; name: string; description: string; license: string; count: number }> = []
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
  fs.mkdirSync(path.dirname(userPath), { recursive: true })
  const payload = {
    id: 'user-discovered',
    name: 'Local AI Auto-Discovered Lexicon',
    description:
      'Automatically accumulated by your local LLM while studying videos. Ignored by Git so upstream updates never conflict.',
    entries,
  }
  const tmpPath = `${userPath}.tmp`
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8')
  fs.renameSync(tmpPath, userPath)
}

function readJsonBody(req: NodeJS.ReadableStream): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk.toString()
    })
    req.on('end', () => {
      try {
        resolve(body ? (JSON.parse(body) as Record<string, unknown>) : {})
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (s: string) => void }, status: number, data: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(data))
}

function normalizeBaseUrl(raw?: string): string {
  const base = (raw || 'http://127.0.0.1:11434/v1').trim().replace(/\/+$/, '')
  return base || 'http://127.0.0.1:11434/v1'
}

function localApiPlugin(): Plugin {
  return {
    name: 'echolab-local-api',
    configureServer(server) {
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

          const scriptPath = path.resolve(process.cwd(), 'scripts/auto_import.py')
          const args = [scriptPath, urlOrId]
          if (payload.proxy) args.push('--proxy', payload.proxy)
          if (payload.cookies) args.push('--cookies', payload.cookies)
          if (payload.cookiesFile) args.push('--cookies-file', payload.cookiesFile)
          if (payload.sliceSec) args.push('--slice-sec', String(payload.sliceSec))
          if (payload.aiBaseUrl) args.push('--ai-base-url', payload.aiBaseUrl)
          if (payload.aiModel) args.push('--ai-model', payload.aiModel)
          if (payload.aiApiKey) args.push('--ai-api-key', payload.aiApiKey)

          const extraPaths = [
            `${process.env.HOME || ''}/.local/bin`,
            '/opt/homebrew/bin',
            '/usr/local/bin',
          ]
          const mergedPath = [...extraPaths, process.env.PATH || ''].join(':')

          const pythonBin = process.env.PYTHON_BIN || 'python3'
          const child = spawn(pythonBin, args, {
            cwd: process.cwd(),
            env: { ...process.env, PATH: mergedPath },
          })

          let out = ''
          let err = ''
          child.stdout.on('data', (d) => {
            out += d.toString()
          })
          child.stderr.on('data', (d) => {
            err += d.toString()
          })
          child.on('close', (code) => {
            try {
              const parsed = JSON.parse(out.trim())
              sendJson(res, parsed.ok ? 200 : 400, parsed)
            } catch {
              sendJson(res, code === 0 ? 200 : 500, {
                ok: false,
                error: (err || out || '自动导入失败，请检查网络或代理设置').slice(-400),
              })
            }
          })
        } catch (e) {
          sendJson(res, 400, { ok: false, error: String(e) })
        }
      })

      // 2. Local / OpenAI-Compatible AI Model Discovery Endpoint
      server.middlewares.use('/api/ai/models', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const payload = (await readJsonBody(req)) as { baseUrl?: string; apiKey?: string }
          const baseUrl = normalizeBaseUrl(payload.baseUrl)
          const headers: Record<string, string> = {}
          if (payload.apiKey) headers.Authorization = `Bearer ${payload.apiKey.trim()}`

          const ctrl = new AbortController()
          const timer = setTimeout(() => ctrl.abort(), 6000)
          const upstream = await fetch(`${baseUrl}/models`, {
            method: 'GET',
            headers,
            signal: ctrl.signal,
          })
          clearTimeout(timer)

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
          const msg = e instanceof Error ? e.message : String(e)
          sendJson(res, 502, {
            ok: false,
            error: `无法连接本地或云端模型服务（请确认 Ollama 已启动，或检查 Base URL）：${msg}`,
          })
        }
      })

      // 3. Local / OpenAI-Compatible AI Chat Completions Proxy (zero CORS, unified Ollama/Cloud)
      server.middlewares.use('/api/ai/chat', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        try {
          const payload = (await readJsonBody(req)) as {
            baseUrl?: string
            apiKey?: string
            model?: string
            messages?: Array<{ role: string; content: string }>
            temperature?: number
            jsonMode?: boolean
          }

          const baseUrl = normalizeBaseUrl(payload.baseUrl)
          const model = (payload.model || 'qwen2.5:7b').trim()
          const messages = Array.isArray(payload.messages) ? payload.messages : []
          if (!model || messages.length === 0) {
            sendJson(res, 400, { ok: false, error: '缺少模型名称或提示词消息' })
            return
          }

          const isOllamaLocal = /127\.0\.0\.1:11434|localhost:11434/i.test(baseUrl)
          const isThinkingModel = /qwen3|deepseek-r1|qwq/i.test(model)

          const ctrl = new AbortController()
          const timer = setTimeout(() => ctrl.abort(), 120000)

          // For local Ollama Qwen3 / Qwen3.5 thinking models, use native /api/chat with `think: false`
          // so structured JSON responses stay fast (1-3s) instead of burning tokens in hidden reasoning.
          if (isOllamaLocal && isThinkingModel) {
            const ollamaOrigin = baseUrl.replace(/\/v1$/i, '')
            const nativeBody: Record<string, unknown> = {
              model,
              messages,
              stream: false,
              think: false,
              options: {
                temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
              },
            }
            if (payload.jsonMode) {
              nativeBody.format = 'json'
            }
            const upstream = await fetch(`${ollamaOrigin}/api/chat`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(nativeBody),
              signal: ctrl.signal,
            })
            clearTimeout(timer)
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
          if (payload.jsonMode) {
            reqBody.response_format = { type: 'json_object' }
          }

          const upstream = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify(reqBody),
            signal: ctrl.signal,
          })
          clearTimeout(timer)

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
          const content = json.choices?.[0]?.message?.content ?? ''
          sendJson(res, 200, {
            ok: true,
            content,
            model: json.model || model,
          })
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          sendJson(res, 502, {
            ok: false,
            error: `连接模型服务超时或失败（请确认 Ollama 正在运行）：${msg}`,
          })
        }
      })

      // 4. Local Extensible Lexicon API (Layer 1 packs/*.json + gitignored Layer 2 user-discovered.json)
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

          const state = readLexiconState(process.cwd())
          const userMap = new Map<string, StoredUserLexiconEntry>()
          state.userEntries.forEach((e) => userMap.set(e.term.toLowerCase(), e))

          let added = 0
          let updated = 0
          let skipped = 0
          const now = Date.now()

          for (const raw of incoming) {
            const cleaned = String(raw?.term || '')
              .trim()
              .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9'-]+$/g, '')
              .replace(/\s+/g, ' ')
            const zh = String(raw?.zh || '').trim()
            const en = String(raw?.en || '').trim()
            const words = cleaned.toLowerCase().split(/\s+/).filter(Boolean)

            const validLen = cleaned.length >= 3 && cleaned.length <= 42 && /[a-zA-Z]{2,}/.test(cleaned)
            const validWords =
              words.length >= 1 &&
              words.length <= 5 &&
              !words.every((w) => LEXICON_STOPWORDS.has(w)) &&
              !(words.length === 1 && cleaned.length < 4)

            let inSource = true
            if (sourceText.trim()) {
              const rx = new RegExp(`\\b${cleaned.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
              inSource = rx.test(sourceText)
            }

            const key = cleaned.toLowerCase()
            if (!validLen || !validWords || !zh || !inSource || state.builtinTerms.has(key)) {
              skipped++
              continue
            }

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
          sendJson(res, 200, {
            ok: true,
            added,
            updated,
            skipped,
            userCount: nextEntries.length,
          })
        } catch (e) {
          sendJson(res, 400, { ok: false, error: String(e) })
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
          const state = readLexiconState(process.cwd())
          const nextEntries = state.userEntries.filter((e) => e.term.toLowerCase() !== key)
          writeUserLexicon(state.userPath, nextEntries)
          sendJson(res, 200, { ok: true, userCount: nextEntries.length })
        } catch (e) {
          sendJson(res, 400, { ok: false, error: String(e) })
        }
      })

      server.middlewares.use('/api/lexicon/reindex', (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' })
          return
        }
        const scriptPath = path.resolve(process.cwd(), 'scripts/reindex_datasets.py')
        const pythonBin = process.env.PYTHON_BIN || 'python3'
        const child = spawn(pythonBin, [scriptPath], { cwd: process.cwd() })
        let out = ''
        let err = ''
        child.stdout.on('data', (d) => {
          out += d.toString()
        })
        child.stderr.on('data', (d) => {
          err += d.toString()
        })
        child.on('close', (code) => {
          try {
            const parsed = JSON.parse(out.trim())
            sendJson(res, parsed.ok ? 200 : 500, parsed)
          } catch {
            sendJson(res, code === 0 ? 200 : 500, {
              ok: false,
              error: (err || out || '重扫索引失败').slice(-300),
            })
          }
        })
      })

      // 5. Update video metadata (title / speakers / accent / tags) in local public/data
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
              fs.writeFileSync(catPath, JSON.stringify(cat, null, 2), 'utf-8')
            }
          }

          if (fs.existsSync(dsPath)) {
            const ds = JSON.parse(fs.readFileSync(dsPath, 'utf-8')) as Record<string, unknown>
            if (cleanTitle) ds.title = cleanTitle
            if (cleanSpeakers) ds.speakers = cleanSpeakers
            if (cleanAccent) ds.accent = cleanAccent
            fs.writeFileSync(dsPath, JSON.stringify(ds, null, 2), 'utf-8')
          }

          sendJson(res, 200, { ok: true, meta: updatedMeta })
        } catch (e) {
          sendJson(res, 500, { ok: false, error: String(e) })
        }
      })

      // 6. Local Neural TTS Gateway (/api/tts) — Edge Neural TTS & OpenAI/Kokoro-Compatible with disk MP3 cache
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
              : String(payload.voice || 'en-US-AndrewMultilingualNeural').trim()
          const rate = /^[+-]\d{1,2}%$/.test(String(payload.rate || ''))
            ? String(payload.rate)
            : '+0%'
          const openaiModel = String(payload.openaiModel || 'kokoro').trim()

          const cacheDir = path.resolve(process.cwd(), '.cache/tts')
          fs.mkdirSync(cacheDir, { recursive: true })
          const hash = crypto
            .createHash('sha256')
            .update(`${engine}|${openaiModel}|${voice}|${rate}|${text}`)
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

          if (engine === 'openai-compat') {
            const base = normalizeBaseUrl(payload.openaiBaseUrl || 'http://127.0.0.1:8880/v1')
            const headers: Record<string, string> = { 'Content-Type': 'application/json' }
            if (payload.openaiApiKey) {
              headers.Authorization = `Bearer ${payload.openaiApiKey.trim()}`
            }
            const ctrl = new AbortController()
            const timer = setTimeout(() => ctrl.abort(), 25000)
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
            clearTimeout(timer)
            if (!upstream.ok) {
              const errText = await upstream.text().catch(() => '')
              sendJson(res, upstream.status, {
                ok: false,
                error: `TTS 接口返回 HTTP ${upstream.status}: ${errText.slice(0, 200)}`,
              })
              return
            }
            const buf = Buffer.from(await upstream.arrayBuffer())
            const tmp = `${cacheFile}.tmp`
            fs.writeFileSync(tmp, buf)
            fs.renameSync(tmp, cacheFile)
            res.statusCode = 200
            res.setHeader('Content-Type', 'audio/mpeg')
            res.setHeader('X-TTS-Cache', 'MISS')
            res.end(buf)
            return
          }

          // Edge Neural TTS via local `edge-tts` CLI (with `uvx edge-tts` fallback)
          const home = process.env.HOME || ''
          const edgeCandidates = [
            path.join(home, '.local/bin/edge-tts'),
            '/opt/homebrew/bin/edge-tts',
            '/usr/local/bin/edge-tts',
          ]
          const edgeBin = edgeCandidates.find((p) => fs.existsSync(p))
          const extraPaths = [path.join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
          const mergedPath = [...extraPaths, process.env.PATH || ''].join(':')

          const tmpFile = `${cacheFile}.${Date.now()}.mp3`
          const ttsArgs = ['--voice', voice, `--rate=${rate}`, '--text', text, '--write-media', tmpFile]
          if (payload.proxy && String(payload.proxy).trim()) {
            ttsArgs.push('--proxy', String(payload.proxy).trim())
          }

          const cmdBin = edgeBin || 'uvx'
          const cmdArgs = edgeBin ? ttsArgs : ['edge-tts', ...ttsArgs]

          await new Promise<void>((resolve, reject) => {
            const child = spawn(cmdBin, cmdArgs, {
              cwd: process.cwd(),
              env: { ...process.env, PATH: mergedPath },
            })
            let errOut = ''
            const timer = setTimeout(() => {
              child.kill('SIGKILL')
              reject(new Error('edge-tts 合成超时'))
            }, 20000)
            child.stderr.on('data', (d) => {
              errOut += d.toString()
            })
            child.on('error', (err) => {
              clearTimeout(timer)
              reject(err)
            })
            child.on('close', (code) => {
              clearTimeout(timer)
              if (code === 0 && fs.existsSync(tmpFile) && fs.statSync(tmpFile).size > 256) {
                resolve()
              } else {
                reject(new Error(errOut.slice(-260) || `edge-tts exit ${code}`))
              }
            })
          })

          fs.renameSync(tmpFile, cacheFile)
          const mp3 = fs.readFileSync(cacheFile)
          res.statusCode = 200
          res.setHeader('Content-Type', 'audio/mpeg')
          res.setHeader('X-TTS-Cache', 'MISS')
          res.end(mp3)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          sendJson(res, 502, { ok: false, error: `神经语音合成失败：${msg}` })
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
  plugins: [react(), localApiPlugin()],
})
