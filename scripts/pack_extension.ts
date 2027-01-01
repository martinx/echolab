#!/usr/bin/env bun
/**
 * Assemble all Chrome Web Store, Microsoft Edge Add-ons, and GitHub Release assets
 * into release/extension/ (isolated from Vite's dist/ so `bun run build` never wipes them).
 *
 * Usage:
 *   bun run pack:extension                 # pack current manifest version
 *   bun run pack:extension --bump patch    # bump 1.1.0 -> 1.1.1 and pack
 *   bun run pack:extension --bump minor    # bump 1.1.0 -> 1.2.0 and pack
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const rootDir = path.resolve(import.meta.dir, '..')
const extDir = path.join(rootDir, 'extension')
const outDir = path.join(rootDir, 'release', 'extension')

const manifestPath = path.join(extDir, 'manifest.json')
if (!fs.existsSync(manifestPath)) {
  console.error('❌ extension/manifest.json not found')
  process.exit(1)
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
  name?: string
  short_name?: string
  version?: string
  description?: string
  homepage_url?: string
  manifest_version?: number
  icons?: Record<string, string>
}

const bumpIdx = process.argv.indexOf('--bump')
if (bumpIdx !== -1 && manifest.version) {
  const mode = process.argv[bumpIdx + 1] || 'patch'
  const parts = manifest.version.split('.').map((n) => Number(n) || 0)
  while (parts.length < 3) parts.push(0)
  if (mode === 'major') {
    parts[0] += 1
    parts[1] = 0
    parts[2] = 0
  } else if (mode === 'minor') {
    parts[1] += 1
    parts[2] = 0
  } else {
    parts[2] += 1
  }
  const prevVersion = manifest.version
  manifest.version = parts.join('.')
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8')
  console.log(`🔼 Bumped extension/manifest.json version: ${prevVersion} → ${manifest.version}`)
}

if (manifest.manifest_version !== 3 || !manifest.version) {
  console.error('❌ Invalid manifest.json (expected manifest_version 3 and version)')
  process.exit(1)
}
if ((manifest.name || '').length > 75) {
  console.error(`❌ manifest.name exceeds Chrome Web Store limit of 75 chars (${manifest.name?.length})`)
  process.exit(1)
}
if ((manifest.short_name || '').length > 12) {
  console.error(`❌ manifest.short_name exceeds Chrome Web Store limit of 12 chars (${manifest.short_name?.length})`)
  process.exit(1)
}
if ((manifest.description || '').length > 132) {
  console.error(`❌ manifest.description exceeds Chrome Web Store limit of 132 chars (${manifest.description?.length})`)
  process.exit(1)
}

for (const [size, rel] of Object.entries(manifest.icons || {})) {
  const iconPath = path.join(extDir, rel)
  if (!fs.existsSync(iconPath)) {
    console.error(`❌ Missing declared icon (${size}px): ${rel}`)
    process.exit(1)
  }
}

fs.mkdirSync(outDir, { recursive: true })

// 1. Clean store-ready ZIP archive
const zipName = `echolab-extension-v${manifest.version}.zip`
const zipPath = path.join(outDir, zipName)
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath)

const zipProc = spawnSync(
  'zip',
  ['-r', '-q', zipPath, '.', '-x', '*.DS_Store', 'README.md', 'CHANGELOG.md', '*.map'],
  { cwd: extDir, stdio: 'inherit' }
)
if (zipProc.status !== 0) {
  console.error('❌ Failed to create extension zip archive (ensure `zip` CLI is installed)')
  process.exit(zipProc.status ?? 1)
}

// 2. Copy 128x128 store icon
const iconSrc = path.join(extDir, 'icons', 'icon-128.png')
const iconOut = path.join(outDir, 'store-icon-128x128.png')
fs.copyFileSync(iconSrc, iconOut)

// 3. Generate exact 1280x800 store screenshots & 440x280 promo tile from docs/assets when sips is available
const hasSips = spawnSync('which', ['sips']).status === 0
const screenshotPairs: Array<[string, string]> = [
  ['studio-overview-v2.png', 'screenshot-1-studio-1280x800.png'],
  ['video-library-v2.png', 'screenshot-2-library-1280x800.png'],
  ['ai-deep-dive-v2.png', 'screenshot-3-ai-1280x800.png'],
]

for (const [srcName, destName] of screenshotPairs) {
  const srcPath = path.join(rootDir, 'docs', 'assets', srcName)
  const destPath = path.join(outDir, destName)
  if (!fs.existsSync(srcPath)) continue
  if (hasSips) {
    spawnSync('sips', ['-z', '800', '1280', srcPath, '--out', destPath], { stdio: 'ignore' })
  } else {
    fs.copyFileSync(srcPath, destPath)
  }
}

const promoSrc = path.join(rootDir, 'docs', 'assets', 'studio-overview-v2.png')
const promoOut = path.join(outDir, 'promo-tile-440x280.png')
if (fs.existsSync(promoSrc) && hasSips) {
  // Scale to width 448 (448x280 at 16:10), then center-crop to exact 440x280
  spawnSync('sips', ['-z', '280', '448', promoSrc, '--out', promoOut], { stdio: 'ignore' })
  spawnSync('sips', ['-c', '280', '440', promoOut], { stdio: 'ignore' })
}

// 4. Write ready-to-paste Chrome Web Store & Edge Add-ons submission sheet
const listingDoc = `# EchoLab Companion v${manifest.version} — Chrome Web Store 发布更新清单

- **Chrome Web Store 地址**：https://chromewebstore.google.com/detail/echolab-companion-%E2%80%94-send/hfelfahdalkblfcpkkgpcgoceanankjl
- **当前打包版本**：\`v${manifest.version}\`（已同步更新 \`extension/manifest.json\`，下次发版可用 \`bun run pack:extension --bump patch\` 或 \`--bump minor\` 自动递增版本号）
- **产物目录**：\`release/extension/\`（独立于 \`dist/\`，执行 \`bun run build\` 不会清空）

## 本次上传文件清单

- \`${zipName}\` — **直接上传至 Chrome Web Store Developer Dashboard → Package → Upload new package**
- \`store-icon-128x128.png\` — 商店 128×128 图标
- \`screenshot-1-studio-1280x800.png\` — 商店截图 1（1280×800）
- \`screenshot-2-library-1280x800.png\` — 商店截图 2（1280×800）
- \`screenshot-3-ai-1280x800.png\` — 商店截图 3（1280×800）
- \`promo-tile-440x280.png\` — 商店小宣传图（440×280）

---

## 本次更新说明（What's New in v${manifest.version}）

### English（可直接粘贴到 Store Listing / Release Notes）

\`\`\`text
v${manifest.version} Highlights:
• macOS Liquid Glass Redesign: Layered frosted vibrancy popup with video-adaptive ambient backdrop, specular rim highlights, and live version indicator.
• Rich YouTube Metadata Collection: Instant preview and local import of video thumbnail, channel name/URL, exact duration, publish date, view count, category, official YouTube chapters, caption type (Manual EN vs Auto EN), description excerpt, and tags.
• One-Click Local YouTube Session Sync (Optional): Opt-in button using optional_permissions ("cookies") to forward youtube.com session cookies strictly to your own local http://127.0.0.1 EchoLab server for offline audio/video caching — never requested on install and never leaves your device.
\`\`\`

### 中文摘要

- **macOS Liquid Glass 毛玻璃视觉升级**：弹窗升级为多层半透明磨砂玻璃卡片 + 动态视频封面环境光晕背景 + 镜面高光描边，顶部实时显示当前扩展版本号。
- **完整 YouTube 元数据采集**：打开弹窗即实时预览并在导入时完整写入缩略图、频道与主页链接、精确时长、发布日期、观看量、分类、YouTube 官方章节（优先读取 \`ytInitialData\` 章节标记）、字幕类型（人工英文字幕 / 自动英文字幕）、简介与关键词标签。
- **一键本机登录态同步（可选授权）**：仅在用户主动点击「一键同步 YouTube 登录态到本机」时触发可选 \`cookies\` 权限，将登录态直写至本机 \`127.0.0.1\`，一键解锁离线视频/音频缓存，全程不经过任何第三方服务器。

---

## Store Listing（商店基础信息）

- **Name**: \`${manifest.name}\`
- **Summary (≤132 chars)**:
  \`${manifest.description}\`
- **Category**: \`Education\` (or \`Productivity\`)
- **Language**: \`English\` / \`Chinese (Simplified)\`
- **Homepage URL**: \`https://martinx.github.io/echolab/\`
- **Support / Source URL**: \`https://github.com/martinx/echolab/issues\`
- **Privacy Policy URL**: \`https://martinx.github.io/echolab/extension-privacy.html\`

### Detailed Description (English)

\`\`\`text
EchoLab Companion connects any YouTube video you are watching in Chrome, Arc, Edge, or Brave directly to your local EchoLab English Listening & Shadowing Studio.

Key Features:
• Rich YouTube metadata preview & one-click import: video thumbnail, title, channel/speakers, publish date, category, official chapters, tags, and millisecond-accurate English transcripts directly from your active YouTube tab.
• Optional one-click local session sync for offline audio/video caching (uses optional cookies permission only on explicit click).
• Works seamlessly with videos that require a signed-in browser session — zero manual cookies.txt exports, zero yt-dlp setup, and zero OS disk permissions.
• 100% local-first: extracted metadata, captions, and optional session cookies are sent ONLY to your own local EchoLab instance (http://127.0.0.1:5175 or http://localhost). No data is ever sent to any third-party or developer server.
• Open-source (MIT License): https://github.com/martinx/echolab

How to use:
1. Start EchoLab locally (\`bun run dev\` or Docker).
2. Open any YouTube video with English captions.
3. Click the EchoLab Companion icon and press "Send to EchoLab".
\`\`\`

---

## Privacy Practices（本次新增 optional cookies 权限，更新提交时务必核对）

- **Single Purpose Description**:
  \`Import the active YouTube video's public metadata, chapters, and English transcript into the user's local EchoLab Studio upon explicit click, with an optional user-triggered local session sync for offline media caching.\`
- **Does this extension collect or transmit user data to developer/third-party servers?**: \`No\`
- **Permission Justifications**:
  - \`activeTab\`: \`Access the currently active YouTube tab only when the user explicitly clicks the extension icon to preview or import a video.\`
  - \`scripting\`: \`Extract the active YouTube video's public metadata (title, channel, duration, publish date, category, tags), official chapter markers, and English caption track URL from the open tab.\`
  - \`storage\`: \`Save the user's local EchoLab server URL preference (default http://127.0.0.1:5175) in chrome.storage.local.\`
  - \`optional_permissions (cookies)\`: \`Requested ONLY when the user explicitly clicks the optional "Sync YouTube Session" button, to forward youtube.com cookies strictly to the user's own local http://127.0.0.1 EchoLab server for offline audio/video caching. Never requested on install and never sent to any external server.\`
  - \`host_permissions (https://*.youtube.com/*, http://127.0.0.1/*, http://localhost/*)\`: \`Fetch the English caption file for the active YouTube video and communicate exclusively with the user's local EchoLab server.\`

## Chrome Web Store 更新操作步骤（3 步）

1. 打开 Chrome Web Store Developer Dashboard → 进入 **EchoLab Companion** → 左侧 **Package** → 点击 **Upload new package**，上传 \`release/extension/${zipName}\`。
2. 切到左侧 **Privacy practices** → 确认新出现的 \`cookies\`（可选权限）说明已粘贴上方 \`optional_permissions (cookies)\` 英文文案，Privacy Policy URL 保持为 \`https://martinx.github.io/echolab/extension-privacy.html\`。
3. 点击右上角 **Save draft** → **Submit for review** 即可提交审核。
`

fs.writeFileSync(path.join(outDir, 'STORE_LISTING.md'), listingDoc, 'utf-8')

const files = fs.readdirSync(outDir).sort()
console.log(`✅ All extension release assets written to ${path.relative(rootDir, outDir)}/:`)
for (const f of files) {
  const kb = (fs.statSync(path.join(outDir, f)).size / 1024).toFixed(1)
  console.log(`   - ${f} (${kb} KB)`)
}
