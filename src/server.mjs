import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getConfig } from './config.mjs'
import { FlowMcpClient, SUPPORTED_IMAGE_MODELS, SUPPORTED_VIDEO_MODELS } from './flow-client.mjs'

const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const MAX_BODY_BYTES = 35 * 1024 * 1024

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime'
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store'
  })
  res.end(payload)
}

function readRawBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (c) => {
      total += c.length
      if (total > limit) {
        reject(new Error(`Request body exceeded ${Math.round(limit / 1024 / 1024)}MB limit`))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function isLoopbackRequest(req) {
  const remote = String(req.socket?.remoteAddress || '')
  return LOOPBACK_ADDRS.has(remote)
}

function extractBearerToken(req, urlObj) {
  const auth = String(req.headers.authorization || '').trim()
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim()
  const hdrKey = String(req.headers['x-api-key'] || '').trim()
  if (hdrKey) return hdrKey
  return String(urlObj.searchParams.get('api_key') || '').trim()
}

function mapSizeToAspectRatio(size, explicitRatio) {
  if (explicitRatio) return String(explicitRatio)
  const s = String(size || '').trim().toLowerCase()
  const m = s.match(/^(\d+)x(\d+)$/)
  if (!m) return '16:9'
  const w = Number(m[1])
  const h = Number(m[2])
  if (!w || !h) return '16:9'
  const r = w / h
  if (Math.abs(r - 1) < 0.08) return '1:1'
  if (r > 1.45) return '16:9'
  if (r < 0.72) return '9:16'
  return r >= 1 ? '4:3' : '3:4'
}

export function createGatewayServer(cfg = getConfig()) {
  const flow = new FlowMcpClient(cfg)
  const videoTasks = new Map() // taskId -> taskRecord
  const keyDailyUsage = new Map() // `${key}:${YYYY-MM-DD}` -> count

  // Periodic garbage collection for expired local media files
  const gcTimer = setInterval(() => {
    try {
      const now = Date.now()
      for (const name of fs.readdirSync(cfg.mediaDir)) {
        const full = path.join(cfg.mediaDir, name)
        const st = fs.statSync(full)
        if (st.isFile() && now - st.mtimeMs > cfg.mediaTtlMs) {
          fs.unlinkSync(full)
        }
      }
    } catch {
      /* ignore */
    }
  }, 30 * 60 * 1000)
  gcTimer.unref()

  function checkApiAuth(req, res, urlObj, { countQuota = false } = {}) {
    if (cfg.apiKeys.size === 0) {
      if (!isLoopbackRequest(req)) {
        sendJson(res, 403, {
          error: { message: 'Non-loopback access denied until GATEWAY_API_KEYS is configured.' }
        })
        return null
      }
      return 'loopback'
    }

    const token = extractBearerToken(req, urlObj)
    if (!token || !cfg.apiKeys.has(token)) {
      sendJson(res, 401, { error: { message: 'Missing or invalid API key (Authorization: Bearer <key>).' } })
      return null
    }

    if (countQuota && cfg.dailyLimitPerKey > 0) {
      const day = new Date().toISOString().slice(0, 10)
      const k = `${token}:${day}`
      const used = keyDailyUsage.get(k) || 0
      if (used >= cfg.dailyLimitPerKey) {
        sendJson(res, 429, {
          error: { message: `Daily quota exceeded (${cfg.dailyLimitPerKey} requests/day for this API key).` }
        })
        return null
      }
      keyDailyUsage.set(k, used + 1)
    }
    return token
  }

  function saveMediaFile(srcFile, prefix, ext) {
    const cleanExt = ext.startsWith('.') ? ext : `.${ext}`
    const fileName = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${cleanExt}`
    const dst = path.join(cfg.mediaDir, fileName)
    fs.copyFileSync(srcFile, dst)
    return { fileName, fullPath: dst }
  }

  function serveMedia(req, res, fileName) {
    const safeName = path.basename(fileName)
    if (!safeName || safeName !== fileName || safeName.includes('..')) {
      return sendJson(res, 400, { error: { message: 'Invalid media filename' } })
    }
    const fullPath = path.join(cfg.mediaDir, safeName)
    if (!fs.existsSync(fullPath)) {
      return sendJson(res, 404, { error: { message: 'Media file not found or expired' } })
    }

    const st = fs.statSync(fullPath)
    const mime = MIME[path.extname(fullPath).toLowerCase()] || 'application/octet-stream'
    const rangeHdr = req.headers.range
    if (rangeHdr && /^bytes=\d*-\d*$/.test(rangeHdr)) {
      const [sStr, eStr] = rangeHdr.slice(6).split('-')
      let start = sStr ? parseInt(sStr, 10) : 0
      let end = eStr ? parseInt(eStr, 10) : st.size - 1
      if (!sStr && eStr) start = Math.max(0, st.size - parseInt(eStr, 10))
      if (start >= st.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` })
        return res.end()
      }
      end = Math.min(end, st.size - 1)
      res.writeHead(206, {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${st.size}`,
        'Content-Length': end - start + 1,
        'Cache-Control': 'public, max-age=86400'
      })
      if (req.method === 'HEAD') return res.end()
      return fs.createReadStream(fullPath, { start, end }).pipe(res)
    }

    res.writeHead(200, {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Content-Length': st.size,
      'Cache-Control': 'public, max-age=86400'
    })
    if (req.method === 'HEAD') return res.end()
    return fs.createReadStream(fullPath).pipe(res)
  }

  function publicBaseUrl(req) {
    const host = req.headers.host || `127.0.0.1:${cfg.port}`
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim()
    return `${proto}://${host}`
  }

  const server = http.createServer(async (req, res) => {
    // Permissive CORS for local web canvases (authorization header still enforced)
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, HEAD, OPTIONS')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      return res.end()
    }

    try {
      const urlObj = new URL(req.url || '/', `http://127.0.0.1:${cfg.port}`)
      const pathname = urlObj.pathname

      // 1. Public health check (no secrets exposed)
      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'flow-mcp-gateway',
          version: '1.0.0',
          authEnabled: cfg.apiKeys.size > 0,
          queueDepth: flow.queue.depth
        })
      }

      // 2. OpenAI-compatible model listing
      if (req.method === 'GET' && pathname === '/v1/models') {
        if (!checkApiAuth(req, res, urlObj)) return
        return sendJson(res, 200, {
          object: 'list',
          data: [
            ...SUPPORTED_IMAGE_MODELS.map((id) => ({ id, object: 'model', owned_by: 'google-flow', capability: 'image' })),
            ...SUPPORTED_VIDEO_MODELS.map((id) => ({ id, object: 'model', owned_by: 'google-flow', capability: 'video' }))
          ]
        })
      }

      // 3. Generated media download / HTTP 206 Range streaming
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/media/')) {
        if (!checkApiAuth(req, res, urlObj)) return
        return serveMedia(req, res, decodeURIComponent(pathname.slice('/media/'.length)))
      }

      // 4. Loopback-only Flow admin & diagnostics routes (/flow/*)
      if (pathname.startsWith('/flow/')) {
        if (!isLoopbackRequest(req)) {
          return sendJson(res, 403, { error: { message: 'Flow admin routes are strictly restricted to loopback (127.0.0.1).' } })
        }
        if (req.method === 'GET' && pathname === '/flow/status') {
          const detailed = urlObj.searchParams.get('detailed') === '1'
          const data = await flow.getStatus({ detailed })
          return sendJson(res, 200, { ok: true, data })
        }
        if (req.method === 'POST') {
          const body = JSON.parse((await readRawBody(req, 1024 * 1024)).toString('utf8') || '{}')
          if (pathname === '/flow/open-browser') {
            const data = await flow.openBrowser({ browserPref: body.browser })
            return sendJson(res, 200, { ok: true, data })
          }
          if (pathname === '/flow/connect') {
            await flow.ensureDaemon(body.browser)
            const data = await flow.getStatus({ detailed: Boolean(body.detailed) })
            return sendJson(res, 200, { ok: true, data })
          }
          if (pathname === '/flow/new-project') {
            const data = await flow.newProject(body.title)
            return sendJson(res, 200, { ok: true, data })
          }
          if (pathname === '/flow/reset-stuck') {
            const data = await flow.resetStuck()
            return sendJson(res, 200, { ok: true, data })
          }
        }
        return sendJson(res, 404, { error: { message: `Unknown flow route ${req.method} ${pathname}` } })
      }

      // 5. Image generation (OpenAI-compatible synchronous FIFO queued)
      if (req.method === 'POST' && (pathname === '/v1/images/generations' || pathname === '/v1/images/edits')) {
        if (!checkApiAuth(req, res, urlObj, { countQuota: true })) return
        const body = JSON.parse((await readRawBody(req)).toString('utf8') || '{}')
        const aspectRatio = mapSizeToAspectRatio(body.size, body.aspect_ratio || body.ratio)
        const wantsUpscaled =
          String(body.download_quality || '').toLowerCase() === 'upscaled' ||
          String(body.quality || '').toLowerCase() === 'upscaled'
        const responseFormat = String(body.response_format || 'b64_json').toLowerCase()

        const result = await flow.generateImage({
          prompt: body.prompt,
          model: body.model,
          aspectRatio,
          downloadQuality: wantsUpscaled ? 'upscaled' : 'original',
          referenceImages: body.reference_images || body.referenceImages || body.images || [],
          project: body.project
        })

        const saved = saveMediaFile(result.file, 'img', result.ext)
        const mediaUrl = `${publicBaseUrl(req)}/media/${saved.fileName}`
        const item = {
          url: mediaUrl,
          ...(responseFormat !== 'url' ? { b64_json: fs.readFileSync(saved.fullPath).toString('base64') } : {})
        }
        return sendJson(res, 200, {
          created: Math.floor(Date.now() / 1000),
          model: result.model,
          credits: result.credits,
          data: [item]
        })
      }

      // 6. Video generation (async task submit + FIFO queue + pollable status)
      if (req.method === 'POST' && pathname === '/v1/videos/generations') {
        if (!checkApiAuth(req, res, urlObj, { countQuota: true })) return
        const body = JSON.parse((await readRawBody(req)).toString('utf8') || '{}')
        const taskId = `vid_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
        const queuePosition = flow.queue.depth + 1
        const base = publicBaseUrl(req)

        const record = {
          task_id: taskId,
          status: 'queued',
          model: body.model || 'Omni 1.2 Flash',
          queue_position: queuePosition,
          progress: null,
          url: null,
          credits: null,
          duration: null,
          error: null,
          created_at: new Date().toISOString(),
          finished_at: null
        }
        videoTasks.set(taskId, record)

        void flow
          .generateVideo({
            taskId,
            prompt: body.prompt,
            model: body.model,
            aspectRatio: body.ratio || body.aspect_ratio || '16:9',
            duration: body.duration || 8,
            resolution: body.resolution || '720p',
            downloadQuality: body.download_quality || body.downloadQuality,
            firstFrame: body.first_frame || body.firstFrame,
            lastFrame: body.last_frame || body.lastFrame,
            referenceImages: body.reference_images || body.referenceImages || body.images || [],
            maxCredits: body.max_credits,
            project: body.project,
            onProgress: (p) => {
              record.status = 'running'
              record.queue_position = 0
              record.progress = p
            }
          })
          .then((result) => {
            const saved = saveMediaFile(result.file, 'vid', result.ext)
            record.status = 'completed'
            record.queue_position = 0
            record.model = result.model
            record.duration = result.duration
            record.credits = result.credits
            record.url = `${base}/media/${saved.fileName}`
            record.finished_at = new Date().toISOString()
          })
          .catch((err) => {
            record.status = /cancelled/i.test(String(err?.message)) ? 'cancelled' : 'failed'
            record.queue_position = 0
            record.error = { message: err instanceof Error ? err.message : String(err) }
            record.finished_at = new Date().toISOString()
          })

        return sendJson(res, 202, {
          task_id: taskId,
          status: record.status,
          queue_position: queuePosition,
          poll_url: `${base}/v1/videos/tasks/${taskId}`
        })
      }

      if (req.method === 'GET' && pathname.startsWith('/v1/videos/tasks/')) {
        if (!checkApiAuth(req, res, urlObj)) return
        const taskId = decodeURIComponent(pathname.slice('/v1/videos/tasks/'.length))
        const rec = videoTasks.get(taskId)
        if (!rec) return sendJson(res, 404, { error: { message: `Video task ${taskId} not found` } })
        return sendJson(res, 200, rec)
      }

      if (req.method === 'DELETE' && pathname.startsWith('/v1/videos/tasks/')) {
        if (!checkApiAuth(req, res, urlObj)) return
        const taskId = decodeURIComponent(pathname.slice('/v1/videos/tasks/'.length))
        const rec = videoTasks.get(taskId)
        if (!rec) return sendJson(res, 404, { error: { message: `Video task ${taskId} not found` } })
        const cancelled = flow.queue.cancelById(taskId)
        if (cancelled) {
          rec.status = 'cancelled'
          rec.finished_at = new Date().toISOString()
        }
        return sendJson(res, 200, { task_id: taskId, cancelled, status: rec.status })
      }

      return sendJson(res, 404, { error: { message: `Unhandled route ${req.method} ${pathname}` } })
    } catch (err) {
      if (!res.headersSent) {
        return sendJson(res, 500, { error: { message: err instanceof Error ? err.message : String(err) } })
      }
      res.end()
    }
  })

  server.on('close', () => clearInterval(gcTimer))
  return { server, flow, cfg }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const cfg = getConfig()
  if (cfg.host !== '127.0.0.1' && cfg.host !== 'localhost' && cfg.apiKeys.size === 0) {
    console.warn('[flow-mcp-gateway] WARNING: Listening on non-loopback host without GATEWAY_API_KEYS — non-loopback requests will be rejected (HTTP 403).')
  }
  const { server } = createGatewayServer(cfg)
  server.listen(cfg.port, cfg.host, () => {
    console.log(`[flow-mcp-gateway] Listening on http://${cfg.host}:${cfg.port}`)
    console.log(`[flow-mcp-gateway] flow-mcp dir: ${cfg.flowMcpDir}`)
    console.log(`[flow-mcp-gateway] API key auth: ${cfg.apiKeys.size > 0 ? `ENABLED (${cfg.apiKeys.size} keys)` : 'loopback-only (no key required locally)'}`)
  })
}
