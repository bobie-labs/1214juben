import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runCheck, root } from './check.mjs'
import { createTempDirectory, deliverTempDirectory, removeTempDirectory } from './temp.mjs'
import { verifyPortable } from './portable.mjs'

const fixture = () => createTempDirectory(root, 'temp-test-')
const linkType = process.platform === 'win32' ? 'junction' : 'dir'
const removeLink = path => process.platform === 'win32' ? rmdirSync(path) : unlinkSync(path)

test('普通 check 从真入口为实际子进程隔离临时路径，并压住外部 Cargo 改向', () => {
  const cwd = fixture()
  try {
    const externalTarget = join(cwd, 'external-target')
    const externalBuildTarget = join(cwd, 'external-build-target')
    const externalBuildDir = join(cwd, 'external-build-dir')
    const toolHome = join(cwd, 'cargo-home')
    const calls = []
    const probe = `
      const fs = require('node:fs'), path = require('node:path');
      const values = ['TEMP', 'TMP', 'TMPDIR'].map(name => process.env[name]);
      if (values.some(value => !value || path.resolve(value) !== path.resolve(values[0]))) process.exit(11);
      if (!fs.existsSync(values[0]) || !fs.statSync(values[0]).isDirectory()) process.exit(12);
      if (process.env.CARGO_HOME !== process.argv[1] || process.env.KEEP_FLAG !== 'yes') process.exit(13);
      if (process.env.CARGO_BUILD_TARGET) process.exit(14);
      const target = path.resolve(values[0], 'cargo-target');
      const vars = [process.env.CARGO_TARGET_DIR, process.env.CARGO_BUILD_TARGET_DIR, process.env.CARGO_BUILD_BUILD_DIR];
      if (process.argv[2] === 'cargo') {
        if (vars.some(value => !value || path.resolve(value) !== target)) process.exit(15);
      } else if (vars.some(value => value)) process.exit(16);
      const made = fs.mkdtempSync(path.join(values[0], 'child-'));
      fs.writeFileSync(path.join(made, 'probe.txt'), values[0]);
    `
    const runCommand = (command, args, options = {}) => {
      const child = spawnSync(process.execPath, ['-e', probe, toolHome, command === 'cargo' ? 'cargo' : 'node'], {
        env: options.env, encoding: 'utf8', windowsHide: true,
      })
      assert.equal(child.status, 0, child.stderr || 'probe failed')
      calls.push({ command, args, options })
    }
    runCheck({
      cwd,
      runCommand,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: externalTarget,
        CARGO_BUILD_TARGET_DIR: externalBuildTarget,
        CARGO_BUILD_BUILD_DIR: externalBuildDir,
        CARGO_BUILD_TARGET: 'cross-target',
        CARGO_HOME: toolHome,
        KEEP_FLAG: 'yes',
      },
    })
    assert.deepEqual(calls.map(call => call.args[0]), [
      'ops/verify/repository.mjs', '--import', 'fetch', 'test',
    ])
    const runDir = calls[0].options.env.TEMP
    assert.equal(basename(dirname(runDir)), 'tmp')
    assert.equal(dirname(dirname(runDir)), cwd)
    assert.match(basename(runDir), /^check-/)
    const target = join(runDir, 'cargo-target')
    const nodeCalls = calls.slice(0, 2)
    const cargoCalls = calls.slice(2)
    assert.ok(calls.every(call => call.options.env.TEMP === runDir && call.options.env.TMP === runDir &&
      call.options.env.TMPDIR === runDir && call.options.env.CARGO_HOME === toolHome &&
      call.options.env.KEEP_FLAG === 'yes'))
    assert.ok(nodeCalls.every(call => call.options.env.CARGO_TARGET_DIR === undefined &&
      call.options.env.CARGO_BUILD_TARGET_DIR === undefined && call.options.env.CARGO_BUILD_BUILD_DIR === undefined &&
      call.options.env.CARGO_BUILD_TARGET === undefined))
    assert.ok(cargoCalls.every(call => call.options.env.CARGO_TARGET_DIR === target &&
      call.options.env.CARGO_BUILD_TARGET_DIR === target && call.options.env.CARGO_BUILD_BUILD_DIR === target &&
      call.options.env.CARGO_BUILD_TARGET === undefined))
    for (const path of [externalTarget, externalBuildTarget, externalBuildDir]) assert.equal(existsSync(path), false)
    assert.equal(existsSync(runDir), false)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [])
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('普通 check 保留 Windows 受控 tmp/ci-*/out 交付并另行隔离临时目录', () => {
  const cwd = fixture()
  try {
    const work = join(cwd, 'tmp', 'ci-0123456789ab')
    mkdirSync(work, { recursive: true })
    const target = join(work, 'out')
    const calls = []
    const runCommand = (command, args, options = {}) => {
      calls.push({ command, args, options })
      if (command === 'cargo' && args[0] === 'fetch') {
        mkdirSync(target, { recursive: true })
        writeFileSync(join(target, 'delivery.txt'), 'binary')
      }
    }
    runCheck({
      cwd,
      runCommand,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: target,
        CARGO_BUILD_TARGET_DIR: target,
        CARGO_BUILD_BUILD_DIR: target,
        CARGO_HOME: join(work, 'cargo-home'),
      },
    })
    const runDir = calls[0].options.env.TEMP
    assert.match(basename(runDir), /^check-/)
    assert.equal(dirname(runDir), join(cwd, 'tmp'))
    assert.notEqual(runDir, target)
    assert.ok(calls.filter(call => call.command === 'cargo').every(call =>
      call.options.env.CARGO_TARGET_DIR === target && call.options.env.CARGO_BUILD_TARGET_DIR === target &&
      call.options.env.CARGO_BUILD_BUILD_DIR === target))
    assert.equal(readFileSync(join(target, 'delivery.txt'), 'utf8'), 'binary')
    assert.equal(existsSync(runDir), false)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), ['ci-0123456789ab'])
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('普通 check 失败只回收本次目录，保留同处旧物', () => {
  const cwd = fixture()
  try {
    const old = join(cwd, 'tmp', 'check-old')
    mkdirSync(old, { recursive: true })
    writeFileSync(join(old, 'keep.txt'), 'old bytes')
    let runDir
    const runCommand = (command, args, options = {}) => {
      if (options.env?.TEMP) runDir = options.env.TEMP
      if (command === 'cargo') throw new Error('simulated cargo failure')
    }
    assert.throws(() => runCheck({ cwd, runCommand }), /simulated cargo failure/)
    assert.ok(runDir && !existsSync(runDir))
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), ['check-old'])
    assert.equal(readFileSync(join(old, 'keep.txt'), 'utf8'), 'old bytes')
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('两任务临时目录互不覆盖，清理只动自己创建的目录', () => {
  const cwd = fixture()
  try {
    const first = createTempDirectory(cwd, 'task-')
    const second = createTempDirectory(cwd, 'task-')
    assert.notEqual(first, second)
    assert.equal(dirname(first), join(cwd, 'tmp'))
    writeFileSync(join(first, 'one.txt'), 'first')
    writeFileSync(join(second, 'two.txt'), 'second')
    const outside = join(cwd, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'keep.txt'), 'keep')
    assert.throws(() => removeTempDirectory(cwd, outside), /拒绝清理/)
    const nested = join(first, 'nested')
    mkdirSync(nested)
    writeFileSync(join(nested, 'keep.txt'), 'nested')
    assert.throws(() => removeTempDirectory(cwd, nested), /拒绝清理/)
    removeTempDirectory(cwd, first)
    assert.equal(existsSync(first), false)
    assert.equal(readFileSync(join(second, 'two.txt'), 'utf8'), 'second')
    removeTempDirectory(cwd, second)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [])
    assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'keep')
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('tmp 父目录被符号链接或 Win32 junction 重定向时拒绝写入，清理拒绝链接路径', () => {
  const cwd = fixture()
  const link = join(cwd, 'tmp')
  let replaced
  try {
    const outside = join(cwd, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'keep.txt'), 'keep')
    symlinkSync(outside, link, linkType)
    assert.throws(() => createTempDirectory(cwd, 'task-'), /tmp/)
    assert.deepEqual(readdirSync(outside), ['keep.txt'])
    assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'keep')
    removeLink(link)

    const owned = createTempDirectory(cwd, 'task-')
    const sibling = join(cwd, 'sibling')
    mkdirSync(sibling)
    writeFileSync(join(sibling, 'keep.txt'), 'keep')
    rmdirSync(owned)
    symlinkSync(sibling, owned, linkType)
    replaced = owned
    assert.throws(() => removeTempDirectory(cwd, owned), /拒绝清理/)
    assert.deepEqual(readdirSync(sibling), ['keep.txt'])
    removeLink(owned)
    replaced = null
    assert.equal(readFileSync(join(sibling, 'keep.txt'), 'utf8'), 'keep')
  } finally {
    if (replaced && existsSync(replaced)) removeLink(replaced)
    if (existsSync(link)) removeLink(link)
    removeTempDirectory(root, cwd)
  }
})

