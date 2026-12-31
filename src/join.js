import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './config.js'

export function joinHtml() {
  try { return readFileSync(join(ROOT, 'public', 'join.html'), 'utf8') } catch { return '<!doctype html><meta charset="utf-8"><h1>Enroll this agent</h1><p>The enroll page asset is missing from this installation.</p>' }
}
