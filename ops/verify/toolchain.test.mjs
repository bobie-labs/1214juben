import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { root } from './check.mjs'
import { createTempDirectory, removeTempDirectory, tempEnvironment } from './temp.mjs'

const execFileAsync = promisify(execFile)
const toolchain = join(root, 'ops/verify/toolchain.ps1')
const windowsOnly = { skip: process.platform !== 'win32' }
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const powershellArgs = scriptPath => [
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
]

function cleanEnvironment(temp, extra) {
  const environment = { ...tempEnvironment(temp, process.env), TOOLCHAIN_SCRIPT: toolchain, ...extra }
  delete environment.PSModulePath
  return environment
}

function runPowerShell(temp, scriptPath, extra = {}) {
  return spawnSync('powershell.exe', powershellArgs(scriptPath), {
    cwd: root,
    env: cleanEnvironment(temp, extra),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  })
}

async function runPowerShellAsync(temp, scriptPath, extra = {}) {
  const result = await execFileAsync('powershell.exe', powershellArgs(scriptPath), {
    cwd: root,
    env: cleanEnvironment(temp, extra),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  })
  return { status: 0, stdout: result.stdout, stderr: result.stderr }
}

function writeDriver(temp, mode) {
  const scriptPath = join(temp, `${mode}.ps1`)
  const downloader = mode === 'curl' ? '' : `
if ($env:FIXTURE_MODE -ne 'cached') {
    $arguments.Downloader = {
        param($request)
        $line = "attempt=$($request.Attempt) resume=$($request.Resume) maxAttempts=$($request.MaxAttempts) maxTime=$($request.MaxTimeSeconds)"
        [IO.File]::AppendAllText($env:TRACE_FILE, $line + [Environment]::NewLine)
        $full = [Convert]::FromBase64String($env:FULL_B64)
        $partial = [Convert]::FromBase64String($env:PARTIAL_B64)
        switch ($env:FIXTURE_MODE) {
            'interrupt' {
                if ($request.Attempt -eq 1) {
                    [IO.File]::WriteAllBytes($request.File, $partial)
                    return [int]$env:INTERRUPT_CODE
                }
                [IO.File]::WriteAllBytes($request.File, $full)
                return 0
            }
            'exhaust' {
                [IO.File]::AppendAllText($request.File, 'x')
                return 28
            }
            'no-partial' { return 28 }
            'wrong' {
                [IO.File]::WriteAllBytes($request.File, $full)
                return 0
            }
            'fatal' {
                [IO.File]::WriteAllBytes($request.File, $full)
                return 22
            }
            'cached' { throw 'cached archive must not download again' }
        }
    }
}`
  const body = String.raw`$ErrorActionPreference = 'Stop'
. $env:TOOLCHAIN_SCRIPT
$arguments = @{
    Component = 'fixture'
    Url = $env:FIXTURE_URL
    File = $env:FIXTURE_FILE
    Sha256 = $env:FIXTURE_SHA
}
if ($env:FIXTURE_MAX_ATTEMPTS) { $arguments.MaxAttempts = [int]$env:FIXTURE_MAX_ATTEMPTS }
if ($env:FIXTURE_MAX_TIME) { $arguments.MaxTimeSeconds = [int]$env:FIXTURE_MAX_TIME }
${downloader}
Get-VerifiedRustArchive @arguments
Write-Output 'RESULT_OK'
`
  writeFileSync(scriptPath, body, 'utf8')
  return scriptPath
}

function executeInjected(mode, options = {}) {
  const temp = createTempDirectory(root, 'toolchain-test-')
  try {
    const full = Buffer.from('complete archive bytes\n')
    const partial = Buffer.from('partial')
    const file = join(temp, 'archive.tar.gz')
    const trace = join(temp, 'trace.txt')
    if (options.seed) writeFileSync(file, options.seed)
    const scriptPath = writeDriver(temp, mode)
    const result = runPowerShell(temp, scriptPath, {
      FIXTURE_MODE: mode,
      FIXTURE_URL: 'http://127.0.0.1:1/offline.tar.gz',
      FIXTURE_FILE: file,
      FIXTURE_SHA: options.sha ?? digest(full),
      INTERRUPT_CODE: String(options.interruptCode ?? 28),
      FIXTURE_MAX_ATTEMPTS: options.maxAttempts === undefined ? '' : String(options.maxAttempts),
      FIXTURE_MAX_TIME: options.maxTimeSeconds === undefined ? '' : String(options.maxTimeSeconds),
      TRACE_FILE: trace,
      FULL_B64: full.toString('base64'),
      PARTIAL_B64: partial.toString('base64'),
    })
    const traceText = (() => {
      try { return readFileSync(trace, 'utf8').trim().split(/\r?\n/).filter(Boolean) } catch { return [] }
    })()
    return { result, temp, file, trace, traceText, full }
  } catch (error) {
    removeTempDirectory(root, temp)
    throw error
  }
}

test('exit 28/56 留下部分文件后按有限默认预算续传，完整 SHA256 通过前不返回', windowsOnly, () => {
  for (const interruptCode of [28, 56]) {
    const caseRun = executeInjected('interrupt', { interruptCode })
    try {
      assert.equal(caseRun.result.status, 0, caseRun.result.stderr)
      assert.ok(caseRun.result.stdout.includes('RESULT_OK'))
      assert.equal(caseRun.traceText.length, 2)
      assert.match(caseRun.traceText[0], /attempt=1 resume=False maxAttempts=4 maxTime=240/)
      assert.match(caseRun.traceText[1], /attempt=2 resume=True maxAttempts=4 maxTime=240/)
      assert.equal(readFileSync(caseRun.file).equals(caseRun.full), true)
    } finally {
      removeTempDirectory(root, caseRun.temp)
    }
  }
})

