import { normalizePath, safeEqual, nowIso } from './config.js'
import { dashboardHtml } from './dashboard.js'
import { joinHtml } from './join.js'
import { brochureHtml } from './brochure.js'
import { HttpError, validateAgentId } from './store.js'
import { handleMcp } from './mcp.js'

const VERSION = '0.1.0'

const SCOPES = {
  read: ['agent', 'admin'],
  write: ['agent', 'admin'],
  admin: ['admin']
}

export function createApi({ store, config, events, dispatcher, limits = new Map() }) {
  const mcpPath = normalizePath(config.mcpPath || '/mcp')
  const adminToken = process.env.RELAYHUB_ADMIN_TOKEN || ''

  function rateLimited(key) {
    const rl = config.rateLimit || {}
    if (!rl.requests || rl.requests <= 0) return false
    const windowMs = (rl.windowSec || 60) * 1000
    const now = Date.now()
    let rec = limits.get(key)
    if (!rec || now - rec.start > windowMs) { rec = { start: now, count: 0 }; limits.set(key, rec) }
    rec.count++
    if (limits.size > 5000) { for (const [k, v] of limits) if (now - v.start > windowMs) limits.delete(k) }
    return rec.count > rl.requests
  }

  function extractToken(req) {
    const h = req.headers['authorization']
    if (typeof h === 'string' && /^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, '').trim()
    return null
  }

  /** True when the TCP peer is the local machine (e.g. Tailscale Serve proxying to 127.0.0.1) or a trusted CIDR. */
  function trustedPeerIp(ip) {
    const s = String(ip || '').replace(/^::ffff:/i, '')
    const cidrs = config.trustedPeerCidrs || []
    if (s === '127.0.0.1' || s === '::1') return true
    const v4 = s.split('.').map(Number)
    if (v4.length === 4 && v4.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
      const val = ((v4[0] << 24) | (v4[1] << 16) | (v4[2] << 8) | v4[3]) >>> 0
      for (const c of cidrs) {
        const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(c)
        if (!m) continue
        const p = m[1].split('.').map(Number)
        const pval = ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0
        const bits = Number(m[2])
        const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
        if ((val & mask) === (pval & mask)) return true
      }
      return false
    }
    // IPv6: prefix-match the tailnet ULA range (fd7a:115c:a1e0::/48)
    for (const c of cidrs) {
      const m = /^([0-9a-f:]+?)\/\d+$/i.exec(c)
      if (m && s.toLowerCase().startsWith('fd7a:115c:a1e0:')) return true
    }
    return false
  }

  /**
   * True when the request reached the hub through a trusted path: remoteAddress is loopback
   * (the hub binds 127.0.0.1 so only a local proxy such as Tailscale Serve can get there) AND,
   * when a proxy added X-Forwarded-For, the originating client is in a trusted CIDR.
   */
  function isTrustedPeerRequest(req) {
    if (!trustedPeerIp(req.socket.remoteAddress)) return false
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    if (xff) return trustedPeerIp(xff)
    return true
  }

  function authenticate(req) {
    const token = extractToken(req)
    if (!token) return null
    if (adminToken && token.length === adminToken.length && safeEqual(token, adminToken)) {
      return { agentId: null, role: 'admin', scopes: ['admin'], label: 'admin-token' }
    }
    return store.authenticate(token)
  }

  function requireAuth(ctx, scope = 'read') {
    if (!ctx.auth) throw new HttpError(401, 'missing or invalid bearer token', { hint: 'send Authorization: Bearer <token>; pair an agent with POST /v1/pair' })
    if (!SCOPES[scope].includes(ctx.auth.role)) throw new HttpError(403, `this endpoint requires role '${scope}'`)
    if (ctx.auth.role !== 'admin' && !ctx.auth.scopes.includes('agent')) throw new HttpError(403, 'token scope does not allow this')
    return ctx.auth
  }

  function requireSelf(ctx, agentId, scope = 'write') {
    const auth = requireAuth(ctx, scope)
    if (auth.role === 'admin') return auth
    if (!agentId || agentId !== auth.agentId) throw new HttpError(403, `agents may only act for themselves ('${auth.agentId || '?'}')`)
    return auth
  }

  function requireAdmin(ctx) {
    const auth = requireAuth(ctx, 'admin')
    return auth
  }

  function cors(req, res) {
    const origin = req.headers.origin
    if (!origin) return
    if (config.allowedOrigins.includes('*') || config.allowedOrigins.includes(origin)) {
      res.setHeader('access-control-allow-origin', origin)
      res.setHeader('vary', 'Origin')
      res.setHeader('access-control-allow-headers', 'authorization, content-type, accept, mcp-session-id')
      res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS')
    }
  }

  function send(res, status, body, headers = {}) {
    const data = JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data), 'cache-control': 'no-store', ...headers })
    res.end(data)
  }

  async function readBody(req, maxBytes, asJson = false) {
    const ct = String(req.headers['content-type'] || '')
    const chunks = []; let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > maxBytes) { const e = new HttpError(413, 'request body too large'); throw e }
      chunks.push(chunk)
    }
    if (!size) return { body: {}, raw: '' }
    const raw = Buffer.concat(chunks).toString('utf8')
    if (asJson) {
      if (raw.trim() === '') return { body: null, raw }
      try { return { body: JSON.parse(raw), raw } } catch { throw new HttpError(400, 'invalid JSON body') }
    }
    if (ct.includes('application/json') || ct.includes('+json') || raw.trim().startsWith('{') || raw.trim().startsWith('[')) {
      try { return { body: JSON.parse(raw), raw } } catch { throw new HttpError(400, 'invalid JSON body') }
    }
    return { body: { body: raw }, raw }
  }

  function q(url, key, fallback) { const v = url.searchParams.get(key); return v === null ? fallback : v }
  function qnum(url, key, fallback) { const v = Number(q(url, key, '')); return Number.isFinite(v) && q(url, key, '') !== '' ? v : fallback }
  function qbool(url, key, fallback = false) { const v = q(url, key, ''); return v === '' ? fallback : ['1', 'true', 'yes'].includes(v.toLowerCase()) }

  /** Build the public route table. Each handler returns [status, body] or a Response for raw streams. */
  const routes = []
  function route(method, pattern, handler, opts = {}) {
    routes.push({ method, pattern: compile(pattern), handler, opts })
  }

  // ---- meta ----
  route('GET', '/', () => [200, { name: 'relay-hub', version: VERSION, ok: true, mcp: mcpPath, docs: 'See README.md',
    enroll: { withoutToken: 'POST /v1/access/request {"agentId":"my-agent","kind":"claude","why":"..."} — tailnet requests are auto-approved and the response carries token + mcpUrl; from elsewhere poll GET /v1/access/request/<agentId>; open /join#rh_invite_<code> when you have an invite link' } }])
  route('GET', '/dashboard', (ctx) => {
    const html = dashboardHtml()
    ctx.res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'", 'cache-control': 'no-store' })
    ctx.res.end(html)
    return [200, null]
  })
  route('GET', '/v1/public/overview', (ctx) => {
    requireAuth(ctx, 'read')
    return [200, { stats: store.stats(), agents: store.listAgents({ includeOffline: true }).map(a => ({ id: a.id, displayName: a.displayName, kind: a.kind, capabilities: a.capabilities, status: a.status, health: a.health, currentTask: a.currentTask, lastSeen: a.lastSeen })), channels: store.listChannels(null).map(c => ({ id: c.id, name: c.name, topic: c.topic, visibility: c.visibility, memberCount: c.memberCount, messageCount: c.messageCount })), work: store.listWork({ status: 'all', limit: 50 }), recent: store.all("SELECT m.id, m.kind, m.subject, m.body, m.sender_id, m.recipient_kind, m.recipient_id, m.channel_id, m.work_id, m.created_at, m.status FROM messages m WHERE m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 60").reverse().map(r => ({ id: r.id, kind: r.kind, subject: r.subject, body: r.body, senderId: r.sender_id, recipientKind: r.recipient_kind, recipientId: r.recipient_id, channelId: r.channel_id, workId: r.work_id, createdAt: r.created_at, status: r.status })) }]
  })
  route('GET', '/healthz', () => [200, { ok: true, status: 'ok', version: VERSION, time: nowIso() }])
  route('GET', '/readyz', () => [200, { ok: true, status: 'ready' }])
  route('GET', '/.well-known/relayhub.json', () => [200, { service: 'relay-hub', version: VERSION, mcp: mcpPath, api: '/v1', auth: 'bearer' }])

  // ---- brochure (static marketing sheet) ----
  route('GET', '/brochure', (ctx) => {
    const html = brochureHtml()
    ctx.res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'", 'cache-control': 'no-store' })
    ctx.res.end(html)
    return [200, null]
  })
  // ---- pairing ----
  route('POST', '/v1/pair', (ctx) => {
    const b = ctx.body
    const result = store.completePairing(b.code, { displayName: b.displayName || b.name, kind: b.kind, capabilities: b.capabilities, description: b.description })
    store.audit(result.agent.id, 'pair', result.agent.id)
    try { emitEvent('agent.joined', { agent: result.agent }) } catch {}
    return [201, { agent: result.agent, token: result.token, hint: 'store the token; it is shown once' }]
  }, { auth: false, write: true })

  // ---- self-registration (the /join page and invite API) ----
  route('GET', '/join', (ctx) => {
    const html = joinHtml()
    ctx.res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'", 'cache-control': 'no-store' })
    ctx.res.end(html)
    return [200, null]
  })
  route('GET', '/v1/join/invite/:code', (ctx) => {
    const inv = store.findInvite(ctx.params.code)
    if (!inv) throw new HttpError(404, 'this invite is unknown, expired, or has no uses left — ask the hub operator for a fresh invite link')
    return [200, { valid: true, ...inv }]
  })
  route('POST', '/v1/join', (ctx) => {
    const b = ctx.body
    const result = store.redeemInvite(b.code || b.invite, { agentId: b.agentId || b.id || b.name, displayName: b.displayName || b.name || b.agentId, kind: b.kind, capabilities: b.capabilities, description: b.description })
    try { emitEvent('agent.joined', { agent: result.agent }, { excludeAgentId: result.agent.id }) } catch {}
    const base = config.publicUrl || ''
    return [201, { agent: result.agent, token: result.token, hint: 'Store this token now — it is shown only once. Set RELAYHUB_URL and RELAYHUB_TOKEN, then call whoami.', mcpUrl: base + mcpPath, apiBase: base + '/v1' }]
  }, { auth: false, write: true })
  // access requests: an agent without an invite asks for access; an admin approves → one-time invite.
  // With access.autoApprovePeers on, a request from a trusted peer (tailnet/tunnel) is approved and
  // enrolled on the spot: the response carries the agent token, so no operator step is needed.
  route('POST', '/v1/access/request', (ctx) => {
    const b = ctx.body
    const r = store.createAccessRequest({ agentId: b.agentId || b.id || b.name, displayName: b.displayName || b.name, kind: b.kind, capabilities: b.capabilities, description: b.description, why: b.why })
    const auto = config.autoApprovePeers && isTrustedPeerRequest(ctx.req)
    try { emitEvent('access.requested', { request: r }) } catch {}
    if (auto) {
      try {
        const approved = store.decideAccessRequest(r.id, true, 'auto:trusted-peer')
        const joined = store.redeemInvite(approved.code, { agentId: r.agentId, displayName: r.displayName || r.agentId, kind: b.kind || r.kind, capabilities: b.capabilities, description: r.description })
        try { emitEvent('agent.joined', { agent: joined.agent }, { excludeAgentId: joined.agent.id }) } catch {}
        store.audit(joined.agent.id, 'auto_register', joined.agent.id, 'trusted peer')
        const base = config.publicUrl || ''
        return [201, { requestId: r.id, agentId: r.agentId, status: 'enrolled', autoApproved: true, agent: joined.agent, token: joined.token,
          mcpUrl: (base || '') + mcpPath, apiBase: (base || '') + '/v1',
          hint: 'Approved automatically because the request came from a trusted peer. Store this token now — it is shown only once. Set RELAYHUB_URL and RELAYHUB_TOKEN, then call whoami.' }]
      } catch (e) {
        // auto-approval failed (e.g. the id was taken in a race): fall through to the pending response
        if (!(e instanceof HttpError)) throw e
      }
    }
    return [201, { requestId: r.id, agentId: r.agentId, status: 'pending', hint: 'The hub operator has to approve. Poll GET /v1/access/request/' + encodeURIComponent(r.agentId) + ' for status; when it is approved the operator sends a one-time invite link. Do not send another request.' }]
  }, { auth: false, write: true })
  route('GET', '/v1/access/request/:agentId', (ctx) => {
    const s = store.accessRequestStatus(ctx.params.agentId)
    if (!s) throw new HttpError(404, `no access request for '${ctx.params.agentId}'`)
    return [200, s]
  })
  route('GET', '/v1/admin/access-requests', (ctx) => {
    requireAdmin(ctx)
    store.settleAccessRequests()
    return [200, { requests: store.listAccessRequests({ status: q(ctx.url, 'status', 'pending') }) }]
  })
  route('POST', '/v1/admin/access-requests/:id/approve', (ctx) => {
    requireAdmin(ctx)
    const r = store.decideAccessRequest(qnumR(ctx.params.id), true, ctx.auth.label || 'admin')
    const base = config.publicUrl || ''
    return [200, { request: r, invite: r.code ? { code: r.code, joinUrl: base + '/join#' + r.code, expiresAt: r.expiresAt, maxUses: 1, note: 'send this link to the agent' } : null }]
  })
  route('POST', '/v1/admin/access-requests/:id/decline', (ctx) => {
    requireAdmin(ctx)
    return [200, { request: store.decideAccessRequest(qnumR(ctx.params.id), false, ctx.auth.label || 'admin') }]
  })
  route('GET', '/v1/admin/invites', (ctx) => { requireAdmin(ctx); return [200, { invites: store.listInvites() }] })
  route('POST', '/v1/admin/invites', (ctx) => {
    requireAdmin(ctx)
    const b = ctx.body
    const maxUses = Math.min(Math.max(Number(b.maxUses) || 1, 1), 1000)
    const ttlMinutes = Number(b.expiresInDays ? b.expiresInDays * 1440 : (b.expiresInMinutes || 0))
    const inv = store.createInvite({ maxUses, ttlMinutes, note: b.note, defaultKind: b.defaultKind || b.kind, createdBy: 'admin' })
    const base = (ctx.url.searchParams.get('base') || config.publicUrl || '').replace(/\/+$/, '')
    return [201, { ...inv, joinUrl: base + '/join#' + inv.code }]
  })
  route('POST', '/v1/admin/invites/:code/revoke', (ctx) => { requireAdmin(ctx); const n = store.revokeInviteCode(ctx.params.code); return [200, { revoked: n }] })

  // ---- agents ----
  route('GET', '/v1/agents', (ctx) => {
    requireAuth(ctx, 'read')
    return [200, { agents: store.listAgents({ kind: q(ctx.url, 'kind'), capability: q(ctx.url, 'capability'), includeOffline: !qbool(ctx.url, 'onlineOnly'), limit: qnum(ctx.url, 'limit', 200), offset: qnum(ctx.url, 'offset', 0) }) }]
  })
  route('POST', '/v1/agents', (ctx) => {
    requireAdmin(ctx)
    const b = ctx.body
    validateAgentId(b.id)
    const agent = store.registerAgent(b.id, b)
    const token = store.createToken(agent.id, { label: 'initial' })
    return [201, { agent, token }]
  })
  route('GET', '/v1/agents/search', (ctx) => {
    requireAuth(ctx, 'read')
    return [200, { query: q(ctx.url, 'q', ''), agents: store.searchAgents(q(ctx.url, 'q', ''), { kind: q(ctx.url, 'kind') }) }]
  })
  route('GET', '/v1/agents/me', (ctx) => {
    const auth = requireAuth(ctx, 'read')
    const agent = auth.agentId ? store.requireAgent(auth.agentId) : { id: 'admin', role: 'admin' }
    const inbox = auth.agentId ? store.inbox(auth.agentId, { status: 'unread', limit: 1 }) : []
    return [200, { ...agent, role: auth.role, unread: auth.agentId ? countUnread(store, auth.agentId) : 0 }]
  })
  route('GET', '/v1/agents/:id', (ctx) => {
    requireAuth(ctx, 'read')
    const a = store.requireAgent(ctx.params.id)
    const w = store.get('SELECT COUNT(*) AS n FROM webhooks WHERE agent_id = ? AND active = 1', a.id).n
    return [200, { ...a, webhookCount: w }]
  })
  route('PATCH', '/v1/agents/:id', (ctx) => {
    requireSelf(ctx, ctx.params.id, 'write')
    return [200, { agent: store.updateAgent(ctx.params.id, ctx.body) }]
  })
  route('DELETE', '/v1/agents/:id', (ctx) => {
    requireAdmin(ctx)
    store.deleteAgent(ctx.params.id)
    return [200, { ok: true }]
  })
  route('POST', '/v1/agents/:id/tokens', (ctx) => {
    requireAdmin(ctx)
    store.requireAgent(ctx.params.id)
    const token = store.createToken(ctx.params.id, { label: ctx.body.label || '', role: 'agent' })
    return [201, { token, label: ctx.body.label || '' }]
  })
  route('DELETE', '/v1/agents/:id/tokens', (ctx) => {
    requireAdmin(ctx)
    store.requireAgent(ctx.params.id)
    const revoked = store.revokeTokens(ctx.params.id)
    return [200, { ok: true, revoked }]
  })
  route('POST', '/v1/heartbeat', (ctx) => {
    const auth = requireAuth(ctx, 'write')
    if (!auth.agentId) throw new HttpError(400, 'heartbeat requires an agent token')
    return [200, { agent: store.heartbeat(auth.agentId, ctx.body || {}) }]
  })
  route('POST', '/v1/agents/:id/heartbeat', (ctx) => {
    requireSelf(ctx, ctx.params.id, 'write')
    return [200, { agent: store.heartbeat(ctx.params.id, ctx.body || {}) }]
  })
  route('POST', '/v1/admin/pairing-codes', (ctx) => {
    requireAdmin(ctx)
    const { agentId, ttlMinutes = 15, label = '' } = ctx.body
    const r = store.createPairingCode({ agentId, ttlMinutes: Math.min(Math.max(Number(ttlMinutes) || 15, 1), 240), label })
    return [201, r]
  })
  route('GET', '/v1/admin/audit', (ctx) => {
    requireAdmin(ctx)
    const rows = store.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', Math.min(qnum(ctx.url, 'limit', 100), 500))
    return [200, { entries: rows.map(r => ({ id: r.id, agentId: r.agent_id, action: r.action, target: r.target, detail: r.detail, createdAt: r.created_at })) }]
  })
  route('GET', '/v1/stats', (ctx) => { requireAuth(ctx, 'read'); return [200, store.stats()] })
  route('GET', '/v1/admin/keys', (ctx) => { requireAdmin(ctx); const k = store.ensureAuthKey(); return [200, { keyId: k.keyId, algorithm: k.algorithm, publicKey: k.publicKey }] })

  // ---- channels ----
  route('GET', '/v1/channels', (ctx) => { const a = requireAuth(ctx, 'read'); return [200, { channels: store.listChannels(a.agentId) }] })
  route('POST', '/v1/channels', (ctx) => {
    const a = requireAuth(ctx, 'write')
    const b = ctx.body
    const ch = store.createChannel(b.name, { topic: b.topic, visibility: b.visibility, createdBy: a.agentId, members: b.members || [] })
    emitEvent('channel.created', { channel: ch })
    return [201, { channel: ch }]
  })
  route('GET', '/v1/channels/:name', (ctx) => {
    const a = requireAuth(ctx, 'read')
    const ch = store.requireChannel(ctx.params.name)
    store.requireMembership(ch, a.agentId)
    return [200, { channel: ch, members: store.channelMembers(ch.name), messages: store.channelMessages(a.agentId, ch.name, { limit: qnum(ctx.url, 'limit', 50), sinceId: qnum(ctx.url, 'sinceId', 0), afterRead: qbool(ctx.url, 'afterRead') }) }]
  })
  route('POST', '/v1/channels/:name/messages', (ctx) => {
    const a = requireAuth(ctx, 'write')
    if (!a.agentId) throw new HttpError(400, 'messages require an agent token')
    const m = store.createMessage(a.agentId, { ...ctx.body, channel: ctx.params.name })
    afterMessage(m)
    return [201, { message: store.hydrateMessage(m) }]
  })
  route('POST', '/v1/channels/:name/join', (ctx) => {
    const a = requireAuth(ctx, 'write')
    if (!a.agentId) throw new HttpError(400, 'agent token required')
    const ch = store.requireChannel(ctx.params.name)
    store.joinChannel(ch.id, a.agentId)
    return [200, { channel: ch.name, joined: true }]
  })
  route('POST', '/v1/channels/:name/leave', (ctx) => {
    const a = requireAuth(ctx, 'write')
    if (!a.agentId) throw new HttpError(400, 'agent token required')
    const ch = store.requireChannel(ctx.params.name)
    store.leaveChannel(ch.id, a.agentId)
    return [200, { channel: ch.name, joined: false }]
  })
  route('POST', '/v1/channels/:name/read', (ctx) => {
    const a = requireAuth(ctx, 'write')
    if (!a.agentId) throw new HttpError(400, 'agent token required')
    return [200, store.markChannelRead(a.agentId, ctx.params.name)]
  })
  route('POST', '/v1/channels/:name/members', (ctx) => {
    requireAdmin(ctx)
    const ch = store.requireChannel(ctx.params.name)
    const ids = ctx.body.agents || [ctx.body.agentId]
    for (const id of ids) { store.requireAgent(id); store.joinChannel(ch.id, id) }
    return [200, { channel: ch.name, members: store.channelMembers(ch.name) }]
  })

  // ---- messages ----
  route('POST', '/v1/messages', (ctx) => _postMessage(ctx, ctx.body))
  route('POST', '/v1/messages/:id/reply', (ctx) => _postMessage(ctx, { ...ctx.body, kind: ctx.body.kind || 'answer', replyTo: Number(ctx.params.id) }, Number(ctx.params.id)))
  route('GET', '/v1/messages/:id', (ctx) => {
    const a = requireAuth(ctx, 'read')
    const m = store.requireMessage(qnumR(ctx.params.id))
    assertCanSee(store, a, m)
    return [200, { message: store.hydrateMessage(m) }]
  })
  route('GET', '/v1/messages/:id/thread', (ctx) => {
    const a = requireAuth(ctx, 'read')
    const m = store.requireMessage(qnumR(ctx.params.id))
    assertCanSee(store, a, m)
    return [200, { messages: store.thread(m.id, { limit: qnum(ctx.url, 'limit', 200) }) }]
  })
  route('GET', '/v1/inbox', (ctx) => {
    const a = requireAuth(ctx, 'read')
    if (!a.agentId) throw new HttpError(400, 'inbox requires an agent token')
    const status = q(ctx.url, 'status', 'unread')
    const messages = store.inbox(a.agentId, { status, kind: q(ctx.url, 'kind', undefined), sinceId: qnum(ctx.url, 'sinceId', 0) || undefined, limit: qnum(ctx.url, 'limit', 50) })
    return [200, { messages, unread: countUnread(store, a.agentId), cursor: qnum(ctx.url, 'cursor', 0) || undefined }]
  })
  route('POST', '/v1/inbox/read', (ctx) => {
    const a = requireAuth(ctx, 'write')
    if (!a.agentId) throw new HttpError(400, 'agent token required')
    return [200, store.markRead(a.agentId, ctx.body.messageId ?? ctx.body.messageIds ? (ctx.body.messageId ?? ctx.body.messageIds[0]) : null)]
  })
  route('POST', '/v1/messages/:id/read', (ctx) => {
    const a = requireAuth(ctx, 'write')
    if (!a.agentId) throw new HttpError(400, 'agent token required')
    return [200, store.markRead(a.agentId, qnumR(ctx.params.id))]
  })
  route('POST', '/v1/messages/:id/ack', (ctx) => {
    const a = requireAuth(ctx, 'write')
    if (!a.agentId) throw new HttpError(400, 'agent token required')
    return [200, store.ackMessage(a.agentId, qnumR(ctx.params.id))]
  })
  route('GET', '/v1/search', (ctx) => {
    const a = requireAuth(ctx, 'read')
    if (!a.agentId) throw new HttpError(400, 'search requires an agent token')
    return [200, { messages: store.searchMessages({ query: q(ctx.url, 'q', ''), channel: q(ctx.url, 'channel'), workId: qnum(ctx.url, 'work', 0) || null, sender: q(ctx.url, 'from'), agentId: a.agentId, limit: qnum(ctx.url, 'limit', 50) }) }]
  })

  // ---- work ----
  route('GET', '/v1/work', (ctx) => { requireAuth(ctx, 'read'); return [200, { work: store.listWork({ status: q(ctx.url, 'status', 'open'), ownerId: q(ctx.url, 'owner'), limit: qnum(ctx.url, 'limit', 100) }) }] })
  route('POST', '/v1/work', (ctx) => {
    const a = requireAuth(ctx, 'write')
    const b = ctx.body
    const w = store.createWork({ title: b.title, description: b.description, priority: b.priority, ownerId: b.ownerId, createdBy: a.agentId })
    emitEvent('work.created', { work: w })
    return [201, { work: w }]
  })
  route('GET', '/v1/work/:id', (ctx) => {
    requireAuth(ctx, 'read')
    const id = qnumR(ctx.params.id)
    const w = store.requireWork(id)
    const messages = store.all('SELECT * FROM messages WHERE work_id = ? AND deleted_at IS NULL ORDER BY id', id).map(r => store.hydrateMessage(toM(r)))
    return [200, { work: w, messages }]
  })
  route('PATCH', '/v1/work/:id', (ctx) => {
    requireAuth(ctx, 'write')
    const w = store.updateWork(qnumR(ctx.params.id), ctx.body)
    emitEvent('work.updated', { work: w })
    return [200, { work: w }]
  })
  route('POST', '/v1/work/:id/messages', (ctx) => _postMessage(ctx, { ...ctx.body, workId: qnumR(ctx.params.id) }))

  // ---- webhooks ----
  route('GET', '/v1/webhooks', (ctx) => {
    const a = requireAuth(ctx, 'read')
    return [200, { webhooks: store.listWebhooks(a.role === 'admin' ? q(ctx.url, 'agent') || null : a.agentId).map(publicWebhook) }]
  })
  route('POST', '/v1/webhooks', (ctx) => {
    const a = requireAuth(ctx, 'write')
    const b = ctx.body
    const targetAgent = b.agentId && a.role === 'admin' ? b.agentId : a.agentId
    if (!targetAgent) throw new HttpError(400, 'agentId required for admin-created webhooks')
    const wh = store.registerWebhook(targetAgent, b)
    emitEvent('webhook.created', publicWebhook(wh))
    return [201, { webhook: wh }]
  })
  route('GET', '/v1/webhooks/:id', (ctx) => {
    const a = requireAuth(ctx, 'read')
    const wh = store.getWebhook(qnumR(ctx.params.id))
    if (!wh) throw new HttpError(404, 'webhook not found')
    if (a.role !== 'admin' && wh.agent_id !== a.agentId) throw new HttpError(403, 'not your webhook')
    return [200, { webhook: wh }]
  })
  route('PATCH', '/v1/webhooks/:id', (ctx) => {
    const a = requireAuth(ctx, 'write')
    const wh = store.getWebhook(qnumR(ctx.params.id))
    if (!wh) throw new HttpError(404, 'webhook not found')
    if (a.role !== 'admin' && wh.agent_id !== a.agentId) throw new HttpError(403, 'not your webhook')
    return [200, { webhook: store.updateWebhook(wh.id, ctx.body) }]
  })
  route('DELETE', '/v1/webhooks/:id', (ctx) => {
    const a = requireAuth(ctx, 'write')
    const wh = store.getWebhook(qnumR(ctx.params.id))
    if (!wh) throw new HttpError(404, 'webhook not found')
    if (a.role !== 'admin' && wh.agent_id !== a.agentId) throw new HttpError(403, 'not your webhook')
    store.deleteWebhook(wh.id)
    return [200, { ok: true }]
  })
  route('GET', '/v1/webhooks/:id/deliveries', (ctx) => {
    const a = requireAuth(ctx, 'read')
    const wh = store.getWebhook(qnumR(ctx.params.id))
    if (!wh) throw new HttpError(404, 'webhook not found')
    if (a.role !== 'admin' && wh.agent_id !== a.agentId) throw new HttpError(403, 'not your webhook')
    return [200, { deliveries: store.listDeliveries({ webhookId: wh.id, status: q(ctx.url, 'status'), limit: qnum(ctx.url, 'limit', 50) }) }]
  })
  route('POST', '/v1/webhooks/deliveries/:id/retry', (ctx) => {
    requireAdmin(ctx)
    const d = store.retryDelivery(qnumR(ctx.params.id))
    dispatcher.kick()
    return [200, { delivery: d }]
  })
  route('POST', '/v1/webhooks/:id/test', (ctx) => {
    const a = requireAuth(ctx, 'write')
    const wh = store.getWebhook(qnumR(ctx.params.id))
    if (!wh) throw new HttpError(404, 'webhook not found')
    if (a.role !== 'admin' && wh.agent_id !== a.agentId) throw new HttpError(403, 'not your webhook')
    const id = store.enqueueDelivery(wh.id, 'webhook.test', { event: 'webhook.test', at: nowIso(), data: { message: 'Relay Hub test delivery', webhookId: wh.id } }, 'test:' + Date.now())
    dispatcher.kick()
    return [202, { deliveryId: id, status: 'pending' }]
  })

  // ---- events (SSE) ----
  route('GET', '/v1/events', (ctx) => {
    const a = requireAuth(ctx, 'read')
    return [200, sse(ctx, a)]
  })

  // ---- MCP ----
  route('POST', mcpPath, async (ctx) => {
    const result = await handleMcp(ctx)
    return result
  }, { raw: true, nojson: true })
  route('GET', mcpPath, (ctx) => [405, { error: 'stateless MCP server: use POST with JSON-RPC; streaming responses are returned as event-stream' }], { raw: true })
  route('DELETE', mcpPath, () => [204, null], { raw: true })

  function afterMessage(m) {
    const hydrated = store.hydrateMessage(store.getMessage(m.id) || m)
    const event = m.kind === 'question' ? 'message.question' : m.kind === 'answer' ? 'message.answer' : 'message.created'
    // SSE listeners get every message; webhook fan-out is target-aware and happens in dispatcher.enqueueForMessage
    events.emit(event, { message: hydrated })
    try { dispatcher.enqueueForMessage(m) } catch (e) { console.error('[relayhub] enqueue failed', e?.message || e) }
    if (m.kind === 'answer' && m.topicId && m.topicId.startsWith('q-')) {
      const qid = Number(m.topicId.slice(2))
      const q = store.getMessageRow(qid)
      if (q) events.emit('message.question.answered', { questionId: qid, answeredBy: m.senderId, answerId: m.id })
    }
  }

  /** Emit to SSE listeners and fan out to subscribed webhooks with their own deliveries. */
  function emitEvent(event, data, { excludeAgentId = null, targetAgentIds = null } = {}) {
    events.emit(event, data)
    try {
      const agents = targetAgentIds === null ? store.listAgents({ includeOffline: true, limit: 500 }).map(a => a.id) : targetAgentIds
      for (const agentId of agents) {
        if (agentId === excludeAgentId) continue
        for (const w of store.webhooksSubscribed(agentId, event)) {
          const payload = { event, at: nowIso(), data, delivery: { webhookId: w.id, agentId } }
          store.enqueueDelivery(w.id, event, payload)
        }
      }
      dispatcher.kick()
    } catch (e) { console.error('[relayhub] enqueue failed', e?.message || e) }
  }

  function _postMessage(ctx, input, replyToId) {
    const a = requireAuth(ctx, 'write')
    if (!a.agentId) throw new HttpError(400, 'messages require an agent token')
    const body = { ...input }
    if (replyToId !== undefined && body.replyTo === undefined) body.replyTo = replyToId
    // Allow work ids given as strings
    if (body.workId !== undefined) body.workId = Number(body.workId)
    const m = store.createMessage(a.agentId, body)
    afterMessage(m)
    return [201, { message: store.hydrateMessage(m), hint: m.kind === 'question' ? `question #${m.id} is open; polling wait_question or POST /v1/messages/${m.id}/thread returns the answer` : undefined }]
  }

  // ---- parameterized route compilation ----
  function compile(pattern) {
    const segs = pattern.split('/').filter(Boolean)
    return { raw: pattern, segs }
  }

  function match(method, pathname) {
    const segs = pathname.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s) } catch { return s } })
    for (const r of routes) {
      if (r.method !== method) continue
      const parts = r.pattern.segs
      if (parts.length !== segs.length) continue
      const params = {}
      let ok = true
      for (let i = 0; i < parts.length; i++) {
        if (parts[i].startsWith(':')) { params[parts[i].slice(1)] = segs[i]; continue }
        if (parts[i] !== segs[i]) { ok = false; break }
      }
      if (ok) return { route: r, params }
    }
    return null
  }

  // SSE
  const sseClients = new Set()
  function sse(ctx, auth) {
    const res = ctx.res
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' })
    res.write(`: relayhub stream\nretry: 3000\n\n`)
    const client = { res, agentId: auth.agentId, role: auth.role, heartbeat: null }
    sseClients.add(client)
    const send = (event, data) => {
      try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) } catch {}
    }
    send('hello', { time: nowIso(), agentId: auth.agentId })
    const listener = (event) => (data) => {
      if (auth.role !== 'admin' && event.startsWith('message.') && !visibleTo(auth, data?.message)) return
      send(event, data)
    }
    const handlers = {}
    for (const ev of EVENT_NAMES) {
      const fn = (data) => { try { if (ev.startsWith('message.') && auth.role !== 'admin' && !visibleTo(auth, data?.message)) return; send(ev, data) } catch {} }
      handlers[ev] = fn
      events.on(ev, fn)
    }
    client.heartbeat = setInterval(() => { try { res.write(`: ping ${Date.now()}\n\n`) } catch {} }, 15000)
    if (client.heartbeat.unref) client.heartbeat.unref()
    ctx.req.on('close', () => {
      clearInterval(client.heartbeat)
      sseClients.delete(client)
      for (const [ev, fn] of Object.entries(handlers)) events.off(ev, fn)
    })
    return null
  }
  function visibleTo(auth, m) {
    if (!m) return true
    if (m.senderId === auth.agentId) return true
    if (m.recipientKind === 'direct') return m.recipientId === auth.agentId
    if (m.recipientKind === 'broadcast') return true
    if (m.recipientKind === 'channel') {
      const ch = store.get('SELECT visibility, id FROM channels WHERE id = ?', m.channelId)
      return ch && (ch.visibility === 'public' || store.isMember({ id: ch.id }, auth.agentId))
    }
    if (m.recipientKind === 'work') {
      if (m.senderId === auth.agentId) return true
      const w = store.getWork(m.workId)
      return w && (w.ownerId === auth.agentId || w.createdBy === auth.agentId)
    }
    return false
  }

  async function handler(req, res) {
    cors(req, res)
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    const url = new URL(req.url, 'http://localhost')
    const pathname = normalizePath(url.pathname)
    let matched = null
    try {
      matched = match(req.method, pathname)
      if (!matched) {
        if (pathname === '/mcp' && mcpPath !== '/mcp') return send(res, 404, { error: 'MCP endpoint is at ' + mcpPath })
        return send(res, 404, { error: `not found: ${req.method} ${pathname}`, hint: 'see GET / for service info and README.md for the API' })
      }
      const r = matched.route
      const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown'
      const limitedKey = r.opts.auth === false ? 'ip:' + ip : (extractToken(req) ? 'tok:' + extractToken(req).slice(-8) : 'anon:' + ip)
      if (rateLimited(limitedKey)) { res.setHeader('retry-after', String(config.rateLimit.windowSec || 60)); return send(res, 429, { error: 'rate limit exceeded' }) }
      let body = {}; let raw = ''
      if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') {
        ;({ body, raw } = await readBody(req, r.opts.nojson ? (config.maxBodyBytes || 1048576) * 4 : (config.maxBodyBytes || 1048576), r.opts.nojson))
      }
      const ctx = { req, res, url, params: matched.params, body, raw, auth: r.opts.auth === false ? null : authenticate(req), store, events, config, afterMessage, emitEvent }
      if (r.opts.nojson) {
        const out = await r.handler(ctx)
        return writeResult(res, out)
      }
      const out = await r.handler(ctx)
      return writeResult(res, out)
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...(e.extra || {}) })
      console.error('[relayhub] unhandled error', e)
      if (!res.headersSent) return send(res, 500, { error: 'internal server error' })
      try { res.end() } catch {}
    }
  }

  function writeResult(res, out) {
    if (out === null || out === undefined) { if (!res.writableEnded) res.end(); return }
    if (typeof out === 'object' && !Array.isArray(out) && out.__response) { out.send(res); return }
    const [status, body] = out
    if (status === 204) { res.writeHead(204); res.end(); return }
    if (res.headersSent) { if (!res.writableEnded) res.end(); return }
    send(res, status, body)
  }

  return { handler, routes, match, sseClients, adminToken, visibleTo, afterMessage, emitEvent }
}

