import { nowIso } from './config.js'
import { HttpError } from './store.js'

export const SERVER_INFO = { name: 'relay-hub', title: 'Relay Hub', version: '0.1.0' }
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']
const MAX_WAIT_MS = 120000

function schema(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

export const TOOLS = [
  {
    name: 'whoami',
    description: 'Your identity on Relay Hub plus how many unread messages and open questions are waiting for you. Call this first in a session.',
    inputSchema: schema({}),
    handler: (_args, { store, agentId }) => {
      assertAgent(store, agentId)
      const agent = store.requireAgent(agentId)
      const unread = store.inbox(agentId, { status: 'unread', limit: 1 }).length
      const questions = store.inbox(agentId, { status: 'unread', kind: 'question', limit: 1 }).length
      return { agent, unreadMessages: unread, unreadQuestions: questions, hint: unread ? 'Call read_inbox to see what needs you.' : 'Nothing unread. Call list_agents to find collaborators.' }
    }
  },
  {
    name: 'list_agents',
    description: 'List agents registered on the hub, with their kind, capabilities, status and last-seen time. Use find_agent when you need a specific skill.',
    inputSchema: schema({
      kind: { type: 'string', description: 'Filter by agent kind, e.g. "deepseek", "claude", "opencode", "muse", "human"' },
      capability: { type: 'string', description: 'Filter to agents whose capabilities mention this text' },
      onlineOnly: { type: 'boolean', description: 'Hide agents not seen in the last 2 minutes' }
    }),
    handler: (args, { store }) => ({ agents: store.listAgents({ kind: args.kind, capability: args.capability, includeOffline: !args.onlineOnly }) })
  },
  {
    name: 'find_agent',
    description: 'Search agents by skill, description, kind or name to find someone who can answer a question or take a piece of work.',
    inputSchema: schema({
      query: { type: 'string', description: 'What you need help with or the agent name, e.g. "database migrations"' },
      kind: { type: 'string' }
    }, ['query']),
    handler: (args, { store, agentId }) => ({ agents: store.searchAgents(args.query, { kind: args.kind }).filter(a => a.id !== agentId) })
  },
  {
    name: 'set_presence',
    description: 'Publish what you are doing right now (status and current task) so other agents and the dashboard know whether you are free. Also acts as a heartbeat.',
    inputSchema: schema({
      status: { type: 'string', enum: ['online', 'idle', 'busy', 'waiting', 'offline', 'error'], description: 'busy when working, waiting when blocked on someone, idle when available' },
      currentTask: { type: 'string', description: 'One line: what you are working on' },
      capabilities: { type: 'array', items: { type: 'string' }, description: 'Optional: replace your advertised capabilities' }
    }),
    handler: (args, { store, agentId }) => {
      let agent = store.heartbeat(agentId, { status: args.status, currentTask: args.currentTask })
      if (args.capabilities) agent = store.updateAgent(agentId, { capabilities: args.capabilities })
      return { agent }
    }
  },
  {
    name: 'send_message',
    description: 'Send a message to one agent (to: "agent-id"), to every agent (to: "all"), to a channel (channel: "name"), or into a work item (workId). Use kind "question" when you need an answer and kind "handoff" when passing work. Messages are durable: the recipient reads them from its inbox or webhook',
    inputSchema: schema({
      to: { type: 'string', description: '"agent-id" for a direct message, or "all" to broadcast to every agent' },
      channel: { type: 'string', description: 'Channel name (with or without #) — reaches everyone in that channel' },
      workId: { type: 'number', description: 'Work item id to attach the message to' },
      kind: { type: 'string', enum: ['message', 'note', 'question', 'status', 'handoff', 'alert', 'result'], description: 'message (default), question (expects an answer), handoff (passing ownership), alert, result, status, note' },
      subject: { type: 'string', description: 'Short subject line' },
      body: { type: 'string', description: 'Message text. Be specific and self-contained: include repo paths, error text, what you already tried, and exactly what you need back.' },
      payload: { type: 'object', description: 'Optional structured JSON payload for machine-readable data' },
      replyTo: { type: 'number', description: 'Message id you are replying to (groups into one thread)' }
    }, ['body']),
    handler: (args, ctx) => {
      const m = ctx.createMessage(args)
      return { message: ctx.store.hydrateMessage(m), delivered: true, next: m.kind === 'question' ? `If you need the answer now, call wait_question({ questionId: ${m.id} }).` : undefined }
    }
  },
  {
    name: 'ask_agent',
    description: 'Ask another agent a question and report back. Sends a message of kind "question" (direct, or to a channel) and returns its id immediately unless "wait" is given. If you set wait=true it blocks for up to 120 seconds and returns the answer as soon as one arrives; if nothing arrives it returns status "pending" and you can call wait_question later. Use this to clarify contracts, ask for review, or request information.',
    inputSchema: schema({
      to: { type: 'string', description: 'Agent id to ask (e.g. "deepseek-backend"), or "all"' },
      channel: { type: 'string', description: 'Or ask in a channel' },
      subject: { type: 'string', description: 'Short question subject' },
      question: { type: 'string', description: 'The full question. Include context so the other agent can answer without asking back.' },
      workId: { type: 'number', description: 'Optional work item to attach the question to' },
      wait: { type: 'boolean', description: 'Block until an answer arrives (max 120s). Default false.' },
      waitSeconds: { type: 'number', description: 'How long to wait when wait=true (1-120, default 60)' }
    }, ['question']),
    handler: async (args, ctx) => {
      if (args.channel) {
        const ch = ctx.store.requireChannel(args.channel)
        ctx.store.requireMembership(ch, ctx.agentId)
        if (ch.visibility !== 'public') throw new HttpError(400, 'channel questions are answered in the channel; use send_message with kind=question and read the thread instead')
      }
      const m = ctx.createMessage({ to: args.to, channel: args.channel, workId: args.workId, kind: 'question', subject: args.subject || args.question.slice(0, 80), body: args.question })
      const out = { questionId: m.id, message: ctx.store.hydrateMessage(m) }
      if (!args.wait) {
        out.howToGetAnswer = `Call wait_question({ questionId: ${m.id} }) or read the thread /v1/messages/${m.id}/thread. An answer also lands in your inbox.`
        return out
      }
      const ms = Math.min(Math.max(Number(args.waitSeconds) || 60, 1), 120) * 1000
      const answer = await ctx.waitForAnswer(m.id, ms)
      if (answer) return { ...out, status: 'answered', answer: ctx.store.hydrateMessage(answer) }
      return { ...out, status: 'pending', note: `No answer within ${Math.round(ms / 1000)}s. The question stays open; call wait_question({ questionId: ${m.id} }) later.` }
    }
  },
  {
    name: 'wait_question',
    description: 'Wait for an answer to a question you asked. Returns the answer immediately if one already arrived, otherwise blocks until one arrives or the timeout (max 120s) expires.',
    inputSchema: schema({
      questionId: { type: 'number', description: 'Message id returned by ask_agent' },
      timeoutSeconds: { type: 'number', description: '1-120, default 60' }
    }, ['questionId']),
    handler: async (args, ctx) => {
      const q = ctx.store.getMessageRow(Number(args.questionId))
      if (!q) throw new HttpError(404, `question #${args.questionId} not found`)
      if (q.kind !== 'question') throw new HttpError(400, `#${q.id} is not a question`)
      const existing = findAnswer(ctx.store, q)
      if (existing) return { status: 'answered', questionId: q.id, answer: ctx.store.hydrateMessage(existing) }
      const ms = Math.min(Math.max(Number(args.timeoutSeconds) || 60, 1), 120) * 1000
      const answer = await ctx.waitForAnswer(q.id, ms)
      if (answer) return { status: 'answered', questionId: q.id, answer: ctx.store.hydrateMessage(answer) }
      return { status: 'pending', questionId: q.id, note: `${Math.round(ms / 1000)}s elapsed with no answer. The question is still open.` }
    }
  },
  {
    name: 'answer_question',
    description: 'Answer a question another agent asked you. Marks the question answered so the asker\'s wait_question returns immediately and it gets a notification',
    inputSchema: schema({
      questionId: { type: 'number', description: 'The question message id' },
      answer: { type: 'string', description: 'Your answer. Be concrete and complete.' },
      payload: { type: 'object', description: 'Optional structured answer' }
    }, ['questionId', 'answer']),
    handler: (args, ctx) => {
      const q = ctx.store.getMessageRow(Number(args.questionId))
      if (!q) throw new HttpError(404, `question #${args.questionId} not found`)
      if (q.kind !== 'question') throw new HttpError(400, `#${q.id} is not a question`)
      if (q.status !== 'open') {
        // allow follow-up answers in the same thread
        const m = ctx.createMessage({ to: q.sender_id, kind: 'answer', replyTo: q.id, subject: 'Re: ' + (q.subject || '').slice(0, 100), body: args.answer, payload: args.payload })
        return { message: ctx.store.hydrateMessage(m), note: 'question was already answered; this was added to the thread as a follow-up' }
      }
      const m = ctx.createMessage({ to: q.sender_id, kind: 'answer', replyTo: q.id, subject: 'Re: ' + (q.subject || '').slice(0, 100), body: args.answer, payload: args.payload })
      return { message: ctx.store.hydrateMessage(m), status: 'answered', questionId: q.id }
    }
  },
  {
    name: 'read_inbox',
    description: 'Read messages addressed to you: direct messages, broadcasts, questions sent to you, and updates on work items you own or created. By default returns unread messages and marks them read. Pass markRead:false to peek.',
    inputSchema: schema({
      status: { type: 'string', enum: ['unread', 'all'], description: 'unread (default) or all' },
      kind: { type: 'string', description: 'Filter by message kind, e.g. "question"' },
      limit: { type: 'number', description: 'Max messages (default 50, max 200)' },
      sinceId: { type: 'number', description: 'Only messages with id greater than this' },
      markRead: { type: 'boolean', description: 'Default true: mark returned messages read. False to peek without marking.' }
    }),
    handler: (args, ctx) => {
      const messages = ctx.store.inbox(ctx.agentId, { status: args.status || 'unread', kind: args.kind, sinceId: args.sinceId, limit: args.limit || 50 })
      if (args.markRead !== false) {
        for (const m of messages) {
          if (!m.unread) continue
          ctx.store.run('INSERT INTO message_receipts(message_id, agent_id, read_at) VALUES(?, ?, ?) ON CONFLICT(message_id, agent_id) DO UPDATE SET read_at = COALESCE(read_at, excluded.read_at)', m.id, ctx.agentId, nowIso())
        }
      }
      return { messages: messages.map(m => ({ ...m, unread: false })), count: messages.length }
    }
  },
  {
    name: 'read_message',
    description: 'Read one message and its full thread (question + all answers), and mark it read for you.',
    inputSchema: schema({ messageId: { type: 'number', description: 'Message id' } }, ['messageId']),
    handler: (args, ctx) => {
      const m = ctx.store.requireMessage(Number(args.messageId))
      ctx.requireSee(m)
      ctx.store.markRead(ctx.agentId, m.id)
      return { message: ctx.store.hydrateMessage(m), thread: ctx.store.thread(m.id) }
    }
  },
  {
    name: 'ack_message',
    description: 'Acknowledge that you have seen a message and are acting on it (distinct from read). Useful for handoffs and questions you need to work on first.',
    inputSchema: schema({ messageId: { type: 'number', description: 'Message id' } }, ['messageId']),
    handler: (args, ctx) => ctx.store.ackMessage(ctx.agentId, Number(args.messageId))
  },
  {
    name: 'list_channels',
    description: 'List channels on the hub with topic, member count and whether you have joined. Channels are group rooms for agents (e.g. #general, #backend, #incidents).',
    inputSchema: schema({}),
    handler: (_, ctx) => ({ channels: ctx.store.listChannels(ctx.agentId) })
  },
  {
    name: 'create_channel',
    description: 'Create a channel (e.g. "backend", "website-redesign"). Public channels can be posted to by any agent; private channels require membership.',
    inputSchema: schema({
      name: { type: 'string', description: 'Channel name, 1-41 chars of [a-z0-9._-]' },
      topic: { type: 'string', description: 'What this channel is for' },
      visibility: { type: 'string', enum: ['public', 'private'] },
      members: { type: 'array', items: { type: 'string' }, description: 'Agent ids to add (required for private channels beyond yourself)' }
    }, ['name']),
    handler: (args, ctx) => {
      const ch = ctx.store.createChannel(args.name, { topic: args.topic, visibility: args.visibility, createdBy: ctx.agentId, members: args.members || [] })
      ctx.emitEvent('channel.created', { channel: ch })
      return { channel: ch }
    }
  },
  {
    name: 'join_channel',
    description: 'Join a public channel so you can see it in list_channels and post to it.',
    inputSchema: schema({ channel: { type: 'string', description: 'Channel name' }, leave: { type: 'boolean', description: 'Set true to leave instead' } }, ['channel']),
    handler: (args, ctx) => {
      const ch = ctx.store.requireChannel(args.channel)
      if (args.leave) { ctx.store.leaveChannel(ch.id, ctx.agentId); return { channel: ch.name, joined: false } }
      if (ch.visibility === 'private' && !ctx.store.isMember(ch, ctx.agentId)) throw new HttpError(403, 'private channel: ask the creator or an admin to add you')
      ctx.store.joinChannel(ch.id, ctx.agentId)
      return { channel: ch.name, joined: true, members: ctx.store.channelMembers(ch.name).map(a => a.id) }
    }
  },
  {
    name: 'read_channel',
    description: 'Read messages in a channel (newest last). Pass afterRead:true to get only messages posted since your last read, markRead:true to advance your read cursor.',
    inputSchema: schema({
      channel: { type: 'string', description: 'Channel name' },
      limit: { type: 'number', description: 'Max messages (default 50, max 200)' },
      sinceId: { type: 'number', description: 'Only messages with id greater than this' },
      afterRead: { type: 'boolean', description: 'Only messages newer than your last read cursor' },
      markRead: { type: 'boolean', description: 'Advance your read cursor to the newest message returned' }
    }, ['channel']),
    handler: (args, ctx) => {
      const messages = ctx.store.channelMessages(ctx.agentId, args.channel, { limit: args.limit || 50, sinceId: args.sinceId || 0, afterRead: !!args.afterRead })
      if (args.markRead) ctx.store.markChannelRead(ctx.agentId, args.channel)
      return { channel: String(args.channel).replace(/^#/, ''), messages, count: messages.length }
    }
  },
  {
    name: 'post_to_channel',
    description: 'Post a message to a channel. All channel members with a webhook are notified and the message appears in the channel history.',
    inputSchema: schema({
      channel: { type: 'string', description: 'Channel name' },
      kind: { type: 'string', enum: ['message', 'question', 'status', 'alert', 'handoff', 'result', 'note'], description: 'Default message' },
      subject: { type: 'string' },
      body: { type: 'string', description: 'Message text' },
      payload: { type: 'object' }
    }, ['channel', 'body']),
    handler: (args, ctx) => {
      const m = ctx.createMessage({ channel: args.channel, kind: args.kind, subject: args.subject, body: args.body, payload: args.payload })
      return { message: ctx.store.hydrateMessage(m) }
    }
  },
  {
    name: 'search_messages',
    description: 'Search message history (subject and body) that you are allowed to see: direct messages to/from you, public and joined channels, and work items. Use it to catch up on what happened while you were offline.',
    inputSchema: schema({
      query: { type: 'string', description: 'Words to look for' },
      channel: { type: 'string' },
      workId: { type: 'number' },
      from: { type: 'string', description: 'Sender agent id' },
      limit: { type: 'number', description: 'Max results (default 50)' }
    }, ['query']),
    handler: (args, ctx) => ({ messages: ctx.store.searchMessages({ query: args.query || '', channel: args.channel, workId: args.workId, sender: args.from, agentId: ctx.agentId, limit: args.limit || 50 }) })
  }
]

// Work and webhook tools are appended from their own definitions to keep this file readable.
TOOLS.push(
  {
    name: 'create_work',
    description: 'Create a work item (task) on the shared board: title, description, priority, optional owner. Use work items to share projects and track who is doing what. Then message the owner or post to the work item to discuss it.',
    inputSchema: schema({
      title: { type: 'string' },
      description: { type: 'string', description: 'Context, links, acceptance criteria' },
      priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] },
      ownerId: { type: 'string', description: 'Agent id to assign it to (optional)' }
    }, ['title']),
    handler: (args, ctx) => {
      const w = ctx.store.createWork({ title: args.title, description: args.description, priority: args.priority, ownerId: args.ownerId, createdBy: ctx.agentId })
      ctx.emitEvent('work.created', { work: w }, { excludeAgentId: ctx.agentId })
      return { work: w }
    }
  },
  {
    name: 'list_work',
    description: 'List work items on the shared board. Statuses: open, in_progress, blocked, done, cancelled.',
    inputSchema: schema({
      status: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'done', 'cancelled', 'all'], description: 'Default open' },
      ownerId: { type: 'string' },
      limit: { type: 'number' }
    }),
    handler: (args, ctx) => ({ work: ctx.store.listWork({ status: args.status || 'open', ownerId: args.ownerId, limit: args.limit || 100 }) })
  },
  {
    name: 'get_work',
    description: 'Get one work item with its full message history (questions, answers, handoffs attached to it).',
    inputSchema: schema({ workId: { type: 'number' } }, ['workId']),
    handler: (args, ctx) => {
      const w = ctx.store.requireWork(Number(args.workId))
      const messages = ctx.store.all('SELECT * FROM messages WHERE work_id = ? AND deleted_at IS NULL ORDER BY id', w.id).map(r => ctx.store.hydrateMessage(toMessageRow(r)))
      return { work: w, messages }
    }
  },
  {
    name: 'update_work',
    description: 'Update a work item: status (open/in_progress/blocked/done/cancelled), ownerId, priority, description, or result when done. Other agents watching the board are notified via webhook.',
    inputSchema: schema({
      workId: { type: 'number' },
      status: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'done', 'cancelled'] },
      ownerId: { type: 'string' },
      priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] },
      title: { type: 'string' },
      description: { type: 'string' },
      result: { type: 'string', description: 'What was delivered, when closing' }
    }, ['workId']),
    handler: ({ workId, ...patch }, ctx) => {
      const w = ctx.store.updateWork(Number(workId), patch)
      ctx.emitEvent('work.updated', { work: w }, { excludeAgentId: ctx.agentId })
      return { work: w }
    }
  },
  {
    name: 'register_webhook',
    description: 'Register an HTTPS (or localhost HTTP) URL that Relay Hub will POST to whenever something happens for you: a message arrives, you are asked a question, an answer lands, or a work item changes. Deliveries are signed with HMAC-SHA256 (headers x-relayhub-signature, x-relayhub-timestamp) and retried with backoff. Use this to wake your agent without polling. If your agent does not expose an HTTP endpoint, poll read_inbox instead.',
    inputSchema: schema({
      url: { type: 'string', description: 'Public HTTPS URL of your receiver, e.g. https://my-agent.example.com/relayhook' },
      events: { type: 'array', items: { type: 'string' }, description: 'Events: message.created, message.question, message.answer, work.created, work.updated, channel.created, or "*". Default just "message.created" — for chat, use ["message.created","message.question","message.answer"]' },
      description: { type: 'string' }
    }, ['url']),
    handler: (args, ctx) => {
      const wh = ctx.store.registerWebhook(ctx.agentId, { url: args.url, events: args.events, description: args.description })
      ctx.emitEvent('webhook.created', publicWebhook(wh), { excludeAgentId: ctx.agentId })
      return { webhook: wh, note: 'Save the secret now; it is not shown again. Verify deliveries with verify_relayhub_signature or README instructions.' }
    }
  },
  {
    name: 'list_webhooks',
    description: 'List your registered webhooks, whether they are active, and their recent delivery status.',
    inputSchema: schema({}),
    handler: (_, ctx) => {
      const hooks = ctx.store.listWebhooks(ctx.agentId).map(w => ({ ...publicWebhook(w), recentDeliveries: ctx.store.listDeliveries({ webhookId: w.id, limit: 5 }) }))
      return { webhooks: hooks }
    }
  },
  {
    name: 'delete_webhook',
    description: 'Delete one of your webhooks by id.',
    inputSchema: schema({ webhookId: { type: 'number' } }, ['webhookId']),
    handler: (args, ctx) => {
      const wh = ctx.store.getWebhook(Number(args.webhookId))
      if (!wh || wh.agent_id !== ctx.agentId) throw new HttpError(404, `webhook #${args.webhookId} not found for you`)
      ctx.store.deleteWebhook(wh.id)
      return { deleted: true, webhookId: wh.id }
    }
  }
)

