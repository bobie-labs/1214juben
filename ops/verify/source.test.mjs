import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { builtBinary, verifySource } from './source.mjs'
import { manifest, root, syntheticTests } from './check.mjs'

function fixture() {
  const tmp = join(root, 'tmp')
  mkdirSync(tmp, { recursive: true })
  const dir = mkdtempSync(join(tmp, 'source-test-'))
  const crate = join(dir, 'apps/desktop/src-tauri')
  mkdirSync(crate, { recursive: true })
  writeFileSync(join(crate, 'Cargo.toml'), '[package]\nname = "studio-work"\nrust-version = "1.89"\n')
  writeFileSync(join(crate, 'Cargo.lock'), 'lock fixture\n')
  mkdirSync(join(dir, 'ops/verify'), { recursive: true })
  mkdirSync(join(dir, 'ops/preview'), { recursive: true })
  writeFileSync(join(dir, 'ops/verify/portable.mjs'), '// fixture\n')
  writeFileSync(join(dir, 'ops/verify/preview.mjs'), '// fixture\n')
  writeFileSync(join(dir, 'ops/preview/studio.mjs'), '// fixture\n')
  return dir
}

test('源码包验收按锁测试与编译，隔离空库并打印新建工坊的预览命令', () => {
  const cwd = fixture()
  try {
    const calls = []
    const lines = []
    const bytes = 'synthetic studio-local bytes'
    let target
    const platform = process.platform
    const fakeRun = (command, args, options = {}) => {
      calls.push({ command, args, options })
      if (command === 'cargo' && args[0] === '--version') return 'cargo 1.96.0'
      if (command === 'rustc' && args[0] === '--version') return 'rustc 1.96.0'
      if (command === 'cargo' && args[0] === 'build') {
        target = options.env.CARGO_TARGET_DIR
        assert.equal(existsSync(target), false)
        assert.equal(options.env.CARGO_BUILD_TARGET, undefined)
        const file = builtBinary(target, platform)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, bytes)
      }
    }
    const result = verifySource({ cwd, platform, runCommand: fakeRun, log: line => lines.push(line) })

    assert.equal(calls.some(call => call.command === 'git'), false)
    assert.equal(calls.some(call => call.args.includes('ops/verify/repository.mjs')), false)
    const synthetic = calls.find(call => call.args[0] === '--import')
    assert.deepEqual(synthetic.args, ['--import', './ops/verify/boundaries.mjs', '--test', '--test-concurrency=1', ...syntheticTests])
    const cargo = calls.filter(call => call.command === 'cargo' && call.args[0] !== '--version')
    assert.deepEqual(cargo[0].args, ['fetch', '--locked', '--manifest-path', manifest])
    assert.deepEqual(cargo[1].args, ['test', '--offline', '--locked', '--jobs', '1', '--manifest-path', manifest])
    assert.deepEqual(cargo[2].args, ['build', '--offline', '--locked', '--jobs', '1', '--manifest-path', manifest, '--bin', 'studio-local'])
    assert.ok(cargo.every(call => call.options.env.CARGO_TARGET_DIR === target))
    const portable = calls.find(call => call.args[0] === 'ops/verify/portable.mjs')
    assert.equal(portable.command, process.execPath)
    assert.deepEqual(portable.args, ['ops/verify/portable.mjs', result.binary])

    assert.equal(dirname(target), dirname(result.binary))
    assert.equal(dirname(dirname(result.binary)), join(cwd, 'tmp'))
    assert.equal(existsSync(target), false)
    assert.equal(readFileSync(result.binary, 'utf8'), bytes)
    assert.deepEqual(readdirSync(result.workshop), [])
    const provenance = JSON.parse(readFileSync(join(dirname(result.binary), 'provenance.json'), 'utf8'))
    assert.deepEqual(provenance, result.provenance)
    assert.equal(provenance.kind, 'source-package')
    assert.equal(provenance.sha256, createHash('sha256').update(bytes).digest('hex'))
    assert.equal(provenance.cargoLockSha256, createHash('sha256').update('lock fixture\n').digest('hex'))
    const workshop = relative(cwd, result.workshop).split(sep).join('/')
    assert.equal(result.command, `node ops/verify/preview.mjs ${provenance.binary} ${workshop}`)
    assert.ok(lines.some(line => line.includes('不运行 Git 索引 G01/G02')))
    assert.ok(lines.some(line => line.includes(result.command)))
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('空库核验失败时停止并回收本次程序与目录，不打印预览', () => {
  const cwd = fixture()
  try {
    const lines = []
    let build = false
    let portable = false
    const fakeRun = (command, args, options = {}) => {
      if (command === 'cargo' && args[0] === '--version') return 'cargo 1.96.0'
      if (command === 'rustc' && args[0] === '--version') return 'rustc 1.96.0'
      if (command === 'cargo' && args[0] === 'build') {
        build = true
        const file = builtBinary(options.env.CARGO_TARGET_DIR)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, 'bytes')
      }
      if (command === process.execPath && args[0] === 'ops/verify/portable.mjs') {
        portable = true
        throw new Error('empty catalog rejected')
      }
    }
    assert.throws(() => verifySource({ cwd, runCommand: fakeRun, log: line => lines.push(line) }), /empty catalog rejected/)
    assert.equal(build, true)
    assert.equal(portable, true)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [])
    assert.equal(lines.some(line => line.includes('node ops/verify/preview.mjs')), false)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('Rust 版本不足时直说缺项并停止，不创建临时目录', () => {
  const cwd = fixture()
  try {
    const fakeRun = (command, args) => {
      if (command === 'cargo' && args[0] === '--version') return 'cargo 1.88.0'
      if (command === 'rustc' && args[0] === '--version') return 'rustc 1.88.0'
      throw new Error('不应继续执行 ' + command)
    }
    assert.throws(() => verifySource({ cwd, runCommand: fakeRun, log: () => {} }), /需要 Rust 1\.89\+/)
    assert.equal(existsSync(join(cwd, 'tmp')), false)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('Git 入口保留 G01/G02 与合成测试，并接入源码包轻检', () => {
  assert.ok(syntheticTests.includes('ops/verify/repository.test.mjs'))
  assert.ok(syntheticTests.includes('ops/verify/source.test.mjs'))
  assert.ok(syntheticTests.includes('tests/contract/*.test.mjs'))
  assert.equal(builtBinary(join('x', 'target'), 'win32'), join('x', 'target', 'debug', 'studio-local.exe'))
  assert.equal(builtBinary(join('x', 'target'), 'linux'), join('x', 'target', 'debug', 'studio-local'))
})
