const DEFAULT_SERVER = 'http://127.0.0.1:5175'

const serverBadge = document.getElementById('serverBadge')
const videoCard = document.getElementById('videoCard')
const videoIdTag = document.getElementById('videoIdTag')
const videoChannel = document.getElementById('videoChannel')
const videoTitle = document.getElementById('videoTitle')
const notYoutubeBox = document.getElementById('notYoutubeBox')
const sendBtn = document.getElementById('sendBtn')
const openStudioBtn = document.getElementById('openStudioBtn')
const syncCookiesBtn = document.getElementById('syncCookiesBtn')
const cookiesBadge = document.getElementById('cookiesBadge')
const statusBox = document.getElementById('statusBox')
const serverUrlInput = document.getElementById('serverUrlInput')
const saveServerBtn = document.getElementById('saveServerBtn')

let activeTab = null
let activeVideoId = ''
let serverUrl = DEFAULT_SERVER

function extractVideoIdFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl)
    if (!/(^|\.)youtube\.com$|youtu\.be$/i.test(u.hostname)) return ''
    if (u.hostname.includes('youtu.be')) {
      const seg = u.pathname.replace(/^\/+/, '').split('/')[0]
      return /^[A-Za-z0-9_-]{11}$/.test(seg) ? seg : ''
    }
    const v = u.searchParams.get('v')
    if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v
    const m = u.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})/)
    return m ? m[1] : ''
  } catch {
    return ''
  }
}

function setStatus(text, kind = 'info') {
  statusBox.textContent = text
  statusBox.className = `status-box ${kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : ''}`
  statusBox.classList.remove('hidden')
}

async function checkServerHealth() {
  serverBadge.textContent = '检测本地服务...'
  serverBadge.className = 'server-pill'
  try {
    const res = await fetch(`${serverUrl}/api/health`)
    if (res.ok) {
      serverBadge.textContent = '本地服务在线'
      serverBadge.className = 'server-pill ok'
      return true
    }
  } catch {
    // offline
  }
  serverBadge.textContent = '未检测到本地服务'
  serverBadge.className = 'server-pill err'
  return false
}

async function checkCookiesStatus() {
  if (!cookiesBadge || !syncCookiesBtn) return
  try {
    const res = await fetch(`${serverUrl}/api/settings/cookies-status`)
    if (res.ok) {
      const data = await res.json()
      if (data?.configured) {
        cookiesBadge.textContent = '已同步'
        cookiesBadge.className = 'cookie-pill ok'
        syncCookiesBtn.textContent = '✓ 已同步登录态（点此重新同步）'
        syncCookiesBtn.classList.add('synced')
        return
      }
    }
  } catch {
    // ignore
  }
  cookiesBadge.textContent = '未同步'
  cookiesBadge.className = 'cookie-pill'
  syncCookiesBtn.textContent = '一键同步 YouTube 登录态到本机'
  syncCookiesBtn.classList.remove('synced')
}