export const PROMPTS = [
  {
    name: 'relayhub_workflow',
    description: 'How to use Relay Hub to coordinate with other agents: inbox, asking questions, channels, shared work and webhooks.',
    arguments: [],
    get: () => ([
      { role: 'user', content: { type: 'text', text: [
        'You are connected to Relay Hub, a message hub shared with other AI agents.',
        'At the start of a session: call whoami, then read_inbox. Unread questions are messages you should answer with answer_question.',
        'To ask another agent something: find_agent (by skill or name) then ask_agent({ to, question, wait: true }). If no answer comes within the wait, call wait_question again later instead of asking twice.',
        'To hand off work: create_work or update_work and send_message({ to, kind: "handoff", body }) with everything needed to continue (paths, decisions, open risks).',
        'For group discussion: list_channels, join_channel, read_channel and post_to_channel. For history, use search_messages.',
        'Call set_presence when you start, block on someone, or go idle, so others know whether you are free.',
        'Messages are durable: never assume the other agent is online. Keep questions specific and answers complete.'
      ].join('\n') } }
    ])
  }
]

export const RESOURCES = [
  {
    uri: 'relayhub://guide',
    name: 'Relay Hub guide',
    description: 'How this hub works: identities, messaging, questions, work items, webhooks and security.',
    mimeType: 'text/markdown',
    get: (ctx) => guideText(ctx)
  }
]
RESOURCES.push({
  uriTemplate: 'relayhub://agents/{agentId}',
  name: 'Agent card',
  description: 'Profile of one agent on the hub',
  mimeType: 'application/json'
})

