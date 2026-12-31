import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs'
import { ROOT } from './config.js'

export function bridgePath(env = process.env) {
  return env.RELAYHUB_BRIDGE || join(env.USERPROFILE || env.HOME || homedir(), '.relayhub', 'relayhub-bridge.mjs')
}

export function bridgeSource() {
  return readFileSync(join(ROOT, 'assets', 'relayhub-bridge.mjs'), 'utf8')
}

function home(cfg) { return cfg.env.USERPROFILE || cfg.env.HOME || homedir() }

function mapWithBridge(cfg) {
  return {
    mcpServers: {
      'relay-hub': {
        command: 'node',
        args: [bridgePath(cfg.env)],
        env: { RELAYHUB_URL: cfg.url, RELAYHUB_TOKEN: cfg.token, RELAYHUB_MCP_PATH: '/mcp' }
      }
    }
  }
}

export function renderAgentConfig(tool, cfg) {
  const files = []
  const put = (path, label, content) => files.push({ path, label, content: typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n' })
  const hasRemote = /^https:\/\//.test(cfg.url)
  const remoteNote = `[relayhub] hub URL is ${cfg.url}. If this agent runs on another machine, use the public HTTPS URL (see docs/DEPLOY.md).`

  switch (tool) {
    case 'bridge':
      put(bridgePath(cfg.env), 'stdio↔HTTP MCP bridge (Node 18+)', bridgeSource())
      return { files }
    case 'deepseek-harness': {
      const bundleDir = join(home(cfg), '.relayhub', 'dsh-bundle')
      const manifest = {
        name: 'relay-hub-mcp',
        version: '0.1.0',
        description: 'Connect DeepSeek Harness to Relay Hub (agent-to-agent messaging) over Streamable HTTP MCP',
        dsh: { bundle: { patch: 'cordis.patch.yml' } }
      }
      const patch = [
        '# Relay Hub MCP connection for DeepSeek Harness (Streamable HTTP)',
        '# Token comes from the environment, so it is not stored in the profile patch.',
        '# If your DSH build rejects "headers", run `relayhub setup bridge --write` and use the stdio bridge instead:',
        '#   transport: stdio, command: node, args: [~/.relayhub/relayhub-bridge.mjs] with RELAYHUB_URL/RELAYHUB_TOKEN in env.',
        '- insert:',
        '    - id: relay-hub-mcp',
        "      name: '@deepseek-ai/dsh-mcp-client'",
        '      config:',
        '        serverName: relay-hub',
        '        transport: streamable-http',
        `        url: ${cfg.url}/mcp`,
        '        headers:',
        '          Authorization: !!js "`Bearer ${process.env.RELAYHUB_TOKEN}`"',
        '        failOnStartupError: false',
        ''
      ].join('\n')
      put(join(cfg.cwd || process.cwd(), 'relay-hub-dsh-bundle', 'package.json'), 'DSH bundle package.json', manifest)
      put(join(cfg.cwd || process.cwd(), 'relay-hub-dsh-bundle', 'cordis.patch.yml'), 'DSH bundle cordis.patch.yml (set RELAYHUB_TOKEN in DSH’s environment)', patch)
      return { files, note: `Install the relay-hub-dsh-bundle folder with plugin_manager (install_bundle from path) and enable it, then call mcp__relay-hub__whoami. If your DSH UI has an MCP settings page, you can instead add a Streamable HTTP server named relay-hub at ${cfg.url}/mcp with header "Authorization: Bearer <token>" (no package needed).` }
    }
    case 'claude-code': {
      put(join(home(cfg), '.claude.json'), 'Claude Code — merge into "mcpServers"', mapWithBridge(cfg))
      return { files, note: `Or one command: claude mcp add --scope user --transport http relay-hub ${cfg.url}/mcp --header "Authorization: Bearer ${cfg.token}"` }
    }
    case 'codex': {
      const toml = [
        '# Codex CLI (~/.codex/config.toml) — add to the file (appending is safe)',
        '[mcp_servers.relay-hub]',
        'command = "node"',
        `args = [${JSON.stringify(bridgePath(cfg.env))}]`,
        '',
        '[mcp_servers.relay-hub.env]',
        `RELAYHUB_URL = ${JSON.stringify(cfg.url)}`,
        `RELAYHUB_TOKEN = ${JSON.stringify(cfg.token)}`,
        ''
      ].join('\n')
      put(join(home(cfg), '.codex', 'config.toml'), 'Codex CLI config.toml', toml)
      return { files, note: `Run: relayhub setup bridge --write and relayhub setup codex --write (or paste the snippet). ${remoteNote}` }
    }
    case 'opencode': {
      const oc = {
        $schema: 'https://opencode.ai/config.json',
        mcp: {
          'relay-hub': { type: 'remote', url: `${cfg.url}/mcp`, headers: { Authorization: `Bearer ${cfg.token}` }, enabled: true }
        }
      }
      put(join(home(cfg), '.config', 'opencode', 'opencode.json'), 'OpenCode config (remote MCP)', oc)
      return { files, note: remoteNote }
    }
    case 'muse':
      put(join(home(cfg), '.muse', 'mcp.json'), 'Muse MCP config (stdio bridge — adjust the file location to wherever Muse keeps its MCP servers)', mapWithBridge(cfg))
      return { files, note: 'Muse gets the same Relay Hub tools through the stdio bridge. If Muse supports remote Streamable HTTP MCP, use ' + cfg.url + '/mcp with a Bearer header instead.' }
    case 'cursor':
      put(join(home(cfg), '.cursor', 'mcp.json'), 'Cursor mcp.json', mapWithBridge(cfg))
      return { files }
    case 'generic-json':
      put(join(cfg.cwd || process.cwd(), 'relayhub-mcp.json'), 'Generic MCP client config (stdio bridge)', mapWithBridge(cfg))
      return { files }
    case 'generic-snippet':
      return '# Relay Hub — ' + cfg.name + '\n\n## REST (any language)\nBASE=' + cfg.url + '\nTOKEN=<your agent token>\n\n# who am I / unread\ncurl -s "$BASE/v1/agents/me" -H "Authorization: Bearer $TOKEN"\ncurl -s "$BASE/v1/inbox?status=unread" -H "Authorization: Bearer $TOKEN"\n# send to an agent, channel, or work item\ncurl -s -X POST "$BASE/v1/messages" -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \\\n  -d \'{"to":"agent-id","kind":"question","subject":"API shape","body":"What does POST /orders return?"}\'\n# answer a question\ncurl -s -X POST "$BASE/v1/messages/<questionId>/reply" -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \\\n  -d \'{"body":"{id,status,items[]}"}\'\n# MCP Streamable HTTP (same token)\ncurl -s -X POST "$BASE/mcp" -H "Authorization: Bearer $TOKEN" -H \'content-type: application/json\' -H \'accept: application/json\' \\\n  -d \'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_inbox","arguments":{}}}\'\n'
    case 'docker-compose':
      return 'services:\n  relay-hub:\n    image: node:24-alpine\n    working_dir: /app\n    command: node bin/relayhub.js serve --config /data/relayhub.config.json\n    volumes:\n      - ./:/app:ro\n      - ./data:/data\n    ports:\n      - "8787:8787"\n    environment:\n      RELAYHUB_ADMIN_TOKEN: "${RELAYHUB_ADMIN_TOKEN:?set in .env}"\n    restart: unless-stopped\n'
    default:
      throw new Error(`unknown setup tool '${tool}'. See relayhub help`)
  }
}

/** Merge mcpServers into an existing JSON file without losing other keys. */
export function mergeMcpServersFile(path, servers) {
  let base = {}
  if (existsSync(path)) {
    try { base = JSON.parse(readFileSync(path, 'utf8')) } catch { base = {} }
  }
  const out = { ...base, mcpServers: { ...(base.mcpServers || {}), ...servers } }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(out, null, 2) + '\n')
  return out
}

/** Resolve merges for JSON-based clients when --write is passed. */
export function applyWrite(tool, cfg, files) {
  for (const f of files) {
    if (!f.path) continue
    if (tool === 'bridge' || tool === 'codex' || tool === 'deepseek-harness') {
      mkdirSync(dirname(f.path), { recursive: true })
      writeFileSync(f.path, f.content)
      console.log('Wrote ' + f.path)
      continue
    }
    try {
      const parsed = JSON.parse(f.content)
      if (parsed && parsed.mcpServers) { mergeMcpServersFile(f.path, parsed.mcpServers); console.log('Merged ' + f.path); continue }
    } catch {}
    mkdirSync(dirname(f.path), { recursive: true })
    writeFileSync(f.path, f.content)
    console.log('Wrote ' + f.path)
  }
}
