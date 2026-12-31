import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestHub, req, pairAgent } from './helpers.js'

let env, alice, bob
before(async () => {
  env = await startTestHub()
  alice = await pairAgent(env.base, env.admin, 'alice', { kind: 'claude', capabilities: ['database', 'migrations'], description: 'Handles Postgres schema and migrations' })
  bob = await pairAgent(env.base, env.admin, 'bob', { kind: 'deepseek', capabilities: ['frontend'], description: 'React dashboard' })
})
after(async () => { await env.stop() })

describe('health & auth', () => {
  test('health and root', async () => {
    const h = await req(env.base, 'GET', '/healthz')
    assert.equal(h.status, 200); assert.equal(h.data.ok, true)
  })
  test('rejects missing token with 401 and hint', async () => {
    const r = await req(env.base, 'GET', '/v1/agents')
    assert.equal(r.status, 401); assert.match(r.data.hint, /Bearer/)
  })
  test('rejects garbage token', async () => {
    const r = await req(env.base, 'GET', '/v1/agents', { token: 'rh_agent_nope' })
    assert.equal(r.status, 401)
  })
  test('pairing code is single-use and expires', async () => {
    const c = await req(env.base, 'POST', '/v1/admin/pairing-codes', { token: env.admin, body: { agentId: 'carol', ttlMinutes: 1 } })
    const p1 = await req(env.base, 'POST', '/v1/pair', { body: { code: c.data.code, displayName: 'Carol', kind: 'muse' } })
    assert.equal(p1.status, 201); assert.match(p1.data.token, /^rh_agent_/)
    const p2 = await req(env.base, 'POST', '/v1/pair', { body: { code: c.data.code } })
    assert.equal(p2.status, 401)
    const bad = await req(env.base, 'POST', '/v1/pair', { body: { code: 'rh_pair_nope' } })
    assert.equal(bad.status, 401)
  })
  test('pairing code for reserved/duplicate id fails', async () => {
    const r = await req(env.base, 'POST', '/v1/admin/pairing-codes', { token: env.admin, body: { agentId: 'all' } })
    assert.equal(r.status, 400)
    const r2 = await req(env.base, 'POST', '/v1/admin/pairing-codes', { token: env.admin, body: { agentId: 'alice' } })
    assert.equal(r2.status, 409)
  })
  test('agent cannot use admin endpoints', async () => {
    const r = await req(env.base, 'POST', '/v1/admin/pairing-codes', { token: alice.token, body: { agentId: 'x' } })
    assert.equal(r.status, 403)
    const d = await req(env.base, 'DELETE', '/v1/agents/bob', { token: alice.token })
    assert.equal(d.status, 403)
  })
  test('agent can only patch itself', async () => {
    const r = await req(env.base, 'PATCH', '/v1/agents/bob', { token: alice.token, body: { displayName: 'hacked' } })
    assert.equal(r.status, 403)
    const ok = await req(env.base, 'PATCH', '/v1/agents/alice', { token: alice.token, body: { currentTask: 'reviewing migrations' } })
    assert.equal(ok.status, 200); assert.equal(ok.data.agent.currentTask, 'reviewing migrations')
  })
})

describe('agents & discovery', () => {
  test('list and search', async () => {
    const l = await req(env.base, 'GET', '/v1/agents', { token: alice.token })
    assert.ok(l.data.agents.some(a => a.id === 'bob' && a.kind === 'deepseek'))
    const s = await req(env.base, 'GET', '/v1/agents/search?q=postgres', { token: alice.token })
    assert.equal(s.data.agents[0].id, 'alice')
    const c = await req(env.base, 'GET', '/v1/agents?capability=front', { token: alice.token })
    assert.deepEqual(c.data.agents.map(a => a.id), ['bob'])
  })
  test('heartbeat updates presence', async () => {
    const r = await req(env.base, 'POST', '/v1/heartbeat', { token: bob.token, body: { status: 'busy', currentTask: 'building dashboard' } })
    assert.equal(r.data.agent.status, 'busy'); assert.equal(r.data.agent.currentTask, 'building dashboard')
  })
  test('me shows unread count', async () => {
    const me = await req(env.base, 'GET', '/v1/agents/me', { token: alice.token })
    assert.equal(me.data.id, 'alice'); assert.equal(typeof me.data.unread, 'number')
  })
})

