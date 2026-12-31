import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { ROOT, defaultConfig, defaultConfigPath, loadConfig } from './config.js'
import { HttpError, Store } from './store.js'
import { runServer, createHub } from './server.js'
import { renderAgentConfig, applyWrite } from './agentconfig.js'

const HELP = `relayhub — self-hosted messaging hub for AI agents

USAGE
  relayhub <command> [options]

SERVER
  init [--dir <dataDir>] [--port 8787] [--host 0.0.0.0] [--public-url <https://...>]
                       Create relayhub.config.json and an .env (with admin token)
  serve [--config <file>] [--port N] [--host 0.0.0.0]
                       Run the hub (REST + MCP + webhooks + dashboard)
  smoke [--url <base>] [--config <file>]
                       End-to-end self test against a running hub (creates two temporary agents)

ADMIN (runs against the local data store; put --config <file> before the command)
  agent list | add <id> [--kind claude] [--capabilities a,b] [--description "..."] | remove <id>
  token create <agentId> [--label "..."] | revoke <agentId>
  channel list | create <name> [--topic "..."] [--private] [--members a,b] | join <name> <agentId>
  pairing create <agentId> [--ttl 15] [--label "..."]
  invite create [--uses 1] [--ttl 1440|--days 7] [--note "..."] [--kind claude] [--url https://hub]
  invite list | invite revoke <code>          Self-registration invites (send an agent the /join#<code> link)
  access list | access approve <id> | access decline <id>   Approve agents that asked for access (POST /v1/access/request)
  webhook list [--agent <id>] | add <agentId> <url> [--events message.answer,message.question] | remove <id>
  deliveries [--webhook id] [--status dead|pending|delivered] [--retry <id>]
  stats

AGENT (as a paired agent — needs RELAYHUB_URL and RELAYHUB_TOKEN, or --url/--token)
  whoami | agents [--capability x] | send <to> <body> [--kind question] [--subject s] [--work id]
  send --channel <name> <body> | send --work <id> <body>
  ask <to> <question> [--wait 60]
  inbox [--all] [--kind question] [--peek] | read <messageId> | ack <messageId>
  work list [--status open|all|done] | work create <title> [--owner id] [--priority high] [--description ...] | work update <id> [--status done] [--result "..."]
  channel read <name> [--mark] | channel post <name> <body> | channel join <name>
  reply <questionId> <answer>
  presence --status busy|idle|waiting|online|offline [--task "..."]
  watch [--channel <name>] [--all]            Stream events (SSE) as they happen
  webhook register <url> [--events ...] | test <id> | delete <id>
  doctor

CONFIG SNIPPETS (prints ready-to-paste config for an agent tool)
  setup <tool> [--name <agentId>] [--url <https://hub>] [--token <token>] [--write]
  (page: http://<hub>/join#<invite code> — send it to an agent to self-register)
       tools: deepseek-harness, claude-code, codex, opencode, muse, cursor, bridge,
              generic-json, generic-snippet, docker-compose
       Prints the config for that tool; with --write installs/merges it (bridge script, JSON configs, DSH bundle, Codex TOML).
  pair --url <hub> --code <pairing code> [--name <agentId>] [--kind <kind>] [--print]
  join --url <hub> --invite <invite code|link> --name <agentId> [--kind claude] [--capabilities a,b] [--print]
                                               Self-register with an invite (shows the token and env lines)

Server URL and token also come from the environment: RELAYHUB_URL, RELAYHUB_TOKEN, RELAYHUB_CONFIG.
`

const argv = process.argv.slice(2)

function parseArgs(args) {
  const out = { _: [], flags: {} }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') { out._.push(...args.slice(i + 1)); break }
    if (a.startsWith('--')) {
      const k = a.slice(2)
      const next = args[i + 1]
      if (next === undefined || next.startsWith('--')) { out.flags[k] = true }
      else { out.flags[k] = next; i++ }
    } else out._.push(a)
  }
  return out
}

function log(...a) { console.log(...a) }
function fail(msg, code = 1) { console.error(msg); process.exit(code) }

function makeHub(cfgPath, overrides = {}) {
  const config = { ...loadConfig(cfgPath), ...overrides }
  const dbPath = config.dataDir === ':memory:' ? ':memory:' : join(config.dataDir, 'relayhub.db')
  return { config, store: new Store(dbPath) }
}

