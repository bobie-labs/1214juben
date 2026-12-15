import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from './temp.mjs'

// Use the same raw UTF-8 bytes as the desktop bridge. Windows PowerShell
// has a separate native pipeline encoding and reports no status on its own.
export function verifyPortable(binPath, { root = workspaceRoot, runChild = spawnSync, platform = process.platform } = {}) {
  const bin = resolve(binPath)
  const runDir = createTempDirectory(root, 'portable-')
  try {
    const catalog = join(runDir, 'catalog')
    const temp = join(runDir, 'temp')
    mkdirSync(catalog)
    mkdirSync(temp)
    const env = platform === 'win32'
      ? { SystemRoot: process.env.SystemRoot, TEMP: temp, TMP: temp, TMPDIR: temp }
      : { TEMP: temp, TMP: temp, TMPDIR: temp }
    const result = runChild(bin, [catalog], {
      input: JSON.stringify({ action: 'catalog' }), encoding: 'utf8', windowsHide: true,
      cwd: dirname(bin), env, timeout: 10000,
    })
    if (result.error) throw result.error
    const status = '0x' + (result.status >>> 0).toString(16)
    assert.equal(result.status, 0, [status, result.signal, result.stderr, result.stdout].join(' '))
    assert.deepEqual(JSON.parse(result.stdout), [])
    assert.deepEqual(readdirSync(catalog), [])
    console.log('Portable empty catalog verified')
  } finally {
    removeTempDirectory(root, runDir)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    verifyPortable(process.argv[2])
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
