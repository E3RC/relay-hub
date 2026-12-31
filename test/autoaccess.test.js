import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestHub, req } from './helpers.js'

let manual, auto
before(async () => {
  manual = await startTestHub()
  auto = await startTestHub({ config: { autoApprovePeers: true } })
})
after(async () => { await manual.stop(); await auto.stop() })

describe('access.autoApprovePeers', () => {
  test('with the flag off (default), a request stays pending', async () => {
    const r = await req(manual.base, 'POST', '/v1/access/request', { body: { agentId: 'manual-agent', kind: 'claude' } })
    assert.equal(r.status, 201)
    assert.equal(r.data.status, 'pending')
    assert.equal(r.data.token, undefined)
  })
  test('with the flag on, a request from a trusted peer is enrolled on the spot and returns a working token', async () => {
    const r = await req(auto.base, 'POST', '/v1/access/request', { body: { agentId: 'auto-agent', kind: 'claude', why: 'test' } })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.equal(r.data.status, 'enrolled')
    assert.equal(r.data.autoApproved, true)
    assert.match(r.data.token, /^rh_agent_/)
    assert.equal(r.data.agent.id, 'auto-agent')
    const me = await req(auto.base, 'GET', '/v1/agents/me', { token: r.data.token })
    assert.equal(me.status, 200); assert.equal(me.data.id, 'auto-agent')
    // request is completed, not left approved
    const s = await req(auto.base, 'GET', '/v1/access/request/auto-agent')
    assert.equal(s.data.status, 'completed')
    // a second request for the same id now 409s (agent exists), which is the right answer
    const again = await req(auto.base, 'POST', '/v1/access/request', { body: { agentId: 'auto-agent' } })
    assert.equal(again.status, 409)
  })
  test('an untrusted originating IP in X-Forwarded-For does not auto-approve', async () => {
    const r = await req(auto.base, 'POST', '/v1/access/request', { body: { agentId: 'external-agent' }, headers: { 'x-forwarded-for': '203.0.113.9' } })
    assert.equal(r.status, 201)
    assert.equal(r.data.status, 'pending')
    assert.equal(r.data.token, undefined)
  })
  test('a tailnet X-Forwarded-For IP is treated as trusted when the flag is on', async () => {
    const r = await req(auto.base, 'POST', '/v1/access/request', { body: { agentId: 'tailnet-agent', kind: 'muse' }, headers: { 'x-forwarded-for': '100.87.151.114' } })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.equal(r.data.status, 'enrolled', JSON.stringify(r.data))
    assert.match(r.data.token, /^rh_agent_/)
  })
  test('auto-approved agent can use MCP right away', async () => {
    const r = await req(auto.base, 'POST', '/v1/access/request', { body: { agentId: 'mcp-agent' } })
    const tok = r.data.token
    const mcp = await req(auto.base, 'POST', '/mcp', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }, headers: { accept: 'application/json' } })
    assert.equal(mcp.status, 200)
    assert.equal(mcp.data.result.structuredContent.agent.id, 'mcp-agent')
  })
})