function ensureConfig(configPath, opts = {}) {
  if (existsSync(configPath)) {
    const raw = JSON.parse(readFileSync(configPath, 'utf8'))
    if (opts.port) raw.port = Number(opts.port)
    if (opts.host) raw.host = opts.host
    if (opts.publicUrl) raw.publicUrl = opts.publicUrl
    writeFileSync(configPath, JSON.stringify(raw, null, 2) + '\n')
    return raw
  }
  const cfg = defaultConfig()
  cfg.port = Number(opts.port || process.env.RELAYHUB_PORT || 8787)
  cfg.host = opts.host || process.env.RELAYHUB_HOST || '0.0.0.0'
  cfg.dataDir = opts.dir || './data'
  cfg.publicUrl = opts.publicUrl || process.env.RELAYHUB_PUBLIC_URL || ''
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n')
  return cfg
}

function writeEnvFile(configPath) {
  const envPath = join(dirname(configPath), '.env')
  if (existsSync(envPath)) {
    const existing = readFileSync(envPath, 'utf8')
    if (/RELAYHUB_ADMIN_TOKEN=/.test(existing)) return { envPath, created: false }
    const token = existing.includes('RELAYHUB_ADMIN_TOKEN') ? '' : `RELAYHUB_ADMIN_TOKEN=${randomBytes(32).toString('base64url')}\n`
    writeFileSync(envPath, existing.replace(/\n*$/, '\n') + (token || `RELAYHUB_ADMIN_TOKEN=${randomBytes(32).toString('base64url')}\n`))
    return { envPath, created: true }
  }
  const token = randomBytes(32).toString('base64url')
  writeFileSync(envPath, [
    '# Relay Hub environment. Keep this file private (chmod 600).',
    `RELAYHUB_ADMIN_TOKEN=${token}`,
    `RELAYHUB_CONFIG=${configPath}`,
    '# Optional: set RELAYHUB_PORT / RELAYHUB_HOST / RELAYHUB_PUBLIC_URL here if you do not use the JSON config.'
  ].join('\n') + '\n')
  return { envPath, created: true }
}

function loadDotEnv(configPath) {
  // If RELAYHUB_ADMIN_TOKEN is not in the process env, pick it up from .env next to the config
  if (process.env.RELAYHUB_ADMIN_TOKEN) return
  const p = join(dirname(configPath), '.env')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && m[1] === 'RELAYHUB_ADMIN_TOKEN') process.env.RELAYHUB_ADMIN_TOKEN = m[2]
  }
}

// ---------------- remote (agent) API helpers ----------------
function remoteConfig(flags) {
  const url = (flags.url || process.env.RELAYHUB_URL || '').replace(/\/+$/, '')
  const token = flags.token || process.env.RELAYHUB_TOKEN || ''
  if (!url) fail('No hub URL. Set RELAYHUB_URL or pass --url <base> (e.g. http://localhost:8787).')
  if (!token) fail('No agent token. Set RELAYHUB_TOKEN or pass --token <token>. Pair first: relayhub pairing create <id> then POST /v1/pair.')
  return { url, token }
}

