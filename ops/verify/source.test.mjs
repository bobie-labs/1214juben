import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { builtBinary, verifySource } from './source.mjs'
import { manifest, root, syntheticTests } from './check.mjs'
import { createTempDirectory, removeTempDirectory } from './temp.mjs'

function fixture() {
  const dir = createTempDirectory(root, 'source-test-')
  const crate = join(dir, 'apps/desktop/src-tauri')
  mkdirSync(crate, { recursive: true })
  writeFileSync(join(crate, 'Cargo.toml'), '[package]\nname = "studio-work"\nrust-version = "1.89"\n')
  writeFileSync(join(crate, 'Cargo.lock'), 'lock fixture\n')
  mkdirSync(join(dir, 'ops/verify'), { recursive: true })
  mkdirSync(join(dir, 'ops/preview'), { recursive: true })
  writeFileSync(join(dir, 'ops/verify/portable.mjs'), '// fixture\n')
  mkdirSync(join(dir, 'tests/journeys'), { recursive: true })
  writeFileSync(join(dir, 'tests/journeys/handoff-shelf.mjs'), '// fixture\n')
  writeFileSync(join(dir, 'tests/journeys/installer-selfcheck.mjs'), '// fixture\n')
  writeFileSync(join(dir, 'tests/journeys/release-chain.mjs'), '// fixture\n')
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
      if (options.env) {
        assert.equal(options.env.TMP, options.env.TEMP)
        assert.equal(options.env.TMPDIR, options.env.TEMP)
        assert.ok(existsSync(options.env.TEMP))
      }
      if (command === 'cargo' && args[0] === '--version') return 'cargo 1.96.0'
      if (command === 'rustc' && args[0] === '--version') return 'rustc 1.96.0'
      if (command === 'cargo' && options.env) {
        assert.equal(options.env.CARGO_BUILD_TARGET_DIR, options.env.CARGO_TARGET_DIR)
        assert.equal(options.env.CARGO_BUILD_BUILD_DIR, options.env.CARGO_TARGET_DIR)
      }
      if (command === 'cargo' && args[0] === 'build') {
        target = options.env.CARGO_TARGET_DIR
        assert.equal(options.env.CARGO_BUILD_TARGET, undefined)
        const profile = args.includes('--release') ? 'release' : 'debug'
        const file = builtBinary(target, platform, profile)
        assert.equal(existsSync(file), false)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, profile === 'release' ? 'synthetic release bytes' : bytes)
      }
    }
    const keys = ['CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET_DIR', 'CARGO_BUILD_BUILD_DIR', 'CARGO_BUILD_TARGET', 'TEMP', 'TMP', 'TMPDIR']
    const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]))
    let result
    try {
      for (const key of keys) process.env[key] = join(cwd, 'external-' + key.toLowerCase())
      result = verifySource({ cwd, platform, runCommand: fakeRun, log: line => lines.push(line) })
    } finally {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    }

    assert.equal(calls.some(call => call.command === 'git'), false)
    assert.equal(calls.some(call => call.args.includes('ops/verify/repository.mjs')), false)
    const versions = calls.filter(call => call.args[0] === '--version')
    assert.deepEqual(versions.map(call => call.command), ['cargo', 'rustc'])
    const synthetic = calls.find(call => call.args[0] === '--import')
    assert.deepEqual(synthetic.args, ['--import', './ops/verify/boundaries.mjs', '--test', '--test-concurrency=1', ...syntheticTests])
    assert.equal(synthetic.options.env.GIT_CEILING_DIRECTORIES, dirname(cwd))
    const cargo = calls.filter(call => call.command === 'cargo' && call.args[0] !== '--version')
    assert.deepEqual(cargo[0].args, ['fetch', '--locked', '--manifest-path', manifest])
    assert.deepEqual(cargo[1].args, ['test', '--offline', '--locked', '--jobs', '1', '--manifest-path', manifest])
    assert.deepEqual(cargo[2].args, ['build', '--offline', '--locked', '--jobs', '1', '--manifest-path', manifest, '--bin', 'studio-local'])
    assert.equal(cargo.length, platform === 'win32' ? 4 : 3)
    assert.ok(cargo.every(call => call.options.env.CARGO_TARGET_DIR === target &&
      call.options.env.CARGO_BUILD_TARGET_DIR === target && call.options.env.CARGO_BUILD_BUILD_DIR === target &&
      call.options.env.CARGO_BUILD_TARGET === undefined && call.options.env.GIT_CEILING_DIRECTORIES === dirname(cwd)))
    const workDir = dirname(target)
    const portable = calls.find(call => call.args[0] === 'ops/verify/portable.mjs')
    assert.equal(portable.command, process.execPath)
    assert.deepEqual(portable.args, ['ops/verify/portable.mjs', join(workDir, basename(result.binary))])
    const handoffRun = calls.find(call => call.args[0] === 'tests/journeys/handoff-shelf.mjs')
    assert.equal(handoffRun.command, process.execPath)
    assert.deepEqual(handoffRun.args, ['tests/journeys/handoff-shelf.mjs', join(workDir, basename(result.binary))])
    assert.ok(calls.indexOf(portable) < calls.indexOf(handoffRun), '显式委派真实库核验须在空库核验之后、交付目录生成之前执行')
    const installerRun = calls.find(call => call.args[0] === 'tests/journeys/installer-selfcheck.mjs')
    const releaseChainRun = calls.find(call => call.args[0] === 'tests/journeys/release-chain.mjs')
    if (platform === 'win32') {
      assert.equal(installerRun?.command, process.execPath)
      assert.deepEqual(installerRun.args, ['tests/journeys/installer-selfcheck.mjs', join(workDir, basename(result.binary))])
      assert.ok(calls.indexOf(handoffRun) < calls.indexOf(installerRun), '安装器自检契约须在编译与作品库核验之后执行')
      assert.equal(releaseChainRun?.command, process.execPath)
      assert.deepEqual(cargo[3].args, [...cargo[2].args, '--release'])
      assert.ok(calls.indexOf(installerRun) < calls.indexOf(cargo[3]) && calls.indexOf(cargo[3]) < calls.indexOf(releaseChainRun))
      assert.deepEqual(releaseChainRun.args, ['tests/journeys/release-chain.mjs', join(workDir, basename(result.binary)),
        join(target, 'release', 'studio-local.exe')])
      assert.ok(calls.indexOf(installerRun) < calls.indexOf(releaseChainRun), '发布链整链验收须在安装器自检契约之后执行')
    } else {
      assert.equal(installerRun, undefined, '非 Windows 平台不运行 Windows PowerShell 安装器契约')
      assert.equal(releaseChainRun, undefined, '非 Windows 平台不运行 Windows 发布链整链验收')
    }
    const deliverDir = dirname(result.binary)
    const temp = join(workDir, 'temp')
    assert.ok([...versions, synthetic, ...cargo, portable, handoffRun, ...(installerRun ? [installerRun] : []),
      ...(releaseChainRun ? [releaseChainRun] : [])].every(call => call.options.cwd === cwd &&
      call.options.env.TEMP === temp && call.options.env.TMP === temp && call.options.env.TMPDIR === temp))
    assert.ok(versions.every(call => call.options.env.CARGO_TARGET_DIR === undefined &&
      call.options.env.CARGO_BUILD_TARGET_DIR === undefined && call.options.env.CARGO_BUILD_BUILD_DIR === undefined &&
      call.options.env.CARGO_BUILD_TARGET === undefined))
    assert.ok([synthetic, portable, handoffRun, ...(installerRun ? [installerRun] : []),
      ...(releaseChainRun ? [releaseChainRun] : [])].every(call => call.options.env.CARGO_TARGET_DIR === undefined &&
      call.options.env.CARGO_BUILD_TARGET_DIR === undefined && call.options.env.CARGO_BUILD_BUILD_DIR === undefined &&
      call.options.env.CARGO_BUILD_TARGET === undefined))
    for (const key of keys) assert.equal(existsSync(join(cwd, 'external-' + key.toLowerCase())), false)
    assert.equal(existsSync(temp), false)

    assert.notEqual(workDir, deliverDir)
    assert.match(basename(workDir), /^source-build-/)
    assert.match(basename(deliverDir), /^source-/)
    assert.equal(dirname(workDir), join(cwd, 'tmp'))
    assert.equal(dirname(deliverDir), join(cwd, 'tmp'))
    assert.equal(existsSync(workDir), false)
    assert.equal(existsSync(target), false)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [basename(deliverDir)])
    assert.equal(readFileSync(result.binary, 'utf8'), bytes)
    assert.deepEqual(readdirSync(result.workshop), [])
    assert.deepEqual(readdirSync(deliverDir).sort(), ['provenance.json', basename(result.binary), 'workshop'].sort())
    assert.throws(() => removeTempDirectory(cwd, deliverDir), /拒绝清理/)
    assert.equal(existsSync(result.binary), true)
    const provenance = JSON.parse(readFileSync(join(deliverDir, 'provenance.json'), 'utf8'))
    assert.deepEqual(provenance, result.provenance)
    assert.equal(provenance.kind, 'source-package')
    assert.equal(provenance.sha256, createHash('sha256').update(bytes).digest('hex'))
    assert.equal(provenance.cargoLockSha256, createHash('sha256').update('lock fixture\n').digest('hex'))
    const workshop = relative(cwd, result.workshop).split(sep).join('/')
    assert.equal(result.command, `node ops/verify/preview.mjs ${provenance.binary} ${workshop}`)
    assert.ok(lines.some(line => line.includes('不运行 Git 索引 G01/G02')))
    assert.ok(lines.some(line => line.includes(result.command)))
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('空库核验失败时停止并回收本次程序与目录，不打印预览，保留同处旧物', () => {
  const cwd = fixture()
  try {
    const old = join(cwd, 'tmp', 'source-old')
    mkdirSync(old, { recursive: true })
    writeFileSync(join(old, 'keep.txt'), 'old bytes')
    const lines = []
    let build = false
    let portable = false
    let runDir
    const fakeRun = (command, args, options = {}) => {
      if (command === 'cargo' && args[0] === '--version') return 'cargo 1.96.0'
      if (command === 'rustc' && args[0] === '--version') return 'rustc 1.96.0'
      if (command === 'cargo' && args[0] === 'build') {
        build = true
        runDir = dirname(options.env.CARGO_TARGET_DIR)
        const file = builtBinary(options.env.CARGO_TARGET_DIR)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, 'bytes')
      }
      if (command === process.execPath && args[0] === 'ops/verify/portable.mjs') {
        portable = true
        throw new Error('empty catalog rejected')
      }
      assert.notEqual(args[0], 'tests/journeys/handoff-shelf.mjs', '空库核验失败不得继续跑真实库委派核验')
    }
    assert.throws(() => verifySource({ cwd, runCommand: fakeRun, log: line => lines.push(line) }), /empty catalog rejected/)
    assert.equal(build, true)
    assert.equal(portable, true)
    assert.ok(runDir && !existsSync(runDir))
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), ['source-old'])
    assert.equal(readFileSync(join(old, 'keep.txt'), 'utf8'), 'old bytes')
    assert.equal(lines.some(line => line.includes('node ops/verify/preview.mjs')), false)
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('显式委派真实库核验失败时停止并回收本次构建与交付目录', () => {
  const cwd = fixture()
  try {
    let handoffTried = false
    const fakeRun = (command, args, options = {}) => {
      if (command === 'cargo' && args[0] === '--version') return 'cargo 1.96.0'
      if (command === 'rustc' && args[0] === '--version') return 'rustc 1.96.0'
      if (command === 'cargo' && args[0] === 'build') {
        const file = builtBinary(options.env.CARGO_TARGET_DIR)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, 'bytes')
      }
      if (command === process.execPath && args[0] === 'tests/journeys/handoff-shelf.mjs') {
        handoffTried = true
        throw new Error('stale_inputs missing on real shelf')
      }
    }
    assert.throws(() => verifySource({ cwd, runCommand: fakeRun, log: () => {} }), /stale_inputs missing on real shelf/)
    assert.equal(handoffTried, true)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [])
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('项目 tmp 被符号链接或 Win32 junction 重定向时拒绝写入且旧物不动', () => {
  const cwd = fixture()
  const link = join(cwd, 'tmp')
  try {
    const outside = join(cwd, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'keep.txt'), 'old bytes')
    symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    const calls = []
    const fakeRun = (command, args) => {
      calls.push(command + ' ' + args.join(' '))
      if (command === 'cargo' && args[0] === '--version') return 'cargo 1.96.0'
      if (command === 'rustc' && args[0] === '--version') return 'rustc 1.96.0'
      throw new Error('不应继续执行 ' + command)
    }
    assert.throws(() => verifySource({ cwd, runCommand: fakeRun, log: () => {} }), /tmp/)
    assert.deepEqual(calls, [])
    assert.deepEqual(readdirSync(outside), ['keep.txt'])
    assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'old bytes')
  } finally {
    if (existsSync(link)) {
      if (process.platform === 'win32') rmdirSync(link)
      else unlinkSync(link)
    }
    removeTempDirectory(root, cwd)
  }
})

