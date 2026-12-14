import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// Use the same raw UTF-8 bytes as the desktop bridge. Windows PowerShell
// has a separate native pipeline encoding and reports no status on its own.
const bin = resolve(process.argv[2])
const root = mkdtempSync(join(dirname(bin), 'empty-'))
try {
  const result = spawnSync(bin, [root], {
    input: JSON.stringify({ action: 'catalog' }), encoding: 'utf8', windowsHide: true,
    cwd: dirname(bin), env: { SystemRoot: process.env.SystemRoot }, timeout: 10000,
  })
  if (result.error) throw result.error
  const status = '0x' + (result.status >>> 0).toString(16)
  assert.equal(result.status, 0, [status, result.signal, result.stderr, result.stdout].join(' '))
  assert.deepEqual(JSON.parse(result.stdout), [])
  console.log('Portable empty catalog verified')
} finally {
  rmdirSync(root)
}
