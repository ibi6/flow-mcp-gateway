import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isCdpAlive, launchVisibleFlowBrowser, resolveBrowserExecutable } from './browser.mjs'

const execFileAsync = promisify(execFile)

export const SUPPORTED_IMAGE_MODELS = ['Nano Banana 2.1', 'Nano Banana Pro']
export const SUPPORTED_VIDEO_MODELS = ['Omni 1.2 Flash', 'Veo 3.1 - Lite']

/**
 * Strict FIFO serial queue so concurrent callers never collide inside Flow's single browser tab.
 */
export class FifoQueue {
  #items = []
  #running = false

  get pending() {
    return this.#items.length
  }

  get busy() {
    return this.#running
  }

  get depth() {
    return this.#items.length + (this.#running ? 1 : 0)
  }

  enqueue(fn, meta = {}) {
    return new Promise((resolve, reject) => {
      this.#items.push({ fn, resolve, reject, meta, cancelled: false })
      void this.#drain()
    })
  }

  cancelById(id) {
    const idx = this.#items.findIndex((it) => it.meta?.id === id)
    if (idx < 0) return false
    const [removed] = this.#items.splice(idx, 1)
    removed.cancelled = true
    removed.reject(new Error('Task cancelled while queued'))
    return true
  }

  async #drain() {
    if (this.#running) return
    this.#running = true
    try {
      while (this.#items.length > 0) {
        const next = this.#items.shift()
        if (!next || next.cancelled) continue
        try {
          const result = await next.fn()
          next.resolve(result)
        } catch (err) {
          next.reject(err)
        }
      }
    } finally {
      this.#running = false
    }
  }
}

function mapVideoAspectRatio(ratio) {
  const r = String(ratio || '16:9').trim()
  if (r === '9:16' || r === '3:4' || r === '2:3' || r === '4:5') return '9:16'
  return '16:9'
}

function mapImageAspectRatio(ratio) {
  const r = String(ratio || '16:9').trim()
  if (['16:9', '9:16', '1:1', '4:3', '3:4'].includes(r)) return r
  if (r === '3:2' || r === '5:4') return '4:3'
  if (r === '2:3' || r === '4:5') return '3:4'
  return '16:9'
}

function normalizeImageModel(raw) {
  const s = String(raw || '').trim()
  if (!s || /^nano[\s-]*banana[\s-]*(2\.1|2|latest)?$/i.test(s)) return 'Nano Banana 2.1'
  if (/pro/i.test(s)) return 'Nano Banana Pro'
  return s
}

function normalizeVideoModel(raw) {
  const s = String(raw || '').trim()
  if (!s || /omni/i.test(s)) return 'Omni 1.2 Flash'
  if (/veo/i.test(s)) return 'Veo 3.1 - Lite'
  return s
}

async function materializeInputMedia(input, tempDir, idx) {
  const raw = String(input || '').trim()
  if (!raw) return ''

  // Pass Flow-native asset handles straight through to skip redundant uploads!
  if (raw.startsWith('asset:')) return raw

  // Existing local file path
  if (fs.existsSync(raw)) {
    const ext = path.extname(raw) || '.png'
    const copied = path.join(tempDir, `ref_${idx}_${crypto.randomBytes(3).toString('hex')}${ext}`)
    fs.copyFileSync(raw, copied)
    return copied
  }

  // data:image/...;base64,...
  const dataMatch = raw.match(/^data:image\/([a-z0-9+.-]+);base64,(.+)$/i)
  if (dataMatch) {
    const mime = dataMatch[1].toLowerCase()
    const ext = mime === 'jpeg' ? 'jpg' : mime === 'webp' ? 'webp' : 'png'
    const outPath = path.join(tempDir, `ref_${idx}_${crypto.randomBytes(3).toString('hex')}.${ext}`)
    fs.writeFileSync(outPath, Buffer.from(dataMatch[2], 'base64'))
    return outPath
  }

  // Remote HTTP/HTTPS image URL
  if (/^https?:\/\//i.test(raw)) {
    const res = await fetch(raw, { signal: AbortSignal.timeout(20_000) })
    if (!res.ok) throw new Error(`Failed to fetch reference image URL (HTTP ${res.status})`)
    const buf = Buffer.from(await res.arrayBuffer())
    const ct = String(res.headers.get('content-type') || '').toLowerCase()
    const ext = ct.includes('jpeg') || ct.includes('jpg') ? 'jpg' : ct.includes('webp') ? 'webp' : 'png'
    const outPath = path.join(tempDir, `ref_${idx}_${crypto.randomBytes(3).toString('hex')}.${ext}`)
    fs.writeFileSync(outPath, buf)
    return outPath
  }

  // Raw base64 fallback
  if (raw.length > 128 && /^[A-Za-z0-9+/=\r\n]+$/.test(raw.slice(0, 128))) {
    const outPath = path.join(tempDir, `ref_${idx}_${crypto.randomBytes(3).toString('hex')}.png`)
    fs.writeFileSync(outPath, Buffer.from(raw, 'base64'))
    return outPath
  }

  throw new Error(`Unsupported reference image input at index ${idx}`)
}

