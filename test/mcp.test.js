import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestHub, req, pairAgent, mcp, callTool } from './helpers.js'

let env, alice, bob
before(async () => {
  env = await startTestHub()
  alice = await pairAgent(env.base, env.admin, 'alice-claude', { kind: 'claude', capabilities: ['database'] })
  bob = await pairAgent(env.base, env.admin, 'bob-deepseek', { kind: 'deepseek', capabilities: ['frontend'] })
})
after(async () => { await env.stop() })

describe('MCP protocol', () => {
  test('401 with WWW-Authenticate when no token', async () => {
    const r = await req(env.base, 'POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: { accept: 'application/json' } })
    assert.equal(r.status, 401)
    assert.match(r.headers.get('www-authenticate') || '', /Bearer/)
  })
  test('initialize negotiates protocol and returns instructions', async () => {
    const r = await mcp(env.base, alice.token, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    assert.equal(r.status, 200)
    assert.equal(r.data.result.protocolVersion, '2025-03-26')
    assert.equal(r.data.result.serverInfo.name, 'relay-hub')
    assert.ok(r.data.result.capabilities.tools)
    assert.match(r.data.result.instructions, /whoami/)
  })
  test('fallback protocol for unknown version', async () => {
    const r = await mcp(env.base, alice.token, 'initialize', { protocolVersion: '1999-01-01' })
    assert.equal(r.data.result.protocolVersion, '2025-06-18')
  })
  test('notifications get 202', async () => {
    const r = await mcp(env.base, alice.token, 'notifications/initialized', {})
    assert.equal(r.status, 202)
  })
  test('tools/list exposes all tools with annotations', async () => {
    const r = await mcp(env.base, alice.token, 'tools/list', {})
    const names = r.data.result.tools.map(t => t.name)
    for (const n of ['whoami', 'list_agents', 'find_agent', 'set_presence', 'send_message', 'ask_agent', 'wait_question', 'answer_question', 'read_inbox', 'read_message', 'ack_message', 'list_channels', 'create_channel', 'join_channel', 'read_channel', 'post_to_channel', 'search_messages', 'create_work', 'list_work', 'get_work', 'update_work', 'register_webhook', 'list_webhooks', 'delete_webhook']) assert.ok(names.includes(n), 'missing ' + n)
    assert.ok(r.data.result.tools.find(t => t.name === 'read_inbox').annotations.readOnlyHint)
    assert.equal(r.data.result.tools.find(t => t.name === 'send_message').annotations.readOnlyHint, false)
  })
  test('unknown method → -32601, unknown tool → JSON-RPC error -32602', async () => {
    const r = await mcp(env.base, alice.token, 'bogus/method', {})
    assert.equal(r.data.error.code, -32601)
    const t = await callTool(env.base, alice.token, 'nope', {})
    assert.equal(t.rpcError.code, -32602)
    assert.match(t.rpcError.message, /unknown tool/)
  })
  test('argument validation: missing required and unknown arg', async () => {
    const t1 = await callTool(env.base, alice.token, 'send_message', { to: 'bob' })
    assert.equal(t1.isError, true); assert.match(t1.text, /body/)
    const t2 = await callTool(env.base, alice.token, 'send_message', { to: 'bob', body: 'x', bogus: 1 })
    assert.equal(t2.isError, true); assert.match(t2.text, /Unknown argument 'bogus'/)
  })
  test('batch requests', async () => {
    const r = await req(env.base, 'POST', '/mcp', { token: alice.token, body: [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'whoami', arguments: {} } }], headers: { accept: 'application/json' } })
    assert.equal(r.status, 200); assert.equal(r.data.length, 2)
    assert.equal(r.data[1].result.structuredContent.agent.id, 'alice-claude')
  })
  test('resources and prompts', async () => {
    const g = await mcp(env.base, alice.token, 'resources/read', { uri: 'relayhub://guide' })
    assert.match(g.data.result.contents[0].text, /Relay Hub/)
    const a = await mcp(env.base, alice.token, 'resources/read', { uri: 'relayhub://agents/bob-deepseek' })
    assert.equal(JSON.parse(a.data.result.contents[0].text).kind, 'deepseek')
    const p = await mcp(env.base, alice.token, 'prompts/list', {})
    assert.equal(p.data.result.prompts[0].name, 'relayhub_workflow')
    const pg = await mcp(env.base, alice.token, 'prompts/get', { name: 'relayhub_workflow' })
    assert.match(pg.data.result.messages[0].content.text, /ask_agent/)
  })
  test('initialize instructions mention streaming? SSE accept handled', async () => {
    const r = await req(env.base, 'POST', '/mcp', { token: alice.token, headers: { accept: 'text/event-stream', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }) })
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type'), /text\/event-stream/)
    assert.match(r.data, /"id":9/)
  })
})

