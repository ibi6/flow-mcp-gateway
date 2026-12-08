import { getConfig } from '../src/config.mjs'
import { launchVisibleFlowBrowser, FLOW_LOGIN_URL } from '../src/browser.mjs'
import { FlowMcpClient } from '../src/flow-client.mjs'

const cfg = getConfig()
console.log(`[login] Opening dedicated Flow browser (CDP port ${cfg.cdpPort})...`)
console.log(`[login] Profile dir: ${cfg.profileDir}`)
if (cfg.proxyUrl) console.log(`[login] Proxy: ${cfg.proxyUrl}`)

const launched = await launchVisibleFlowBrowser(cfg, { url: FLOW_LOGIN_URL })
console.log(`[login] Browser ready: ${launched.kind} (${launched.reason}) ${launched.reused ? '[reused existing window]' : '[opened new window]'}`)

const client = new FlowMcpClient(cfg)
if (client.isInstalled()) {
  try {
    await client.ensureDaemon(launched.kind)
    console.log(`[login] flow-mcp daemon listening on http://127.0.0.1:${cfg.flowPort}`)
  } catch (err) {
    console.warn(`[login] Note: flow-mcp daemon did not auto-start (${err.message})`)
  }
}

console.log('')
console.log('Next steps in the opened browser window:')
console.log('  1. Sign in to your Google account (make sure the URL keeps ?hl=en).')
console.log('  2. Click "New project" (or open an existing Flow project).')
console.log('  3. Leave the browser window open, then run `npm start` to launch the HTTP API gateway.')
process.exit(0)
