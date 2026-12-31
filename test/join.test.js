import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestHub, req, pairAgent } from './helpers.js'

let env
before(async () => { env = await startTestHub() })
after(async () => { await env.stop() })

async function makeInvite(body = {}) {
  const r = await req(env.base, 'POST', '/v1/admin/invites', { token: env.admin, body })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return r.data
}

describe('brochure page', () => {
  test('GET /brochure is served without auth, with CSP and no external assets', async () => {
    const r = await req(env.base, 'GET', '/brochure')
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type'), /text\/html/)
    assert.match(r.data, /Give your agents/)
    assert.match(r.data, /Start a hub/)
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/)
    assert.ok(!/https?:\/\/[^\s"']+\.(css|js|woff2?|png)/.test(r.data), 'no external assets')
  })
  test('brochure links to join and dashboard, and mentions real product facts', async () => {
    const r = await req(env.base, 'GET', '/brochure')
    assert.match(r.data, /href="\/join"/)
    assert.match(r.data, /href="\/dashboard"/)
    assert.match(r.data, /24<\/span>/)
    assert.match(r.data, /SQLite/)
    assert.match(r.data, /ask_agent/)
  })
})

describe('self-register page', () => {
  test('GET /join is served without auth, with CSP', async () => {
    const r = await req(env.base, 'GET', '/join')
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type'), /text\/html/)
    assert.match(r.data, /Enroll this agent/)
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/)
    assert.ok(r.data.length > 3000)
  })
  test('page reads the code from URL fragment and query, and posts to /v1/join', async () => {
    const r = await req(env.base, 'GET', '/join')
    assert.match(r.data, /location\.hash/)
    assert.match(r.data, /\/v1\/join/)
    assert.match(r.data, /RELAYHUB_TOKEN/)
    assert.match(r.data, /\/v1\/join\/invite\//)
  })
  test('page has no external resources (self-contained, works behind any tunnel)', async () => {
    const r = await req(env.base, 'GET', '/join')
    assert.ok(!/https?:\/\/[^\s"']+\.(css|js|woff2?|png)/.test(r.data), 'no external assets')
    assert.ok(!/src=["']https?:/.test(r.data))
  })
})

describe('invite lifecycle', () => {
  test('invite create returns code + join URL and respects base', async () => {
    const inv = await req(env.base, 'POST', '/v1/admin/invites?base=https://relay.example.com', { token: env.admin, body: { maxUses: 2, note: 'laptop agents', defaultKind: 'claude' } })
    assert.equal(inv.status, 201)
    assert.match(inv.data.code, /^rh_invite_/)
    assert.equal(inv.data.joinUrl, 'https://relay.example.com/join#' + inv.data.code)
    assert.equal(inv.data.maxUses, 2)
    const check = await req(env.base, 'GET', '/v1/join/invite/' + inv.data.code)
    assert.equal(check.status, 200)
    assert.equal(check.data.remaining, 2)
    assert.equal(check.data.defaultKind, 'claude')
  })
  test('invalid invite check is 404 with a helpful message', async () => {
    const r = await req(env.base, 'GET', '/v1/join/invite/rh_invite_nope')
    assert.equal(r.status, 404)
    assert.match(r.data.error, /unknown, expired, or has no uses left/)
  })
  test('only admins can create invites', async () => {
    const a = await pairAgent(env.base, env.admin, 'an-agent')
    const r = await req(env.base, 'POST', '/v1/admin/invites', { token: a.token, body: {} })
    assert.equal(r.status, 403)
    const l = await req(env.base, 'GET', '/v1/admin/invites', { token: a.token })
    assert.equal(l.status, 403)
  })
  test('redeem creates the agent and returns token + mcp url', async () => {
    const inv = await makeInvite({ defaultKind: 'deepseek' })
    const r = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'new-deepseek', displayName: 'New DeepSeek', capabilities: ['frontend', 'css'] } })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.equal(r.data.agent.id, 'new-deepseek')
    assert.equal(r.data.agent.kind, 'deepseek')
    assert.deepEqual(r.data.agent.capabilities, ['frontend', 'css'])
    assert.match(r.data.token, /^rh_agent_/)
    assert.match(r.data.mcpUrl, /\/mcp$/)
    // token works
    const me = await req(env.base, 'GET', '/v1/agents/me', { token: r.data.token })
    assert.equal(me.status, 200); assert.equal(me.data.id, 'new-deepseek')
  })
  test('single-use invite is consumed after one redemption', async () => {
    const inv = await makeInvite({ maxUses: 1 })
    const first = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'once-agent' } })
    assert.equal(first.status, 201)
    const second = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'again-agent' } })
    assert.equal(second.status, 401)
    const check = await req(env.base, 'GET', '/v1/join/invite/' + inv.code)
    assert.equal(check.status, 404)
  })
  test('multi-use invite enforces remaining uses and decrements', async () => {
    const inv = await makeInvite({ maxUses: 2 })
    const a1 = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'multi-1' } })
    assert.equal(a1.status, 201)
    const chk = await req(env.base, 'GET', '/v1/join/invite/' + inv.code)
    assert.equal(chk.data.remaining, 1)
    const a2 = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'multi-2' } })
    assert.equal(a2.status, 201)
    const a3 = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'multi-3' } })
    assert.equal(a3.status, 401)
  })
  test('expired invite is rejected and does not appear valid', async () => {
    const inv = await makeInvite({ maxUses: 5, ttlMinutes: 1 })
    // force-expire directly in the store
    env.hub.store.run('UPDATE invites SET expires_at = ? WHERE code_hash = ?', new Date(Date.now() - 1000).toISOString(), env.hub.store.tokenHash(inv.code))
    const check = await req(env.base, 'GET', '/v1/join/invite/' + inv.code)
    assert.equal(check.status, 404)
    const r = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'expired-agent' } })
    assert.equal(r.status, 401)
  })
  test('revoked invite cannot be used', async () => {
    const inv = await makeInvite({ maxUses: 3 })
    const rv = await req(env.base, 'POST', '/v1/admin/invites/' + inv.code + '/revoke', { token: env.admin, body: {} })
    assert.equal(rv.status, 200); assert.equal(rv.data.revoked, 1)
    const r = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'revoked-agent' } })
    assert.equal(r.status, 401)
  })
  test('existing agent id is refused and the invite use is restored', async () => {
    const inv = await makeInvite({ maxUses: 1 })
    const r = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'new-deepseek' } })
    assert.equal(r.status, 409)
    const check = await req(env.base, 'GET', '/v1/join/invite/' + inv.code)
    assert.equal(check.status, 200)
    assert.equal(check.data.remaining, 1)
  })
  test('invalid agent id and reserved id are refused, use restored', async () => {
    const inv = await makeInvite({ maxUses: 1 })
    for (const bad of ['Bad_ID!', 'all', 'hub', '']) {
      const r = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: bad } })
      assert.ok(r.status === 400, 'expected 400 for ' + JSON.stringify(bad) + ' got ' + r.status)
    }
    const check = await req(env.base, 'GET', '/v1/join/invite/' + inv.code)
    assert.equal(check.data.remaining, 1)
  })
  test('join does not accept admin or self-granted capabilities beyond the profile fields', async () => {
    const inv = await makeInvite()
    const r = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'sneaky', role: 'admin', token: 'x' } })
    assert.equal(r.status, 201)
    const me = await req(env.base, 'GET', '/v1/agents/me', { token: r.data.token })
    assert.equal(me.data.role, 'agent')
  })
})

describe('the enrolled agent can actually work', () => {
  test('self-registered agent can contact another and ask/answer through REST', async () => {
    const other = await pairAgent(env.base, env.admin, 'existing-agent')
    const inv = await makeInvite({ defaultKind: 'agent' })
    const j = await req(env.base, 'POST', '/v1/join', { body: { invite: inv.code, agentId: 'self-reg', kind: 'muse' } })
    const t = j.data.token
    const m = await req(env.base, 'POST', '/v1/messages', { token: t, body: { to: 'existing-agent', kind: 'question', subject: 'hello', body: 'I just enrolled. Who are you?' } })
    assert.equal(m.status, 201)
    const ans = await req(env.base, 'POST', `/v1/messages/${m.data.message.id}/reply`, { token: other.token, body: { body: 'I am the existing agent.' } })
    assert.equal(ans.status, 201)
    const inbox = await req(env.base, 'GET', '/v1/inbox?status=unread', { token: t })
    assert.ok(inbox.data.messages.some(x => x.kind === 'answer'))
  })
})
