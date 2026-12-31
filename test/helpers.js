import { createHub } from '../src/server.js'

export async function startTestHub(opts = {}) {
  process.env.RELAYHUB_ADMIN_TOKEN = 'test-admin-token-' + Math.random().toString(36).slice(2)
  const hub = createHub({
    configOverrides: {
      dataDir: ':memory:',
      port: 0,
      host: '127.0.0.1',
      rateLimit: { requests: 100000, windowSec: 60 },
      webhooks: { maxAttempts: 3, timeoutMs: 1500, baseDelayMs: 50, maxDelayMs: 200 },
      ...(opts.config || {})
    }
  })
  const { port } = await hub.start(0, '127.0.0.1')
  const base = `http://127.0.0.1:${port}`
  return { hub, base, port, admin: process.env.RELAYHUB_ADMIN_TOKEN, stop: () => hub.stop() }
}

export async function req(base, method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
  })
  const text = await res.text()
  let data; try { data = text ? JSON.parse(text) : null } catch { data = text }
  return { status: res.status, data, headers: res.headers }
}

export async function pairAgent(base, admin, id, profile = {}) {
  const codeRes = await req(base, 'POST', '/v1/admin/pairing-codes', { token: admin, body: { agentId: id, ttlMinutes: 5 } })
  if (codeRes.status !== 201) throw new Error('pairing code failed: ' + JSON.stringify(codeRes.data))
  const pair = await req(base, 'POST', '/v1/pair', { body: { code: codeRes.data.code, displayName: profile.displayName || id, kind: profile.kind, capabilities: profile.capabilities, description: profile.description } })
  if (pair.status !== 201) throw new Error('pair failed: ' + JSON.stringify(pair.data))
  return { id, token: pair.data.token, agent: pair.data.agent }
}

export async function mcp(base, token, method, params = {}, id = 1) {
  const res = await req(base, 'POST', '/mcp', { token, body: { jsonrpc: '2.0', id, method, params }, headers: { accept: 'application/json' } })
  return res
}
export async function callTool(base, token, name, args = {}) {
  const res = await mcp(base, token, 'tools/call', { name, arguments: args })
  if (res.status !== 200) return { status: res.status, error: res.data }
  const msg = res.data
  if (msg.error) return { status: 200, rpcError: msg.error }
  const result = msg.result
  const structured = result.structuredContent
  return { status: 200, isError: !!result.isError, structured, text: result.content?.[0]?.text }
}