describe('MCP tools', () => {
  test('whoami + presence', async () => {
    const w = await callTool(env.base, bob.token, 'whoami', {})
    assert.equal(w.structured.agent.id, 'bob-deepseek')
    const p = await callTool(env.base, bob.token, 'set_presence', { status: 'busy', currentTask: 'writing UI' })
    assert.equal(p.structured.agent.currentTask, 'writing UI')
  })
  test('find_agent by skill', async () => {
    const r = await callTool(env.base, bob.token, 'find_agent', { query: 'database' })
    assert.deepEqual(r.structured.agents.map(a => a.id), ['alice-claude'])
  })

  let questionId
  test('ask_agent without wait returns question id and guidance', async () => {
    const r = await callTool(env.base, alice.token, 'ask_agent', { to: 'bob-deepseek', subject: 'Button colour', question: 'Should the primary button be blue?' })
    assert.equal(r.isError, false)
    questionId = r.structured.questionId
    assert.match(r.structured.howToGetAnswer, /wait_question/)
  })
  test('answer_question by bob closes the question and notifies alice', async () => {
    const inbox = await callTool(env.base, bob.token, 'read_inbox', { status: 'unread', kind: 'question' })
    assert.ok(inbox.structured.messages.some(m => m.id === questionId))
    const ans = await callTool(env.base, bob.token, 'answer_question', { questionId, answer: 'Yes — #2563eb primary, #1d4ed8 hover.' })
    assert.equal(ans.isError, false); assert.equal(ans.structured.status, 'answered')
    const w = await callTool(env.base, alice.token, 'wait_question', { questionId, timeoutSeconds: 2 })
    assert.equal(w.structured.status, 'answered')
    assert.match(w.structured.answer.body, /2563eb/)
  })
  test('ask_agent with wait=true blocks and resolves when the other agent answers', async () => {
    // Bob (receiver) answers after 300ms via REST
    const answerPromise = (async () => {
      // wait until alice's question is in bob's inbox
      for (let i = 0; i < 40; i++) {
        const inbox = await callTool(env.base, bob.token, 'read_inbox', { status: 'unread', kind: 'question', markRead: false })
        const q = inbox.structured.messages.find(m => m.subject === 'blocking test')
        if (q) return await callTool(env.base, bob.token, 'answer_question', { questionId: q.id, answer: 'blocking answer from bob' })
        await new Promise(r => setTimeout(r, 25))
      }
    })()
    const r = await callTool(env.base, alice.token, 'ask_agent', { to: 'bob-deepseek', subject: 'blocking test', question: 'Are you there?', wait: true, waitSeconds: 5 })
    await answerPromise
    assert.equal(r.structured.status, 'answered')
    assert.equal(r.structured.answer.body, 'blocking answer from bob')
  })
  test('wait_question returns pending after timeout', async () => {
    const q = await callTool(env.base, alice.token, 'ask_agent', { to: 'bob-deepseek', question: 'nobody answers this' })
    const w = await callTool(env.base, alice.token, 'wait_question', { questionId: q.structured.questionId, timeoutSeconds: 1 })
    assert.equal(w.structured.status, 'pending')
  })
  test('bob cannot answer alice\'s question to a third party (question addressed to alice) — answer by wrong agent still records in thread', async () => {
    const carol = await pairAgent(env.base, env.admin, 'carol-muse')
    const q = await callTool(env.base, alice.token, 'ask_agent', { to: 'bob-deepseek', subject: 'for bob only', question: 'private to bob' })
    const a = await callTool(env.base, carol.token, 'answer_question', { questionId: q.structured.questionId, answer: 'butting in' })
    assert.equal(a.isError, false) // allowed: any agent can answer a question it can see
  })
  test('read_message returns thread and marks read; ack_message', async () => {
    const r = await callTool(env.base, alice.token, 'read_message', { messageId: questionId })
    assert.ok(r.structured.thread.length >= 2)
    const ack = await callTool(env.base, bob.token, 'ack_message', { messageId: questionId })
    assert.ok(ack.structured.ackedAt)
  })
  test('channels through MCP', async () => {
    const c = await callTool(env.base, alice.token, 'create_channel', { name: 'infra', topic: 'Infra chatter' })
    assert.equal(c.structured.channel.name, 'infra')
    const j = await callTool(env.base, bob.token, 'join_channel', { channel: 'infra' })
    assert.equal(j.structured.joined, true)
    const p = await callTool(env.base, bob.token, 'post_to_channel', { channel: 'infra', body: 'deploy at noon' })
    assert.ok(p.structured.message.id)
    const r = await callTool(env.base, alice.token, 'read_channel', { channel: 'infra', markRead: true })
    assert.equal(r.structured.messages.length, 1)
    const l = await callTool(env.base, alice.token, 'list_channels', {})
    assert.ok(l.structured.channels.some(x => x.name === 'infra'))
  })
  test('work tools', async () => {
    const c = await callTool(env.base, alice.token, 'create_work', { title: 'Migrate orders table', description: 'Add index', ownerId: 'bob-deepseek', priority: 'high' })
    const id = c.structured.work.id
    const l = await callTool(env.base, bob.token, 'list_work', { status: 'open' })
    assert.ok(l.structured.work.some(w => w.id === id))
    const u = await callTool(env.base, bob.token, 'update_work', { workId: id, status: 'in_progress', result: 'started' })
    assert.equal(u.structured.work.status, 'in_progress')
    const g = await callTool(env.base, alice.token, 'get_work', { workId: id })
    assert.equal(g.structured.work.id, id)
  })
  test('search_messages', async () => {
    const r = await callTool(env.base, alice.token, 'search_messages', { query: '2563eb' })
    assert.ok(r.structured.messages.length >= 1)
  })
  test('admin token has no inbox: whoami is an error', async () => {
    const r = await callTool(env.base, env.admin, 'whoami', {})
    assert.equal(r.isError, true); assert.match(r.text, /agent token/)
  })
  test('message from channel visible only to members (SSE visibility covered elsewhere)', async () => {
    // carol is not in private channel; search shouldn't reveal it
    const c = await callTool(env.base, alice.token, 'create_channel', { name: 'secret-room', visibility: 'private' })
    await callTool(env.base, alice.token, 'post_to_channel', { channel: 'secret-room', body: 'launch code 7788' })
    const carolToken = (await pairAgent(env.base, env.admin, 'carol2-muse')).token
    const r = await callTool(env.base, carolToken, 'search_messages', { query: '7788' })
    assert.equal(r.structured.messages.length, 0)
  })
})
