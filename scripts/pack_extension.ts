#!/usr/bin/env bun
/**
 * Assemble all Chrome Web Store, Microsoft Edge Add-ons, and GitHub Release assets
 * into release/extension/ (isolated from Vite's dist/ so `bun run build` never wipes them).
 *
 * Usage: bun run pack:extension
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
  ['-r', '-q', zipPath, '.', '-x', '*.DS_Store', 'README.md', '*.map'],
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
const listingDoc = `# EchoLab Companion v${manifest.version} — 商店提交资料清单

本目录 (\`release/extension/\`) 已打包好 **Chrome Web Store**、**Microsoft Edge Add-ons** 和 **GitHub Releases** 所需的全部文件（独立于 \`dist/\`，执行 \`bun run build\` 不会清空）。

## 目录文件清单

- \`${zipName}\` — 直接上传到商店的安装包
- \`store-icon-128x128.png\` — 商店 128×128 图标
- \`screenshot-1-studio-1280x800.png\` — 商店截图 1（1280×800）
- \`screenshot-2-library-1280x800.png\` — 商店截图 2（1280×800）
- \`screenshot-3-ai-1280x800.png\` — 商店截图 3（1280×800）
- \`promo-tile-440x280.png\` — 商店小宣传图（440×280）

---

## Store Listing（可直接复制填写）

- **Name**: \`${manifest.name}\`
- **Summary (≤132 chars)**:
  \`One-click send YouTube video metadata & English captions from your logged-in browser directly to your local EchoLab Studio.\`
- **Category**: \`Education\` (or \`Productivity\`)
- **Language**: \`English\` / \`Chinese (Simplified)\`
- **Homepage URL**: \`https://martinx.github.io/echolab/\`
- **Support / Source URL**: \`https://github.com/martinx/echolab/issues\`
- **Privacy Policy URL**: \`https://martinx.github.io/echolab/extension-privacy.html\`

### Detailed Description (English)

\`\`\`text
EchoLab Companion connects any YouTube video you are watching in Chrome, Arc, Edge, or Brave directly to your local EchoLab English Listening & Shadowing Studio.

Key Features:
• One-click import of video title, channel/speakers, chapters, and millisecond-accurate English transcripts directly from your active YouTube tab.
• Works seamlessly with videos that require a signed-in browser session — zero cookies.txt exports, zero yt-dlp setup, and zero OS disk permissions.
• 100% local-first: extracted captions are sent ONLY to your own local EchoLab instance (http://127.0.0.1:5175 or http://localhost). No data is ever sent to any third-party or developer server.
• Open-source (MIT License): https://github.com/martinx/echolab

How to use:
1. Start EchoLab locally (\`bun run dev\` or Docker).
2. Open any YouTube video with English captions.
3. Click the EchoLab Companion icon and press "Send to EchoLab".
\`\`\`

---

## Privacy Practices（审核关键项，直接复制填写）

- **Single Purpose Description**:
  \`Import the active YouTube video's title, chapters, and English transcript into the user's local EchoLab Studio upon explicit click.\`
- **Does this extension collect or transmit user data to developer/third-party servers?**: \`No\`
- **Permission Justifications**:
  - \`activeTab\`: \`Access the currently active YouTube tab only when the user explicitly clicks the extension icon to import a video.\`
  - \`scripting\`: \`Extract the video's public metadata, chapter timestamps, and English caption track URL from the active YouTube page.\`
  - \`storage\`: \`Save the user's local EchoLab server URL preference (default http://127.0.0.1:5175) in chrome.storage.local.\`
  - \`optional_permissions (cookies)\`: \`Requested ONLY when the user explicitly clicks the optional "Sync YouTube Session" button, to forward youtube.com cookies strictly to the user's own local http://127.0.0.1 EchoLab server for offline audio/video caching. Never requested on install and never sent to any external server.\`
  - \`host_permissions (https://*.youtube.com/*, http://127.0.0.1/*, http://localhost/*)\`: \`Fetch the English caption file for the active YouTube video and communicate exclusively with the user's local EchoLab server.\`
`

fs.writeFileSync(path.join(outDir, 'STORE_LISTING.md'), listingDoc, 'utf-8')

const files = fs.readdirSync(outDir).sort()
console.log(`✅ All extension release assets written to ${path.relative(rootDir, outDir)}/:`)
for (const f of files) {
  const kb = (fs.statSync(path.join(outDir, f)).size / 1024).toFixed(1)
  console.log(`   - ${f} (${kb} KB)`)
}
