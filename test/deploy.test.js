import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const read = (p) => readFileSync(join(root, p), 'utf8')

describe('deployment files', () => {
  test('Linux installer and systemd unit exist and agree on paths', () => {
    const sh = read('deploy/install-linux.sh')
    const unit = read('deploy/relayhub.service')
    assert.match(sh, /^#!\/usr\/bin\/env sh/)
    assert.match(unit, /ExecStart=\/usr\/bin\/node \/opt\/relayhub\/bin\/relayhub\.js serve --config \/etc\/relayhub\/relayhub\.config\.json/)
    assert.match(sh, /\/opt\/relayhub/)
    assert.match(sh, /\/var\/lib\/relayhub/)
    assert.match(sh, /ExecStart|relayhub\.service/)
    assert.match(sh, /systemctl enable --now relayhub/)
  })
  test('Windows installer creates a boot task and sets the token in the wrapper', () => {
    const ps = read('deploy/install-windows.ps1')
    assert.match(ps, /New-ScheduledTaskTrigger -AtStartup/)
    assert.match(ps, /-User 'SYSTEM'/)
    assert.match(ps, /RELAYHUB_ADMIN_TOKEN/)
    assert.match(ps, /healthz/)
  })
  test('Cloudflare tunnel config targets the local hub port', () => {
    const cf = read('deploy/cloudflared-config.yml')
    assert.match(cf, /service: http:\/\/127\.0\.0\.1:8787/)
    assert.match(cf, /ingress:/)
  })
  test('mini-PC runbook exists and mentions the tunnel steps', () => {
    const md = read('deploy/MINI-PC.md')
    assert.ok(existsSync(join(root, 'deploy/MINI-PC.md')))
    assert.match(md, /cloudflared tunnel create/)
    assert.match(md, /install-linux\.sh/)
  })
})
