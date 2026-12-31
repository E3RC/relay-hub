import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  timingSafeEqual,
  sign as cryptoSign,
  verify as cryptoVerify,
  hash as hashWith
} from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { nowIso } from './config.js'

const AGENT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const RESERVED = new Set(['all', 'everyone', 'hub', 'system', 'broadcast'])

export const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'agent',
  description TEXT NOT NULL DEFAULT '',
  capabilities TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'idle',
  current_task TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  health TEXT NOT NULL DEFAULT 'unknown',
  last_seen TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'agent',
  scopes TEXT NOT NULL DEFAULT '["agent"]',
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tokens_agent ON tokens(agent_id);

CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  topic TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public',
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_members (
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (channel_id, agent_id)
);

CREATE TABLE IF NOT EXISTS work_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  priority TEXT NOT NULL DEFAULT 'normal',
  owner_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  created_by TEXT REFERENCES agents(id) ON DELETE SET NULL,
  result TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  recipient_id TEXT,
  recipient_kind TEXT NOT NULL,
  channel_id INTEGER REFERENCES channels(id) ON DELETE CASCADE,
  work_id INTEGER REFERENCES work_items(id) ON DELETE SET NULL,
  topic_id TEXT,
  kind TEXT NOT NULL DEFAULT 'message',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  payload TEXT,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_recipient ON messages(recipient_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_work ON messages(work_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_topic ON messages(topic_id);

CREATE TABLE IF NOT EXISTS message_receipts (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  read_at TEXT,
  acked_at TEXT,
  PRIMARY KEY (message_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_receipts_agent ON message_receipts(agent_id, message_id);

CREATE TABLE IF NOT EXISTS channel_reads (
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  last_read_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (channel_id, agent_id)
);

CREATE TABLE IF NOT EXISTS webhooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '["message"]',
  description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhooks_agent ON webhooks(agent_id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  webhook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  event_key TEXT,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_status INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_deliveries_pending ON webhook_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_webhook ON webhook_deliveries(webhook_id, id);

CREATE TABLE IF NOT EXISTS auth_keys (
  key_id TEXT PRIMARY KEY,
  algorithm TEXT NOT NULL,
  public_key TEXT NOT NULL,
  private_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  rotated_at TEXT
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invites (
  code_hash TEXT PRIMARY KEY,
  created_by TEXT,
  note TEXT NOT NULL DEFAULT '',
  default_kind TEXT NOT NULL DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS access_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'agent',
  capabilities TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',
  why TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  invite_code TEXT,
  decided_at TEXT,
  decided_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_access_status ON access_requests(status, id);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
`

export class HttpError extends Error {
  constructor(status, message, extra) {
    super(message)
    this.status = status
    this.extra = extra || undefined
  }
}

function j(v, fallback) {
  if (v === undefined || v === null) return fallback
  try { return JSON.parse(v) } catch { return fallback }
}

function toAgent(row) {
  if (!row) return null
  return {
    id: row.id,
    displayName: row.display_name,
    kind: row.kind,
    description: row.description,
    capabilities: j(row.capabilities, []),
    status: row.status,
    currentTask: row.current_task,
    meta: j(row.meta, {}),
    health: row.health,
    lastSeen: row.last_seen,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function toMessage(row) {
  if (!row) return null
  return {
    id: row.id,
    senderId: row.sender_id,
    recipientKind: row.recipient_kind,
    recipientId: row.recipient_id,
    channelId: row.channel_id,
    workId: row.work_id,
    topicId: row.topic_id,
    kind: row.kind,
    subject: row.subject,
    body: row.body,
    status: row.status,
    payload: j(row.payload, null),
    createdAt: row.created_at
  }
}

function toWork(row) {
  if (!row) return null
  const counts = { messages: row.message_count ?? 0, openQuestions: row.open_questions ?? 0 }
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    ownerId: row.owner_id,
    createdBy: row.created_by,
    result: row.result,
    messageCount: counts.messages,
    openQuestions: counts.openQuestions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at
  }
}

export function validateAgentId(id) {
  if (!id || !AGENT_ID_RE.test(id)) {
    throw new HttpError(400, 'agent id must be 1-64 chars of [a-z0-9._-] starting with a letter or digit')
  }
  if (RESERVED.has(id)) throw new HttpError(400, `agent id '${id}' is reserved`)
  return id
}

function capList(caps) {
  if (caps === undefined || caps === null) return []
  const arr = Array.isArray(caps) ? caps : String(caps).split(/[,\n]/)
  return [...new Set(arr.map(s => String(s).trim()).filter(Boolean))].slice(0, 50).map(s => s.slice(0, 80))
}

export function newToken() {
  return 'rh_agent_' + randomBytes(24).toString('base64url')
}
export function newPairingCode() {
  return 'rh_pair_' + randomBytes(12).toString('base64url')
}
export function newWebhookSecret() {
  return 'whsec_' + randomBytes(24).toString('base64url')
}

export class Store {
  constructor(dbPath) {
    this.dbPath = dbPath
    if (dbPath !== ':memory:') {
      mkdirSync(dbPath.replace(/[\\/][^\\/]+$/, ''), { recursive: true })
    }
    this.db = new DatabaseSync(dbPath)
    this.db.exec(SCHEMA)
    this.stmts = new Map()
    this.now = nowIso
  }

  stmt(sql) {
    let s = this.stmts.get(sql)
    if (!s) {
      s = this.db.prepare(sql)
      this.stmts.set(sql, s)
    }
    return s
  }
  run(sql, ...p) { return this.stmt(sql).run(...p) }
  get(sql, ...p) { return this.stmt(sql).get(...p) }
  all(sql, ...p) { return this.stmt(sql).all(...p) }

  close() { this.db.close() }

  audit(agentId, action, target = '', detail = '') {
    this.run('INSERT INTO audit_log(agent_id, action, target, detail, created_at) VALUES(?,?,?,?,?)',
      agentId || null, action, String(target), String(detail).slice(0, 500), this.now())
  }

  // ---------- tokens / auth ----------
  tokenHash(token) {
    return createHash('sha256').update(String(token)).digest('hex')
  }

  createToken(agentId, { label = '', role = 'agent', scopes = ['agent'] } = {}) {
    const token = newToken()
    this.run('INSERT INTO tokens(hash, agent_id, label, role, scopes, created_at) VALUES(?,?,?,?,?,?)',
      this.tokenHash(token), agentId, label, role, JSON.stringify(scopes), this.now())
    return token
  }

  authenticate(token) {
    if (!token) return null
    const row = this.get('SELECT t.*, a.id AS a_id FROM tokens t JOIN agents a ON a.id = t.agent_id WHERE t.hash = ? AND t.revoked_at IS NULL', this.tokenHash(token))
    if (!row) return null
    const now = this.now()
    this.run('UPDATE tokens SET last_used_at = ? WHERE hash = ?', now, row.hash)
    this.run('UPDATE agents SET last_seen = ?, updated_at = updated_at WHERE id = ?', now, row.agent_id)
    return { agentId: row.agent_id, role: row.role, scopes: j(row.scopes, ['agent']), label: row.label }
  }

  revokeTokens(agentId) {
    const r = this.run('UPDATE tokens SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL', this.now(), agentId)
    return r.changes || 0
  }

  listTokens(agentId) {
    return this.all('SELECT hash, label, role, created_at, last_used_at, revoked_at FROM tokens WHERE agent_id = ? ORDER BY created_at DESC', agentId)
      .map(r => ({ label: r.label, role: r.role, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at, hashPrefix: r.hash.slice(0, 8) }))
  }

  // ---------- pairing codes ----------
  setMeta(key, value) { this.run('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value)) }
  getMeta(key, fallback = null) { const r = this.get('SELECT value FROM meta WHERE key = ?', key); return r ? j(r.value, fallback) : fallback }
  deleteMeta(key) { this.run('DELETE FROM meta WHERE key = ?', key) }

  createPairingCode({ agentId, ttlMinutes = 15, label = '' }) {
    validateAgentId(agentId)
    if (this.getAgent(agentId)) throw new HttpError(409, `agent '${agentId}' already exists`)
    const code = newPairingCode()
    this.setMeta('pair:' + this.tokenHash(code), { agentId, label, expiresAt: new Date(Date.now() + ttlMinutes * 60000).toISOString() })
    return { code, agentId, expiresAt: new Date(Date.now() + ttlMinutes * 60000).toISOString() }
  }

  consumePairingCode(code) {
    if (!code || !String(code).startsWith('rh_pair_')) throw new HttpError(401, 'invalid pairing code')
    const key = 'pair:' + this.tokenHash(code)
    const rec = this.getMeta(key)
    if (!rec) throw new HttpError(401, 'unknown pairing code')
    if (Date.parse(rec.expiresAt) < Date.now()) { this.deleteMeta(key); throw new HttpError(401, 'pairing code expired') }
    return { rec, key }
  }

  completePairing(code, profile = {}) {
    const { rec, key } = this.consumePairingCode(code)
    if (this.getAgent(rec.agentId)) { this.deleteMeta(key); throw new HttpError(409, `agent '${rec.agentId}' already exists`) }
    const agent = this.registerAgent(rec.agentId, { displayName: profile.displayName || profile.name || rec.agentId, kind: profile.kind || 'agent', capabilities: profile.capabilities, description: profile.description || '' })
    const token = this.createToken(agent.id, { label: rec.label || 'paired' })
    this.deleteMeta(key)
    return { agent, token }
  }

  // ---------- invites (self-registration) ----------
  createInvite({ maxUses = 1, ttlMinutes = 0, note = '', defaultKind = '', createdBy = null } = {}) {
    const code = 'rh_invite_' + randomBytes(12).toString('base64url')
    const expiresAt = ttlMinutes > 0 ? new Date(Date.now() + Math.min(Number(ttlMinutes) || 0, 525600) * 60000).toISOString() : null
    this.run('INSERT INTO invites(code_hash, created_by, note, default_kind, max_uses, uses, expires_at, created_at) VALUES(?,?,?,?,?,0,?,?)',
      this.tokenHash(code), createdBy, String(note || '').slice(0, 200), String(defaultKind || '').slice(0, 40), Math.min(Math.max(Number(maxUses) || 1, 1), 1000), expiresAt, this.now())
    return { code, maxUses: Math.min(Math.max(Number(maxUses) || 1, 1), 1000), expiresAt, note: String(note || '').slice(0, 200), defaultKind: String(defaultKind || '') }
  }

  /** Look up an invite without consuming it. Returns null when invalid/expired/exhausted/revoked. */
  findInvite(code) {
    if (!code || !/^rh_invite_[A-Za-z0-9_-]+$/.test(String(code))) return null
    const row = this.get('SELECT * FROM invites WHERE code_hash = ?', this.tokenHash(String(code)))
    if (!row) return null
    if (row.revoked_at) return null
    if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return null
    if (row.uses >= row.max_uses) return null
    return { remaining: row.max_uses - row.uses, maxUses: row.max_uses, uses: row.uses, expiresAt: row.expires_at, note: row.note, defaultKind: row.default_kind }
  }

  listInvites() {
    return this.all('SELECT code_hash, created_by, note, default_kind, max_uses, uses, expires_at, revoked_at, created_at FROM invites ORDER BY created_at DESC')
      .map(r => ({ id: r.code_hash.slice(0, 10), note: r.note, defaultKind: r.default_kind, maxUses: r.max_uses, uses: r.uses, expiresAt: r.expires_at, revokedAt: r.revoked_at, createdAt: r.created_at }))
  }

  revokeInviteCode(code) {
    const r = this.run('UPDATE invites SET revoked_at = ? WHERE code_hash = ? AND revoked_at IS NULL', this.now(), this.tokenHash(String(code)))
    return r.changes || 0
  }

  /** Redeem an invite: the agent self-registers and gets its own token. Atomic on the invite row count. */
  redeemInvite(code, profile = {}) {
    const id = String(profile.agentId || profile.id || '').trim().toLowerCase()
    const kind = String(profile.kind || '').trim() || this.get('SELECT default_kind FROM invites WHERE code_hash = ?', this.tokenHash(String(code)))?.default_kind || 'agent'
    validateAgentId(id)
    if (this.getAgent(id)) throw new HttpError(409, `agent '${id}' already exists — choose another id or ask the hub operator to rotate it`)
    if (!this.findInvite(code)) throw new HttpError(401, 'invite is unknown, expired, revoked, or has no uses left')
    // claim a use atomically
    const upd = this.run('UPDATE invites SET uses = uses + 1 WHERE code_hash = ? AND revoked_at IS NULL AND uses < max_uses AND (expires_at IS NULL OR expires_at > ?)', this.tokenHash(String(code)), this.now())
    if (!upd || upd.changes !== 1) throw new HttpError(401, 'invite is unknown, expired, revoked, or has no uses left')
    try {
      const agent = this.registerAgent(id, { displayName: profile.displayName || profile.name || id, kind, description: profile.description || '', capabilities: profile.capabilities })
      const token = this.createToken(agent.id, { label: 'self-registered' })
      this.audit(agent.id, 'self_register', agent.id, 'invite')
      this.run("UPDATE access_requests SET status = 'completed', decided_at = COALESCE(decided_at, ?) WHERE agent_id = ? AND status = 'approved'", this.now(), agent.id)
      return { agent, token }
    } catch (e) {
      // give the use back when registration fails (e.g. race on the same id)
      this.run('UPDATE invites SET uses = MAX(uses - 1, 0) WHERE code_hash = ?', this.tokenHash(String(code)))
      throw e
    }
  }

  // ---------- access requests (an agent without a code asks for one) ----------
  createAccessRequest(profile = {}) {
    const id = String(profile.agentId || profile.id || profile.name || '').trim().toLowerCase()
    validateAgentId(id)
    if (this.getAgent(id)) throw new HttpError(409, `agent '${id}' already exists — if this is you, ask the operator to send a new token`)
    const pending = this.get("SELECT id FROM access_requests WHERE agent_id = ? AND status = 'pending'", id)
    if (pending) throw new HttpError(409, `a request for '${id}' is already waiting for the operator — no need to ask twice; check back with GET /v1/access/request/${encodeURIComponent(id)}`)
    const now = this.now()
    const r = this.run('INSERT INTO access_requests(agent_id, display_name, kind, capabilities, description, why, status, created_at) VALUES(?,?,?,?,?,?,?,?)',
      id, String(profile.displayName || profile.name || id).slice(0, 100), String(profile.kind || 'agent').slice(0, 40), JSON.stringify(capList(profile.capabilities)),
      String(profile.description || '').slice(0, 1000), String(profile.why || '').slice(0, 1000), 'pending', now)
    const rid = Number(r.lastInsertRowid)
    this.audit(null, 'access_request', id, '#' + rid)
    return this.getAccessRequest(rid)
  }

  getAccessRequest(id) {
    const r = this.get('SELECT * FROM access_requests WHERE id = ?', Number(id))
    return r ? this.toAccessRequest(r) : null
  }
  toAccessRequest(r) {
    return { id: r.id, agentId: r.agent_id, displayName: r.display_name, kind: r.kind, capabilities: j(r.capabilities, []), description: r.description, why: r.why, status: r.status, createdAt: r.created_at, decidedAt: r.decided_at, decidedBy: r.decided_by, joinUrl: null }
  }
  /** Public status lookup by agent id (the agent uses it to poll; exposes no token until approved via response of approve?). */
  accessRequestStatus(agentId) {
    const r = this.get('SELECT * FROM access_requests WHERE agent_id = ? ORDER BY id DESC LIMIT 1', String(agentId).toLowerCase())
    if (!r) return null
    return { status: r.status, agentId: r.agent_id, requestId: r.id, createdAt: r.created_at, decidedAt: r.decided_at }
  }
  listAccessRequests({ status = 'pending' } = {}) {
    const rows = status === 'all' ? this.all('SELECT * FROM access_requests ORDER BY id DESC LIMIT 200') : this.all('SELECT * FROM access_requests WHERE status = ? ORDER BY id ASC LIMIT 200', status)
    return rows.map(r => this.toAccessRequest(r))
  }
  /**
   * Approve (default) or decline a request. Approving creates a one-time invite for that agent id and stores its
   * plaintext code on the request so the operator can show it; the invite itself is stored hashed.
   */
  decideAccessRequest(id, approve = true, decidedBy = 'admin') {
    const r = this.getAccessRequest(id)
    if (!r) throw new HttpError(404, `access request #${id} not found`)
    if (r.status !== 'pending') throw new HttpError(409, `request #${id} is already ${r.status}`)
    const now = this.now()
    if (!approve) {
      this.run("UPDATE access_requests SET status = 'declined', decided_at = ?, decided_by = ? WHERE id = ?", now, decidedBy, r.id)
      this.audit(null, 'access_decline', r.agentId, '#' + r.id)
      return this.getAccessRequest(r.id)
    }
    if (this.getAgent(r.agentId)) throw new HttpError(409, `agent '${r.agentId}' now exists — decline this request or remove the agent first`)
    // create a single-use invite bound to this agent's profile; valid 7 days
    const inv = this.createInvite({ maxUses: 1, ttlMinutes: 7 * 1440, note: `access request #${r.id}`, defaultKind: r.kind, createdBy: decidedBy })
    this.run("UPDATE access_requests SET status = 'approved', invite_code = ?, decided_at = ?, decided_by = ? WHERE id = ?", inv.code, now, decidedBy, r.id)
    this.audit(null, 'access_approve', r.agentId, '#' + r.id)
    const out = this.getAccessRequest(r.id)
    out.code = inv.code
    out.expiresAt = inv.expiresAt
    return out
  }
  /** When an approved request's agent is created via the invite, close the request automatically. */
  settleAccessRequests() {
    const approved = this.all("SELECT id, agent_id FROM access_requests WHERE status = 'approved'")
    for (const a of approved) {
      if (this.getAgent(a.agent_id)) this.run("UPDATE access_requests SET status = 'completed', decided_at = COALESCE(decided_at, ?) WHERE id = ?", this.now(), a.id)
    }
  }

  // ---------- agents ----------
  getAgent(id) { return toAgent(this.get('SELECT * FROM agents WHERE id = ?', id)) }
  requireAgent(id) {
    if (!id) throw new HttpError(404, 'agent id required')
    const a = this.getAgent(id)
    if (!a) throw new HttpError(404, `agent '${id}' not found`)
    return a
  }

  registerAgent(id, { displayName = '', kind = 'agent', capabilities = [], description = '', meta = {} } = {}) {
    validateAgentId(id)
    const existing = this.get('SELECT id FROM agents WHERE id = ?', id)
    if (existing) throw new HttpError(409, `agent '${id}' already exists`)
    const now = this.now()
    this.run(`INSERT INTO agents(id, display_name, kind, description, capabilities, status, current_task, meta, health, last_seen, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, String(displayName || id).slice(0, 100), String(kind || 'agent').slice(0, 40), String(description || '').slice(0, 2000),
      JSON.stringify(capList(capabilities)), 'online', '', JSON.stringify(meta || {}), 'online', now, now, now)
    this.audit(id, 'register', id)
    return this.getAgent(id)
  }

  updateAgent(id, patch) {
    this.requireAgent(id)
    const sets = []
    const args = []
    const map = {
      displayName: ['display_name', v => String(v).slice(0, 100)],
      kind: ['kind', v => String(v).slice(0, 40)],
      description: ['description', v => String(v).slice(0, 2000)],
      capabilities: ['capabilities', v => JSON.stringify(capList(v))],
      status: ['status', v => ['online', 'idle', 'busy', 'offline', 'error', 'waiting'].includes(v) ? v : 'idle'],
      currentTask: ['current_task', v => String(v).slice(0, 500)],
      meta: ['meta', v => JSON.stringify(v || {})]
    }
    for (const [k, [col, fn]] of Object.entries(map)) {
      if (patch[k] !== undefined) { sets.push(`${col} = ?`); args.push(fn(patch[k])) }
    }
    if (!sets.length) return this.getAgent(id)
    sets.push('updated_at = ?'); args.push(this.now())
    this.run(`UPDATE agents SET ${sets.join(', ')} WHERE id = ?`, ...args, id)
    return this.getAgent(id)
  }

  heartbeat(id, { status, currentTask } = {}) {
    this.requireAgent(id)
    const now = this.now()
    const sets = ['last_seen = ?', "health = 'online'"]
    const args = [now]
    if (status !== undefined) {
      const s = ['online', 'idle', 'busy', 'offline', 'error', 'waiting'].includes(status) ? status : 'idle'
      sets.push('status = ?'); args.push(s)
    }
    if (currentTask !== undefined) { sets.push('current_task = ?'); args.push(String(currentTask).slice(0, 500)) }
    this.run(`UPDATE agents SET ${sets.join(', ')} WHERE id = ?`, ...args, id)
    return this.getAgent(id)
  }

  deleteAgent(id) {
    this.requireAgent(id)
    this.run('DELETE FROM agents WHERE id = ?', id)
    this.audit(null, 'delete_agent', id)
  }

  listAgents({ kind, capability, includeOffline = true, staleSec = 120, limit = 200, offset = 0 } = {}) {
    const rows = this.all('SELECT * FROM agents ORDER BY id LIMIT ? OFFSET ?', Math.min(Number(limit) || 200, 500), Number(offset) || 0)
    const now = Date.now()
    const out = []
    for (const r of rows) {
      const a = toAgent(r)
      const stale = !a.lastSeen || now - Date.parse(a.lastSeen) > staleSec * 1000
      a.health = stale && a.health === 'online' ? 'stale' : a.health
      if (kind && a.kind !== kind) continue
      if (capability && !a.capabilities.some(c => c.toLowerCase().includes(String(capability).toLowerCase()))) continue
      if (!includeOffline && a.health === 'stale') continue
      out.push(a)
    }
    return out
  }

  searchAgents(query, opts = {}) {
    const q = String(query || '').toLowerCase().trim()
    const all = this.listAgents({ ...opts, limit: 500 })
    if (!q) return all
    const terms = q.split(/\s+/)
    return all.map(a => {
      const hay = [a.id, a.displayName, a.description, a.kind, ...a.capabilities].join(' ').toLowerCase()
      const score = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0)
      return { a, score, exact: (a.id === q || a.displayName.toLowerCase() === q) ? 1 : 0 }
    }).filter(x => x.score > 0).sort((x, y) => y.exact - x.exact || y.score - x.score).map(x => x.a)
  }

  // ---------- channels ----------
  getChannel(name) {
    if (!name) return null
    const nm = String(name).replace(/^#/, '').toLowerCase()
    const r = this.get('SELECT * FROM channels WHERE name = ?', nm)
    if (!r) return null
    return { id: r.id, name: r.name, topic: r.topic, visibility: r.visibility, createdBy: r.created_by, createdAt: r.created_at }
  }
  requireChannel(name) {
    const c = this.getChannel(name)
    if (!c) throw new HttpError(404, `channel '#${String(name).replace(/^#/, '')}' not found — create it with channels create`)
    return c
  }
  createChannel(name, { topic = '', visibility = 'public', createdBy = null, members = [] } = {}) {
    const nm = String(name || '').replace(/^#/, '').toLowerCase().trim()
    if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(nm)) throw new HttpError(400, 'channel name must be 1-41 chars of [a-z0-9._-]')
    if (this.getChannel(nm)) throw new HttpError(409, `channel '#${nm}' already exists`)
    const now = this.now()
    this.run('INSERT INTO channels(name, topic, visibility, created_by, created_at) VALUES(?,?,?,?,?)', nm, String(topic).slice(0, 300), visibility === 'private' ? 'private' : 'public', createdBy, now)
    const ch = this.getChannel(nm)
    if (createdBy) this.joinChannel(ch.id, createdBy, now)
    for (const m of members) { this.requireAgent(m); this.joinChannel(ch.id, m, now) }
    this.audit(createdBy, 'create_channel', nm)
    return ch
  }
  joinChannel(channelId, agentId, now = this.now()) {
    this.run('INSERT OR IGNORE INTO channel_members(channel_id, agent_id, joined_at) VALUES(?,?,?)', channelId, agentId, now)
  }
  leaveChannel(channelId, agentId) { this.run('DELETE FROM channel_members WHERE channel_id = ? AND agent_id = ?', channelId, agentId) }
  isMember(channel, agentId) { return !!this.get('SELECT 1 AS x FROM channel_members WHERE channel_id = ? AND agent_id = ?', channel.id, agentId) }
  requireMembership(channel, agentId) {
    if (channel.visibility === 'public') return
    if (!this.isMember(channel, agentId)) {
      const err = new HttpError(403, `'${agentId}' is not a member of private channel '#${channel.name}'`)
      err.extra = { hint: 'ask an admin to run: relayhub channel join ' + channel.name + ' ' + agentId }
      throw err
    }
  }
  listChannels(agentId) {
    const rows = this.all(`SELECT c.*, (SELECT COUNT(*) FROM channel_members m WHERE m.channel_id = c.id) AS member_count,
      (SELECT COUNT(*) FROM messages msg WHERE msg.channel_id = c.id AND msg.deleted_at IS NULL) AS message_count
      FROM channels c ORDER BY c.name`)
    return rows.filter(r => r.visibility === 'public' || !agentId || this.isMember({ id: r.id }, agentId)).map(r => ({
      id: r.id, name: r.name, topic: r.topic, visibility: r.visibility, createdBy: r.created_by, createdAt: r.created_at,
      memberCount: r.member_count, messageCount: r.message_count, joined: agentId ? this.isMember({ id: r.id }, agentId) : undefined
    }))
  }
  channelMembers(name) {
    const ch = this.requireChannel(name)
    return this.all('SELECT a.id, a.display_name, a.status, a.health, m.joined_at FROM channel_members m JOIN agents a ON a.id = m.agent_id WHERE m.channel_id = ? ORDER BY a.id', ch.id)
      .map(r => ({ id: r.id, displayName: r.display_name, status: r.status, health: r.health, joinedAt: r.joined_at }))
  }
  channelRoster(name) {
    // public channels are implicitly readable by every agent; private ones only by members
    const members = this.channelMembers(name)
    return members
  }
  listChannelMembersForNotify(channel, excludeId) {
    if (channel.visibility === 'public') {
      return this.all("SELECT id FROM agents WHERE id != ? AND health != 'offline'", excludeId || '').map(r => r.id)
    }
    return this.all('SELECT agent_id AS id FROM channel_members WHERE channel_id = ? AND agent_id != ?', channel.id, excludeId || '').map(r => r.id)
  }

  // ---------- work items ----------
  getWork(id) {
    const row = this.get(`SELECT w.*,
      (SELECT COUNT(*) FROM messages m WHERE m.work_id = w.id AND m.deleted_at IS NULL) AS message_count,
      (SELECT COUNT(*) FROM messages m WHERE m.work_id = w.id AND m.kind = 'question' AND m.status = 'open' AND m.deleted_at IS NULL) AS open_questions
      FROM work_items w WHERE w.id = ?`, id)
    return toWork(row)
  }
  requireWork(id) {
    const w = this.getWork(id)
    if (!w) throw new HttpError(404, `work item #${id} not found — list open work with work list`)
    return w
  }
  createWork({ title, description = '', priority = 'normal', ownerId = null, createdBy = null }) {
    if (!title || !String(title).trim()) throw new HttpError(400, 'title required')
    if (ownerId) this.requireAgent(ownerId)
    const now = this.now()
    const prioritySafe = ['low', 'normal', 'high', 'urgent'].includes(priority) ? priority : 'normal'
    const r = this.run('INSERT INTO work_items(title, description, status, priority, owner_id, created_by, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)',
      String(title).trim().slice(0, 300), String(description).slice(0, 20000), 'open', prioritySafe, ownerId, createdBy, now, now)
    const id = Number(r.lastInsertRowid)
    this.audit(createdBy, 'work_create', '#' + id, title)
    return this.getWork(id)
  }
  updateWork(id, patch) {
    const w = this.requireWork(id)
    if (patch.status && !['open', 'in_progress', 'blocked', 'done', 'cancelled'].includes(patch.status)) throw new HttpError(400, 'invalid status')
    if (patch.ownerId) this.requireAgent(patch.ownerId)
    if (patch.priority && !['low', 'normal', 'high', 'urgent'].includes(patch.priority)) throw new HttpError(400, 'invalid priority')
    const now = this.now()
    const sets = ['updated_at = ?']; const args = [now]
    if (patch.title !== undefined) { sets.push('title = ?'); args.push(String(patch.title).slice(0, 300)) }
    if (patch.description !== undefined) { sets.push('description = ?'); args.push(String(patch.description).slice(0, 20000)) }
    if (patch.priority !== undefined) { sets.push('priority = ?'); args.push(patch.priority) }
    if (patch.ownerId !== undefined) { sets.push('owner_id = ?'); args.push(patch.ownerId || null) }
    if (patch.result !== undefined) { sets.push('result = ?'); args.push(String(patch.result).slice(0, 20000)) }
    if (patch.status !== undefined) {
      sets.push('status = ?'); args.push(patch.status)
      if (['done', 'cancelled'].includes(patch.status)) { sets.push('closed_at = ?'); args.push(now) } else { sets.push('closed_at = NULL') }
    }
    this.run(`UPDATE work_items SET ${sets.join(', ')} WHERE id = ?`, ...args, id)
    return this.getWork(id)
  }
  listWork({ status, ownerId, limit = 100, offset = 0 } = {}) {
    const where = []; const args = []
    if (status && status !== 'all') { where.push('w.status = ?'); args.push(status) }
    if (ownerId) { where.push('w.owner_id = ?'); args.push(ownerId) }
    const sql = `SELECT w.*,
      (SELECT COUNT(*) FROM messages m WHERE m.work_id = w.id AND m.deleted_at IS NULL) AS message_count,
      (SELECT COUNT(*) FROM messages m WHERE m.work_id = w.id AND m.kind = 'question' AND m.status = 'open' AND m.deleted_at IS NULL) AS open_questions
      FROM work_items w ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY CASE w.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, w.id DESC LIMIT ? OFFSET ?`
    return this.all(sql, ...args, Math.min(Number(limit) || 100, 500), Number(offset) || 0).map(toWork)
  }

  // ---------- messages ----------
  getMessage(id) {
    const row = this.get('SELECT * FROM messages WHERE id = ?', id)
    return toMessage(row)
  }
  requireMessage(id) {
    const m = this.getMessage(id)
    if (!m || m.deleted_at) throw new HttpError(404, `message #${id} not found`)
    return toMessage(this.get('SELECT * FROM messages WHERE id = ?', id))
  }
  getMessageRow(id) {
    const r = this.get('SELECT * FROM messages WHERE id = ?', id)
    return r && !r.deleted_at ? r : null
  }

  resolveRecipients({ recipient, to, channel, workId }) {
    // At most one target mode. Returns {kind, recipientId, channelId, workId}.
    const modes = [recipient || to, channel, workId].filter(x => x !== undefined && x !== null && x !== '').length
    if (modes > 1) throw new HttpError(400, 'specify only one target: to (agent or "all"), channel, or work')
    if (modes === 0) return { kind: null, recipientId: null, channelId: null, workId: null, explicit: false }
    if (to !== undefined || recipient !== undefined) {
      const t = String(to ?? recipient).trim()
      if (t === 'all' || t === '*') return { kind: 'broadcast', recipientId: null, channelId: null, workId: null, explicit: true }
      this.requireAgent(t)
      return { kind: 'direct', recipientId: t, channelId: null, workId: null, explicit: true }
    }
    if (channel !== undefined) {
      const ch = this.requireChannel(channel)
      return { kind: 'channel', recipientId: null, channelId: ch.id, workId: null, explicit: true }
    }
    this.requireWork(workId)
    return { kind: 'work', recipientId: null, channelId: null, workId: Number(workId), explicit: true }
  }

  createMessage(senderId, input) {
    this.requireAgent(senderId)
    const body = String(input.body ?? '').trim()
    if (!body && !input.payload) throw new HttpError(400, 'body required')
    const kind = input.kind || 'message'
    if (!['message', 'note', 'question', 'answer', 'status', 'handoff', 'alert', 'result'].includes(kind)) throw new HttpError(400, 'invalid message kind')
    const target = this.resolveRecipients(input)
    if (!target.kind) {
      if (kind === 'answer' && input.replyTo !== undefined && input.replyTo !== null) {
        // target is derived from the question below
      } else if (input.topicId || input.topic) {
        target.kind = 'topic'; target.explicit = true
      } else {
        throw new HttpError(400, 'specify a target: to (agent or "all"), channel, or work')
      }
    }
    if (target.kind === 'direct' && target.recipientId === senderId && kind !== 'note') throw new HttpError(400, 'cannot message yourself; use a channel, work item, or your notes')
    if (target.channelId) {
      const ch = this.getChannelById(target.channelId)
      this.requireMembership(ch, senderId)
      // posting to a channel auto-joins public channel members? keep explicit: public channels do not require membership
    }
    // Answer: enforce that it answers an open question, and resolve target if omitted
    let topicId = input.topicId || input.topic || null
    let status = kind === 'question' ? 'open' : 'closed'
    if (kind === 'answer') {
      if (input.replyTo === undefined || input.replyTo === null) throw new HttpError(400, 'answer requires replyTo (question message id)')
      const q = this.getMessage(Number(input.replyTo))
      if (!q || q.deletedAt) throw new HttpError(404, `question #${input.replyTo} not found`)
      if (q.kind !== 'question') throw new HttpError(400, `message #${q.id} is not a question`)
      if (!target.explicit) {
        target.kind = q.senderId === senderId ? 'self' : 'direct'; target.recipientId = q.senderId; target.channelId = null; target.workId = q.workId || null
      }
      topicId = topicId || ('q-' + q.id)
      this.run("UPDATE messages SET status = 'answered', edited_at = ? WHERE id = ?", this.now(), q.id)
    } else if (input.replyTo) {
      const parent = this.getMessage(Number(input.replyTo))
      if (!parent || parent.deletedAt) throw new HttpError(404, `replyTo message #${input.replyTo} not found`)
      topicId = topicId || parent.topicId || ('q-' + parent.id)
    }
    const now = this.now()
    const payload = input.payload === undefined ? null : JSON.stringify(input.payload)
    const r = this.run(`INSERT INTO messages(sender_id, recipient_id, recipient_kind, channel_id, work_id, topic_id, kind, subject, body, status, payload, created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      senderId, target.recipientId, target.kind, target.channelId, target.workId, topicId, kind,
      String(input.subject || '').slice(0, 300), body.slice(0, 100000), status, payload, now)
    const id = Number(r.lastInsertRowid)
    if (target.kind === 'direct' || target.kind === 'broadcast') {
      if (target.kind === 'broadcast') {
        for (const a of this.all("SELECT id FROM agents WHERE id != ? AND health != 'offline'", senderId)) this.run('INSERT OR IGNORE INTO message_receipts(message_id, agent_id) VALUES(?, ?)', id, a.id)
      } else if (target.recipientId) this.run('INSERT OR IGNORE INTO message_receipts(message_id, agent_id) VALUES(?, ?)', id, target.recipientId)
    }

    if (target.workId && target.kind === 'work') {
      // notify work owner and creator and anyone who already spoke on the work item
      const work = this.getWork(target.workId)
      const ids = new Set([work.ownerId, work.createdBy].filter(Boolean))
      for (const m of this.all('SELECT DISTINCT sender_id FROM messages WHERE work_id = ?', target.workId)) ids.add(m.sender_id)
      ids.delete(senderId)
      for (const a of ids) this.run('INSERT OR IGNORE INTO message_receipts(message_id, agent_id) VALUES(?, ?)', id, a)
      if (['done', 'cancelled'].includes(work.status)) this.run('UPDATE work_items SET updated_at = ? WHERE id = ?', now, target.workId)
    }
    if (target.kind === 'channel') {
      const chan = this.getChannelById(target.channelId)
      for (const a of this.listChannelMembersForNotify(chan, senderId)) {
        this.run('INSERT OR IGNORE INTO message_receipts(message_id, agent_id) VALUES(?, ?)', id, a)
      }
    }
    this.audit(senderId, 'message', '#' + id, `${kind} → ${target.kind}${target.recipientId ? ':' + target.recipientId : ''}${target.channelId ? ':channel' : ''}`)
    return this.getMessage(id)
  }

  getChannelById(id) {
    const r = this.get('SELECT * FROM channels WHERE id = ?', id)
    if (!r) throw new HttpError(404, 'channel not found')
    return { id: r.id, name: r.name, topic: r.topic, visibility: r.visibility, createdBy: r.created_by, createdAt: r.created_at }
  }

  messageReceipts(messageId) {
    return this.all('SELECT agent_id, read_at, acked_at FROM message_receipts WHERE message_id = ? ORDER BY agent_id', messageId)
      .map(r => ({ agentId: r.agent_id, readAt: r.read_at, ackedAt: r.acked_at }))
  }

  hydrateMessage(m) {
    const receipts = this.messageReceipts(m.id)
    return { ...m, receipts, readBy: receipts.filter(r => r.read_at).map(r => r.agentId) }
  }

  inbox(agentId, { status, kind, sinceId, limit = 50 } = {}) {
    // Direct messages/broadcasts/work messages addressed to the agent are tracked by a receipt row keyed (message_id, agent_id).
    // Any receipt row for this agent means the message is in their inbox.
    const lim = Math.min(Number(limit) || 50, 200)
    const where = ['m.deleted_at IS NULL', 'r.agent_id = ?']
    const args = [agentId]
    if (status && status !== 'all') where.push('r.read_at IS NULL')
    if (kind) { where.push('m.kind = ?'); args.push(kind) }
    if (sinceId) { where.push('m.id > ?'); args.push(Number(sinceId)) }
    const sql = `SELECT m.*, r.read_at AS my_read_at, r.acked_at AS my_acked_at
      FROM message_receipts r JOIN messages m ON m.id = r.message_id
      WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT ?`
    const rows = this.all(sql, ...args, lim).reverse()
    return rows.map(r => ({ ...toMessage(r), readAt: r.my_read_at, ackedAt: r.my_acked_at, unread: !r.my_read_at && r.sender_id !== agentId }))
  }

  thread(messageId, { limit = 200 } = {}) {
    const m = this.requireMessage(Number(messageId))
    const topicId = m.topicId || ('q-' + m.id)
    const rows = this.all("SELECT * FROM messages WHERE deleted_at IS NULL AND (id = ? OR topic_id = ?) ORDER BY id LIMIT ?", m.id, topicId, Math.min(Number(limit) || 200, 500))
    return rows.map(r => this.hydrateMessage(toMessage(r)))
  }

  markRead(agentId, messageId = null) {
    const now = this.now()
    if (messageId !== null) {
      const m = this.getMessage(Number(messageId))
      if (!m || m.deleted_at) throw new HttpError(404, `message #${messageId} not found`)
      this.run('INSERT INTO message_receipts(message_id, agent_id, read_at) VALUES(?, ?, ?) ON CONFLICT(message_id, agent_id) DO UPDATE SET read_at = COALESCE(read_at, excluded.read_at)', m.id, agentId, now)
      return { messageId: m.id, readAt: now }
    }
    // mark every unread direct/work receipt addressed to agent
    const rows = this.all('SELECT message_id FROM message_receipts WHERE agent_id = ? AND read_at IS NULL', agentId)
    for (const r of rows) this.run('UPDATE message_receipts SET read_at = ? WHERE message_id = ? AND agent_id = ?', now, r.message_id, agentId)
    return { marked: rows.length }
  }

  ackMessage(agentId, messageId) {
    const now = this.now()
    const m = this.getMessage(Number(messageId))
    if (!m || m.deleted_at) throw new HttpError(404, `message #${messageId} not found`)
    this.run('INSERT INTO message_receipts(message_id, agent_id, read_at, acked_at) VALUES(?, ?, ?, ?) ON CONFLICT(message_id, agent_id) DO UPDATE SET read_at = COALESCE(read_at, excluded.read_at), acked_at = COALESCE(acked_at, excluded.acked_at)', m.id, agentId, now, now)
    return { messageId: m.id, ackedAt: now }
  }

  markChannelRead(agentId, channelName) {
    const ch = this.requireChannel(channelName)
    const last = this.get('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE channel_id = ?', ch.id).id
    this.run('INSERT INTO channel_reads(channel_id, agent_id, last_read_id, updated_at) VALUES(?, ?, ?, ?) ON CONFLICT(channel_id, agent_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id), updated_at = excluded.updated_at', ch.id, agentId, last, this.now())
    return { channel: ch.name, lastReadId: last }
  }

  channelMessages(agentId, channelName, { sinceId = 0, limit = 100, afterRead = false } = {}) {
    const ch = this.requireChannel(channelName)
    this.requireMembership(ch, agentId)
    const lim = Math.min(Number(limit) || 100, 500)
    const readRow = this.get('SELECT last_read_id FROM channel_reads WHERE channel_id = ? AND agent_id = ?', ch.id, agentId)
    const lastRead = readRow ? readRow.last_read_id : 0
    const since = afterRead ? Math.max(Number(sinceId) || 0, lastRead) : (Number(sinceId) || 0)
    const rows = this.all('SELECT * FROM messages WHERE channel_id = ? AND deleted_at IS NULL AND id > ? ORDER BY id LIMIT ?', ch.id, since, lim)
    return rows.map(r => ({ ...toMessage(r), unread: r.id > lastRead && r.sender_id !== agentId }))
  }

  searchMessages({ query = '', channel = null, sender = null, agentId = null, workId = null, unreadOnly = false, limit = 50 } = {}) {
    const lim = Math.min(Number(limit) || 50, 200)
    const join = []; const where = ['m.deleted_at IS NULL']
    const args = []
    if (query) { where.push("(m.body LIKE ? ESCAPE '\\' OR m.subject LIKE ? ESCAPE '\\')"); const q = '%' + String(query).replace(/[\\%_]/g, '\\$&') + '%'; args.push(q, q) }
    if (channel) { const ch = this.requireChannel(channel); where.push('m.channel_id = ?'); args.push(ch.id) }
    if (workId) { where.push('m.work_id = ?'); args.push(Number(workId)) }
    if (sender) { where.push('m.sender_id = ?'); args.push(sender) }
    if (unreadOnly && agentId) { join.push('JOIN message_receipts rr ON rr.message_id = m.id AND rr.agent_id = ? AND rr.read_at IS NULL'); args.unshift(agentId) }
    // If searching as an agent, restrict visibility to direct msgs involving them, broadcasts, public channels,
    // private channels they are in, and work items they own/created.
    const vis = ["m.recipient_kind = 'broadcast'", "m.sender_id = ?"]
    const visArgs = [agentId || '']
    vis.push("(m.recipient_kind = 'direct' AND (m.recipient_id = ? OR m.sender_id = ?))"); visArgs.push(agentId || '', agentId || '')
    if (agentId) {
      const chans = this.listChannels(agentId).map(c => c.id)
      if (chans.length) { vis.push(`m.channel_id IN (${chans.map(() => '?').join(',')})`); visArgs.push(...chans) }
      vis.push("(m.recipient_kind = 'work' AND m.work_id IN (SELECT id FROM work_items WHERE owner_id = ? OR created_by = ?))"); visArgs.push(agentId, agentId)
    }
    where.push('(' + vis.join(' OR ') + ')')
    const sql = `SELECT m.* FROM messages m ${join.join(' ')} WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT ?`
    return this.all(sql, ...args, ...visArgs, lim).reverse().map(m => toMessage(m))
  }

  // ---------- webhooks ----------
  registerWebhook(agentId, { url, events = ['message'], secret = null, description = '' } = {}) {
    this.requireAgent(agentId)
    validateWebhookUrl(url)
    const ev = normalizeEvents(events)
    const now = this.now()
    const r = this.run('INSERT INTO webhooks(agent_id, url, secret, events, description, active, created_at, updated_at) VALUES(?,?,?,?,?,1,?,?)',
      agentId, url, secret || newWebhookSecret(), JSON.stringify(ev), String(description).slice(0, 300), now, now)
    const id = Number(r.lastInsertRowid)
    const row = this.get('SELECT * FROM webhooks WHERE id = ?', id)
    this.audit(agentId, 'webhook_create', '#' + id, url)
    return { ...row, events: ev, active: true }
  }
  getWebhook(id) {
    const row = this.get('SELECT * FROM webhooks WHERE id = ?', Number(id))
    if (!row) return null
    return { ...row, events: j(row.events, []), active: !!row.active }
  }
  listWebhooks(agentId = null) {
    const rows = agentId ? this.all('SELECT * FROM webhooks WHERE agent_id = ? ORDER BY id', agentId) : this.all('SELECT * FROM webhooks ORDER BY id')
    return rows.map(r => ({ ...r, events: j(r.events, []), active: !!r.active }))
  }
  updateWebhook(id, patch) {
    const w = this.getWebhook(id)
    if (!w) throw new HttpError(404, `webhook #${id} not found`)
    if (patch.url) validateWebhookUrl(patch.url)
    const sets = ['updated_at = ?']; const args = [this.now()]
    if (patch.url !== undefined) { sets.push('url = ?'); args.push(patch.url) }
    if (patch.events !== undefined) { sets.push('events = ?'); args.push(JSON.stringify(normalizeEvents(patch.events))) }
    if (patch.description !== undefined) { sets.push('description = ?'); args.push(String(patch.description).slice(0, 300)) }
    if (patch.secret !== undefined) { sets.push('secret = ?'); args.push(patch.secret || newWebhookSecret()) }
    if (patch.active !== undefined) { sets.push('active = ?'); args.push(patch.active ? 1 : 0) }
    this.run(`UPDATE webhooks SET ${sets.join(', ')} WHERE id = ?`, ...args, Number(id))
    return this.getWebhook(id)
  }
  deleteWebhook(id) {
    const w = this.getWebhook(id)
    if (!w) throw new HttpError(404, `webhook #${id} not found`)
    this.run('DELETE FROM webhooks WHERE id = ?', Number(id))
  }
  webhooksSubscribed(agentId, event) {
    return this.listWebhooks(agentId).filter(w => w.active && (w.events.includes('*') || w.events.includes(event) || w.events.includes(event.split('.')[0])))
  }
  enqueueDelivery(webhookId, event, payload, eventKey = null) {
    const r = this.run('INSERT INTO webhook_deliveries(webhook_id, event, event_key, payload, status, attempts, next_attempt_at, created_at) VALUES(?,?,?,?,?,0,?,?)',
      Number(webhookId), event, eventKey, JSON.stringify(payload), 'pending', this.now(), this.now())
    return Number(r.lastInsertRowid)
  }
  listDeliveries({ webhookId, status, limit = 50 } = {}) {
    const where = []; const args = []
    if (webhookId) { where.push('d.webhook_id = ?'); args.push(Number(webhookId)) }
    if (status) { where.push('d.status = ?'); args.push(status) }
    const rows = this.all(`SELECT d.*, w.url, w.agent_id FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.id DESC LIMIT ?`, ...args, Math.min(Number(limit) || 50, 200))
    return rows.map(r => ({ id: r.id, webhookId: r.webhook_id, agentId: r.agent_id, url: r.url, event: r.event, status: r.status, attempts: r.attempts, nextAttemptAt: r.next_attempt_at, lastStatus: r.last_status, lastError: r.last_error, createdAt: r.created_at, deliveredAt: r.delivered_at }))
  }
  pendingDeliveries(limit = 50) {
    return this.all("SELECT d.*, w.url, w.secret, w.agent_id, w.active FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id WHERE d.status = 'pending' AND d.next_attempt_at <= ? AND w.active = 1 ORDER BY d.next_attempt_at LIMIT ?", this.now(), limit)
  }
  retryDelivery(id) {
    const d = this.get('SELECT * FROM webhook_deliveries WHERE id = ?', Number(id))
    if (!d) throw new HttpError(404, `delivery #${id} not found`)
    this.run("UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = ?, attempts = 0 WHERE id = ?", this.now(), Number(id))
    return this.get('SELECT * FROM webhook_deliveries WHERE id = ?', Number(id))
  }
  purgeRetention(days) {
    if (!days || days <= 0) return 0
    const cutoff = new Date(Date.now() - days * 86400000).toISOString()
    const r = this.run('DELETE FROM webhook_deliveries WHERE status IN (\'delivered\',\'dead\') AND created_at < ?', cutoff)
    const a = this.run('DELETE FROM audit_log WHERE created_at < ?', cutoff)
    return (r.changes || 0) + (a.changes || 0)
  }

  // ---------- auth keys (for MCP 2025-03-26 style DID/JWT or future use) ----------
  ensureAuthKey() {
    let row = this.get('SELECT * FROM auth_keys ORDER BY created_at DESC LIMIT 1')
    if (row) return { keyId: row.key_id, algorithm: row.algorithm, publicKey: row.public_key, privateKey: row.private_key }
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const keyId = 'rhk_' + randomBytes(8).toString('base64url')
    this.run('INSERT INTO auth_keys(key_id, algorithm, public_key, private_key, created_at) VALUES(?,?,?,?,?)', keyId, 'EdDSA',
      publicKey.export({ type: 'spki', format: 'pem' }), privateKey.export({ type: 'pkcs8', format: 'pem' }), this.now())
    return { keyId, algorithm: 'EdDSA', publicKey: publicKey.export({ type: 'spki', format: 'pem' }), privateKey }
  }

  // ---------- stats ----------
  stats() {
    const g = (sql) => this.get(sql)?.n ?? 0
    return {
      agents: g('SELECT COUNT(*) AS n FROM agents'),
      onlineAgents: g("SELECT COUNT(*) AS n FROM agents WHERE health = 'online'"),
      channels: g('SELECT COUNT(*) AS n FROM channels'),
      messages: g('SELECT COUNT(*) AS n FROM messages WHERE deleted_at IS NULL'),
      openQuestions: g("SELECT COUNT(*) AS n FROM messages WHERE kind = 'question' AND status = 'open' AND deleted_at IS NULL"),
      openWork: g("SELECT COUNT(*) AS n FROM work_items WHERE status IN ('open','in_progress','blocked')"),
      webhooks: g('SELECT COUNT(*) AS n FROM webhooks WHERE active = 1'),
      pendingDeliveries: g("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE status = 'pending'"),
      deadDeliveries: g("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE status = 'dead'")
    }
  }
}

export function validateWebhookUrl(url) {
  let u
  try { u = new URL(url) } catch { throw new HttpError(400, 'webhook url must be a valid URL') }
  if (!['http:', 'https:'].includes(u.protocol)) throw new HttpError(400, 'webhook url must use http or https')
  if (u.username || u.password) throw new HttpError(400, 'webhook url must not contain credentials')
  return u
}

export function normalizeEvents(events) {
  if (events === undefined || events === null || events === '') return ['message']
  const arr = Array.isArray(events) ? events : String(events).split(/[,\s]+/)
  const clean = [...new Set(arr.map(s => String(s).trim().toLowerCase()).filter(Boolean))].slice(0, 50)
  for (const e of clean) {
    if (!/^(message|question|answer|work|delivery|webhook|agent|channel)(\.[a-z_]+)?$/.test(e) && e !== '*') {
      throw new HttpError(400, `unknown webhook event '${e}'`)
    }
  }
  return clean
}

export function signWebhook(secret, timestamp, body) {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
  return `v1=${mac}`
}

export function verifyWebhookSignature(secret, timestamp, body, signatureHeader) {
  const expected = signWebhook(secret, timestamp, body)
  for (const part of String(signatureHeader || '').split(' ')) {
    const a = Buffer.from(part); const b = Buffer.from(expected)
    if (a.length === b.length && timingSafeEqual(a, b)) return true
  }
  return false
}
