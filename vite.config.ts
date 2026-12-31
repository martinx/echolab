import { spawn } from 'node:child_process'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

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
    },
  }
}

export default defineConfig({
  plugins: [react(), localApiPlugin()],
})
