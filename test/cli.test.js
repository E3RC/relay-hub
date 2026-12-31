import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { startTestHub } from './helpers.js'

const run = promisify(execFile)
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const cli = join(root, 'bin', 'relayhub.js')
const node = process.execPath

async function rh(args, env = {}) {
  try {
    const { stdout, stderr } = await run(node, [cli, ...args], { env: { ...process.env, ...env }, cwd: root })
    return { code: 0, stdout, stderr }
  } catch (e) { return { code: e.code ?? 1, stdout: e.stdout || '', stderr: e.stderr || '' } }
}

describe('CLI init & admin', () => {
  let dir, cfg
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'relayhub-test-'))
    cfg = join(dir, 'relayhub.config.json')
  })
  test('init writes config and env with admin token', async () => {
    const r = await rh(['init', '--config', cfg, '--port', '18999', '--host', '127.0.0.1'])
    assert.equal(r.code, 0, r.stderr)
    assert.ok(existsSync(cfg)); assert.ok(existsSync(join(dir, '.env')))
    const c = JSON.parse(readFileSync(cfg, 'utf8'))
    assert.equal(c.port, 18999); assert.equal(c.host, '127.0.0.1'); assert.equal(c.dataDir, './data')
    assert.match(readFileSync(join(dir, '.env'), 'utf8'), /RELAYHUB_ADMIN_TOKEN=[A-Za-z0-9_-]{20,}/)
  })
  test('init again updates port without rewriting the token', async () => {
    const before = readFileSync(join(dir, '.env'), 'utf8')
    const r = await rh(['init', '--config', cfg, '--port', '18998'])
    assert.equal(r.code, 0, r.stderr)
    assert.equal(JSON.parse(readFileSync(cfg, 'utf8')).port, 18998)
    assert.equal(readFileSync(join(dir, '.env'), 'utf8'), before)
  })
  test('admin agent add/list/token create/revoke against local store', async () => {
    const add = await rh(['agent', 'add', 'codex-worker', '--kind', 'codex', '--capabilities', 'tests,ci', '--config', cfg])
    assert.equal(add.code, 0, add.stderr)
    assert.match(add.stdout, /rh_agent_/)
    const list = await rh(['agent', 'list', '--config', cfg])
    assert.match(list.stdout, /codex-worker/)
    assert.match(list.stdout, /tests, ci/)
    const tok = await rh(['token', 'create', 'codex-worker', '--config', cfg])
    assert.match(tok.stdout.trim(), /^rh_agent_/)
    const rev = await rh(['token', 'revoke', 'codex-worker', '--config', cfg])
    assert.match(rev.stdout, /Revoked 2 token/)
  })
  test('pairing create prints code and next step', async () => {
    const r = await rh(['pairing', 'create', 'muse-designer', '--config', cfg, '--url', 'http://127.0.0.1:18998'])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /rh_pair_/)
    assert.match(r.stdout, /pair --url http:\/\/127.0.0.1:18998 --code rh_pair_/)
  })
  test('invite create prints code, join link and terminal redeem hint; invite list/revoke work', async () => {
    const r = await rh(['invite', 'create', '--config', cfg, '--url', 'https://relay.example.com', '--uses', '3', '--note', 'team agents', '--kind', 'claude'])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /rh_invite_/)
    assert.match(r.stdout, /https:\/\/relay\.example\.com\/join#rh_invite_/)
    assert.match(r.stdout, /relayhub join --url https:\/\/relay\.example\.com --invite rh_invite_/)
    const code = /rh_invite_[A-Za-z0-9_-]+/.exec(r.stdout)[0]
    const l = await rh(['invite', 'list', '--config', cfg])
    assert.match(l.stdout, /team agents/)
    assert.match(l.stdout, /uses 0\/3/)
    const rv = await rh(['invite', 'revoke', code, '--config', cfg])
    assert.match(rv.stdout, /Invite revoked/)
  })
  test('channel and webhook admin commands', async () => {
    const ch = await rh(['channel', 'create', 'ops', '--topic', 'Operations', '--config', cfg])
    assert.equal(ch.code, 0, ch.stderr)
    await rh(['agent', 'add', 'worker2', '--config', cfg])
    const jn = await rh(['channel', 'join', 'ops', 'worker2', '--config', cfg])
    assert.equal(jn.code, 0, jn.stderr)
    assert.match(jn.stdout, /worker2 joined #ops/)
    const wl = await rh(['webhook', 'add', 'worker2', 'https://example.com/hook', '--events', 'message.created,message.answer', '--config', cfg])
    assert.equal(wl.code, 0, wl.stderr)
    assert.match(wl.stdout, /whsec_/)
    const l = await rh(['webhook', 'list', '--config', cfg])
    assert.match(l.stdout, /worker2 → https:\/\/example.com\/hook \[message\.created,message\.answer\] active/)
  })
  test('unknown admin command exits non-zero with a helpful message', async () => {
    const r = await rh(['frobnicate', '--config', cfg])
    assert.notEqual(r.code, 0)
    assert.match(r.stderr, /Unknown agent command/)
  })
})

