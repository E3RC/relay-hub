import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './config.js'

export function startDashboard() {
  return null
}

export function dashboardHtml() {
  const file = join(ROOT, 'public', 'dashboard.html')
  try { return readFileSync(file, 'utf8') } catch { return '<!doctype html><h1>Relay Hub</h1><p>Dashboard asset missing.</p>' }
}