test('已验证归档直接复用且不再下载，错误 SHA 格式在下载前拒绝', windowsOnly, () => {
  const cachedRun = executeInjected('cached', { seed: Buffer.from('complete archive bytes\n') })
  try {
    assert.equal(cachedRun.result.status, 0, cachedRun.result.stderr)
    assert.equal(cachedRun.traceText.length, 0)
    assert.equal(readFileSync(cachedRun.file).toString(), 'complete archive bytes\n')
  } finally {
    removeTempDirectory(root, cachedRun.temp)
  }
  const badShaRun = executeInjected('cached', { sha: 'not-a-sha' })
  try {
    assert.notEqual(badShaRun.result.status, 0)
    assert.match(badShaRun.result.stderr, /Invalid Rust archive SHA256/)
    assert.equal(badShaRun.traceText.length, 0)
  } finally {
    removeTempDirectory(root, badShaRun.temp)
  }
})

test('重试耗尽仍有有限上界，无部分文件的超时也只在预算内重来', windowsOnly, () => {
  const exhausted = executeInjected('exhaust', { maxAttempts: 3 })
  try {
    assert.notEqual(exhausted.result.status, 0)
    assert.match(exhausted.result.stderr, /retry budget exhausted after 3 attempts; last curl exit 28/)
    assert.equal(exhausted.traceText.length, 3)
    assert.match(exhausted.traceText[0], /resume=False/)
    assert.match(exhausted.traceText[1], /resume=True/)
    assert.match(exhausted.traceText[2], /resume=True/)
    assert.equal(digest(readFileSync(exhausted.file)) === digest(exhausted.full), false)
  } finally {
    removeTempDirectory(root, exhausted.temp)
  }
  const noPartial = executeInjected('no-partial', { maxAttempts: 2 })
  try {
    assert.notEqual(noPartial.result.status, 0)
    assert.match(noPartial.result.stderr, /retry budget exhausted after 2 attempts; last curl exit 28/)
    assert.equal(noPartial.traceText.length, 2)
    assert.match(noPartial.traceText[0], /resume=False/)
    assert.match(noPartial.traceText[1], /resume=False/)
  } finally {
    removeTempDirectory(root, noPartial.temp)
  }
})

test('摘要不符或不可恢复错误立即失败且不重试', windowsOnly, () => {
  const wrong = executeInjected('wrong', { sha: '0'.repeat(64) })
  try {
    assert.notEqual(wrong.result.status, 0)
    assert.match(wrong.result.stderr, /curl exit 0 but SHA256 mismatch/)
    assert.equal(wrong.traceText.length, 1)
  } finally {
    removeTempDirectory(root, wrong.temp)
  }
  const fatal = executeInjected('fatal')
  try {
    assert.notEqual(fatal.result.status, 0)
    assert.match(fatal.result.stderr, /curl exit 22/)
    assert.equal(fatal.traceText.length, 1)
  } finally {
    removeTempDirectory(root, fatal.temp)
  }
})

test('真实 curl 在短超时下 exit 28 后按 Range 续传并核对 SHA256', windowsOnly, async () => {
  const temp = createTempDirectory(root, 'toolchain-curl-test-')
  const payload = Buffer.alloc(48 * 1024)
  for (let index = 0; index < payload.length; index += 1) payload[index] = (index * 17 + 3) % 251
  const sha = digest(payload)
  const ranges = []
  const sockets = new Set()
  const server = createServer((request, response) => {
    const range = /^bytes=([0-9]+)-$/.exec(request.headers.range || '')
    ranges.push(range ? Number(range[1]) : null)
    if (range) {
      const start = Number(range[1])
      if (start >= payload.length) {
        response.writeHead(416)
        response.end()
        return
      }
      response.writeHead(206, {
        'Content-Length': payload.length - start,
        'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
      })
      response.end(payload.subarray(start))
      return
    }
    response.writeHead(200, { 'Content-Length': payload.length })
    response.write(payload.subarray(0, Math.floor(payload.length / 2)))
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const file = join(temp, 'archive.tar.gz')
    const scriptPath = writeDriver(temp, 'curl')
    const result = await runPowerShellAsync(temp, scriptPath, {
      FIXTURE_URL: `http://127.0.0.1:${server.address().port}/archive.tar.gz`,
      FIXTURE_FILE: file,
      FIXTURE_SHA: sha,
      FIXTURE_MAX_TIME: '2',
    })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.ok(result.stdout.includes('RESULT_OK'))
    assert.equal(ranges.length, 2)
    assert.equal(ranges[0], null)
    assert.ok(ranges[1] > 0 && ranges[1] < payload.length, `expected resume offset, got ${ranges[1]}`)
    assert.equal(readFileSync(file).equals(payload), true)
    assert.equal(digest(readFileSync(file)), sha)
    assert.match(`${result.stdout}\n${result.stderr}`, /Transfer 28 interrupted for fixture/)
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise(resolve => server.close(resolve))
    removeTempDirectory(root, temp)
  }
})
