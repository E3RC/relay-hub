import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestHub, req, pairAgent } from './helpers.js'

let env
before(async () => { env = await startTestHub() })
after(async () => { await env.stop() })

describe('access requests (agent without an invite asks the operator)', () => {
  test('agent posts a request and gets a pending status', async () => {
    const r = await req(env.base, 'POST', '/v1/access/request', { body: { agentId: 'muse-two', kind: 'muse', capabilities: ['design'], why: 'I design screens' } })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.equal(r.data.agentId, 'muse-two'); assert.equal(r.data.status, 'pending')
    const s = await req(env.base, 'GET', '/v1/access/request/muse-two')
    assert.equal(s.status, 200); assert.equal(s.data.status, 'pending')
  })
  test('duplicate pending request is refused with a hint, status lookup 404 for unknown', async () => {
    const r = await req(env.base, 'POST', '/v1/access/request', { body: { agentId: 'muse-two' } })
    assert.equal(r.status, 409); assert.match(r.data.error, /already waiting/)
    const n = await req(env.base, 'GET', '/v1/access/request/nobody-here')
    assert.equal(n.status, 404)
  })
  test('invalid or reserved agent ids and existing agents are refused', async () => {
    await pairAgent(env.base, env.admin, 'taken-agent')
    for (const bad of ['Bad Id', 'all', '']) {
      const r = await req(env.base, 'POST', '/v1/access/request', { body: { agentId: bad } })
      assert.equal(r.status, 400, 'id ' + JSON.stringify(bad))
    }
    const t = await req(env.base, 'POST', '/v1/access/request', { body: { agentId: 'taken-agent' } })
    assert.equal(t.status, 409)
  })
  test('only admins can list/approve/decline', async () => {
    const agent = await pairAgent(env.base, env.admin, 'some-agent')
    assert.equal((await req(env.base, 'GET', '/v1/admin/access-requests', { token: agent.token })).status, 403)
    assert.equal((await req(env.base, 'POST', '/v1/admin/access-requests/1/approve', { token: agent.token, body: {} })).status, 403)
    const l = await req(env.base, 'GET', '/v1/admin/access-requests', { token: env.admin })
    assert.equal(l.status, 200); assert.ok(l.data.requests.some(r => r.agentId === 'muse-two' && r.status === 'pending'))
  })
  test('approve mints a one-time invite bound to a 7-day life; agent redeems; booking completes', async () => {
    const l = (await req(env.base, 'GET', '/v1/admin/access-requests', { token: env.admin })).data.requests
    const reqRow = l.find(r => r.agentId === 'muse-two')
    const a = await req(env.base, 'POST', `/v1/admin/access-requests/${reqRow.id}/approve`, { token: env.admin, body: {} })
    assert.equal(a.status, 200, JSON.stringify(a.data))
    assert.equal(a.data.request.status, 'approved')
    assert.match(a.data.invite.code, /^rh_invite_/)
    assert.match(a.data.invite.joinUrl, /\/join#rh_invite_/)
    assert.equal(a.data.invite.maxUses, 1)
    assert.ok(a.data.invite.expiresAt)
    // the agent can now see approval via public status
    const s = await req(env.base, 'GET', '/v1/access/request/muse-two')
    assert.equal(s.data.status, 'approved')
    // second approval refused
    const again = await req(env.base, 'POST', `/v1/admin/access-requests/${reqRow.id}/approve`, { token: env.admin, body: {} })
    assert.equal(again.status, 409)
    // redeem with the code → agent exists, status becomes completed
    const j = await req(env.base, 'POST', '/v1/join', { body: { invite: a.data.invite.code, agentId: 'muse-two', kind: 'muse' } })
    assert.equal(j.status, 201, JSON.stringify(j.data))
    const s2 = await req(env.base, 'GET', '/v1/access/request/muse-two')
    assert.equal(s2.data.status, 'completed')
    const me = await req(env.base, 'GET', '/v1/agents/me', { token: j.data.token })
    assert.equal(me.data.id, 'muse-two')
  })
  test('decline marks the request declined', async () => {
    const r = await req(env.base, 'POST', '/v1/access/request', { body: { agentId: 'nosy-bot' } })
    const id = (await req(env.base, 'GET', '/v1/admin/access-requests', { token: env.admin })).data.requests.find(x => x.agentId === 'nosy-bot').id
    const d = await req(env.base, 'POST', `/v1/admin/access-requests/${id}/decline`, { token: env.admin, body: {} })
    assert.equal(d.status, 200); assert.equal(d.data.request.status, 'declined')
    const s = await req(env.base, 'GET', '/v1/access/request/nosy-bot')
    assert.equal(s.data.status, 'declined')
    const again = await req(env.base, 'POST', `/v1/admin/access-requests/${id}/approve`, { token: env.admin, body: {} })
    assert.equal(again.status, 409)
  })
  test('approving when the agent id has since been taken is refused', async () => {
    const r = await req(env.base, 'POST', '/v1/access/request', { body: { agentId: 'race-agent' } })
    await pairAgent(env.base, env.admin, 'race-agent')
    const id = (await req(env.base, 'GET', '/v1/admin/access-requests', { token: env.admin })).data.requests.find(x => x.agentId === 'race-agent').id
    const a = await req(env.base, 'POST', `/v1/admin/access-requests/${id}/approve`, { token: env.admin, body: {} })
    assert.equal(a.status, 409)
  })
  test('join page shows the request-access path when no code is supplied', async () => {
    const r = await req(env.base, 'GET', '/join')
    assert.match(r.data, /id="requestBlock"/)
    assert.match(r.data, /\/v1\/access\/request/)
    assert.match(r.data, /Request access/)
  })
})