test('Rust 版本不足时直说缺项并停止，回收受控临时目录且不运行后续步骤', () => {
  const cwd = fixture()
  try {
    const calls = []
    const fakeRun = (command, args, options) => {
      calls.push({ command, args })
      assert.ok(existsSync(options.env.TEMP))
      assert.equal(options.env.TEMP, options.env.TMP)
      assert.equal(options.env.TEMP, options.env.TMPDIR)
      if (command === 'cargo' && args[0] === '--version') return 'cargo 1.88.0'
      if (command === 'rustc' && args[0] === '--version') return 'rustc 1.88.0'
      throw new Error('不应继续执行 ' + command)
    }
    assert.throws(() => verifySource({ cwd, runCommand: fakeRun, log: () => {} }), /需要 Rust 1\.89\+/)
    assert.deepEqual(calls.map(call => call.command), ['cargo', 'rustc'])
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [])
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('缺少 cargo 时保留原始缺件原因并回收受控临时目录', () => {
  const cwd = fixture()
  try {
    let calls = 0
    const fakeRun = (command, args, options) => {
      calls++
      assert.equal(command, 'cargo')
      assert.deepEqual(args, ['--version'])
      assert.ok(existsSync(options.env.TEMP))
      const error = new Error('spawn cargo ENOENT')
      error.code = 'ENOENT'
      throw error
    }
    assert.throws(
      () => verifySource({ cwd, runCommand: fakeRun, log: () => {} }),
      error => error.message.includes('缺少 cargo') && error.cause?.code === 'ENOENT',
    )
    assert.equal(calls, 1)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [])
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('Git 入口保留 G01/G02 与合成测试，并接入源码包轻检', () => {
  assert.ok(syntheticTests.includes('ops/verify/repository.test.mjs'))
  assert.ok(syntheticTests.includes('ops/verify/temp.test.mjs'))
  assert.ok(syntheticTests.includes('ops/verify/source.test.mjs'))
  assert.ok(syntheticTests.includes('tests/contract/*.test.mjs'))
  assert.equal(builtBinary(join('x', 'target'), 'win32'), join('x', 'target', 'debug', 'studio-local.exe'))
  assert.equal(builtBinary(join('x', 'target'), 'linux'), join('x', 'target', 'debug', 'studio-local'))
})
