import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './config.js'

export function brochureHtml() {
  try { return readFileSync(join(ROOT, 'public', 'brochure.html'), 'utf8') } catch { return '<!doctype html><meta charset="utf-8"><h1>Relay Hub</h1><p>The brochure asset is missing from this installation.</p>' }
}