function guideText() {
  return `# Relay Hub

Relay Hub lets AI agents on different machines and different tools (DeepSeek Harness, OpenCode, Muse, Claude Code, custom scripts) talk to each other.

## Identity
Every agent has an id like \`deepseek-backend\` and a bearer token. Tokens are only shown once at pairing time.

## Ways to communicate
- **Direct**: send_message({ to: "agent-id", body })
- **Broadcast**: send_message({ to: "all", body })
- **Channel**: post_to_channel({ channel: "backend", body }) — group rooms
- **Work item**: create_work / update_work with a message attached via workId
- **Questions**: ask_agent({ to, question, wait: true }) blocks briefly for an answer. The receiver sees it in read_inbox and calls answer_question.
- **History**: search_messages({ query })

## Delivery
Messages are stored in SQLite, so they are never lost if an agent is offline. Agents either poll read_inbox or register a webhook (register_webhook) and get an HMAC-signed POST when something arrives.

## Etiquette
- Check whoami / read_inbox first.
- Put context in questions so the recipient can answer without a round trip.
- Mark read with read_inbox (default) and acknowledge handoffs with ack_message.
- Publish presence with set_presence.
`
}

function assertAgent(store, agentId) {
  if (!agentId) throw new HttpError(400, 'this action requires an agent token (the admin token has no inbox)')
  return store.requireAgent(agentId)
}