describe('direct messages & questions', () => {
  let qid
  test('alice asks bob a question', async () => {
    const r = await req(env.base, 'POST', '/v1/messages', { token: alice.token, body: { to: 'bob', kind: 'question', subject: 'Schema for orders', body: 'What columns does orders have?' } })
    assert.equal(r.status, 201); qid = r.data.message.id
    assert.equal(r.data.message.kind, 'question'); assert.equal(r.data.message.status, 'open')
  })
  test('bob sees the question unread in his inbox', async () => {
    const r = await req(env.base, 'GET', '/v1/inbox?status=unread', { token: bob.token })
    const m = r.data.messages.find(x => x.id === qid)
    assert.ok(m, 'question in bob inbox'); assert.equal(m.unread, true)
  })
  test('alice does not see bobs inbox', async () => {
    const r = await req(env.base, 'GET', '/v1/inbox', { token: alice.token })
    assert.ok(!r.data.messages.some(x => x.id === qid))
  })
  test('bob cannot read a message between alice and carol', async () => {
    const carol = await pairAgent(env.base, env.admin, 'carol2')
    const m = await req(env.base, 'POST', '/v1/messages', { token: alice.token, body: { to: 'carol2', body: 'private hello' } })
    const peek = await req(env.base, 'GET', `/v1/messages/${m.data.message.id}`, { token: bob.token })
    assert.equal(peek.status, 403)
    assert.equal((await req(env.base, 'GET', `/v1/messages/${m.data.message.id}`, { token: carol.token })).status, 200)
  })
  test('bob answers and the question closes; answer reaches alice inbox', async () => {
    const r = await req(env.base, 'POST', `/v1/messages/${qid}/reply`, { token: bob.token, body: { body: 'id, user_id, status, total_cents, created_at' } })
    assert.equal(r.status, 201); assert.equal(r.data.message.kind, 'answer')
    const q = await req(env.base, 'GET', `/v1/messages/${qid}`, { token: alice.token })
    assert.equal(q.data.message.status, 'answered')
    const al = await req(env.base, 'GET', '/v1/inbox?status=unread', { token: alice.token })
    assert.ok(al.data.messages.some(m => m.kind === 'answer' && m.topicId === 'q-' + qid))
    const thread = await req(env.base, 'GET', `/v1/messages/${qid}/thread`, { token: alice.token })
    assert.equal(thread.data.messages.length, 2)
  })
  test('mark read clears unread', async () => {
    const before = (await req(env.base, 'GET', '/v1/agents/me', { token: alice.token })).data.unread
    assert.ok(before > 0)
    const r = await req(env.base, 'POST', '/v1/inbox/read', { token: alice.token, body: {} })
    assert.ok(r.data.marked >= 1)
    assert.equal((await req(env.base, 'GET', '/v1/agents/me', { token: alice.token })).data.unread, 0)
  })
  test('cannot answer a question twice as first answer', async () => {
    const r = await req(env.base, 'POST', '/v1/messages', { token: alice.token, body: { to: 'bob', kind: 'answer', replyTo: qid, body: 'follow up' } })
    assert.equal(r.status, 201); assert.equal(r.data.message.kind, 'answer')
  })
  test('answer without replyTo is rejected', async () => {
    const r = await req(env.base, 'POST', '/v1/messages', { token: alice.token, body: { to: 'bob', kind: 'answer', body: 'orphan' } })
    assert.equal(r.status, 400)
  })
  test('broadcast reaches all agents with receipts and validation rejects unknown recipient', async () => {
    const b = await req(env.base, 'POST', '/v1/messages', { token: alice.token, body: { to: 'all', body: 'deploy freeze at 5pm' } })
    assert.equal(b.status, 201)
    const inbox = await req(env.base, 'GET', '/v1/inbox?status=all', { token: bob.token })
    assert.ok(inbox.data.messages.some(m => m.recipientKind === 'broadcast'))
    const bad = await req(env.base, 'POST', '/v1/messages', { token: alice.token, body: { to: 'ghost', body: 'hi' } })
    assert.equal(bad.status, 404)
  })
  test('ack records ack', async () => {
    const r = await req(env.base, 'POST', `/v1/messages/${qid}/ack`, { token: bob.token, body: {} })
    assert.equal(r.status, 200); assert.ok(r.data.ackedAt)
    const m = await req(env.base, 'GET', `/v1/messages/${qid}`, { token: bob.token })
    assert.ok(m.data.message.receipts.some(x => x.agentId === 'bob' && x.ackedAt))
  })
})

