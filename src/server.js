import { createServer } from 'node:http'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { loadConfig } from './config.js'
import { Store } from './store.js'
import { Events, WebhookDispatcher } from './webhooks.js'
import { createApi } from './api.js'

export function createHub({ configOverrides = {}, configPath } = {}) {
  const config = { ...loadConfig(configPath), ...configOverrides }
  if (configOverrides.webhooks) config.webhooks = { ...loadConfig(configPath).webhooks, ...configOverrides.webhooks }
  if (configOverrides.rateLimit) config.rateLimit = { ...loadConfig(configPath).rateLimit, ...configOverrides.rateLimit }
  const dbPath = config.dataDir === ':memory:' ? ':memory:' : join(config.dataDir, 'relayhub.db')
  const store = new Store(dbPath)
  const events = new Events()
  const dispatcher = new WebhookDispatcher(store, { events, config })
  const api = createApi({ store, config, events, dispatcher })
  const server = createServer(api.handler)
  server.keepAliveTimeout = 65000
  server.headersTimeout = 70000

  let retentionTimer = null
  async function start(port = config.port, host = config.host) {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve) })
    const addr = server.address()
    const actualPort = typeof addr === 'object' && addr ? addr.port : port
    config.port = actualPort
    dispatcher.start()
    if (config.retention && config.retention.days > 0) {
      retentionTimer = setInterval(() => { try { store.purgeRetention(config.retention.days) } catch {} }, 3600000 * 6)
      if (retentionTimer.unref) retentionTimer.unref()
    }
    return { port: actualPort, host }
  }

  async function stop() {
    dispatcher.stop()
    if (retentionTimer) clearInterval(retentionTimer)
    for (const c of api.sseClients) { try { clearInterval(c.heartbeat); c.res.end() } catch {} }
    await new Promise((resolve) => server.close(() => resolve()))
    try { store.close() } catch {}
  }

  return { config, store, events, dispatcher, api, server, start, stop }
}

export async function runServer({ configPath } = {}) {
  const hub = createHub({ configPath })
  let { port, host } = await hub.start()
  const cfg = hub.config
  const shownHost = host === '0.0.0.0' ? 'localhost' : host
  const base = cfg.publicUrl || `http://${shownHost}:${port}`
  console.log(`Relay Hub ${'0.1.0'} listening on ${host}:${port}`)
  console.log(`  Local base URL : http://${shownHost}:${port}`)
  if (cfg.publicUrl) console.log(`  Public base URL: ${cfg.publicUrl}`)
  console.log(`  MCP endpoint   : ${base}${cfg.mcpPath}  (Streamable HTTP, Authorization: Bearer <agent token>)`)
  console.log(`  REST API       : ${base}/v1/...`)
  console.log(`  Dashboard      : ${base}/`)
  console.log(`  Data           : ${hub.store.dbPath}`)
  if (!process.env.RELAYHUB_ADMIN_TOKEN) {
    console.log('\n  No admin token is configured. Admins can use a pairing code + POST /v1/pair to enroll agents.\n  To manage the hub over HTTP, set RELAYHUB_ADMIN_TOKEN in the environment.')
  }
  const shutdown = async () => { console.log('\n[relayhub] shutting down'); await hub.stop(); process.exit(0) }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  return hub
}
