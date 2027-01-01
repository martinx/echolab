const DEFAULT_SERVER = 'http://127.0.0.1:5175'

const serverBadge = document.getElementById('serverBadge')
const serverBadgeText = document.getElementById('serverBadgeText')
const versionPill = document.getElementById('versionPill')
const ambientThumb = document.getElementById('ambientThumb')
const videoCard = document.getElementById('videoCard')
const videoThumb = document.getElementById('videoThumb')
const videoDuration = document.getElementById('videoDuration')
const videoIdTag = document.getElementById('videoIdTag')
const videoTitle = document.getElementById('videoTitle')
const videoByline = document.getElementById('videoByline')
const captionChip = document.getElementById('captionChip')
const chapterChip = document.getElementById('chapterChip')
const categoryChip = document.getElementById('categoryChip')
const videoTagsRow = document.getElementById('videoTagsRow')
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
let probedMeta = null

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

function formatDuration(totalSec) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0))
  if (!sec) return ''
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${m}:${String(s).padStart(2, '0')}`
}

function formatViews(count) {
  const n = Number(count) || 0
  if (n <= 0) return ''
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M 次观看`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K 次观看`
  return `${n} 次观看`
}

function setStatus(text, kind = 'info') {
  statusBox.textContent = text
  statusBox.className = `status-box ${kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : ''}`
  statusBox.classList.remove('hidden')
}

async function checkServerHealth() {
  serverBadgeText.textContent = '检测本地服务…'
  serverBadge.className = 'glass-pill server-pill'
  try {
    const res = await fetch(`${serverUrl}/api/health`)
    if (res.ok) {
      serverBadgeText.textContent = '本地服务在线'
      serverBadge.className = 'glass-pill server-pill ok'
      return true
    }
  } catch {
    // offline
  }
  serverBadgeText.textContent = '未检测到服务'
  serverBadge.className = 'glass-pill server-pill err'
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
        cookiesBadge.className = 'glass-pill cookie-pill ok'
        syncCookiesBtn.textContent = '✓ 已同步登录态（点此重新同步）'
        syncCookiesBtn.classList.add('synced')
        return
      }
    }
  } catch {
    // ignore
  }
  cookiesBadge.textContent = '未同步'
  cookiesBadge.className = 'glass-pill cookie-pill'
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

function applyThumbnail(url) {
  if (!url) return
  if (videoThumb) {
    videoThumb.src = url
  }
  if (ambientThumb) {
    ambientThumb.onload = () => ambientThumb.classList.add('loaded')
    ambientThumb.src = url
  }
}

function renderMetadataPreview(meta) {
  if (!meta) return
  probedMeta = meta
  if (meta.title) {
    videoTitle.textContent = meta.title
    videoTitle.title = meta.title
  }
  if (meta.thumbnailUrl) {
    applyThumbnail(meta.thumbnailUrl)
  }
  const durStr = meta.durationTs || formatDuration(meta.durationSec)
  if (durStr) {
    videoDuration.textContent = durStr
    videoDuration.classList.remove('hidden')
  } else {
    videoDuration.classList.add('hidden')
  }

  const bylineParts = []
  if (meta.channel) bylineParts.push(meta.channel)
  if (meta.publishDate) bylineParts.push(meta.publishDate)
  const viewsStr = formatViews(meta.viewCount)
  if (viewsStr) bylineParts.push(viewsStr)
  videoByline.textContent = bylineParts.length > 0 ? bylineParts.join(' · ') : 'YouTube 当前标签页'
  videoByline.title = videoByline.textContent

  // Caption track status chip
  if (meta.captionType === 'manual-en') {
    captionChip.textContent = 'CC 人工英文字幕'
    captionChip.className = 'chip caption-chip manual'
    captionChip.title = `已检测到人工英文字幕 (${meta.captionLanguage || 'en'})`
    captionChip.classList.remove('hidden')
  } else if (meta.captionType === 'auto-en') {
    captionChip.textContent = 'CC 自动英文字幕'
    captionChip.className = 'chip caption-chip auto'
    captionChip.title = `已检测到自动生成英文字幕 (${meta.captionLanguage || 'en'})`
    captionChip.classList.remove('hidden')
  } else if (meta.captionType === 'other') {
    captionChip.textContent = `CC ${meta.captionLanguage || '字幕'}`
    captionChip.className = 'chip caption-chip auto'
    captionChip.classList.remove('hidden')
  } else if (meta.captionType === 'none') {
    captionChip.textContent = '未检测到字幕'
    captionChip.className = 'chip caption-chip none'
    captionChip.title = '该视频未暴露字幕轨道（可尝试打开播放器 CC 后重试）'
    captionChip.classList.remove('hidden')
  }

  // Chapters count chip
  const chCount = Array.isArray(meta.chapters) ? meta.chapters.length : Number(meta.chapterCount) || 0
  if (chCount >= 2) {
    chapterChip.textContent = `${chCount} 章节`
    chapterChip.title = Array.isArray(meta.chapters)
      ? meta.chapters
          .slice(0, 6)
          .map((c) => `${formatDuration(c.startSec)} ${c.title}`)
          .join('\n')
      : `${chCount} 个官方章节`
    chapterChip.classList.remove('hidden')
  } else {
    chapterChip.classList.add('hidden')
  }

  // Category chip
  if (meta.category) {
    categoryChip.textContent = meta.category
    categoryChip.title = `YouTube 分类：${meta.category}`
    categoryChip.classList.remove('hidden')
  } else {
    categoryChip.classList.add('hidden')
  }

  // Top keywords/tags row
  videoTagsRow.innerHTML = ''
  const tags = Array.isArray(meta.tags) ? meta.tags.filter(Boolean).slice(0, 5) : []
  if (tags.length > 0) {
    for (const tag of tags) {
      const span = document.createElement('span')
      span.className = 'tag-pill'
      span.textContent = `#${tag}`
      span.title = tag
      videoTagsRow.appendChild(span)
    }
    videoTagsRow.classList.remove('hidden')
  } else {
    videoTagsRow.classList.add('hidden')
  }
}

