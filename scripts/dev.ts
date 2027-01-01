#!/usr/bin/env bun
/**
 * Unified local development launcher:
 * 1. Starts the Bun SQLite API server (`server/index.ts`) on 127.0.0.1:5176
 * 2. Starts Vite HMR dev server on 127.0.0.1:5175 proxying /api and /data -> 5176
 * 3. Cleans up both processes cleanly on SIGINT / SIGTERM
 */
import { spawn } from 'node:child_process'

const apiPort = process.env.ECHOLAB_API_PORT || '5176'
const vitePort = process.env.ECHOLAB_VITE_PORT || '5175'

const apiProc = spawn('bun', ['--watch', 'server/index.ts'], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: {
    ...process.env,
    ECHOLAB_HOST: '127.0.0.1',
    ECHOLAB_PORT: apiPort,
    ECHOLAB_SERVE_DIST: '0',
  },
})

const viteProc = spawn('bunx', ['vite', '--port', vitePort], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: {
    ...process.env,
    ECHOLAB_API_PORT: apiPort,
  },
})

let exiting = false
function shutdown(code = 0) {
  if (exiting) return
  exiting = true
  try {
    apiProc.kill('SIGTERM')
  } catch {
    // ignore
  }
  try {
    viteProc.kill('SIGTERM')
  } catch {
    // ignore
  }
  process.exit(code)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
apiProc.on('exit', (code) => {
  if (!exiting) shutdown(code ?? 1)
})
viteProc.on('exit', (code) => {
  if (!exiting) shutdown(code ?? 0)
})