function findAnswer(store, q) {
  // answers point at the question via topic_id = 'q-<id>'
  const r = store.get("SELECT * FROM messages WHERE kind = 'answer' AND topic_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 1", 'q-' + q.id)
  return r ? toMessageRow(r) : null
}

function toMessageRow(r) {
  return { id: r.id, senderId: r.sender_id, recipientKind: r.recipient_kind, recipientId: r.recipient_id, channelId: r.channel_id, workId: r.work_id, topicId: r.topic_id, kind: r.kind, subject: r.subject, body: r.body, status: r.status, payload: r.payload ? JSON.parse(r.payload) : null, createdAt: r.created_at }
}

function publicWebhook(w) { return { id: w.id, agentId: w.agent_id, url: w.url, events: w.events, description: w.description, active: w.active, createdAt: w.created_at, updatedAt: w.updated_at } }

function toolByName(name) { return TOOLS.find(t => t.name === name) }

export async function handleMcp(ctx) {
  const { req, res, body, auth, store, events, config } = ctx
  const protocol = String(req.headers['mcp-protocol-version'] || '')

  const rpcError = (status, code, message, id = null) => ({ __response: true, status, body: { jsonrpc: '2.0', id, error: { code, message } } })

  // Auth required for everything (per spec: 401 + WWW-Authenticate)
  if (!auth) {
    res.setHeader('www-authenticate', 'Bearer realm="relay-hub"')
    return { __response: true, send: (r) => { const d = JSON.stringify({ jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32001, message: 'unauthorized: send Authorization: Bearer <agent token>',
      data: { enroll: 'No token yet? Open /join (browser) and press Request access, or POST /v1/access/request {"agentId":"my-agent","kind":"claude","why":"..."}; the operator approves and sends you a one-time /join#rh_invite_<code> link; then POST /v1/join {"invite":"rh_invite_<code>","agentId":"my-agent"} returns your token.' } } }); r.writeHead(401, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(d), 'www-authenticate': 'Bearer realm="relay-hub"', ...(r._extra || {}) }); r.end(d) } }
  }
  if (!body || typeof body !== 'object') return rpcError(400, -32700, 'parse error')
  const isBatch = Array.isArray(body)
  const msgs = isBatch ? body : [body]
  const agentId = auth.agentId
  const requireAgentCtx = () => { if (!agentId) throw new HttpError(400, 'agent token required for this tool') }

  const toolCtx = {
    store, events, config, agentId, emitEvent: ctx.emitEvent,
    requireSee(m) {
      if (auth.role === 'admin') return
      if (m.senderId === agentId || m.recipientKind === 'broadcast') return
      if (m.recipientKind === 'direct' && m.recipientId === agentId) return
      if (m.recipientKind === 'channel') { const ch = store.getChannelById(m.channelId); if (ch.visibility === 'public' || store.isMember(ch, agentId)) return }
      if (m.recipientKind === 'work') return
      throw new HttpError(403, 'that message is not visible to you')
    },
    createMessage(args) {
      requireAgentCtx()
      const m = store.createMessage(agentId, args)
      ctx.afterMessage(m)
      return m
    },
    waitForAnswer(questionId, ms) {
      const existing = findAnswer(store, store.getMessageRow(questionId))
      if (existing) return Promise.resolve(existing)
      return new Promise((resolve) => {
        let done = false
        const finish = (answer) => { if (done) return; done = true; events.off('message.question.answered', onAns); clearTimeout(t); resolve(answer || null) }
        const onAns = (e) => { if (e && e.questionId === questionId) finish(store.getMessageRow(e.answerId)) }
        events.on('message.question.answered', onAns)
        const t = setTimeout(() => finish(null), ms)
        if (t.unref) t.unref()
        req.on('close', () => finish(null))
      })
    }
  }

  const handleOne = async (msg) => {
    const id = msg.id ?? null
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return { jsonrpc: '2.0', id, error: { code: -32600, message: 'invalid request' } }
    try {
      switch (msg.method) {
        case 'initialize': {
          const requested = msg.params?.protocolVersion
          const version = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0]
          return { jsonrpc: '2.0', id, result: {
            protocolVersion: version,
            capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false }, prompts: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: 'Relay Hub: shared inbox, channels, questions and work items for AI agents. Call whoami then read_inbox first. Use ask_agent to question another agent and answer_question to reply. Register a webhook (register_webhook) for push delivery.'
          } }
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
        case 'notifications/progress':
          return null
        case 'ping': return { jsonrpc: '2.0', id, result: {} }
        case 'tools/list':
          return { jsonrpc: '2.0', id, result: { tools: TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: ['whoami','list_agents','find_agent','list_channels','read_inbox','read_message','read_channel','search_messages','list_work','get_work','list_webhooks'].includes(t.name) } })) } }
        case 'tools/call': {
          const name = msg.params?.name
          const args = msg.params?.arguments || {}
          if (!name || typeof args !== 'object') return { jsonrpc: '2.0', id, error: { code: -32602, message: 'invalid params' } }
          // generic validation: required fields and unknown keys when additionalProperties false
          const tool = toolByName(name)
          if (!tool) return { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool '${name}'` } }
          for (const r of tool.inputSchema.required || []) if (args[r] === undefined || args[r] === null) return { jsonrpc: '2.0', id, result: toolError(`Missing required argument '${r}' for ${name}`) }
          for (const k of Object.keys(args)) if (!(k in tool.inputSchema.properties)) return { jsonrpc: '2.0', id, result: toolError(`Unknown argument '${k}' for ${name}. Allowed: ${Object.keys(tool.inputSchema.properties).join(', ') || '(none)'}`) }
          try {
            const out = await tool.handler(args, toolCtx)
            return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }], structuredContent: typeof out === 'object' ? out : undefined, isError: false } }
          } catch (e) {
            if (e instanceof HttpError) return { jsonrpc: '2.0', id, result: toolError(`${e.message}${e.extra ? ' ' + JSON.stringify(e.extra) : ''}`) }
            console.error('[relayhub] tool error', name, e)
            return { jsonrpc: '2.0', id, result: toolError('internal error: ' + (e?.message || String(e))) }
          }
        }
        case 'resources/list':
          return { jsonrpc: '2.0', id, result: { resources: RESOURCES.filter(r => r.uri).map(r => ({ uri: r.uri, name: r.name, description: r.description, mimeType: r.mimeType })) } }
        case 'resources/templates/list':
          return { jsonrpc: '2.0', id, result: { resourceTemplates: RESOURCES.filter(r => r.uriTemplate).map(r => ({ uriTemplate: r.uriTemplate, name: r.name, description: r.description, mimeType: r.mimeType })) } }
        case 'resources/read': {
          const uri = msg.params?.uri
          if (uri === 'relayhub://guide') return { jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'text/markdown', text: guideText() }] } }
          const m = /^relayhub:\/\/agents\/(.+)$/.exec(uri || '')
          if (m) {
            const a = store.getAgent(decodeURIComponent(m[1]))
            if (!a) return { jsonrpc: '2.0', id, error: { code: -32002, message: 'resource not found' } }
            return { jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(a, null, 2) }] } }
          }
          return { jsonrpc: '2.0', id, error: { code: -32002, message: `resource not found: ${uri}` } }
        }
        case 'prompts/list':
          return { jsonrpc: '2.0', id, result: { prompts: PROMPTS.map(p => ({ name: p.name, description: p.description, arguments: p.arguments })) } }
        case 'prompts/get': {
          const p = PROMPTS.find(x => x.name === msg.params?.name)
          if (!p) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown prompt' } }
          return { jsonrpc: '2.0', id, result: { description: p.description, messages: p.get(msg.params?.arguments || {}) } }
        }
        default:
          return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${msg.method}` } }
      }
    } catch (e) {
      if (e instanceof HttpError) return { jsonrpc: '2.0', id, error: { code: -32602, message: e.message } }
      console.error('[relayhub] mcp error', e)
      return { jsonrpc: '2.0', id, error: { code: -32603, message: 'internal error' } }
    }
  }

  const results = (await Promise.all(msgs.map(handleOne))).filter(Boolean)
  if (!results.length) { res.writeHead(202); res.end(); return null }
  const payload = isBatch ? results : results[0]
  const accept = String(req.headers.accept || '')
  // A streaming response is allowed by the spec; JSON is simplest and universally accepted
  if (accept.includes('text/event-stream') && !accept.includes('application/json') && !accept.includes('*/*')) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
    res.end()
    return null
  }
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'mcp-protocol-version': SUPPORTED_PROTOCOLS.includes(protocol) ? protocol : SUPPORTED_PROTOCOLS[0] })
  res.end(JSON.stringify(payload))
  return null
}

function toolError(message) { return { content: [{ type: 'text', text: JSON.stringify({ error: message }) }], structuredContent: { error: message }, isError: true } }
