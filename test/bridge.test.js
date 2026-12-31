import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { startTestHub, pairAgent } from './helpers.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const bridge = join(root, 'assets', 'relayhub-bridge.mjs')

let env, alice
before(async () => { env = await startTestHub(); alice = await pairAgent(env.base, env.admin, 'bridge-agent', { kind: 'claude' }) })
after(async () => { await env.stop() })

/** Run the stdio bridge as a child process and speak newline-delimited JSON-RPC to it. */
function runBridge(envVars) {
  const child = spawn(process.execPath, [bridge], { env: { ...process.env, ...envVars }, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map()
  let buf = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buf += chunk
    let i
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1)
      if (!line.trim()) continue
      let msg; try { msg = JSON.parse(line) } catch { continue }
      const resolve = pending.get(msg.id)
      if (resolve) { pending.delete(msg.id); resolve(msg) }
    }
  })
  let stderr = ''
  child.stderr.on('data', d => { stderr += d })
  const request = (msg, timeoutMs = 5000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('bridge timeout; stderr=' + stderr)), timeoutMs)
    pending.set(msg.id, (m) => { clearTimeout(t); resolve(m) })
    child.stdin.write(JSON.stringify(msg) + '\n')
  })
  return { child, request, getStderr: () => stderr }
}

describe('MCP stdio bridge', () => {
  test('initializes and calls tools over stdio', async () => {
    const b = runBridge({ RELAYHUB_URL: env.base, RELAYHUB_TOKEN: alice.token })
    try {
      const init = await b.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'bridge-test', version: '1' } } })
      assert.equal(init.result.serverInfo.name, 'relay-hub')
      // notification → no response expected; follow with ping
      b.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
      const ping = await b.request({ jsonrpc: '2.0', id: 2, method: 'ping' })
      assert.deepEqual(ping.result, {})
      const list = await b.request({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
      assert.ok(list.result.tools.length >= 20)
      const who = await b.request({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'whoami', arguments: {} } })
      assert.equal(who.result.structuredContent.agent.id, 'bridge-agent')
    } finally { b.child.stdin.end(); b.child.kill() }
  })
  test('concatenated JSON without newlines still works (pretty multi-line clients)', async () => {
    const b = runBridge({ RELAYHUB_URL: env.base, RELAYHUB_TOKEN: alice.token })
    try {
      // A client that pretty-prints and never emits a single line: braces balance.
      const pretty = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }, null, 2) + '\n'
      let got = null
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('no response')), 3000)
        b.child.stdout.once('data', (d) => { got = JSON.parse(String(d).split('\n')[0]); clearTimeout(t); resolve() })
        b.child.stdin.write(pretty)
      })
      assert.equal(got.id, 7)
    } finally { b.child.stdin.end(); b.child.kill() }
  })
  test('fails with clear message when env is missing', async () => {
    const child = spawn(process.execPath, [bridge], { env: { ...process.env, RELAYHUB_URL: '', RELAYHUB_TOKEN: '', RELAYHUB_TOKEN_FILE: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr.on('data', d => { err += d })
    const code = await new Promise(r => child.on('exit', r))
    assert.notEqual(code, 0)
    assert.match(err, /RELAYHUB_URL is not set/)
  })
  test('bad token returns a JSON-RPC error, not a crash', async () => {
    const b = runBridge({ RELAYHUB_URL: env.base, RELAYHUB_TOKEN: 'rh_agent_wrong' })
    try {
      const r = await b.request({ jsonrpc: '2.0', id: 9, method: 'ping' })
      assert.ok(r.error)
      assert.match(r.error.message, /unauthorized/i)
    } finally { b.child.stdin.end(); b.child.kill() }
  })
})
