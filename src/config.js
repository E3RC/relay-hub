import { timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function defaultConfigPath() {
  if (process.env.RELAYHUB_CONFIG) return resolve(process.env.RELAYHUB_CONFIG)
  const local = join(ROOT, 'relayhub.config.json')
  if (existsSync(local)) return local
  return join(process.env.HOME || process.env.USERPROFILE || '.', '.relayhub', 'config.json')
}

export function defaultConfig() {
  return {
    port: 8787,
    host: '0.0.0.0',
    dataDir: './data',
    publicUrl: '',
    mcpPath: '/mcp',
    apiUrlSecret: '',
    rateLimit: { requests: 600, windowSec: 60 },
    allowedOrigins: [],
    webhooks: { maxAttempts: 8, timeoutMs: 8000, baseDelayMs: 2000, maxDelayMs: 300000 },
    retention: { days: 0 },
    // When true, an access request arriving from a trusted tunnel peer (X-Forwarded-For is a
    // Tailscale IP, or the request is from loopback) is approved and enrolled immediately.
    // The token is returned to the requester; no operator action needed.
    autoApprovePeers: false,
    // CIDRs treated as trusted peers for auto-approve. Tailscale's CGNAT range by default.
    trustedPeerCidrs: ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']
  }
}

/** Load config without mutating it; fills defaults and resolves dataDir relative to the config file. */
export function loadConfig(configPath = defaultConfigPath()) {
  const base = defaultConfig()
  let raw = {}
  if (configPath && existsSync(configPath)) {
    raw = JSON.parse(readFileSync(configPath, 'utf8'))
  }
  const cfg = {
    ...base,
    ...raw,
    rateLimit: { ...base.rateLimit, ...(raw.rateLimit || {}) },
    webhooks: { ...base.webhooks, ...(raw.webhooks || {}) },
    retention: { ...base.retention, ...(raw.retention || {}) }
  }
  cfg.port = Number(cfg.port) || 8787
  if (cfg.dataDir && cfg.dataDir !== ':memory:') {
    cfg.dataDir = isAbsolute(cfg.dataDir) ? cfg.dataDir : resolve(dirname(configPath || ROOT), cfg.dataDir)
  }
  cfg.publicUrl = (cfg.publicUrl || '').replace(/\/+$/, '')
  cfg.allowedOrigins = Array.isArray(cfg.allowedOrigins) ? cfg.allowedOrigins : []
  cfg.maxBodyBytes = Number(cfg.maxBodyBytes) || 1024 * 1024
  cfg.mcpPath = normalizePath(cfg.mcpPath || '/mcp')
  return cfg
}

export function normalizePath(p) {
  if (!p) return ''
  let out = String(p).trim()
  if (!out.startsWith('/')) out = '/' + out
  if (out.length > 1) out = out.replace(/\/+$/, '')
  return out
}

export function nowIso() {
  return new Date().toISOString()
}

export function b64url(buf) {
  return Buffer.from(buf).toString('base64url')
}

export function safeEqual(a, b) {
  const ab = Buffer.from(String(a))
  const bb = Buffer.from(String(b))
  if (ab.length !== bb.length) return false
  return timingSafeEqual(ab, bb)
}
