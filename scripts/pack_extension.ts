#!/usr/bin/env bun
/**
 * Package extension/ into a clean Chrome Web Store & Microsoft Edge Add-ons ready ZIP archive.
 * Usage: bun run pack:extension
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const rootDir = path.resolve(import.meta.dir, '..')
const extDir = path.join(rootDir, 'extension')
const distDir = path.join(rootDir, 'dist')

const manifestPath = path.join(extDir, 'manifest.json')
if (!fs.existsSync(manifestPath)) {
  console.error('❌ extension/manifest.json not found')
  process.exit(1)
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
  name?: string
  version?: string
  manifest_version?: number
  icons?: Record<string, string>
}

if (manifest.manifest_version !== 3 || !manifest.version) {
  console.error('❌ Invalid manifest.json (expected manifest_version 3 and version)')
  process.exit(1)
}

// Verify all declared icons exist
for (const [size, rel] of Object.entries(manifest.icons || {})) {
  const iconPath = path.join(extDir, rel)
  if (!fs.existsSync(iconPath)) {
    console.error(`❌ Missing declared icon (${size}px): ${rel}`)
    process.exit(1)
  }
}

fs.mkdirSync(distDir, { recursive: true })
const outFile = path.join(distDir, `echolab-extension-v${manifest.version}.zip`)
if (fs.existsSync(outFile)) fs.unlinkSync(outFile)

const proc = spawnSync(
  'zip',
  ['-r', '-q', outFile, '.', '-x', '*.DS_Store', 'README.md', '*.map'],
  { cwd: extDir, stdio: 'inherit' }
)

if (proc.status !== 0) {
  console.error('❌ Failed to create extension zip archive (ensure `zip` CLI is installed)')
  process.exit(proc.status ?? 1)
}

const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1)
console.log(`✅ Built store-ready extension package: ${path.relative(rootDir, outFile)} (${sizeKb} KB)`)