export class FlowMcpClient {
  constructor(cfg) {
    this.cfg = cfg
    this.queue = new FifoQueue()
    this.child = null
    this.#registerExitCleanup()
  }

  #registerExitCleanup() {
    process.once('exit', () => {
      try {
        this.child?.kill()
      } catch {
        /* ignore */
      }
    })
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.cfg.flowPort}`
  }

  get entryScript() {
    return path.join(this.cfg.flowMcpDir, 'dist', 'index.js')
  }

  isInstalled() {
    return fs.existsSync(this.entryScript)
  }

  readToken() {
    try {
      return fs.existsSync(this.cfg.tokenFile) ? fs.readFileSync(this.cfg.tokenFile, 'utf8').trim() : ''
    } catch {
      return ''
    }
  }

  async isHealthy() {
    try {
      const r = await fetch(`${this.baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) })
      if (!r.ok) return false
      const j = await r.json().catch(() => null)
      return j?.name === 'flow-mcp'
    } catch {
      return false
    }
  }

  async callApi(method, args = {}, { timeoutMs = 45_000, signal } = {}) {
    const token = this.readToken()
    if (!token) {
      throw new Error(`flow-mcp auth token not found at ${this.cfg.tokenFile}. Ensure flow-mcp daemon is running.`)
    }
    const signals = [AbortSignal.timeout(timeoutMs)]
    if (signal) signals.push(signal)
    const combined = typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : signals[0]

    const res = await fetch(`${this.baseUrl}/api/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-flow-token': token
      },
      body: JSON.stringify(args),
      signal: combined
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(data?.error || `flow-mcp /api/${method} failed (HTTP ${res.status})`)
    }
    return data
  }

  async ensureDaemon(browserPref = '') {
    if (!this.isInstalled()) {
      throw new Error(
        `flow-mcp is not built at ${this.cfg.flowMcpDir} (missing dist/index.js). Run scripts/setup.ps1 (Windows) or scripts/setup.sh (macOS/Linux).`
      )
    }
    if ((await this.isHealthy()) && this.readToken()) {
      return { started: false, running: true }
    }

    const browser = await resolveBrowserExecutable(this.cfg, browserPref)
    const env = {
      ...process.env,
      FLOW_MCP_PORT: String(this.cfg.flowPort),
      FLOW_MCP_CDP_PORT: String(this.cfg.cdpPort),
      FLOW_MCP_HOME: this.cfg.flowHome,
      FLOW_MCP_CHROME: browser.path,
      ...(this.cfg.proxyUrl
        ? {
            HTTP_PROXY: this.cfg.proxyUrl,
            HTTPS_PROXY: this.cfg.proxyUrl,
            NO_PROXY: '127.0.0.1,localhost'
          }
        : {}),
      ...(this.cfg.pauseMinSec !== undefined && this.cfg.pauseMinSec !== ''
        ? { FLOW_MCP_PAUSE_MIN_S: String(this.cfg.pauseMinSec) }
        : {}),
      ...(this.cfg.pauseMaxSec !== undefined && this.cfg.pauseMaxSec !== ''
        ? { FLOW_MCP_PAUSE_MAX_S: String(this.cfg.pauseMaxSec) }
        : {})
    }

    // CRITICAL: flow-mcp dist/index.js is a stdio MCP server; keep stdin pipe open so it stays resident!
    const child = spawn(process.execPath, [this.entryScript], {
      cwd: this.cfg.flowMcpDir,
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
      env
    })
    this.child = child
    let stderrTail = ''
    child.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-500)
    })
    child.once('exit', () => {
      if (this.child === child) this.child = null
    })

    for (let i = 0; i < 50; i++) {
      await new Promise((r) => setTimeout(r, 300))
      if ((await this.isHealthy()) && this.readToken()) {
        return { started: true, running: true, browser }
      }
      if (child.exitCode !== null) {
        throw new Error(`flow-mcp exited early (code ${child.exitCode}): ${stderrTail || 'check flow-mcp build'}`)
      }
    }
    throw new Error(`Timed out waiting for flow-mcp to listen on 127.0.0.1:${this.cfg.flowPort}`)
  }

  /**
   * Self-healing recovery: recycles ONLY the flow-mcp Node daemon while keeping the logged-in
   * Chrome/Edge CDP 9333 browser window completely intact.
   */
  async resetStuck() {
    try {
      if (this.child) {
        this.child.kill()
        this.child = null
      }
      if (process.platform === 'win32') {
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'flow-mcp' -and $_.CommandLine -notmatch 'flow-mcp-gateway' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
          ],
          { windowsHide: true, timeout: 10_000 }
        ).catch(() => {})
      } else {
        await execFileAsync('pkill', ['-f', 'flow-mcp/dist/index.js'], { timeout: 5000 }).catch(() => {})
      }
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 900))
    await this.ensureDaemon()
    return this.getStatus({ detailed: false })
  }

  async openBrowser({ browserPref = '' } = {}) {
    const launched = await launchVisibleFlowBrowser(this.cfg, { browserPref })
    if (this.isInstalled()) {
      await this.ensureDaemon(launched.kind).catch(() => {})
    }
    return { launched, status: await this.getStatus({ detailed: false }) }
  }

  async getStatus({ detailed = false } = {}) {
    const installed = this.isInstalled()
    const daemonRunning = await this.isHealthy()
    const hasToken = Boolean(this.readToken())
    const cdpAlive = await isCdpAlive(this.cfg.cdpPort)

    let flow = null
    let activeFlowJobs = 0
    let error = ''

    // Never probe detailed account panel while a job is actively driving the tab!
    const safeDetailed = Boolean(detailed && !this.queue.busy)

    if (daemonRunning && hasToken && cdpAlive) {
      try {
        const res = await this.callApi('status', { detailed: safeDetailed }, { timeoutMs: safeDetailed ? 20_000 : 12_000 })
        flow = res?.flow || null
        activeFlowJobs = (res?.jobs || []).filter((j) => j.status === 'queued' || j.status === 'running').length
      } catch (err) {
        error = err instanceof Error ? err.message : String(err)
      }
    }

    const ready = Boolean(installed && daemonRunning && hasToken && cdpAlive && flow?.signedIn && flow?.inProject)
    let hint = 'Google Flow is connected and ready.'
    if (!installed) hint = `flow-mcp not built at ${this.cfg.flowMcpDir}; run setup script first.`
    else if (!cdpAlive) hint = 'Flow browser is not open; run `npm run login` or POST /flow/open-browser.'
    else if (!daemonRunning || !hasToken) hint = 'flow-mcp daemon is not running; it will auto-start on first request.'
    else if (error) hint = `Status check error: ${error}`
    else if (!flow?.signedIn) hint = 'Please sign in to Google inside the open Flow browser window.'
    else if (!flow?.inProject) hint = 'Signed in; open or create a Flow project (or POST /flow/new-project).'

    return {
      installed,
      flowMcpDir: this.cfg.flowMcpDir,
      flowPort: this.cfg.flowPort,
      cdpPort: this.cfg.cdpPort,
      daemonRunning,
      cdpAlive,
      ready,
      signedIn: Boolean(flow?.signedIn),
      inProject: Boolean(flow?.inProject),
      plan: flow?.plan ?? null,
      creditsRemaining: typeof flow?.credits_remaining === 'number' ? flow.credits_remaining : null,
      composer: flow?.composer ?? null,
      activeFlowJobs,
      gatewayQueueDepth: this.queue.depth,
      proxyConfigured: Boolean(this.cfg.proxyUrl),
      hint
    }
  }

  async ensureReadyForGeneration(signal) {
    await this.ensureDaemon()
    if (!(await isCdpAlive(this.cfg.cdpPort))) {
      await launchVisibleFlowBrowser(this.cfg)
    }
    const st = await this.callApi('status', { detailed: false }, { timeoutMs: 25_000, signal })
    const flow = st?.flow
    if (!flow?.signedIn) {
      throw new Error('Google Flow is not signed in. Run `npm run login` and sign in inside the browser window.')
    }
    if (!flow?.inProject) {
      await this.callApi('new_project', { title: this.cfg.defaultProject }, { timeoutMs: 60_000, signal })
    }
  }

  async newProject(title) {
    return this.queue.enqueue(async () => {
      await this.ensureDaemon()
      if (!(await isCdpAlive(this.cfg.cdpPort))) {
        await launchVisibleFlowBrowser(this.cfg)
      }
      const created = await this.callApi(
        'new_project',
        { title: String(title || this.cfg.defaultProject).trim() || this.cfg.defaultProject },
        { timeoutMs: 60_000 }
      )
      return { created, status: await this.getStatus({ detailed: false }) }
    })
  }

  async #submitAndWait(scene, { project, maxWaitMs, signal, onProgress }) {
    await this.ensureReadyForGeneration(signal)

    const queued = await this.callApi(
      'generate',
      {
        project: String(project || this.cfg.defaultProject).trim() || this.cfg.defaultProject,
        scenes: [scene]
      },
      { timeoutMs: 45_000, signal }
    )
    const job = queued?.jobs?.[0]
    if (!job?.id) throw new Error('flow-mcp did not return a valid job id')
    const jobId = job.id
    const deadline = Date.now() + maxWaitMs

    const cancelBestEffort = async () => {
      await this.callApi('cancel', { job_id: jobId }, { timeoutMs: 5000 }).catch(() => {})
    }

    try {
      while (Date.now() < deadline) {
        if (signal?.aborted) {
          await cancelBestEffort()
          const err = new Error('Generation aborted')
          err.name = 'AbortError'
          throw err
        }
        const remainingSec = Math.max(5, Math.min(20, Math.ceil((deadline - Date.now()) / 1000)))
        const waited = await this.callApi(
          'wait',
          { job_ids: [jobId], timeout_seconds: remainingSec },
          { timeoutMs: (remainingSec + 15) * 1000, signal }
        )
        const current = waited?.jobs?.find((j) => j.id === jobId) || waited?.jobs?.[0]
        if (!current) throw new Error(`flow-mcp job ${jobId} disappeared`)
        if (current.progress && onProgress) onProgress(current.progress)
        if (current.status === 'done') {
          const file = (current.files || []).find((f) => f && fs.existsSync(f))
          if (!file) throw new Error(current.note || current.error || 'flow-mcp finished without output file')
          return { file, credits: current.credits ?? 0, note: current.note || '' }
        }
        if (current.status === 'failed' || current.status === 'cancelled') {
          throw new Error(current.error || current.note || `Flow generation ${current.status}`)
        }
      }
      await cancelBestEffort()
      throw new Error('Timed out waiting for Google Flow generation')
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') await cancelBestEffort()
      throw err
    }
  }

  async generateImage(opts = {}) {
    return this.queue.enqueue(
      async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmg_img_'))
        try {
          const model = normalizeImageModel(opts.model)
          const quality = String(opts.downloadQuality || opts.download_quality || 'original').toLowerCase()
          const scene = {
            type: 'image',
            prompt: String(opts.prompt || '').trim() || 'Natural candid photograph.',
            model,
            aspect_ratio: mapImageAspectRatio(opts.aspectRatio || opts.aspect_ratio || '16:9'),
            max_credits: Math.max(0, Number(opts.maxCredits ?? 0)),
            ...(quality === 'upscaled' ? { download_quality: 'upscaled' } : {})
          }

          const rawRefs = Array.isArray(opts.referenceImages)
            ? opts.referenceImages
            : Array.isArray(opts.images)
            ? opts.images
            : []
          if (rawRefs.length > 0) {
            const paths = []
            for (let i = 0; i < Math.min(3, rawRefs.length); i++) {
              const p = await materializeInputMedia(rawRefs[i], tempDir, i)
              if (p) paths.push(p)
            }
            if (paths.length) scene.reference_images = paths
          }

          const result = await this.#submitAndWait(scene, {
            project: opts.project,
            maxWaitMs: 6 * 60 * 1000,
            signal: opts.signal,
            onProgress: opts.onProgress
          })
          return { ...result, model, ext: path.extname(result.file).toLowerCase() || '.png' }
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true })
        }
      },
      { id: opts.taskId, kind: 'image' }
    )
  }

  async generateVideo(opts = {}) {
    return this.queue.enqueue(
      async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmg_vid_'))
        try {
          const model = normalizeVideoModel(opts.model)
          const isOmni = /omni/i.test(model)
          const resStr = String(opts.resolution || '720p').toLowerCase()
          const quality = String(opts.downloadQuality || opts.download_quality || (resStr.includes('1080') ? 'upscaled' : 'original')).toLowerCase()
          const duration = Math.max(3, Math.min(15, Math.round(Number(opts.duration) || 8)))

          const scene = {
            type: 'video',
            prompt: String(opts.prompt || '').trim() || 'Smooth natural live-action camera movement.',
            model,
            aspect_ratio: mapVideoAspectRatio(opts.aspectRatio || opts.aspect_ratio || '16:9'),
            // Omni 1.2 Flash 15s@720p costs up to 60 credits; default 80 prevents false credit-cap skips
            max_credits: Math.max(25, Number(opts.maxCredits ?? 80)),
            ...(quality === 'upscaled' ? { download_quality: 'upscaled' } : {})
          }
          if (isOmni) {
            scene.duration = duration
            scene.resolution = resStr.includes('360') || resStr.includes('480') ? '360p' : '720p'
          }

          // Flow Composer rule: Frames (first/last) and Ingredients (reference_images) are mutually exclusive
          const firstFrame = opts.firstFrame || opts.first_frame || ''
          const lastFrame = opts.lastFrame || opts.last_frame || ''
          const refList = Array.isArray(opts.referenceImages)
            ? opts.referenceImages
            : Array.isArray(opts.reference_images)
            ? opts.reference_images
            : Array.isArray(opts.images)
            ? opts.images
            : []

          if (firstFrame || lastFrame) {
            if (firstFrame) {
              const p = await materializeInputMedia(firstFrame, tempDir, 0)
              if (p) scene.first_frame = p
            }
            if (lastFrame) {
              const p = await materializeInputMedia(lastFrame, tempDir, 1)
              if (p) scene.last_frame = p
            }
          } else if (refList.length === 1) {
            const p = await materializeInputMedia(refList[0], tempDir, 0)
            if (p) scene.first_frame = p
          } else if (refList.length > 1) {
            const paths = []
            for (let i = 0; i < Math.min(3, refList.length); i++) {
              const p = await materializeInputMedia(refList[i], tempDir, i)
              if (p) paths.push(p)
            }
            if (paths.length) scene.reference_images = paths
          }

          const result = await this.#submitAndWait(scene, {
            project: opts.project,
            maxWaitMs: 14 * 60 * 1000,
            signal: opts.signal,
            onProgress: opts.onProgress
          })
          return { ...result, model, duration: isOmni ? duration : 8, ext: path.extname(result.file).toLowerCase() || '.mp4' }
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true })
        }
      },
      { id: opts.taskId, kind: 'video' }
    )
  }
}