function formatNetscapeCookies(cookies) {
  const lines = [
    '# Netscape HTTP Cookie File',
    '# Synced directly by EchoLab Companion to local EchoLab Studio (never leaves your machine)',
  ]
  for (const c of cookies) {
    const domain = String(c.domain || '')
    if (!domain) continue
    const includeSubdomains = domain.startsWith('.') ? 'TRUE' : 'FALSE'
    const path = c.path || '/'
    const secure = c.secure ? 'TRUE' : 'FALSE'
    const expiry = c.expirationDate ? String(Math.floor(c.expirationDate)) : '0'
    const name = String(c.name || '')
    const value = String(c.value || '')
    lines.push(`${domain}\t${includeSubdomains}\t${path}\t${secure}\t${expiry}\t${name}\t${value}`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * Executed in the YouTube page MAIN world (already authenticated with the user's own session!).
 * Reads ytInitialPlayerResponse (or re-fetches watch HTML with credentials: include on SPA nav),
 * picks the best English caption track, downloads json3/vtt captions, and extracts chapters.
 */
async function extractYouTubeTranscriptInPage(targetVideoId) {
  function decodeHtml(str) {
    const el = document.createElement('textarea')
    el.innerHTML = str
    return el.value
  }

  function extractJsonAfterMarker(html, marker) {
    const idx = html.indexOf(marker)
    if (idx === -1) return null
    const start = html.indexOf('{', idx + marker.length)
    if (start === -1) return null
    let depth = 0
    let inStr = false
    let esc = false
    for (let i = start; i < html.length; i++) {
      const ch = html[i]
      if (inStr) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') inStr = false
      } else {
        if (ch === '"') inStr = true
        else if (ch === '{') depth++
        else if (ch === '}') {
          depth--
          if (depth === 0) {
            try {
              return JSON.parse(html.slice(start, i + 1))
            } catch {
              return null
            }
          }
        }
      }
    }
    return null
  }

  function parseChaptersFromDescription(desc) {
    if (!desc) return []
    const chapters = []
    const rx = /^(?:\[)?(\d{1,2}:\d{2}(?::\d{2})?)(?:\])?\s*[-–—:]?\s*(.{2,80})$/gm
    let m
    while ((m = rx.exec(desc)) !== null) {
      const parts = m[1].split(':').map(Number)
      const sec =
        parts.length === 3
          ? parts[0] * 3600 + parts[1] * 60 + parts[2]
          : parts[0] * 60 + parts[1]
      const title = m[2].trim()
      if (Number.isFinite(sec) && title) {
        chapters.push({ startSec: sec, title })
      }
    }
    return chapters.length >= 2 ? chapters : []
  }

  // 1. Get fresh playerResponse matching targetVideoId (handles YouTube SPA navigation cleanly!)
  let pr = window.ytInitialPlayerResponse
  if (!pr || pr?.videoDetails?.videoId !== targetVideoId) {
    // Try live movie_player API first (instant, zero extra request)
    try {
      const mp = document.getElementById('movie_player')
      if (mp && typeof mp.getPlayerResponse === 'function') {
        const livePr = mp.getPlayerResponse()
        if (livePr?.videoDetails?.videoId === targetVideoId) {
          pr = livePr
        }
      }
    } catch {
      // ignore
    }
  }
  if (!pr || pr?.videoDetails?.videoId !== targetVideoId) {
    const htmlRes = await fetch(`https://www.youtube.com/watch?v=${targetVideoId}`, {
      credentials: 'include',
    })
    const html = await htmlRes.text()
    pr =
      extractJsonAfterMarker(html, 'var ytInitialPlayerResponse = ') ||
      extractJsonAfterMarker(html, 'ytInitialPlayerResponse = ')
  }

  const details = pr?.videoDetails || {}
  const title =
    details.title ||
    document.querySelector('h1.ytd-watch-metadata yt-formatted-string')?.textContent?.trim() ||
    document.title.replace(/\s*-\s*YouTube$/i, '').trim() ||
    `YouTube Video ${targetVideoId}`
  const speakers =
    details.author ||
    document.querySelector('#owner #channel-name a')?.textContent?.trim() ||
    'Speaker'
  const tags = Array.isArray(details.keywords) ? details.keywords.slice(0, 12) : []
  const chapters = parseChaptersFromDescription(details.shortDescription || '')

  // 2. Pick best English caption track (prefer human English over auto-generated English)
  const tracks =
    pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []
  if (!Array.isArray(tracks) || tracks.length === 0) {
    // Fallback: check if user already has YouTube's DOM transcript panel open
    const domSegs = Array.from(document.querySelectorAll('ytd-transcript-segment-renderer'))
    if (domSegs.length > 0) {
      const lines = []
      for (const el of domSegs) {
        const ts = el.querySelector('.segment-timestamp')?.textContent?.trim()
        const tx = el.querySelector('.segment-text')?.textContent?.trim()
        if (ts && tx) lines.push(`${ts}\n${tx}`)
      }
      if (lines.length > 0) {
        return {
          ok: true,
          youtubeId: targetVideoId,
          title,
          speakers,
          tags,
          chapters,
          rawTranscript: lines.join('\n'),
        }
      }
    }
    return {
      ok: false,
      error: '该视频未提供可用英文字幕轨道（请确认视频本身包含 CC 字幕，或刷新页面后重试）。',
    }
  }

  const scoreTrack = (t) => {
    const lang = String(t.languageCode || '').toLowerCase()
    const isAsr = t.kind === 'asr'
    if (lang === 'en' && !isAsr) return 0
    if (lang.startsWith('en') && !isAsr) return 1
    if (lang === 'en' && isAsr) return 2
    if (lang.startsWith('en')) return 3
    return 10
  }
  const sortedTracks = [...tracks].sort((a, b) => scoreTrack(a) - scoreTrack(b))
  const chosen = sortedTracks[0]

  // 3. Download caption track as structured JSON3 (exact millisecond timing!), fallback to VTT/XML
  const baseUrl = chosen.baseUrl
  const json3Url = baseUrl.includes('fmt=')
    ? baseUrl.replace(/fmt=[^&]+/, 'fmt=json3')
    : `${baseUrl}&fmt=json3`

  let cues = []
  let rawTranscript = ''

  try {
    const capRes = await fetch(json3Url, { credentials: 'include' })
    const capText = await capRes.text()
    if (capText.trim().startsWith('{')) {
      const data = JSON.parse(capText)
      for (const ev of data.events || []) {
        if (!Array.isArray(ev.segs)) continue
        const text = ev.segs
          .map((s) => s.utf8 || '')
          .join('')
          .replace(/\s+/g, ' ')
          .trim()
        if (!text || text === '\n') continue
        const start = Math.round((Number(ev.tStartMs) || 0)) / 1000
        const dur = Math.max(0.25, Math.round((Number(ev.dDurationMs) || 2500)) / 1000)
        cues.push({
          start,
          end: Math.round((start + dur) * 1000) / 1000,
          text: decodeHtml(text),
        })
      }
    }
  } catch {
    // try VTT fallback below
  }

  if (cues.length === 0) {
    const vttUrl = baseUrl.includes('fmt=')
      ? baseUrl.replace(/fmt=[^&]+/, 'fmt=vtt')
      : `${baseUrl}&fmt=vtt`
    const vttRes = await fetch(vttUrl, { credentials: 'include' })
    const vttText = await vttRes.text()
    if (vttText.includes('-->')) {
      rawTranscript = vttText
    } else if (vttText.includes('<text')) {
      // Timedtext XML fallback
      const doc = new DOMParser().parseFromString(vttText, 'text/xml')
      const nodes = Array.from(doc.querySelectorAll('text'))
      for (const n of nodes) {
        const start = parseFloat(n.getAttribute('start') || '0') || 0
        const dur = parseFloat(n.getAttribute('dur') || '2.5') || 2.5
        const txt = decodeHtml(n.textContent || '')
          .replace(/\s+/g, ' ')
          .trim()
        if (txt) {
          cues.push({ start, end: Math.round((start + dur) * 1000) / 1000, text: txt })
        }
      }
    }
  }

  if (cues.length === 0 && !rawTranscript) {
    return {
      ok: false,
      error: '字幕轨道内容为空，请点击播放器右下角 CC 确认有字幕后重试。',
    }
  }

  return {
    ok: true,
    youtubeId: targetVideoId,
    title,
    speakers,
    tags,
    chapters,
    cues,
    rawTranscript,
  }
}

async function init() {
  const stored = await chrome.storage.local.get(['echolabServerUrl'])
  if (stored.echolabServerUrl) {
    serverUrl = String(stored.echolabServerUrl).replace(/\/+$/, '')
  }
  serverUrlInput.value = serverUrl

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  activeTab = tab || null
  activeVideoId = tab?.url ? extractVideoIdFromUrl(tab.url) : ''

  const serverOk = await checkServerHealth()
  if (syncCookiesBtn) {
    syncCookiesBtn.disabled = !serverOk
  }
  if (serverOk) {
    await checkCookiesStatus()
  }

  if (activeVideoId) {
    videoCard.classList.remove('hidden')
    videoIdTag.textContent = activeVideoId
    videoTitle.textContent = (tab.title || '').replace(/\s*-\s*YouTube$/i, '').trim() || activeVideoId
    videoChannel.textContent = 'YouTube 当前标签页'
    sendBtn.disabled = !serverOk
    if (!serverOk) {
      setStatus(`未连接到 EchoLab (${serverUrl})，请确认已运行 bun run dev 或 Docker 容器。`, 'err')
    }
  } else {
    notYoutubeBox.classList.remove('hidden')
    sendBtn.disabled = true
  }
}

saveServerBtn.addEventListener('click', async () => {
  const clean = serverUrlInput.value.trim().replace(/\/+$/, '') || DEFAULT_SERVER
  serverUrl = clean
  serverUrlInput.value = clean
  await chrome.storage.local.set({ echolabServerUrl: clean })
  const ok = await checkServerHealth()
  if (activeVideoId) sendBtn.disabled = !ok
  if (syncCookiesBtn) syncCookiesBtn.disabled = !ok
  if (ok) await checkCookiesStatus()
  setStatus(ok ? `已连接 ${clean}` : `无法连接 ${clean}，请检查 EchoLab 是否已启动`, ok ? 'ok' : 'err')
})

if (syncCookiesBtn) {
  syncCookiesBtn.addEventListener('click', async () => {
    syncCookiesBtn.disabled = true
    setStatus('正在请求浏览器授权读取 YouTube 登录态（仅发往本机 EchoLab）...')
    try {
      const granted = await chrome.permissions.request({ permissions: ['cookies'] })
      if (!granted) {
        setStatus('你取消了授权；如需一键缓存离线视频/音频，可随时再点此按钮并选择「允许」。', 'err')
        syncCookiesBtn.disabled = false
        return
      }

      const cookies = await chrome.cookies.getAll({ domain: 'youtube.com' })
      if (!Array.isArray(cookies) || cookies.length === 0) {
        setStatus('当前浏览器未检测到 YouTube Cookie，请先打开 youtube.com 并登录账号后再点同步。', 'err')
        syncCookiesBtn.disabled = false
        return
      }

      const hasAuthCookie = cookies.some((c) =>
        /^(SID|HSID|SSID|APISID|SAPISID|LOGIN_INFO|__Secure-1PSID|__Secure-3PSID)$/.test(c.name)
      )
      if (!hasAuthCookie) {
        setStatus('检测到当前浏览器尚未登录 YouTube 账号，请先登录 youtube.com 后再点同步。', 'err')
        syncCookiesBtn.disabled = false
        return
      }

      const content = formatNetscapeCookies(cookies)
      setStatus(`已读取 ${cookies.length} 条 YouTube 登录态，正在写入本机 EchoLab...`)

      const res = await fetch(`${serverUrl}/api/settings/upload-cookies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.ok) {
        setStatus(data.error || `同步失败 (HTTP ${res.status})`, 'err')
        syncCookiesBtn.disabled = false
        return
      }

      await checkCookiesStatus()
      setStatus(
        `✓ 已同步 ${cookies.length} 条登录态到本机 EchoLab！现在可回到 EchoLab 一键缓存离线视频/音频。`,
        'ok'
      )
    } catch (err) {
      setStatus(`同步出错：${err instanceof Error ? err.message : String(err)}`, 'err')
    } finally {
      syncCookiesBtn.disabled = false
    }
  })
}

openStudioBtn.addEventListener('click', async () => {
  const target = activeVideoId ? `${serverUrl}/?video=${encodeURIComponent(activeVideoId)}` : serverUrl
  await chrome.tabs.create({ url: target })
})

sendBtn.addEventListener('click', async () => {
  if (!activeTab?.id || !activeVideoId) return
  sendBtn.disabled = true
  setStatus('正在从当前 YouTube 页面提取英文字幕与章节...')

  try {
    const execResults = await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      world: 'MAIN',
      func: extractYouTubeTranscriptInPage,
      args: [activeVideoId],
    })
    const extracted = execResults?.[0]?.result
    if (!extracted || !extracted.ok) {
      setStatus(extracted?.error || '未能从当前页面提取字幕，请刷新 YouTube 页面后再试。', 'err')
      sendBtn.disabled = false
      return
    }

    setStatus(`已提取 ${extracted.cues?.length || '全部'} 条字幕，正在导入 EchoLab 本地库...`)

    const res = await fetch(`${serverUrl}/api/import-transcript`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        youtubeId: extracted.youtubeId,
        title: extracted.title,
        speakers: extracted.speakers,
        tags: extracted.tags,
        chapters: extracted.chapters,
        cues: extracted.cues,
        rawTranscript: extracted.rawTranscript,
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.ok) {
      setStatus(data.error || `导入失败 (HTTP ${res.status})`, 'err')
      sendBtn.disabled = false
      return
    }

    const segCount = data.meta?.segmentCount ?? 0
    const exprCount = data.meta?.expressionCount ?? 0
    setStatus(`导入成功！共 ${segCount} 句、命中 ${exprCount} 个习语，正在打开 EchoLab...`, 'ok')

    // Focus existing EchoLab tab if already open, or open a new tab straight to this video
    const targetUrl = `${serverUrl}/?video=${encodeURIComponent(activeVideoId)}`
    const allTabs = await chrome.tabs.query({})
    const existing = allTabs.find((t) => t.url && t.url.startsWith(serverUrl))
    if (existing?.id) {
      await chrome.tabs.update(existing.id, { url: targetUrl, active: true })
    } else {
      await chrome.tabs.create({ url: targetUrl })
    }
  } catch (err) {
    setStatus(`导入出错：${err instanceof Error ? err.message : String(err)}`, 'err')
    sendBtn.disabled = false
  }
})

void init()
