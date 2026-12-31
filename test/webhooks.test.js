import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { startTestHub, req, pairAgent, callTool } from './helpers.js'
import { verifyWebhookSignature, signWebhook } from '../src/store.js'

let env, alice, bob, receiver, received
before(async () => {
  env = await startTestHub({ config: { webhooks: { maxAttempts: 4, timeoutMs: 800, baseDelayMs: 40, maxDelayMs: 120 } } })
  alice = await pairAgent(env.base, env.admin, 'alice-claude')
  bob = await pairAgent(env.base, env.admin, 'bob-deepseek')
  received = []
  receiver = createServer((rq, rs) => {
    const chunks = []
    rq.on('data', c => chunks.push(c))
    rq.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const item = { headers: rq.headers, body }
      received.push(item)
      // Mode: path /fail returns 500 always; /once fails first then 200; default 200
      if (rq.url === '/fail') { rs.writeHead(500); rs.end('nope'); return }
      if (rq.url === '/once' && rq.headers['x-relayhub-attempt'] === '1') { rs.writeHead(503); rs.end('try again'); return }
      rs.writeHead(200); rs.end('ok')
    })
  })
  await new Promise(r => receiver.listen(0, '127.0.0.1', r))
})
after(async () => { await env.stop(); await new Promise(r => receiver.close(r)) })
const recvBase = () => `http://127.0.0.1:${receiver.address().port}`

const waitFor = async (fn, ms = 2000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 20)) }
  return fn()
}

