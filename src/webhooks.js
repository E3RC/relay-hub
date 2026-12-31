import { EventEmitter } from 'node:events'
import { timingSafeEqual } from 'node:crypto'
import { nowIso } from './config.js'
import { signWebhook, verifyWebhookSignature } from './store.js'

/**
 * Central event bus. Every state change emits an event; webhook subscriptions and SSE listeners
 * both consume the same events.
 */
export class Events extends EventEmitter {
  constructor() { super(); this.setMaxListeners(200) }
}

export const MESSAGE_EVENT_KEYS = ['message.created', 'message.question', 'message.answer']

export function eventForMessage(m) {
  return m.kind === 'question' ? 'message.question' : m.kind === 'answer' ? 'message.answer' : 'message.created'
}

export class WebhookDispatcher {
  constructor(store, { events, config, fetchImpl = fetch } = {}) {
    this.store = store
    this.events = events
    this.cfg = config.webhooks
    this.fetch = fetchImpl
    this.timer = null
    this.running = false
    this.inFlight = new Set()
  }

  start() {
    if (this.timer) return
    this.running = true
    this.timer = setInterval(() => { this.pump().catch(() => {}) }, 1000)
    if (this.timer.unref) this.timer.unref()
  }

  stop() {
    this.running = false
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Enqueue deliveries for all active webhooks of agents interested in this event. */
  enqueueForMessage(message) {
    const event = eventForMessage(message)
    const basePayload = { event, at: nowIso(), data: { message } }
    const targets = new Set()
    // sender is never notified about its own message
    const notify = (agentId) => {
      if (!agentId || agentId === message.senderId) return
      for (const w of this.store.webhooksSubscribed(agentId, event)) {
        if (w.agent_id === message.senderId) continue
        const payload = { ...basePayload, delivery: { webhookId: w.id, agentId: w.agent_id } }
        const id = this.store.enqueueDelivery(w.id, event, payload, `msg:${message.id}`)
        targets.add(id)
      }
    }
    if (message.recipientKind === 'direct' || message.recipientKind === 'broadcast') {
      if (message.recipientId && message.recipientId !== message.senderId) notify(message.recipientId)
    } else if (message.recipientKind === 'channel') {
      const ch = this.store.getChannelById(message.channelId)
      for (const a of this.store.listChannelMembersForNotify(ch, message.senderId)) notify(a)
    } else if (message.recipientKind === 'work') {
      const work = this.store.getWork(message.workId)
      if (work) { notify(work.ownerId); notify(work.createdBy) }
      for (const r of this.store.all('SELECT DISTINCT sender_id FROM messages WHERE work_id = ?', message.workId)) notify(r.sender_id)
    }
    if (targets.size) this.kick()
    return [...targets]
  }

  kick() {
    setImmediate(() => { this.pump().catch(() => {}) })
  }

  async pump() {
    if (!this.running) return
    const due = this.store.pendingDeliveries(50)
    for (const d of due) {
      if (d.id && this.inFlight.has(d.id)) continue
      this.inFlight.add(d.id)
      this.deliver(d).catch(() => {}).finally(() => this.inFlight.delete(d.id))
    }
  }

  async deliver(d) {
    const payload = d.payload // stored JSON string, delivered verbatim
    const ts = String(Math.floor(Date.now() / 1000))
    const signature = signWebhook(d.secret, ts, payload)
    const attempt = d.attempts + 1
    const controller = new AbortController()
    const to = setTimeout(() => controller.abort(), this.cfg.timeoutMs || 8000)
    let status = 0; let error = ''
    try {
      const res = await this.fetch(d.url, {
        method: 'POST',
        redirect: 'manual', // never follow redirects with signed payloads (SSRF safety)
        headers: {
          'content-type': 'application/json',
          'user-agent': 'RelayHub-Webhook/1',
          'x-relayhub-event': d.event,
          'x-relayhub-delivery': String(d.id),
          'x-relayhub-timestamp': ts,
          'x-relayhub-signature': signature,
          'x-relayhub-attempt': String(attempt)
        },
        body: payload,
        signal: controller.signal
      })
      status = res.status
      if (status < 200 || status >= 300) error = `HTTP ${status}`
    } catch (e) {
      error = e?.name === 'AbortError' ? 'timeout' : (e?.message || String(e))
    } finally {
      clearTimeout(to)
    }
    const now = nowIso()
    if (!error) {
      this.store.run("UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, last_status = ?, delivered_at = ?, next_attempt_at = NULL WHERE id = ?", attempt, status, now, d.id)
      this.events?.emit('webhook.delivered', { deliveryId: d.id, webhookId: d.webhook_id, agentId: d.agent_id, status })
      return
    }
    const max = this.cfg.maxAttempts || 8
    if (attempt >= max) {
      this.store.run("UPDATE webhook_deliveries SET status = 'dead', attempts = ?, last_status = ?, last_error = ?, next_attempt_at = NULL WHERE id = ?", attempt, status || null, error.slice(0, 500), d.id)
      this.events?.emit('webhook.dead', { deliveryId: d.id, webhookId: d.webhook_id, agentId: d.agent_id, error })
      return
    }
    const base = this.cfg.baseDelayMs || 2000
    const cap = this.cfg.maxDelayMs || 300000
    const delay = Math.min(cap, base * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 250)
    const next = new Date(Date.now() + delay).toISOString()
    this.store.run("UPDATE webhook_deliveries SET status = 'pending', attempts = ?, last_status = ?, last_error = ?, next_attempt_at = ? WHERE id = ?", attempt, status || null, error.slice(0, 500), next, d.id)
  }
}

export function authorizationMatches(header, expected) {
  const h = Buffer.from(String(header || '').replace(/^Bearer\s+/i, ''))
  const e = Buffer.from(String(expected || ''))
  return h.length === e.length && e.length > 0 && timingSafeEqual(h, e)
}

export { verifyWebhookSignature }