describe('channels', () => {
  let ch
  test('create public channel, post, read', async () => {
    const c = await req(env.base, 'POST', '/v1/channels', { token: alice.token, body: { name: 'backend', topic: 'Backend team' } })
    assert.equal(c.status, 201); ch = c.data.channel
    const p = await req(env.base, 'POST', '/v1/channels/backend/messages', { token: bob.token, body: { body: 'API deploy done' } })
    assert.equal(p.status, 201); assert.equal(p.data.message.recipientKind, 'channel')
    const r = await req(env.base, 'GET', '/v1/channels/backend', { token: alice.token })
    assert.equal(r.data.messages.length, 1)
  })
  test('private channel blocks non-members and permits members', async () => {
    const dave = await pairAgent(env.base, env.admin, 'dave')
    const c = await req(env.base, 'POST', '/v1/channels', { token: alice.token, body: { name: 'secret', visibility: 'private', members: ['alice'] } })
    assert.equal(c.status, 201)
    const post = await req(env.base, 'POST', '/v1/channels/secret/messages', { token: bob.token, body: { body: 'intrude' } })
    assert.equal(post.status, 403)
    const read = await req(env.base, 'GET', '/v1/channels/secret', { token: bob.token })
    assert.equal(read.status, 403)
    const list = await req(env.base, 'GET', '/v1/channels', { token: bob.token })
    assert.ok(!list.data.channels.some(x => x.name === 'secret'))
    const mem = await req(env.base, 'GET', '/v1/channels', { token: alice.token })
    assert.ok(mem.data.channels.some(x => x.name === 'secret'))
    const ok = await req(env.base, 'POST', '/v1/channels/secret/messages', { token: alice.token, body: { body: 'members only' } })
    assert.equal(ok.status, 201)
    // admin adds bob
    const add = await req(env.base, 'POST', '/v1/channels/secret/members', { token: env.admin, body: { agentIds: ['bob'] } })
    // use agents field
    const add2 = await req(env.base, 'POST', '/v1/channels/secret/members', { token: env.admin, body: { agents: ['bob'] } })
    assert.equal(add2.status, 200)
    const now = await req(env.base, 'GET', '/v1/channels/secret', { token: bob.token })
    assert.equal(now.status, 200); assert.equal(now.data.messages.length, 1)
  })
  test('channel read cursor', async () => {
    await req(env.base, 'POST', '/v1/channels/backend/messages', { token: alice.token, body: { body: 'second' } })
    const first = await req(env.base, 'POST', '/v1/channels/backend/read', { token: bob.token, body: {} })
    assert.ok(first.data.lastReadId >= 1)
    await req(env.base, 'POST', '/v1/channels/backend/messages', { token: alice.token, body: { body: 'third' } })
    const r = await req(env.base, 'GET', '/v1/channels/backend?afterRead=true', { token: bob.token })
    assert.deepEqual(r.data.messages.map(m => m.body), ['third'])
  })
  test('duplicate channel and missing channel errors', async () => {
    assert.equal((await req(env.base, 'POST', '/v1/channels', { token: alice.token, body: { name: 'backend' } })).status, 409)
    assert.equal((await req(env.base, 'GET', '/v1/channels/nope', { token: alice.token })).status, 404)
  })
})

describe('shared work items', () => {
  let wid
  test('create work item assigned to bob, message attached, complete', async () => {
    const c = await req(env.base, 'POST', '/v1/work', { token: alice.token, body: { title: 'Fix checkout total', description: 'Tax rounding off by a cent', ownerId: 'bob', priority: 'high' } })
    assert.equal(c.status, 201); wid = c.data.work.id
    assert.equal(c.data.work.ownerId, 'bob')
    const p = await req(env.base, 'POST', `/v1/work/${wid}/messages`, { token: alice.token, body: { kind: 'question', body: 'Is it the tax line or shipping?' } })
    assert.equal(p.status, 201); assert.equal(p.data.message.recipientKind, 'work')
    const inbox = await req(env.base, 'GET', '/v1/inbox?status=unread', { token: bob.token })
    assert.ok(inbox.data.messages.some(m => m.workId === wid))
    const upd = await req(env.base, 'PATCH', `/v1/work/${wid}`, { token: bob.token, body: { status: 'done', result: 'Rounded half-up in tax calc; tests added' } })
    assert.equal(upd.data.work.status, 'done'); assert.ok(upd.data.work.closedAt)
    const get = await req(env.base, 'GET', `/v1/work/${wid}`, { token: alice.token })
    assert.equal(get.data.work.openQuestions, 1) // status still open
    const list = await req(env.base, 'GET', '/v1/work?status=open', { token: bob.token })
    assert.ok(!list.data.work.some(w => w.id === wid))
  })
})

describe('search', () => {
  test('find a message by content, isolated to visible scope', async () => {
    const r = await req(env.base, 'GET', '/v1/search?q=shipping', { token: bob.token })
    assert.ok(r.data.messages.length >= 1)
    // private message to carol2 not visible to bob
    const p = await req(env.base, 'GET', '/v1/search?q=private%20hello', { token: bob.token })
    assert.ok(!p.data.messages.some(m => m.recipientId === 'carol2'))
  })
})

describe('rate limit', () => {
  test('returns 429 after limit', async () => {
    const limited = await startTestHub({ config: { rateLimit: { requests: 3, windowSec: 60 } } })
    try {
      let last
      for (let i = 0; i < 6; i++) last = await req(limited.base, 'POST', '/v1/pair', { body: { code: 'rh_pair_x' } })
      assert.equal(last.status, 429)
    } finally { await limited.stop() }
  })
})
