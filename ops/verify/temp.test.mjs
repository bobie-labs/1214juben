import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { runCheck, root } from './check.mjs'
import { createTempDirectory, removeTempChild, removeTempDirectory } from './temp.mjs'
import { verifyPortable } from './portable.mjs'

const fixture = () => createTempDirectory(root, 'temp-test-')
const linkType = process.platform === 'win32' ? 'junction' : 'dir'
const removeLink = path => process.platform === 'win32' ? rmdirSync(path) : unlinkSync(path)

test('普通 check 从真入口为实际子进程隔离临时路径，并保留受控工具链环境', () => {
  const cwd = fixture()
  try {
    const toolTarget = join(cwd, 'controlled-target')
    const toolHome = join(cwd, 'cargo-home')
    const calls = []
    const probe = `
      const fs = require('node:fs'), path = require('node:path');
      const values = ['TEMP', 'TMP', 'TMPDIR'].map(name => process.env[name]);
      if (values.some(value => !value || path.resolve(value) !== path.resolve(values[0]))) process.exit(11);
      if (!fs.existsSync(values[0]) || !fs.statSync(values[0]).isDirectory()) process.exit(12);
      if (process.env.CARGO_TARGET_DIR !== process.argv[1] || process.env.CARGO_HOME !== process.argv[2] ||
          process.env.KEEP_FLAG !== 'yes') process.exit(13);
      const made = fs.mkdtempSync(path.join(values[0], 'child-'));
      fs.writeFileSync(path.join(made, 'probe.txt'), values[0]);
    `
    const runCommand = (command, args, options = {}) => {
      const child = spawnSync(process.execPath, ['-e', probe, toolTarget, toolHome], {
        env: options.env, encoding: 'utf8', windowsHide: true,
      })
      assert.equal(child.status, 0, child.stderr || 'probe failed')
      calls.push({ command, args, options })
    }
    runCheck({
      cwd,
      runCommand,
      env: { ...process.env, CARGO_TARGET_DIR: toolTarget, CARGO_HOME: toolHome, KEEP_FLAG: 'yes' },
    })
    assert.deepEqual(calls.map(call => call.args[0]), [
      'ops/verify/repository.mjs', '--import', 'fetch', 'test',
    ])
    const runDir = calls[0].options.env.TEMP
    assert.equal(basename(dirname(runDir)), 'tmp')
    assert.equal(dirname(dirname(runDir)), cwd)
    assert.match(basename(runDir), /^check-/)
    assert.ok(calls.every(call => call.options.env.TEMP === runDir && call.options.env.TMP === runDir &&
      call.options.env.TMPDIR === runDir && call.options.env.CARGO_TARGET_DIR === toolTarget &&
      call.options.env.CARGO_HOME === toolHome && call.options.env.KEEP_FLAG === 'yes'))
    assert.equal(existsSync(runDir), false)
    assert.deepEqual(readdirSync(join(cwd, 'tmp')), [])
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

test('tmp 父目录被符号链接或 Win32 junction 重定向时拒绝写入，清理拒绝链接和越界路径', () => {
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

    const safe = createTempDirectory(cwd, 'task-')
    assert.throws(() => removeTempChild(safe, '../sibling'), /拒绝清理/)
    assert.throws(() => removeTempDirectory(root, safe), /拒绝清理/)
    assert.equal(existsSync(safe), true)
    assert.equal(readFileSync(join(sibling, 'keep.txt'), 'utf8'), 'keep')
    removeTempDirectory(cwd, safe)
  } finally {
    if (replaced && existsSync(replaced)) removeLink(replaced)
    if (existsSync(link)) removeLink(link)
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