/**
 * Executed in the YouTube page MAIN world (authenticated with the user's own session).
 * Mode:
 *  - 'probe': fast read-only rich metadata extraction for instant popup preview (no caption download)
 *  - 'import': rich metadata + full caption track extraction (JSON3 / VTT / XML / DOM fallback)
 */
async function extractYouTubeInPage(targetVideoId, mode) {
  function decodeHtml(str) {
    const el = document.createElement('textarea')
    el.innerHTML = str
    return el.value
  }

  function formatDur(totalSec) {
    const sec = Math.max(0, Math.round(Number(totalSec) || 0))
    if (!sec) return ''
    const h = Math.floor(sec / 3600)
    const m = Math.floor((sec % 3600) / 60)
    const s = sec % 60
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`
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
    const rx = /^(?:\[)?(\d{1,2}:\d{2}(?::\d{2})?)(?:\])?\s*[-–—:|]?\s*(.{2,90})$/gm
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

  function extractChaptersFromYtInitialData(data) {
    if (!data || typeof data !== 'object') return []
    const found = []
    const seen = new Set()
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 14) return
      if (Array.isArray(node)) {
        for (const item of node) walk(item, depth + 1)
        return
      }
      const ch = node.chapterRenderer || node.macroMarkersListItemRenderer
      if (ch && typeof ch === 'object') {
        const title =
          ch.title?.simpleText ||
          (Array.isArray(ch.title?.runs) ? ch.title.runs.map((r) => r.text || '').join('') : '')
        const ms = Number(ch.timeRangeStartMillis)
        const sec = Number.isFinite(ms)
          ? Math.floor(ms / 1000)
          : (() => {
              const tText =
                ch.timeDescription?.simpleText ||
                (Array.isArray(ch.timeDescription?.runs)
                  ? ch.timeDescription.runs.map((r) => r.text || '').join('')
                  : '')
              const parts = String(tText).trim().split(':').map(Number)
              if (parts.some((n) => !Number.isFinite(n))) return NaN
              return parts.length === 3
                ? parts[0] * 3600 + parts[1] * 60 + parts[2]
                : parts.length === 2
                  ? parts[0] * 60 + parts[1]
                  : NaN
            })()
        const cleanTitle = String(title || '').trim()
        const key = `${sec}:${cleanTitle}`
        if (cleanTitle && Number.isFinite(sec) && !seen.has(key)) {
          seen.add(key)
          found.push({ startSec: sec, title: cleanTitle })
        }
      }
      for (const k of Object.keys(node)) {
        if (k === 'responseContext' || k === 'trackingParams') continue
        walk(node[k], depth + 1)
      }
    }
    try {
      walk(data, 0)
    } catch {
      // ignore traversal issues
    }
    found.sort((a, b) => a.startSec - b.startSec)
    return found.length >= 2 ? found : []
  }

  // 1. Acquire fresh ytInitialPlayerResponse matching targetVideoId (handles YouTube SPA navigation)
  let pr = window.ytInitialPlayerResponse
  let initialData = window.ytInitialData
  if (!pr || pr?.videoDetails?.videoId !== targetVideoId) {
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
    if (!initialData || html.includes(targetVideoId)) {
      const fetchedData =
        extractJsonAfterMarker(html, 'var ytInitialData = ') ||
        extractJsonAfterMarker(html, 'ytInitialData = ')
      if (fetchedData) initialData = fetchedData
    }
  }

  const details = pr?.videoDetails || {}
  const micro = pr?.microformat?.playerMicroformatRenderer || {}

  const title =
    details.title ||
    document.querySelector('h1.ytd-watch-metadata yt-formatted-string')?.textContent?.trim() ||
    document.title.replace(/\s*-\s*YouTube$/i, '').trim() ||
    `YouTube Video ${targetVideoId}`

  const channel =
    details.author ||
    micro.ownerChannelName ||
    document.querySelector('#owner #channel-name a')?.textContent?.trim() ||
    'Speaker'

  const channelUrl =
    micro.ownerProfileUrl ||
    (details.channelId ? `https://www.youtube.com/channel/${details.channelId}` : '') ||
    document.querySelector('#owner #channel-name a')?.href ||
    ''

  const videoEl = document.querySelector('video')
  const durationSec = Math.round(
    Number(details.lengthSeconds) ||
      Number(micro.lengthSeconds) ||
      (videoEl && Number.isFinite(videoEl.duration) ? videoEl.duration : 0) ||
      0
  )

  const rawPublish =
    micro.publishDate ||
    micro.uploadDate ||
    document.querySelector('meta[itemprop="datePublished"]')?.getAttribute('content') ||
    ''
  const publishDate = rawPublish ? String(rawPublish).slice(0, 10) : ''

  const viewCount = Number(details.viewCount || micro.viewCount || 0) || 0
  const category = String(micro.category || '').trim()

  const thumbs = Array.isArray(details.thumbnail?.thumbnails) ? details.thumbnail.thumbnails : []
  const bestThumb =
    [...thumbs]
      .filter((t) => t?.url)
      .sort((a, b) => (Number(b.width) || 0) - (Number(a.width) || 0))[0]?.url ||
    `https://i.ytimg.com/vi/${targetVideoId}/hqdefault.jpg`

  const rawDesc = String(details.shortDescription || micro.description?.simpleText || '').trim()
  const description = rawDesc.slice(0, 1200)

  const rawKeywords = Array.isArray(details.keywords) ? details.keywords : []
  const tags = []
  const seenTag = new Set()
  for (const kw of rawKeywords) {
    const clean = String(kw || '').trim()
    if (clean.length < 2 || clean.length > 32) continue
    const lower = clean.toLowerCase()
    if (seenTag.has(lower)) continue
    seenTag.add(lower)
    tags.push(clean)
    if (tags.length >= 12) break
  }

  // Prefer official YouTube chapter markers, fallback to description timestamp parsing
  let chapters = extractChaptersFromYtInitialData(initialData)
  if (chapters.length < 2) {
    chapters = parseChaptersFromDescription(rawDesc)
  }

  // 2. Inspect caption tracks (prefer human English over auto-generated English)
  const tracks = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []
  const scoreTrack = (t) => {
    const lang = String(t.languageCode || '').toLowerCase()
    const isAsr = t.kind === 'asr'
    if (lang === 'en' && !isAsr) return 0
    if (lang.startsWith('en') && !isAsr) return 1
    if (lang === 'en' && isAsr) return 2
    if (lang.startsWith('en')) return 3
    return 10
  }
  const sortedTracks = Array.isArray(tracks)
    ? [...tracks].sort((a, b) => scoreTrack(a) - scoreTrack(b))
    : []
  const chosen = sortedTracks[0] || null

  let captionType = 'none'
  let captionLanguage = ''
  if (chosen) {
    const lang = String(chosen.languageCode || '').toLowerCase()
    captionLanguage = String(chosen.languageCode || '')
    if (lang.startsWith('en')) {
      captionType = chosen.kind === 'asr' ? 'auto-en' : 'manual-en'
    } else {
      captionType = 'other'
    }
  }

  const baseMeta = {
    ok: true,
    youtubeId: targetVideoId,
    title,
    speakers: channel,
    channel,
    channelUrl,
    durationSec,
    durationTs: formatDur(durationSec),
    publishDate,
    viewCount,
    category,
    thumbnailUrl: bestThumb,
    description,
    tags,
    chapters,
    chapterCount: chapters.length,
    captionType,
    captionLanguage,
  }

  if (mode === 'probe') {
    return baseMeta
  }

  // 3. Full import mode: download best caption track
  if (!chosen) {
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
          ...baseMeta,
          captionType: 'dom',
          rawTranscript: lines.join('\n'),
        }
      }
    }
    return {
      ok: false,
      error: '该视频未提供可用英文字幕轨道（请确认视频本身包含 CC 字幕，或刷新页面后重试）。',
    }
  }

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
        const start = Math.round(Number(ev.tStartMs) || 0) / 1000
        const dur = Math.max(0.25, Math.round(Number(ev.dDurationMs) || 2500) / 1000)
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
    ...baseMeta,
    cues,
    rawTranscript,
  }
}