test('已登记目录被同名普通目录替换后拒绝清理，旧物保留', () => {
  const cwd = fixture()
  try {
    const registered = createTempDirectory(cwd, 'task-')
    writeFileSync(join(registered, 'owned.txt'), 'owned')
    rmSync(registered, { recursive: true, force: true })
    mkdirSync(registered)
    writeFileSync(join(registered, 'victim.txt'), 'victim')
    assert.throws(() => removeTempDirectory(cwd, registered), /拒绝清理/)
    assert.deepEqual(readdirSync(registered), ['victim.txt'])
    assert.equal(readFileSync(join(registered, 'victim.txt'), 'utf8'), 'victim')
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('成功交付目录移出清理登记，不能再被临时清理', () => {
  const cwd = fixture()
  try {
    const dir = createTempDirectory(cwd, 'deliver-')
    writeFileSync(join(dir, 'binary.txt'), 'delivered')
    deliverTempDirectory(cwd, dir)
    assert.throws(() => removeTempDirectory(cwd, dir), /拒绝清理/)
    assert.equal(readFileSync(join(dir, 'binary.txt'), 'utf8'), 'delivered')
    assert.throws(() => deliverTempDirectory(cwd, dir), /拒绝交付/)
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('两次任务并发创建与回收临时目录互不干扰', async () => {
  const cwd = fixture()
  try {
    const ready = join(cwd, 'ready')
    mkdirSync(ready)
    const moduleUrl = pathToFileURL(join(root, 'ops/verify/temp.mjs')).href
    const script = `
      import { writeFileSync, readFileSync, existsSync } from 'node:fs'
      import { join } from 'node:path'
      const [moduleUrl, root, id, ready] = process.argv.slice(1)
      const { createTempDirectory, removeTempDirectory } = await import(moduleUrl)
      const dir = createTempDirectory(root, 'task-')
      writeFileSync(join(dir, 'id.txt'), id)
      writeFileSync(join(ready, id), dir)
      const deadline = Date.now() + 5000
      while (!existsSync(join(ready, '1')) || !existsSync(join(ready, '2'))) {
        if (Date.now() > deadline) process.exit(9)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      if (readFileSync(join(dir, 'id.txt'), 'utf8') !== id) process.exit(7)
      await new Promise(resolve => setTimeout(resolve, 50))
      removeTempDirectory(root, dir)
      process.stdout.write(dir)
    `
    const launch = id => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script, moduleUrl, cwd, id, ready], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      let err = ''
      child.stdout.on('data', chunk => { out += chunk })
      child.stderr.on('data', chunk => { err += chunk })
      child.on('error', reject)
      child.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error('child ' + id + ' exit ' + code + ': ' + err)))
    })
    const [first, second] = await Promise.all([launch('1'), launch('2')])
    assert.notEqual(first, second)
    assert.match(basename(first), /^task-/)
    assert.match(basename(second), /^task-/)
    assert.equal(existsSync(first), false)
    assert.equal(existsSync(second), false)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [])
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('便携核验在仓内 tmp 空目录执行子进程并显式传入临时路径', () => {
  const cwd = fixture()
  try {
    const calls = []
    const runChild = (bin, args, options) => {
      calls.push({ bin, args, options })
      const probe = `
        const fs = require('node:fs'), path = require('node:path');
        const values = ['TEMP', 'TMP', 'TMPDIR'].map(name => process.env[name]);
        if (values.some(value => !value || path.resolve(value) !== path.resolve(values[0]))) process.exit(21);
        const catalog = process.argv[1];
        if (path.resolve(values[0]) !== path.resolve(catalog, '..', 'temp')) process.exit(22);
        if (!fs.statSync(values[0]).isDirectory() || fs.readdirSync(catalog).length !== 0) process.exit(23);
        if (process.platform === 'win32' && !process.env.SystemRoot) process.exit(24);
        process.stdout.write('[]');
      `
      return spawnSync(process.execPath, ['-e', probe, args[0]], { ...options, env: options.env })
    }
    verifyPortable(join(cwd, 'fixture-bin'), { root: cwd, runChild })
    assert.equal(calls.length, 1)
    const { options } = calls[0]
    const runDir = dirname(options.env.TEMP)
    assert.equal(dirname(runDir), join(cwd, 'tmp'))
    assert.match(basename(runDir), /^portable-/)
    assert.equal(options.env.TEMP, join(runDir, 'temp'))
    assert.equal(options.env.TMP, options.env.TEMP)
    assert.equal(options.env.TMPDIR, options.env.TEMP)
    assert.equal(options.cwd, cwd)
    assert.equal(existsSync(runDir), false)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [])
  } finally {
    removeTempDirectory(root, cwd)
  }
})