describe('CLI setup snippets', () => {
  test('deepseek-harness snippet has valid patch shape and env-token reference', async () => {
    const r = await rh(['setup', 'deepseek-harness', '--url', 'https://hub.example.com', '--token', 'rh_agent_T'], { USERPROFILE: tmpdir() })
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /- insert:\n\s+- id: relay-hub-mcp/)
    assert.match(r.stdout, /streamable-http/)
    assert.match(r.stdout, /https:\/\/hub\.example\.com\/mcp/)
    assert.match(r.stdout, /RELAYHUB_TOKEN/)
  })
  test('opencode uses native remote MCP config', async () => {
    const r = await rh(['setup', 'opencode', '--url', 'https://hub.example.com', '--token', 'rh_agent_T'])
    assert.match(r.stdout, /"type": "remote"/)
    assert.match(r.stdout, /https:\/\/hub\.example\.com\/mcp/)
  })
  test('claude-code and codex point at the stdio bridge', async () => {
    const c = await rh(['setup', 'claude-code', '--url', 'https://hub.example.com', '--token', 'rh_agent_T'])
    assert.match(c.stdout, /relayhub-bridge\.mjs/); assert.match(c.stdout, /RELAYHUB_URL/); assert.match(c.stdout, /RELAYHUB_TOKEN/)
    const x = await rh(['setup', 'codex', '--url', 'https://hub.example.com', '--token', 'rh_agent_T'])
    assert.match(x.stdout, /\[mcp_servers\.relay-hub\]/); assert.match(x.stdout, /args = /)
  })
  test('generic snippet includes REST and MCP curl examples', async () => {
    const r = await rh(['setup', 'generic-snippet', '--url', 'https://hub.example.com', '--token', 'rh_agent_T'])
    assert.match(r.stdout, /\/v1\/messages/); assert.match(r.stdout, /"method":"tools\/call"/)
  })
  test('setup --write installs the bridge and merges mcpServers without clobbering other keys', async () => {
    const home = mkdtempSync(join(tmpdir(), 'relayhub-home-'))
    // pre-seed a Claude config with an existing server
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { 'other-tool': { command: 'foo' } } }))
    const w = await rh(['setup', 'bridge', '--write'], { USERPROFILE: home, HOME: home })
    assert.equal(w.code, 0, w.stderr)
    assert.ok(existsSync(join(home, '.relayhub', 'relayhub-bridge.mjs')))
    const c = await rh(['setup', 'claude-code', '--url', 'https://hub.example.com', '--token', 'rh_agent_X', '--write'], { USERPROFILE: home, HOME: home })
    assert.equal(c.code, 0, c.stderr)
    const merged = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'))
    assert.equal(merged.theme, 'dark')
    assert.ok(merged.mcpServers['relay-hub'])
    assert.ok(merged.mcpServers['other-tool'])
  })
})

describe('CLI live end-to-end (serve + pair + smoke)', () => {
  test('serve, pairing code, pair, agent whoami, smoke', async () => {
    const env = await startTestHub()
    try {
      const dir = mkdtempSync(join(tmpdir(), 'relayhub-live-'))
      // create a config that points at the live hub's port/db
      const cfgPath = join(dir, 'cfg.json')
      writeFileSync(cfgPath, JSON.stringify({ port: env.port, host: '127.0.0.1', dataDir: join(dir, 'data') }))
      // Use the CLI's --url against the in-process hub
      const pc = await rh(['pairing', 'create', 'cli-agent', '--config', cfgPath, '--url', env.base])
      // pairing create against local store won't know about the hub's in-memory db; instead use HTTP admin API via smoke
      const smoke = await rh(['smoke', '--url', env.base], { RELAYHUB_ADMIN_TOKEN: env.admin })
      assert.equal(smoke.code, 0, smoke.stderr + smoke.stdout)
      assert.match(smoke.stdout, /SMOKE OK/)

      // an agent self-registers from its terminal with an invite link
      const inv = await (await fetch(env.base + '/v1/admin/invites', { method: 'POST', headers: { authorization: 'Bearer ' + env.admin, 'content-type': 'application/json' }, body: JSON.stringify({ maxUses: 1, defaultKind: 'claude' }) })).json()
      const j = await rh(['join', '--url', env.base, '--invite', inv.joinUrl || inv.code, '--name', 'cli-joined', '--print'])
      assert.equal(j.code, 0, j.stderr + j.stdout)
      const data = JSON.parse(j.stdout)
      assert.equal(data.agent.id, 'cli-joined')
      assert.equal(data.agent.kind, 'claude')
      const me = await fetch(env.base + '/v1/agents/me', { headers: { authorization: 'Bearer ' + data.token } })
      assert.equal(me.status, 200)
    } finally { await env.stop() }
  })
})
