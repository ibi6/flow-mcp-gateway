import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const FLOW_LOGIN_URL = 'https://flow.google.com/?hl=en'

function getBrowserCandidates() {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || ''
    return {
      edge: [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        localAppData ? path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : ''
      ].filter(Boolean),
      chrome: [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : ''
      ].filter(Boolean)
    }
  }
  if (process.platform === 'darwin') {
    return {
      chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
      edge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    }
  }
  return {
    chrome: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
    edge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable']
  }
}

async function getWindowsFileProductVersion(exePath) {
  if (process.platform !== 'win32' || !exePath) return ''
  try {
    const safePath = exePath.replace(/'/g, "''")
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `(Get-Item '${safePath}').VersionInfo.ProductVersion`],
      { windowsHide: true, timeout: 4000 }
    )
    return String(stdout || '').trim()
  } catch {
    return ''
  }
}

/**
 * Resolves the Chrome/Edge executable to drive Google Flow.
 * On Windows, Chrome & Edge encrypt DPAPI cookies separately per browser build;
 * `auto` mode inspects `<profileDir>/Last Version` so existing Google login cookies always decrypt.
 */
export async function resolveBrowserExecutable(cfg, overridePref = '') {
  if (cfg.browserExplicitPath && fs.existsSync(cfg.browserExplicitPath)) {
    const kind = /msedge|edge/i.test(cfg.browserExplicitPath) ? 'edge' : 'chrome'
    return { kind, path: cfg.browserExplicitPath, reason: 'FLOW_MCP_CHROME explicit path' }
  }

  const cands = getBrowserCandidates()
  const edgePath = cands.edge.find((p) => fs.existsSync(p)) || ''
  const chromePath = cands.chrome.find((p) => fs.existsSync(p)) || ''
  const pref = String(overridePref || cfg.browserPref || 'auto').toLowerCase()

  if (pref === 'edge' && edgePath) return { kind: 'edge', path: edgePath, reason: 'explicit edge' }
  if (pref === 'chrome' && chromePath) return { kind: 'chrome', path: chromePath, reason: 'explicit chrome' }

  if (process.platform === 'win32' && edgePath && chromePath) {
    try {
      const lvFile = path.join(cfg.profileDir, 'Last Version')
      if (fs.existsSync(lvFile)) {
        const profileVer = fs.readFileSync(lvFile, 'utf8').trim()
        const [edgeVer, chromeVer] = await Promise.all([
          getWindowsFileProductVersion(edgePath),
          getWindowsFileProductVersion(chromePath)
        ])
        if (profileVer && edgeVer && profileVer === edgeVer) {
          return { kind: 'edge', path: edgePath, reason: `matched Windows DPAPI Edge session (${edgeVer})` }
        }
        if (profileVer && chromeVer && profileVer === chromeVer) {
          return { kind: 'chrome', path: chromePath, reason: `matched Windows DPAPI Chrome session (${chromeVer})` }
        }
      }
    } catch {
      /* fall through to default preference */
    }
  }

  if (chromePath) return { kind: 'chrome', path: chromePath, reason: 'default Chrome' }
  if (edgePath) return { kind: 'edge', path: edgePath, reason: 'default Edge' }
  throw new Error('Neither Google Chrome nor Microsoft Edge was found. Install Chrome/Edge or set FLOW_MCP_CHROME.')
}

export async function isCdpAlive(cdpPort) {
  try {
    const r = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, { signal: AbortSignal.timeout(1500) })
    return r.ok
  } catch {
    return false
  }
}

export async function getCdpPages(cdpPort) {
  try {
    const r = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(1500) })
    if (!r.ok) return null
    const list = await r.json()
    return Array.isArray(list) ? list : null
  } catch {
    return null
  }
}

/**
 * Launches a visible dedicated Chrome/Edge window attached to CDP port 9333
 * with isolated profile (`~/.flow-mcp/chrome-profile`), optional proxy, and mandatory `?hl=en`.
 */
export async function launchVisibleFlowBrowser(cfg, { browserPref = '', url = FLOW_LOGIN_URL } = {}) {
  fs.mkdirSync(cfg.profileDir, { recursive: true })
  const resolved = await resolveBrowserExecutable(cfg, browserPref)

  if (await isCdpAlive(cfg.cdpPort)) {
    return { ...resolved, reused: true }
  }

  const args = [
    `--user-data-dir=${cfg.profileDir}`,
    `--remote-debugging-port=${cfg.cdpPort}`,
    '--no-first-run',
    '--no-default-browser-check',
    ...(cfg.proxyUrl ? [`--proxy-server=${cfg.proxyUrl}`] : []),
    url
  ]

  if (process.platform === 'win32') {
    // Use PowerShell Start-Process so the window ALWAYS opens visibly even if invoked from a hidden daemon
    const psArgs = args.map((a) => `'${a.replace(/'/g, "''")}'`).join(', ')
    const psExe = resolved.path.replace(/'/g, "''")
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath '${psExe}' -ArgumentList @(${psArgs})`],
      { windowsHide: true, timeout: 10000 }
    )
  } else {
    const child = spawn(resolved.path, args, { detached: true, stdio: 'ignore' })
    child.unref()
  }

  for (let i = 0; i < 35; i++) {
    if (await isCdpAlive(cfg.cdpPort)) {
      return { ...resolved, reused: false }
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  throw new Error(`Launched ${resolved.kind} (${resolved.path}), but CDP port ${cfg.cdpPort} did not respond.`)
}