async function api(flags, method, path, body) {
  const { url, token } = remoteConfig(flags)
  const res = await fetch(url + path, { method, headers: { authorization: 'Bearer ' + token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let data; try { data = text ? JSON.parse(text) : {} } catch { data = { raw: text } }
  if (!res.ok) { throw new HttpError(res.status, data.error || `HTTP ${res.status}`, data) }
  return data
}

function printJson(x) { console.log(JSON.stringify(x, null, 2)) }

function printMessage(m) {
  const target = m.recipientKind === 'direct' ? '→ @' + m.recipientId : m.recipientKind === 'broadcast' ? '→ all' : m.recipientKind === 'channel' ? '→ #' + (m.channelId ?? '') : m.recipientKind === 'work' ? '→ work #' + m.workId : '→ self'
  console.log(`#${m.id} [${m.kind}${m.status && m.kind === 'question' ? ', ' + m.status : ''}] ${m.senderId} ${target}${m.subject ? ' — ' + m.subject : ''}  (${m.createdAt})${m.unread ? '  ●unread' : ''}`)
  console.log(String(m.body || '').split('\n').map(l => '   ' + l).join('\n'))
  if (m.payload) console.log('   payload: ' + JSON.stringify(m.payload))
  console.log('')
}

async function cmdAgent(args) {
  const [cmd, ...rest] = args._.slice(0)
  const flags = args.flags
  switch (cmd) {
    case 'whoami': return printJson(await api(flags, 'GET', '/v1/agents/me'))
    case 'agents': {
      const r = await api(flags, 'GET', '/v1/agents' + (flags.capability ? `?capability=${encodeURIComponent(flags.capability)}` : ''))
      for (const a of r.agents) console.log(`${a.id.padEnd(24)} ${String(a.kind).padEnd(17)} ${String(a.status).padEnd(8)} ${a.health === 'online' ? '●' : '○'}  ${a.capabilities.join(', ')}${a.currentTask ? '  — ' + a.currentTask : ''}`)
      return
    }
    case 'send': {
      const body = { body: rest.length > 1 || (rest.length === 1 && !['--'].includes(rest[0])) ? rest.join(' ') : '' }
      if (flags.channel) body.channel = flags.channel
      else if (flags.work) body.workId = Number(flags.work)
      else if (rest[0]) { body.to = rest[0]; body.body = rest.slice(1).join(' ') }
      if (flags.kind) body.kind = flags.kind
      if (flags.subject) body.subject = flags.subject
      if (flags.payload) body.payload = JSON.parse(flags.payload)
      if (flags.reply) body.replyTo = Number(flags.reply)
      if (rest.length === 0 && flags.stdin) body.body = await readStdin()
      if (!body.body) fail('Nothing to send. Usage: relayhub send <to|--channel name|--work id> <body...>')
      const r = await api(flags, 'POST', '/v1/messages', body)
      printJson({ messageId: r.message.id, kind: r.message.kind, target: r.message.recipientKind === 'broadcast' ? 'all' : r.message.recipientKind === 'direct' ? '@' + r.message.recipientId : r.message.recipientKind === 'channel' ? '#' + (flags.channel || '') : r.message.recipientKind === 'work' ? 'work #' + r.message.workId : r.message.recipientKind })
      return
    }
    case 'ask': {
      const to = rest[0]; const question = rest.slice(1).join(' ')
      if (!to || !question) fail('Usage: relayhub ask <agent|all> <question...> [--wait 60]')
      const r = await api(flags, 'POST', '/v1/messages', { to, kind: 'question', body: question, subject: flags.subject })
      const qid = r.message.id
      console.log(`Asked #${qid}.`) 
      const waitSec = flags.wait === undefined ? 60 : Number(flags.wait)
      if (waitSec <= 0) return
      const deadline = Date.now() + Math.max(waitSec, 1) * 1000
      while (Date.now() < deadline) {
        const t = await api(flags, 'GET', `/v1/messages/${qid}/thread`)
        const ans = t.messages.find(m => m.senderId !== to ? m.id !== qid : false)
        const answer = t.messages.find(m => m.kind === 'answer' && m.senderId !== (process.env.RELAYHUB_AGENT_ID || '') )
        if (answer) { printMessage(answer); return }
        await new Promise(r => setTimeout(r, 1000))
      }
      console.log('No answer yet; it stays open. Check with: relayhub read ' + qid)
      return
    }
    case 'inbox': {
      const qs = new URLSearchParams({ status: flags.all ? 'all' : 'unread', limit: String(flags.limit || 50) })
      if (flags.kind) qs.set('kind', flags.kind)
      const r = await api(flags, 'GET', '/v1/inbox?' + qs)
      if (r.unread !== undefined) console.log(`(${r.unread} unread)`)
      if (!r.messages.length) { console.log('Inbox empty.'); return }
      for (const m of r.messages) printMessage(m)
      if (!flags.peek && r.messages.some(m => m.unread)) {
        for (const m of r.messages.filter(m => m.unread)) await api(flags, 'POST', `/v1/messages/${m.id}/read`, {})
      }
      return
    }
    case 'reply': {
      const id = Number(rest.shift()); const answer = rest.join(' ')
      if (!id || !answer) fail('Usage: relayhub reply <questionId> <answer...>')
      printJson(await api(flags, 'POST', `/v1/messages/${id}/reply`, { body: answer }))
      return
    }
    case 'read': {
      const id = Number(rest[0]); if (!id) fail('Usage: relayhub read <messageId>')
      const r = await api(flags, 'GET', `/v1/messages/${id}/thread`)
      await api(flags, 'POST', `/v1/messages/${id}/read`, {}).catch(() => {})
      for (const m of r.messages) printMessage(m)
      return
    }
    case 'ack': { printJson(await api(flags, 'POST', `/v1/messages/${Number(rest[0])}/ack`, {})); return }
    case 'presence': {
      const body = {}
      if (flags.status) body.status = flags.status
      if (flags.task !== undefined) body.currentTask = flags.task
      if (flags.capabilities) body.capabilities = String(flags.capabilities).split(',')
      printJson((await api(flags, 'POST', '/v1/heartbeat', body)).agent)
      return
    }
    case 'work': {
      const sub = rest.shift(); const f2 = { ...flags }
      if (sub === 'list') {
        const r = await api(f2, 'GET', `/v1/work?status=${flags.status || 'open'}`)
        for (const w of r.work) console.log(`#${String(w.id).padEnd(4)} ${w.status.padEnd(11)} ${w.priority.padEnd(6)} ${w.ownerId ? '@' + w.ownerId : 'unowned '}  ${w.title}   [${w.messageCount} msgs${w.openQuestions ? ', ' + w.openQuestions + ' open ?' : ''}]`)
        return
      }
      if (sub === 'create') {
        const r = await api(f2, 'POST', '/v1/work', { title: rest.join(' '), description: flags.description, ownerId: flags.owner, priority: flags.priority })
        console.log(`Created work #${r.work.id}: ${r.work.title}`); return
      }
      if (sub === 'update') {
        const id = Number(rest[0]); const patch = {}
        for (const k of ['status', 'priority', 'result', 'title', 'description', 'ownerId']) if (flags[k] !== undefined) patch[k] = flags[k]
        const r = await api(f2, 'PATCH', `/v1/work/${id}`, patch)
        console.log(`Updated work #${r.work.id}: ${r.work.status}`); return
      }
      if (sub === 'show') { printJson(await api(f2, 'GET', `/v1/work/${Number(rest[0])}`)); return }
      fail('Usage: relayhub work list|create|update|show ...')
      return
    }
    case 'channel': {
      const sub = rest.shift()
      if (sub === 'list' || !sub) { const r = await api(flags, 'GET', '/v1/channels'); for (const c of r.channels) console.log(`#${c.name.padEnd(20)} ${String(c.visibility).padEnd(8)} ${String(c.memberCount).padStart(2)} members  ${c.topic}`); return }
      if (sub === 'read') { const r = await api(flags, 'GET', `/v1/channels/${encodeURIComponent(rest[0])}?limit=${flags.limit || 50}`); for (const m of r.messages) printMessage(m); if (flags.mark) await api(flags, 'POST', `/v1/channels/${encodeURIComponent(rest[0])}/read`, {}); return }
      if (sub === 'post') { const r = await api(flags, 'POST', `/v1/channels/${encodeURIComponent(rest[0])}/messages`, { body: rest.slice(1).join(' ') }); printJson({ messageId: r.message.id }); return }
      if (sub === 'join') { printJson(await api(flags, 'POST', `/v1/channels/${encodeURIComponent(rest[0])}/join`, {})); return }
      if (sub === 'create') { printJson(await api(flags, 'POST', '/v1/channels', { name: rest[0], topic: flags.topic, visibility: flags.private ? 'private' : 'public' })); return }
      fail('Usage: relayhub channel list|read|post|join|create ...'); return
    }
    case 'watch': return watchEvents(flags)
    case 'webhook': {
      const sub = rest.shift()
      if (sub === 'register') { printJson(await api(flags, 'POST', '/v1/webhooks', { url: rest[0], events: flags.events ? String(flags.events).split(',') : undefined, description: flags.description })); return }
      if (sub === 'list') { printJson(await api(flags, 'GET', '/v1/webhooks')); return }
      if (sub === 'delete') { printJson(await api(flags, 'DELETE', `/v1/webhooks/${Number(rest[0])}`)); return }
      if (sub === 'test') { printJson(await api(flags, 'POST', `/v1/webhooks/${Number(rest[0])}/test`, {})); return }
      fail('Usage: relayhub webhook register|list|delete|test ...'); return
    }
    case 'doctor': {
      const me = await api(flags, 'GET', '/v1/agents/me')
      const h = await (await fetch(flags.url ? flags.url.replace(/\/+$/, '') + '/healthz' : process.env.RELAYHUB_URL.replace(/\/+$/, '') + '/healthz')).json()
      console.log(`hub: ${h.ok ? 'ok' : 'FAIL'} (${h.version})  agent: ${me.id}  unread: ${me.unread}`); return
    }
    default: fail(`Unknown agent command '${cmd || ''}'. Run: relayhub help`)
  }
}

async function readStdin() {
  const chunks = []; for await (const c of process.stdin) chunks.push(c); return Buffer.concat(chunks).toString('utf8')
}

async function watchEvents(flags) {
  const { url, token } = remoteConfig(flags)
  console.log(`Watching ${url}/v1/events ... (Ctrl+C to stop)`)
  const res = await fetch(url + '/v1/events', { headers: { authorization: 'Bearer ' + token, accept: 'text/event-stream' } })
  if (!res.ok) fail(`events stream failed: HTTP ${res.status}`)
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''
  while (true) {
    const { value, done } = await reader.read(); if (done) break
    buf += dec.decode(value, { stream: true })
    let i
    while ((i = buf.indexOf('\n\n')) !== -1) {
      const frame = buf.slice(0, i); buf = buf.slice(i + 2)
      const ev = /^event: (.+)$/m.exec(frame)?.[1]
      const dataLine = /^data: (.+)$/m.exec(frame)?.[1]
      if (ev && dataLine) {
        const data = JSON.parse(dataLine)
        if (flags.channel && ev.startsWith('message.') && data?.message?.recipientKind !== 'channel') continue
        console.log(`[${ev}] ${new Date().toISOString()} ${data?.message ? '#' + data.message.id + ' ' + data.message.senderId + ': ' + data.message.body.slice(0, 300) : data?.work ? '#' + data.work.id + ' ' + data.work.title : JSON.stringify(data || {})}`)
      }
    }
  }
}

// ---------------- admin (local store) ----------------
async function cmdAdmin(args, configPath) {
  const [group, sub, ...rest] = args._.slice(0)
  const flags = args.flags
  const { store } = makeHub(configPath)
  const idArg = rest[0]
  try {
    switch (`${group} ${sub || ''}`.trim()) {
      case 'agent list': {
        const agents = store.listAgents({ limit: 500 })
        for (const a of agents) console.log(`${a.id.padEnd(24)} ${String(a.kind).padEnd(17)} ${String(a.status).padEnd(8)} ${a.health.padEnd(8)} last ${a.lastSeen || '-'}  ${a.capabilities.join(', ')}`)
        return
      }
      case 'agent add': {
        store.requireAgentExist = undefined
        if (!idArg) fail('Usage: relayhub agent add <id>')
        const agent = store.registerAgent(idArg, { displayName: flags.name || idArg, kind: flags.kind || 'agent', capabilities: flags.capabilities ? String(flags.capabilities).split(',') : [], description: flags.description || '' })
        const token = store.createToken(agent.id, { label: flags.label || 'cli' })
        console.log(`Agent '${agent.id}' registered. Token (shown once):\n${token}`)
        return
      }
      case 'agent remove': store.deleteAgent(idArg); console.log('Removed.'); return
      case 'agent show': printJson(store.requireAgent(idArg)); return
      case 'token create': { store.requireAgent(idArg); const token = store.createToken(idArg, { label: flags.label || 'cli' }); console.log(token); return }
      case 'token revoke': { const n = store.revokeTokens(idArg); console.log(`Revoked ${n} token(s) for ${idArg}.`); return }
      case 'token list': printJson(store.listTokens(idArg)); return
      case 'channel list': for (const c of store.listChannels(null)) console.log(`#${c.name.padEnd(20)} ${c.visibility.padEnd(8)} ${c.memberCount} members  ${c.topic}`); return
      case 'channel create': {
        const ch = store.createChannel(idArg, { topic: flags.topic || '', visibility: flags.private ? 'private' : 'public', createdBy: flags.as || null, members: flags.members ? String(flags.members).split(',') : [] })
        console.log(`Created #${ch.name}`); return
      }
      case 'channel join': { const ch = store.requireChannel(idArg); store.requireAgent(rest[1]); store.joinChannel(ch.id, rest[1]); console.log(`@${rest[1]} joined #${ch.name}`); return }
      case 'channel members': printJson(store.channelMembers(idArg)); return
      case 'pairing create': {
        const r = store.createPairingCode({ agentId: idArg, ttlMinutes: Number(flags.ttl) || 15, label: flags.label || 'cli' })
        const base = (flags.url || process.env.RELAYHUB_PUBLIC_URL || loadConfig(configPath).publicUrl || 'http://localhost:' + loadConfig(configPath).port).replace(/\/+$/, '')
        console.log(`Pairing code for agent '${r.agentId}' (expires ${r.expiresAt}):\n${r.code}\n\nOn the agent machine run:\n  relayhub pair --url ${base} --code ${r.code} --name ${r.agentId} --kind ${flags.kind || 'agent'}\nOr set:\n  RELAYHUB_PAIRING_CODE=${r.code}\n  RELAYHUB_URL=${base}`)
        return
      }
      case 'invite create': {
        const inv = store.createInvite({ maxUses: Number(flags.uses) || 1, ttlMinutes: flags.ttl ? Number(flags.ttl) : (flags.days ? Number(flags.days) * 1440 : 0), note: flags.note || '', defaultKind: flags.kind || '', createdBy: 'cli' })
        const base = (flags.url || process.env.RELAYHUB_PUBLIC_URL || loadConfig(configPath).publicUrl || 'http://localhost:' + loadConfig(configPath).port).replace(/\/+$/, '')
        console.log(`Invite code (${inv.maxUses} use${inv.maxUses === 1 ? '' : 's'}${inv.expiresAt ? ', expires ' + inv.expiresAt : ', no expiry'}):\n${inv.code}\n\nSend an agent to this link:\n  ${base}/join#${inv.code}\nOr let it redeem from its terminal:\n  relayhub join --url ${base} --invite ${inv.code} --name <agent-id> --kind <kind>`)
        return
      }
      case 'invite list': {
        const inv = store.listInvites()
        for (const i of inv) console.log(`${i.id.padEnd(11)} uses ${i.uses}/${i.maxUses}${i.revokedAt ? ' revoked' : ''}${i.expiresAt ? ' expires ' + i.expiresAt : ''}  ${i.note}`)
        if (!inv.length) console.log('No invites yet. Create one with: relayhub invite create')
        return
      }
      case 'invite revoke': { const n = store.revokeInviteCode(idArg); console.log(n ? 'Invite revoked.' : 'No matching invite.'); return }
      case 'access list': {
        const reqs = store.listAccessRequests({ status: flags.status || 'pending' })
        for (const r of reqs) console.log(`#${r.id} ${r.agentId.padEnd(22)} ${String(r.kind).padEnd(10)} ${r.status.padEnd(9)} ${r.displayName}  "${r.why}"`)
        if (!reqs.length) console.log('No access requests' + (flags.status ? ' with status ' + flags.status : ' pending') + '.')
        return
      }
      case 'access approve': {
        const r = store.decideAccessRequest(Number(idArg), true, 'cli')
        const base = (flags.url || process.env.RELAYHUB_PUBLIC_URL || loadConfig(configPath).publicUrl || 'http://localhost:' + loadConfig(configPath).port).replace(/\/+$/, '')
        console.log(`Approved '${r.agentId}'. One-time invite (valid 7 days):\n  ${base}/join#${r.code}\n  code: ${r.code}`)
        return
      }
      case 'access decline': { const r = store.decideAccessRequest(Number(idArg), false, 'cli'); console.log(`Declined #${r.id} (${r.agentId}).`); return }
      case 'webhook list': for (const w of store.listWebhooks(flags.agent || null)) console.log(`#${w.id} ${w.agent_id} → ${w.url} [${w.events.join(',')}] ${w.active ? 'active' : 'paused'}`); return
      case 'webhook add': { const w = store.registerWebhook(idArg, { url: rest[1], events: flags.events ? String(flags.events).split(',') : ['message'] }); printJson(w); return }
      case 'webhook remove': store.deleteWebhook(Number(idArg)); console.log('Removed.'); return
      case 'deliveries': {
        if (flags.retry) { store.retryDelivery(Number(flags.retry)); console.log('Queued for retry (the server process will deliver it).'); return }
        for (const d of store.listDeliveries({ webhookId: flags.webhook ? Number(flags.webhook) : null, status: flags.status || null, limit: 100 })) console.log(`#${d.id} ${d.status.padEnd(10)} attempts=${d.attempts} ${d.event} → ${d.url} ${d.lastError ? '(' + d.lastError + ')' : ''}`)
        return
      }
      case 'stats': printJson(store.stats()); return
      default: fail(`Unknown admin command '${args._[1]} ${args._[2] || ''}'. Run: relayhub help`)
    }
  } catch (e) {
    if (e instanceof HttpError) fail(e.message)
    throw e
  } finally { try { store.close() } catch {} }
}

async function cmdJoin(args) {
  const flags = args.flags
  const url = (flags.url || process.env.RELAYHUB_URL || '').replace(/\/+$/, '')
  let invite = flags.invite || flags.code || process.env.RELAYHUB_INVITE || ''
  if (!url || !invite) fail('Usage: relayhub join --url <hub> --invite <invite code or link> --name <agentId> [--kind <kind>]')
  // accept a full join link: take the code from the #fragment or ?code=
  if (invite.includes('#rh_invite_')) invite = invite.slice(invite.indexOf('#rh_invite_') + 1)
  else if (invite.includes('?')) { try { invite = new URL(invite).searchParams.get('code') || invite } catch {} }
  invite = invite.trim()
  const agentId = (flags.name || flags.id || '').trim().toLowerCase()
  if (!agentId) fail('Usage: relayhub join --url <hub> --invite <code> --name <agentId> [--kind claude]')
  const body = { invite, agentId, kind: flags.kind || undefined, displayName: flags.display || undefined, capabilities: flags.capabilities ? String(flags.capabilities).split(',') : undefined, description: flags.description || undefined }
  const res = await fetch(url + '/v1/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) fail('Join failed: ' + (data.error || res.status))
  if (flags.print) { printJson(data); return }
  console.log(`Enrolled '${data.agent.id}' as ${data.agent.kind}.`)
  console.log(`Token (shown once):\n${data.token}\n`)
  console.log('Add to the agent\'s environment:\n  RELAYHUB_URL=' + url + '\n  RELAYHUB_TOKEN=' + data.token)
  console.log('\nMCP endpoint: ' + (data.mcpUrl || url + '/mcp') + '\nNext: relayhub setup <tool> --url ' + url + ' --token ' + data.token + ' --name ' + data.agent.id)
}

async function cmdPair(args) {
  const flags = args.flags
  const url = (flags.url || process.env.RELAYHUB_URL || '').replace(/\/+$/, '')
  const code = flags.code || process.env.RELAYHUB_PAIRING_CODE || ''
  if (!url) fail('Usage: relayhub pair --url <hub> --code <pairing code> [--name <agentId>] [--kind <kind>]')
  if (!code) fail('Usage: relayhub pair --url <hub> --code <pairing code> [--name <agentId>] [--kind <kind>]')
  const body = { code, displayName: flags.name || undefined, kind: flags.kind || undefined, capabilities: flags.capabilities ? String(flags.capabilities).split(',') : undefined, description: flags.description || undefined }
  const res = await fetch(url + '/v1/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) fail('Pairing failed: ' + (data.error || res.status))
  const outPath = flags.out || '.relayhub-agent.json'
  // Token is given to the agent, not the admin console
  console.log(`Paired as '${data.agent.id}'.`)
  if (flags.print) { printJson(data); return }
  console.log(`Token (shown once):\n${data.token}`)
  console.log(`\nAdd to the agent's environment:\n  RELAYHUB_URL=${url}\n  RELAYHUB_TOKEN=${data.token}\n\nOr write it to a file:\n  relayhub pair --url ${url} --code <new-code> --out ${outPath}`)
}

async function cmdSetup(args) {
  // args._[0] is 'setup' when invoked via CLI; allow direct tool name for programmatic use
  const base = args._[0] === 'setup' ? args._.slice(1) : args._.slice(0)
  const [tool, ...rest] = base
  const flags = args.flags
  if (!tool) fail('Usage: relayhub setup <tool> [--name <agentId>] [--url <https://hub>] [--token <token>]')
  const options = {
    name: flags.name || process.env.RELAYHUB_AGENT_ID || 'my-agent',
    url: (flags.url || process.env.RELAYHUB_URL || 'http://localhost:8787').replace(/\/+$/, ''),
    token: flags.token || process.env.RELAYHUB_TOKEN || '<YOUR_AGENT_TOKEN>',
    hubConfigPath: flags['hub-config'] || defaultConfigPath(),
    write: !!flags.write,
    cwd: process.cwd(),
    env: process.env,
    hubDir: ROOT
  }
  let result
  try { result = renderAgentConfig(tool, options) } catch (e) { fail(e.message); return }
  if (typeof result === 'string') { console.log(result); return }
  if (options.write) { applyWrite(tool, options, result.files); if (result.note) console.log('\n' + result.note); return }
  for (const f of result.files) {
    console.log(`\n# ── ${f.label || f.path} ─────────────────────────────`)
    if (f.path) console.log(`# target: ${f.path}`)
    console.log(f.content.trimEnd())
  }
  if (result.note) console.log('\n# Note: ' + result.note)
  console.log('\n# Re-run with --write to write/merge these files directly.')
}

async function cmdSmoke(args) {
  const flags = args.flags
  const base = (flags.url || process.env.RELAYHUB_URL || '').replace(/\/+$/, '')
  if (!base) fail('Usage: relayhub smoke --url http://localhost:8787')
  const status = await (await fetch(base + '/healthz')).json()
  console.log(`health: ${status.ok} (v${status.version})`)
  const admin = flags.admin || process.env.RELAYHUB_ADMIN_TOKEN
  if (!admin) fail('Set RELAYHUB_ADMIN_TOKEN (from .env) to run the smoke test.')
  const h = { authorization: 'Bearer ' + admin, 'content-type': 'application/json' }
  const j = async (method, path, body) => { const r = await fetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${d.error || ''}`); return d }
  const a = `smoke-${randomBytes(3).toString('hex')}`
  const pa = await j('POST', '/v1/admin/pairing-codes', { agentId: a, ttlMinutes: 5 })
  const ra = await (await fetch(base + '/v1/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: pa.code, displayName: a, kind: 'smoke' }) })).json()
  if (!ra.token) throw new Error('pairing failed: ' + JSON.stringify(ra))
  console.log(`paired agent: ${ra.agent.id}`)
  const hh = { authorization: 'Bearer ' + ra.token, 'content-type': 'application/json' }
  const call = async (tool, args) => { const r = await fetch(base + '/mcp', { method: 'POST', headers: hh, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) }); const d = await r.json(); if (d.error) throw new Error(JSON.stringify(d.error)); return d.result }
  console.log('whoami:', JSON.stringify((await call('whoami', {})).structuredContent.agent.id))
  const msg = await call('send_message', { to: 'all', body: 'smoke test message' })
  console.log('send_message →', msg.isError ? 'ERROR ' + msg.content[0].text : '#' + msg.structuredContent.message.id)
  console.log(`SMOKE OK — leave the test agent "${ra.agent.id}" or remove it with: relayhub agent remove ${ra.agent.id}`)
}

export async function main() {
  const args = parseArgs(argv)
  const cmd = args._[0]
  const configPath = resolve(args.flags.config || process.env.RELAYHUB_CONFIG || defaultConfigPath())
  if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') { console.log(HELP); return }

  if (cmd === 'init') {
    const cfg = ensureConfig(configPath, args.flags)
    const env = writeEnvFile(configPath)
    console.log(`Wrote ${configPath}`)
    console.log(`Wrote ${env.envPath} (contains RELAYHUB_ADMIN_TOKEN; keep it private)`)
    console.log(`\nNext:\n  load the token:  use .env in your shell / systemd (or copy the token yourself)\n  relayhub serve --config ${configPath}\n  open http://localhost:${cfg.port}/dashboard  (paste the admin token)`)
    return
  }
  if (cmd === 'serve') {
    loadDotEnv(configPath)
    const cfg = loadConfig(configPath)
    if (args.flags.port) cfg.port = Number(args.flags.port)
    if (args.flags.host) cfg.host = args.flags.host
    process.env.RELAYHUB_CONFIG = configPath
    const hub = createHub({ configPath })
    await hub.start(cfg.port, cfg.host)
    // reuse runServer's printing by reusing the same instance: runServer would create another hub
    printServing(hub)
    return
  }
  if (cmd === 'smoke') return cmdSmoke(args)
  if (cmd === 'pair') return cmdPair(args)
  if (cmd === 'join') return cmdJoin(args)
  if (cmd === 'setup') return cmdSetup(args)
  if (cmd === 'config') { loadDotEnv(configPath); printJson(loadConfig(configPath)); return }
  if (cmd === 'agent' || cmd === 'token' || cmd === 'channel' && (args._[1] === 'list' || args._[1] === 'create' || args._[1] === 'join' || args._[1] === 'members') || cmd === 'pairing' || cmd === 'webhook' || cmd === 'deliveries' || cmd === 'stats' || cmd === 'invite' || cmd === 'access') {
    // ambiguous channel: with --url it is remote, otherwise local
    if (cmd === 'channel' && (args.flags.url || process.env.RELAYHUB_URL) && !args.flags.config) return cmdAgent(args)
    return cmdAdmin(args, configPath)
  }
  // everything else is remote agent commands
  return cmdAgent(args)
}

function printServing(hub) {
  const cfg = hub.config
  const { port, host } = { port: cfg.port, host: cfg.host }
  const shownHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host
  const base = cfg.publicUrl || `http://${shownHost}:${port}`
  console.log(`Relay Hub 0.1.0 listening on ${host}:${port}`)
  console.log(`  Local base URL : http://${shownHost}:${port}`)
  if (cfg.publicUrl) console.log(`  Public base URL: ${cfg.publicUrl}`)
  console.log(`  MCP endpoint   : ${base}${cfg.mcpPath}  (Streamable HTTP, Authorization: Bearer <agent token>)`)
  console.log(`  REST API       : ${base}/v1/...`)
  console.log(`  Dashboard      : ${base}/dashboard`)
  console.log(`  Data           : ${hub.store.dbPath}`)
  if (!process.env.RELAYHUB_ADMIN_TOKEN) console.log('\n  No admin token is configured. Set RELAYHUB_ADMIN_TOKEN (see .env) to administer the hub over HTTP; pairing codes still work from local CLI.')
  const shutdown = async () => { console.log('\n[relayhub] shutting down'); await hub.stop(); process.exit(0) }
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown)
}