async function probeActiveTabMetadata() {
  if (!activeTab?.id || !activeVideoId) return
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      world: 'MAIN',
      func: extractYouTubeInPage,
      args: [activeVideoId, 'probe'],
    })
    const meta = res?.[0]?.result
    if (meta?.ok) {
      renderMetadataPreview(meta)
    }
  } catch {
    // Non-fatal: fallback title & thumbnail already rendered
  }
}

async function init() {
  try {
    const manifest = chrome.runtime.getManifest()
    if (versionPill && manifest?.version) {
      versionPill.textContent = `v${manifest.version}`
    }
  } catch {
    // ignore outside extension context
  }

  const stored = await chrome.storage.local.get(['echolabServerUrl'])
  if (stored.echolabServerUrl) {
    serverUrl = String(stored.echolabServerUrl).replace(/\/+$/, '')
  }
  serverUrlInput.value = serverUrl

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  activeTab = tab || null
  activeVideoId = tab?.url ? extractVideoIdFromUrl(tab.url) : ''

  if (activeVideoId) {
    videoCard.classList.remove('hidden')
    videoIdTag.textContent = activeVideoId
    videoTitle.textContent = (tab.title || '').replace(/\s*-\s*YouTube$/i, '').trim() || activeVideoId
    videoByline.textContent = '正在采集视频元数据…'
    applyThumbnail(`https://i.ytimg.com/vi/${activeVideoId}/hqdefault.jpg`)
    // Kick off instant metadata probe in parallel with server health check
    void probeActiveTabMetadata()
  } else {
    notYoutubeBox.classList.remove('hidden')
    sendBtn.disabled = true
  }

  const serverOk = await checkServerHealth()
  if (syncCookiesBtn) {
    syncCookiesBtn.disabled = !serverOk
  }
  if (serverOk) {
    await checkCookiesStatus()
  }

  if (activeVideoId) {
    sendBtn.disabled = !serverOk
    if (!serverOk) {
      setStatus(`未连接到 EchoLab (${serverUrl})，请确认已运行 bun run dev 或 Docker 容器。`, 'err')
    }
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
    setStatus('正在请求浏览器授权读取 YouTube 登录态（仅发往本机 EchoLab）…')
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
      setStatus(`已读取 ${cookies.length} 条 YouTube 登录态，正在写入本机 EchoLab…`)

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
  setStatus('正在提取完整元数据、官方章节与英文字幕…')

  try {
    const execResults = await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      world: 'MAIN',
      func: extractYouTubeInPage,
      args: [activeVideoId, 'import'],
    })
    const extracted = execResults?.[0]?.result
    if (!extracted || !extracted.ok) {
      setStatus(extracted?.error || '未能从当前页面提取字幕，请刷新 YouTube 页面后再试。', 'err')
      sendBtn.disabled = false
      return
    }

    renderMetadataPreview(extracted)
    setStatus(`已提取 ${extracted.cues?.length || '全部'} 条字幕与元数据，正在导入 EchoLab 本地库…`)

    const res = await fetch(`${serverUrl}/api/import-transcript`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        youtubeId: extracted.youtubeId,
        title: extracted.title,
        speakers: extracted.speakers,
        channel: extracted.channel,
        channelUrl: extracted.channelUrl,
        durationSec: extracted.durationSec,
        publishDate: extracted.publishDate,
        viewCount: extracted.viewCount,
        category: extracted.category,
        thumbnailUrl: extracted.thumbnailUrl,
        description: extracted.description,
        captionType: extracted.captionType,
        captionLanguage: extracted.captionLanguage,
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
    const chCount = extracted.chapters?.length ?? 0
    const chText = chCount >= 2 ? `、${chCount} 章节` : ''
    setStatus(`导入成功！共 ${segCount} 句${chText}、命中 ${exprCount} 个习语，正在打开 EchoLab…`, 'ok')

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
