import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const ROOT_DIR = path.resolve(__dirname, '..')

/**
 * Lightweight zero-dependency .env parser (never overrides already-set process.env keys).
 */
export function loadDotEnv(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (process.env[key] === undefined) {
      process.env[key] = val
    }
  }
}

loadDotEnv()

export function resolveFlowMcpDir(overrideDir = '') {
  const candidates = [
    overrideDir,
    process.env.FLOW_MCP_DIR,
    path.join(ROOT_DIR, 'vendor', 'flow-mcp'),
    path.join(os.homedir(), 'flow-mcp'),
    'E:\\AI\\flow-mcp',
    'D:\\AI\\flow-mcp',
    'C:\\flow-mcp'
  ].filter((v) => String(v || '').trim())

  for (const dir of candidates) {
    const abs = path.resolve(dir)
    if (fs.existsSync(path.join(abs, 'dist', 'index.js'))) return abs
  }
  return path.resolve(candidates[0] || path.join(ROOT_DIR, 'vendor', 'flow-mcp'))
}

export function resolveProxyUrl() {
  const explicit = String(process.env.FLOW_MCP_PROXY || '').trim()
  if (explicit) return explicit
  return String(
    process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy ||
      ''
  ).trim()
}

export function getConfig() {
  const flowHome = String(process.env.FLOW_MCP_HOME || '').trim() || path.join(os.homedir(), '.flow-mcp')
  const apiKeys = String(process.env.GATEWAY_API_KEYS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const mediaDir = path.join(ROOT_DIR, 'data', 'media')
  fs.mkdirSync(mediaDir, { recursive: true })

  return {
    rootDir: ROOT_DIR,
    host: String(process.env.GATEWAY_HOST || '127.0.0.1').trim() || '127.0.0.1',
    port: Number(process.env.GATEWAY_PORT || 18790),
    apiKeys: new Set(apiKeys),
    dailyLimitPerKey: Math.max(0, Number(process.env.GATEWAY_DAILY_LIMIT_PER_KEY || 0)),
    flowMcpDir: resolveFlowMcpDir(),
    flowPort: Number(process.env.FLOW_MCP_PORT || 8787),
    cdpPort: Number(process.env.FLOW_MCP_CDP_PORT || 9333),
    flowHome,
    profileDir: path.join(flowHome, 'chrome-profile'),
    tokenFile: path.join(flowHome, 'token'),
    browserPref: String(process.env.FLOW_MCP_BROWSER || 'auto').trim().toLowerCase(),
    browserExplicitPath: String(process.env.FLOW_MCP_CHROME || '').trim(),
    proxyUrl: resolveProxyUrl(),
    defaultProject: String(process.env.FLOW_DEFAULT_PROJECT || 'flow-gateway').trim() || 'flow-gateway',
    pauseMinSec: process.env.FLOW_MCP_PAUSE_MIN_S,
    pauseMaxSec: process.env.FLOW_MCP_PAUSE_MAX_S,
    mediaDir,
    mediaTtlMs: Math.max(1, Number(process.env.MEDIA_TTL_HOURS || 48)) * 3600 * 1000
  }
}
