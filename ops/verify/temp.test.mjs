import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runCheck, root } from './check.mjs'
import { controlledPreviewDirectory, createTempDirectory, deliverTempDirectory, removeTempDirectory } from './temp.mjs'
import { verifyPortable } from './portable.mjs'

const fixture = () => createTempDirectory(root, 'temp-test-')
const linkType = process.platform === 'win32' ? 'junction' : 'dir'
const removeLink = path => process.platform === 'win32' ? rmdirSync(path) : unlinkSync(path)
const removeFixtureLink = path => {
  if (path && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) removeLink(path)
}

function runPreviewCleanup(env) {
  const script = join(root, 'ops/verify/cleanup-preview.ps1')
  let missing
  for (const command of ['powershell', 'pwsh']) {
    const result = spawnSync(command, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
    ], {
      cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 15000,
    })
    if (result.error?.code === 'ENOENT') { missing = result.error; continue }
    return result
  }
  throw missing
}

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

test('普通 check 受控目标校验失败时仍回收本轮临时目录', () => {
  const cwd = fixture()
  try {
    const tmp = join(cwd, 'tmp')
    const work = join(tmp, 'ci-0123456789ab')
    const target = join(work, 'out')
    mkdirSync(work, { recursive: true })
    writeFileSync(target, 'not a directory')
    const calls = []
    assert.throws(
      () => runCheck({
        cwd,
        runCommand: (...args) => { calls.push(args) },
        env: { ...process.env, CARGO_TARGET_DIR: target },
      }),
      /受控 Cargo 目标不是普通目录/,
    )
    assert.deepEqual(calls, [])
    assert.deepEqual(readdirSync(tmp), ['ci-0123456789ab'])
    assert.equal(readFileSync(target, 'utf8'), 'not a directory')
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('受控预览目录只接受本次 target/preview-，拒绝其他目录和链接父级', () => {
  const cwd = fixture()
  let link
  try {
    const target = join(cwd, 'target')
    const preview = join(target, 'preview-123-1')
    mkdirSync(preview, { recursive: true })
    assert.equal(controlledPreviewDirectory(cwd, preview, '123', '1'), preview)
    assert.throws(() => controlledPreviewDirectory(cwd, preview, undefined, '1'), /运行编号/)
    assert.throws(() => controlledPreviewDirectory(cwd, preview, '123', undefined), /运行编号/)
    assert.throws(() => controlledPreviewDirectory(cwd, join(cwd, 'tmp'), '123', '1'), /预览目录必须是/)
    assert.throws(() => controlledPreviewDirectory(cwd, join(target, 'preview-123-2'), '123', '1'), /预览目录必须是/)

    rmSync(target, { recursive: true, force: true })
    const outside = join(cwd, 'outside')
    const outsidePreview = join(outside, 'preview-123-1')
    mkdirSync(outsidePreview, { recursive: true })
    writeFileSync(join(outsidePreview, 'keep.txt'), 'outside')
    link = target
    symlinkSync(outside, link, linkType)
    assert.throws(() => controlledPreviewDirectory(cwd, preview, '123', '1'), /普通目录/)
    assert.equal(readFileSync(join(outsidePreview, 'keep.txt'), 'utf8'), 'outside')
    removeLink(link)
    link = null

    mkdirSync(target)
    link = preview
    symlinkSync(outsidePreview, link, linkType)
    assert.throws(() => controlledPreviewDirectory(cwd, preview, '123', '1'), /普通目录/)
    assert.equal(readFileSync(join(outsidePreview, 'keep.txt'), 'utf8'), 'outside')
    removeLink(link)
    link = null
  } finally {
    removeFixtureLink(link)
    removeTempDirectory(root, cwd)
  }
})

test('writing 入口在加载外部目录依赖和写入前拒绝非受控目录', () => {
  const cwd = fixture()
  try {
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'fixture', private: true }))
    const moduleDir = join(cwd, 'node_modules', 'playwright-core')
    mkdirSync(moduleDir, { recursive: true })
    writeFileSync(join(moduleDir, 'package.json'), JSON.stringify({ name: 'playwright-core', main: 'index.js' }))
    writeFileSync(join(moduleDir, 'index.js'),
      "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'loaded.txt'), 'loaded')\n")
    const result = spawnSync(process.execPath, ['tests/journeys/writing.mjs', cwd], {
      cwd: root,
      env: { ...process.env, GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1' },
      encoding: 'utf8', windowsHide: true, timeout: 10000,
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /预览目录必须是/)
    assert.equal(existsSync(join(moduleDir, 'loaded.txt')), false)
    assert.deepEqual(readdirSync(cwd).sort(), ['node_modules', 'package.json'])
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('独立长篇样本只用 temp.mjs 的仓内 tmp 目录并拒绝外部临时目录参数', () => {
  const cwd = fixture()
  const script = join(root, 'tests/journeys/long-story.mjs')
  try {
    const rejected = join(cwd, 'scratch')
    const extra = spawnSync(process.execPath, [script, join(cwd, 'missing-bin'), rejected], {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
    })
    assert.notEqual(extra.status, 0)
    assert.match(extra.stderr, /只接受作品库程序/)
    assert.doesNotMatch(extra.stderr, /MODULE_NOT_FOUND|Cannot find module/)
    assert.equal(existsSync(rejected), false)
    assert.deepEqual(readdirSync(cwd), [])

    const standalone = spawnSync(process.execPath, [script, join(cwd, 'missing-bin')], {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
    })
    assert.notEqual(standalone.status, 0)
    assert.match(standalone.stderr, /ENOENT/)
    assert.match(standalone.stderr, /missing-bin/)
    assert.doesNotMatch(standalone.stderr, /MODULE_NOT_FOUND|Cannot find module/)
    assert.equal(existsSync(join(cwd, 'tmp')), false)
    assert.deepEqual(readdirSync(cwd), [])
  } finally {
    removeTempDirectory(root, cwd)
  }
})

test('Windows 截图与程序上传只在显式取件且各原条件满足时执行，清理只按归属不依赖取件', () => {
  const workflow = readFileSync(join(root, '.github/workflows/check.yml'), 'utf8')
  const screenshots = workflow.indexOf('name: studio-screens-')
  assert.ok(screenshots > 0)
  const uploadEnd = workflow.indexOf('\n      - ', screenshots)
  const upload = workflow.slice(workflow.lastIndexOf('      - uses:', screenshots), uploadEnd < 0 ? undefined : uploadEnd)
  assert.match(upload, /if: \$\{\{ inputs\.deliver == true && !cancelled\(\) && env\.PREVIEW_OWNER != '' \}\}/)
  assert.match(upload, /if-no-files-found: error/)
  const program = workflow.indexOf('name: studio-local-${{ inputs.commit }}')
  assert.ok(program > screenshots)
  const programEnd = workflow.indexOf('\n      - ', program)
  const programUpload = workflow.slice(workflow.lastIndexOf('      - uses:', program), programEnd < 0 ? undefined : programEnd)
  assert.match(programUpload, /if: \$\{\{ inputs\.deliver == true && success\(\) \}\}/)
  assert.match(programUpload, /if-no-files-found: error/)
  const cleanup = workflow.indexOf('- name: 清理本次预览副本')
  assert.ok(cleanup > 0)
  const end = workflow.indexOf('\n      - ', cleanup + 1)
  const block = workflow.slice(cleanup, end < 0 ? undefined : end)
  assert.match(block, /if: \$\{\{ always\(\) && env\.PREVIEW_OWNER != '' \}\}/)
  assert.doesNotMatch(block, /deliver/)
  assert.match(block, /run: \.\/ops\/verify\/cleanup-preview\.ps1/)
})

test('Windows 预览清理只删本次归属目录，旧目录、替换目录和链接保留', { skip: process.platform !== 'win32' }, () => {
  const fixtures = []
  const links = []
  const make = () => {
    const cwd = fixture()
    fixtures.push(cwd)
    const env = { ...process.env }
    for (const key of ['PREVIEW_OWNER', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_WORKSPACE']) delete env[key]
    Object.assign(env, { GITHUB_WORKSPACE: cwd, GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1' })
    return { cwd, env }
  }
  const addLink = (from, to) => {
    symlinkSync(to, from, 'junction')
    links.push(from)
  }
  const owner = 'a'.repeat(32)
  try {
    {
      const { cwd, env } = make()
      const preview = join(cwd, 'target', 'preview-123-1')
      mkdirSync(preview, { recursive: true })
      writeFileSync(join(preview, 'old.txt'), 'old')
      mkdirSync(join(cwd, 'tmp'))
      const legacy = join(cwd, 'tmp', 'preview-created-123-1')
      writeFileSync(legacy, 'target\\preview-123-1')
      const result = runPreviewCleanup(env)
      assert.equal(result.status, 0, result.stderr)
      assert.equal(readFileSync(join(preview, 'old.txt'), 'utf8'), 'old')
      assert.equal(readFileSync(legacy, 'utf8'), 'target\\preview-123-1')
    }
    {
      const { cwd, env } = make()
      const target = join(cwd, 'target')
      const preview = join(target, 'preview-123-1')
      mkdirSync(preview, { recursive: true })
      writeFileSync(join(preview, '.preview-owner'), owner)
      writeFileSync(join(preview, 'studio-local.exe'), 'binary')
      writeFileSync(join(cwd, 'sibling.txt'), 'keep')
      const result = runPreviewCleanup({ ...env, PREVIEW_OWNER: owner })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(existsSync(preview), false)
      assert.equal(readFileSync(join(cwd, 'sibling.txt'), 'utf8'), 'keep')
    }
    {
      const { cwd, env } = make()
      const preview = join(cwd, 'target', 'preview-123-1')
      mkdirSync(preview, { recursive: true })
      writeFileSync(join(preview, 'victim.txt'), 'victim')
      let result = runPreviewCleanup({ ...env, PREVIEW_OWNER: owner })
      assert.notEqual(result.status, 0)
      assert.equal(readFileSync(join(preview, 'victim.txt'), 'utf8'), 'victim')
      writeFileSync(join(preview, '.preview-owner'), 'b'.repeat(32))
      result = runPreviewCleanup({ ...env, PREVIEW_OWNER: owner })
      assert.notEqual(result.status, 0)
      assert.equal(readFileSync(join(preview, 'victim.txt'), 'utf8'), 'victim')
    }
    {
      const { cwd, env } = make()
      for (const [name, runId, attempt] of [
        ['victim-1', 'a\\..\\..\\victim', '1'],
        ['victim', '123', '1\\..\\..\\victim'],
      ]) {
        const victim = join(cwd, name)
        mkdirSync(victim, { recursive: true })
        writeFileSync(join(victim, '.preview-owner'), owner)
        writeFileSync(join(victim, 'victim.txt'), 'traversal')
        const result = runPreviewCleanup({
          ...env, PREVIEW_OWNER: owner, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt,
        })
        assert.notEqual(result.status, 0)
        assert.equal(readFileSync(join(victim, 'victim.txt'), 'utf8'), 'traversal')
      }
    }
    {
      const { cwd, env } = make()
      const outside = join(cwd, 'outside')
      const victim = join(outside, 'preview-123-1')
      mkdirSync(victim, { recursive: true })
      writeFileSync(join(victim, '.preview-owner'), owner)
      writeFileSync(join(victim, 'victim.txt'), 'linked')
      addLink(join(cwd, 'target'), outside)
      const result = runPreviewCleanup({ ...env, PREVIEW_OWNER: owner })
      assert.notEqual(result.status, 0)
      assert.equal(readFileSync(join(victim, 'victim.txt'), 'utf8'), 'linked')
    }
    {
      const { cwd, env } = make()
      const outside = join(cwd, 'outside-preview')
      mkdirSync(outside, { recursive: true })
      writeFileSync(join(outside, '.preview-owner'), owner)
      writeFileSync(join(outside, 'victim.txt'), 'linked-preview')
      mkdirSync(join(cwd, 'target'))
      addLink(join(cwd, 'target', 'preview-123-1'), outside)
      const result = runPreviewCleanup({ ...env, PREVIEW_OWNER: owner })
      assert.notEqual(result.status, 0)
      assert.equal(readFileSync(join(outside, 'victim.txt'), 'utf8'), 'linked-preview')
    }
  } finally {
    for (const link of links) removeFixtureLink(link)
    for (const cwd of fixtures) removeTempDirectory(root, cwd)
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
    removeFixtureLink(replaced)
    removeFixtureLink(link)
    removeTempDirectory(root, cwd)
  }
})

test('样本链接清理只认仍是链接的项，同名普通目录保留', () => {
  const cwd = fixture()
  try {
    const target = join(cwd, 'target')
    const link = join(cwd, 'link')
    const plain = join(cwd, 'plain')
    mkdirSync(target)
    mkdirSync(plain)
    symlinkSync(target, link, linkType)
    removeFixtureLink(join(cwd, 'missing'))
    removeFixtureLink(plain)
    removeFixtureLink(link)
    assert.equal(lstatSync(plain).isDirectory(), true)
    assert.equal(lstatSync(plain).isSymbolicLink(), false)
    assert.equal(existsSync(link), false)
    assert.equal(lstatSync(target).isDirectory(), true)
  } finally {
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