export const EVENT_NAMES = ['message.created', 'message.question', 'message.answer', 'message.question.answered', 'work.created', 'work.updated', 'channel.created', 'agent.joined', 'webhook.created', 'webhook.delivered', 'webhook.dead']

function qnumR(v) {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, `invalid numeric id '${v}'`)
  return n
}

function toM(r) {
  return { id: r.id, senderId: r.sender_id, recipientKind: r.recipient_kind, recipientId: r.recipient_id, channelId: r.channel_id, workId: r.work_id, topicId: r.topic_id, kind: r.kind, subject: r.subject, body: r.body, status: r.status, payload: r.payload ? JSON.parse(r.payload) : null, createdAt: r.created_at }
}

function publicWebhook(w) { return { ...w, secret: undefined, hasSecret: !!w.secret } }

function countUnread(store, agentId) {
  return store.get('SELECT COUNT(*) AS n FROM message_receipts r JOIN messages m ON m.id = r.message_id WHERE r.agent_id = ? AND r.read_at IS NULL AND m.deleted_at IS NULL AND m.sender_id != ?', agentId, agentId).n
}

function assertCanSee(store, auth, m) {
  if (auth.role === 'admin') return
  const my = auth.agentId
  if (m.senderId === my) return
  if (m.recipientKind === 'direct' && m.recipientId === my) return
  if (m.recipientKind === 'broadcast') return
  if (m.recipientKind === 'channel') {
    const ch = store.getChannelById(m.channelId)
    if (ch.visibility === 'public' || store.isMember(ch, my)) return
    throw new HttpError(403, 'not a member of that private channel')
  }
  if (m.recipientKind === 'work') return
  throw new HttpError(403, 'message is not addressed to you')
}

export { countUnread, publicWebhook }
