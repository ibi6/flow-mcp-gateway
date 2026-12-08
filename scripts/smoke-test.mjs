import assert from 'node:assert/strict'
import { getConfig } from '../src/config.mjs'
import { FifoQueue } from '../src/flow-client.mjs'
import { createGatewayServer } from '../src/server.mjs'

async function runTests() {
  console.log('=== Flow MCP Gateway Zero-Credit Smoke & Unit Tests ===')

  // 1. Test strict FIFO queue ordering + queued cancellation
  {
    const q = new FifoQueue()
    const order = []
    const p1 = q.enqueue(async () => {
      order.push('start-1')
      await new Promise((r) => setTimeout(r, 40))
      order.push('end-1')
      return 1
    }, { id: 't1' })
    const p2 = q.enqueue(async () => {
      order.push('start-2')
      return 2
    }, { id: 't2' })
    const p3 = q.enqueue(async () => {
      order.push('start-3')
      return 3
    }, { id: 't3' })

    assert.equal(q.cancelById('t2'), true, 'queued item t2 should cancel cleanly')
    await assert.rejects(p2, /cancelled/i)
    const [r1, r3] = await Promise.all([p1, p3])
    assert.equal(r1, 1)
    assert.equal(r3, 3)
    assert.deepEqual(order, ['start-1', 'end-1', 'start-3'])
    console.log('[PASS] 1/4 FifoQueue strict serialization & cancellation')
  }

  // 2. Test HTTP Gateway endpoints & API key enforcement on an ephemeral port (zero Flow credits!)
  {
    const baseCfg = getConfig()
    const testCfg = {
      ...baseCfg,
      host: '127.0.0.1',
      port: 0,
      apiKeys: new Set(['sk-smoke-test-key']),
      dailyLimitPerKey: 2
    }
    const { server } = createGatewayServer(testCfg)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    const base = `http://127.0.0.1:${port}`

    try {
      // /health is always accessible without auth
      const hRes = await fetch(`${base}/health`)
      assert.equal(hRes.status, 200)
      const hJson = await hRes.json()
      assert.equal(hJson.ok, true)
      assert.equal(hJson.authEnabled, true)
      console.log('[PASS] 2/4 GET /health')

      // /v1/models rejects missing/wrong key (401) and accepts valid Bearer key (200)
      const noKey = await fetch(`${base}/v1/models`)
      assert.equal(noKey.status, 401)
      const badKey = await fetch(`${base}/v1/models`, { headers: { Authorization: 'Bearer wrong' } })
      assert.equal(badKey.status, 401)
      const okModels = await fetch(`${base}/v1/models`, { headers: { Authorization: 'Bearer sk-smoke-test-key' } })
      assert.equal(okModels.status, 200)
      const mJson = await okModels.json()
      assert.ok(mJson.data.some((m) => m.id === 'Omni 1.2 Flash'))
      assert.ok(mJson.data.some((m) => m.id === 'Nano Banana 2.1'))
      console.log('[PASS] 3/4 Bearer API key enforcement & GET /v1/models')

      // /flow/status works cleanly on loopback without spending credits
      const stRes = await fetch(`${base}/flow/status`)
      assert.equal(stRes.status, 200)
      const stJson = await stRes.json()
      assert.equal(stJson.ok, true)
      console.log(
        `[PASS] 4/4 GET /flow/status -> installed=${stJson.data.installed}, daemonRunning=${stJson.data.daemonRunning}, cdpAlive=${stJson.data.cdpAlive}, ready=${stJson.data.ready}`
      )
    } finally {
      server.close()
    }
  }

  console.log('\nAll smoke tests passed (0 credits spent).')
}

runTests().catch((err) => {
  console.error('Smoke test failed:', err)
  process.exit(1)
})
