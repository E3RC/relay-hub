#!/usr/bin/env node
// Relay Hub stdio <-> Streamable-HTTP MCP bridge.
// Lets MCP clients that only support stdio (Claude Code, Codex, Muse, Cursor, ...) use the remote Relay Hub.
// Env: RELAYHUB_URL (required), RELAYHUB_TOKEN or RELAYHUB_TOKEN_FILE (required), RELAYHUB_MCP_PATH (default /mcp)
import { readFileSync } from 'node:fs'

const baseUrl = (process.env.RELAYHUB_URL || '').replace(/\/+$/, '')
let token = process.env.RELAYHUB_TOKEN || ''
if (!token && process.env.RELAYHUB_TOKEN_FILE) {
  try { token = readFileSync(process.env.RELAYHUB_TOKEN_FILE, 'utf8').trim() } catch {}
}
if (!baseUrl) { process.stderr.write('relayhub-bridge: RELAYHUB_URL is not set\n'); process.exit(1) }
if (!token) { process.stderr.write('relayhub-bridge: RELAYHUB_TOKEN is not set\n'); process.exit(1) }
const endpoint = baseUrl + (process.env.RELAYHUB_MCP_PATH || '/mcp')

function write(msg) { process.stdout.write(JSON.stringify(msg) + '\n') }

async function forward(msg) {
  let lastError = null
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(msg)
      })
      if (res.status === 202 || res.status === 204) return
      const text = await res.text()
      if (!text) return
      let data
      try { data = JSON.parse(text) } catch {
        write({ jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: 'relayhub-bridge: non-JSON response from hub (HTTP ' + res.status + '): ' + text.slice(0, 200) } })
        return
      }
      if (Array.isArray(data)) { for (const m of data) write(m) } else write(data)
      return
    } catch (e) {
      lastError = e
      if (attempt < 2) await new Promise(r => setTimeout(r, 300))
    }
  }
  if (msg.id !== undefined) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'relayhub-bridge: hub unreachable at ' + endpoint + ': ' + (lastError?.message || lastError) } })
}

function dispatch(text) {
  const trimmed = text.trim()
  if (!trimmed) return
  let msg
  try { msg = JSON.parse(trimmed) } catch { return }
  forward(msg).catch((e) => {
    if (msg && msg.id !== undefined) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'relayhub-bridge: ' + (e?.message || e) } })
  })
}

// MCP stdio framing is newline-delimited JSON. Scan string-aware for balanced JSON
// objects/arrays so pretty-printed and concatenated messages also work.
let carry = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  carry += chunk
  let start = -1, depth = 0, inStr = false, esc = false, end = 0
  for (let i = 0; i < carry.length; i++) {
    const ch = carry[i]
    if (start === -1) {
      if (ch === '{' || ch === '[') { start = i; depth = 0; inStr = false; esc = false }
      else continue
    }
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
    } else if (ch === '"') inStr = true
    else if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) { dispatch(carry.slice(start, i + 1)); start = -1; end = i + 1 }
    }
  }
  if (start === -1) carry = ''
  else carry = carry.slice(start)
})
process.stdin.on('end', () => { if (carry.trim()) dispatch(carry) })