describe('webhooks', () => {
  let wh, secret
  test('bob registers a webhook for message events', async () => {
    const r = await req(env.base, 'POST', '/v1/webhooks', { token: bob.token, body: { url: recvBase() + '/ok', events: ['message.created', 'message.question', 'message.answer'] } })
    assert.equal(r.status, 201); wh = r.data.webhook; secret = wh.secret
    assert.match(secret, /^whsec_/)
  })
  test('webhook list hides secrets', async () => {
    const l = await req(env.base, 'GET', '/v1/webhooks', { token: bob.token })
    assert.equal(l.data.webhooks[0].secret, undefined)
    assert.equal(l.data.webhooks[0].hasSecret, true)
  })
  test('alice message to bob triggers a signed delivery', async () => {
    const before = received.length
    const m = await req(env.base, 'POST', '/v1/messages', { token: alice.token, body: { to: 'bob-deepseek', body: 'webhook ping' } })
    assert.equal(m.status, 201)
    assert.ok(await waitFor(() => received.length > before), 'delivery arrived')
    const d = received[received.length - 1]
    assert.equal(d.headers['x-relayhub-event'], 'message.created')
    assert.ok(d.headers['x-relayhub-delivery'])
    const ts = d.headers['x-relayhub-timestamp']
    assert.match(d.headers['x-relayhub-signature'], /^v1=[0-9a-f]{64}$/)
    assert.equal(verifyWebhookSignature(secret, ts, d.body, d.headers['x-relayhub-signature']), true)
    // tamper detection
    assert.equal(verifyWebhookSignature(secret, ts, d.body + ' ', d.headers['x-relayhub-signature']), false)
    assert.equal(verifyWebhookSignature('wrong', ts, d.body, d.headers['x-relayhub-signature']), false)
    const payload = JSON.parse(d.body)
    assert.equal(payload.event, 'message.created')
    assert.equal(payload.data.message.body, 'webhook ping')
    assert.equal(payload.data.message.senderId, 'alice-claude')
    // no self notification: a note bob sends to himself must not trigger bob's own hook
    const before2 = received.length
    await req(env.base, 'POST', '/v1/messages', { token: bob.token, body: { to: 'bob-deepseek', kind: 'note', body: 'self note' } })
    await new Promise(r => setTimeout(r, 150))
    const newOnes = received.slice(before2)
    assert.equal(newOnes.filter(x => JSON.parse(x.body).delivery?.agentId === 'bob-deepseek').length, 0)
  })
  test('question event uses message.question', async () => {
    const before = received.length
    const r = await callTool(env.base, alice.token, 'ask_agent', { to: 'bob-deepseek', question: 'are you there?' })
    assert.ok(await waitFor(() => received.length > before))
    assert.equal(received[received.length - 1].headers['x-relayhub-event'], 'message.question')
    // now bob answers → the answer goes to alice; bob gets no message.answer for his own answer
    const before2 = received.length
    await callTool(env.base, bob.token, 'answer_question', { questionId: r.structured.questionId, answer: 'yes' })
    await new Promise(r2 => setTimeout(r2, 150))
    assert.equal(received.slice(before2).filter(x => x.headers['x-relayhub-event'] === 'message.answer' && JSON.parse(x.body).delivery?.agentId === 'bob-deepseek').length, 0)
  })
  test('delivery is retried after 503 then succeeds', async () => {
    // bob (the asker) registers a hook on message.answer, so alice's answer is delivered to it
    const reg = await req(env.base, 'POST', '/v1/webhooks', { token: bob.token, body: { url: recvBase() + '/once', events: ['message.answer'] } })
    assert.equal(reg.status, 201)
    const q = await callTool(env.base, bob.token, 'ask_agent', { to: 'alice-claude', question: 'answer triggers bob webhook' })
    await callTool(env.base, alice.token, 'answer_question', { questionId: q.structured.questionId, answer: 'here' })
    const ok = await waitFor(() => received.some(x => x.headers['x-relayhub-event'] === 'message.answer' && x.headers['x-relayhub-attempt'] === '2'), 3000)
    assert.ok(ok, 'retried delivery delivered on attempt 2')
  })
  test('permanently failing endpoint goes dead after maxAttempts', async () => {
    const reg = await req(env.base, 'POST', '/v1/webhooks', { token: alice.token, body: { url: recvBase() + '/fail', events: ['message.created'] } })
    assert.equal(reg.status, 201)
    const id = reg.data.webhook.id
    await req(env.base, 'POST', '/v1/messages', { token: bob.token, body: { to: 'alice-claude', body: 'will bounce' } })
    const dead = await waitFor(async () => false, 0)
    // poll deliveries until dead
    let deliveries
    const end = Date.now() + 4000
    do {
      deliveries = (await req(env.base, 'GET', `/v1/webhooks/${id}/deliveries`, { token: alice.token })).data.deliveries
      if (deliveries.some(d => d.status === 'dead')) break
      await new Promise(r => setTimeout(r, 50))
    } while (Date.now() < end)
    const d = deliveries.find(x => x.status === 'dead')
    assert.ok(d, 'delivery marked dead: ' + JSON.stringify(deliveries))
    assert.equal(d.attempts, 4)
    assert.equal(d.lastStatus, 500)
    // admin can retry
    const rr = await req(env.base, 'POST', `/v1/webhooks/deliveries/${d.id}/retry`, { token: env.admin, body: {} })
    assert.equal(rr.status, 200)
  })
  test('test delivery endpoint', async () => {
    const before = received.length
    const r = await req(env.base, 'POST', `/v1/webhooks/${wh.id}/test`, { token: bob.token, body: {} })
    assert.equal(r.status, 202)
    assert.ok(await waitFor(() => received.length > before && received[received.length - 1].headers['x-relayhub-event'] === 'webhook.test'))
  })
  test('webhook ownership: bob cannot see alice webhook', async () => {
    const list = await req(env.base, 'GET', '/v1/webhooks', { token: alice.token })
    const bobWebhookId = wh.id
    const r = await req(env.base, 'GET', `/v1/webhooks/${bobWebhookId}`, { token: alice.token })
    assert.equal(r.status, 403)
  })
  test('invalid url rejected', async () => {
    const r = await req(env.base, 'POST', '/v1/webhooks', { token: alice.token, body: { url: 'ftp://x' } })
    assert.equal(r.status, 400)
  })
  test('work.updated event on work change', async () => {
    const reg = await req(env.base, 'POST', '/v1/webhooks', { token: bob.token, body: { url: recvBase() + '/ok', events: ['work.updated'] } })
    assert.equal(reg.status, 201)
    const c = await req(env.base, 'POST', '/v1/work', { token: alice.token, body: { title: 'webhook work' } })
    await req(env.base, 'PATCH', `/v1/work/${c.data.work.id}`, { token: bob.token, body: { status: 'in_progress' } })
    const ok = await waitFor(() => received.some(x => x.headers['x-relayhub-event'] === 'work.updated'))
    assert.ok(ok)
  })
})

describe('signature helper', () => {
  test('format and roundtrip', () => {
    const body = '{"a":1}'
    const sig = signWebhook('s', '123', body)
    assert.match(sig, /^v1=/)
    assert.equal(verifyWebhookSignature('s', '123', body, sig), true)
    assert.equal(verifyWebhookSignature('s', '124', body, sig), false)
    assert.equal(verifyWebhookSignature('s', '123', body, 'v0=abc v1=deadbeef'), false)
  })
})
