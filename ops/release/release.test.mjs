import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installVersion, rollbackVersion } from './install.mjs'
import { buildServerManifest, canonicalJson, digest, signingPayload, versionManifestDigest } from './manifest.mjs'
import { createWindowsInstaller, readInstallerZip } from './installer.mjs'
import { publishVersion } from './publish.mjs'
import { runCommand } from './release.mjs'
import { readPointer, readServerManifest, readState, writeServerManifest } from './store.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../verify/temp.mjs'

const commitA = 'a'.repeat(40)
const commitB = 'b'.repeat(40)

function passingStartupCheck() {
  return { command: process.execPath, args: ['-e', 'require("fs").writeFileSync("selfcheck.marker","ok")'] }
}

function failingStartupCheck() {
  return { command: process.execPath, args: ['-e', 'process.exit(3)'] }
}

function fakeGit(args) {
  const command = args.join(' ')
  if (command.startsWith('cat-file')) return ''
  if (command.startsWith('merge-base')) return ''
  if (command.startsWith('ls-tree')) return 'payload/app.txt\n'
  if (command.startsWith('diff')) return 'M\tpayload/app.txt\n'
  throw new Error(`测试里没有实现的 git 调用：${command}`)
}

function runtimeBundle(server, commitSha) {
  const directory = join(server, `.runtime-${commitSha}`)
  mkdirSync(directory, { recursive: true })
  const executable = Buffer.from('版本内容')
  writeFileSync(join(directory, 'studio-local.exe'), executable)
  writeFileSync(join(directory, 'build.json'), JSON.stringify({
    commit: commitSha,
    sha256: createHash('sha256').update(executable).digest('hex'),
  }) + '\n', 'utf8')
  return directory
}

function realGitRepo(root) {
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, windowsHide: true })
  execFileSync('git', ['config', 'user.email', 'release-test@example.invalid'], { cwd: repo, windowsHide: true })
  execFileSync('git', ['config', 'user.name', 'release-test'], { cwd: repo, windowsHide: true })
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: repo, windowsHide: true })
  writeFileSync(join(repo, 'tracked.txt'), '已提交内容\n', 'utf8')
  execFileSync('git', ['add', 'tracked.txt'], { cwd: repo, windowsHide: true })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, windowsHide: true })
  execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: repo, windowsHide: true })
  return {
    repo,
    commitSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim(),
  }
}

function fixture() {
  const root = createTempDirectory(workspaceRoot, 'release-test-')
  const server = join(root, 'server')
  const works = join(root, 'works')
  const devices = join(root, 'devices')
  const ledger = join(root, 'ledger')
  for (const path of [server, works, devices, ledger]) mkdirSync(path, { recursive: true })
  writeFileSync(join(works, 'draft.md'), '作者原稿')
  writeFileSync(join(devices, 'device.key'), '设备原件')
  writeFileSync(join(ledger, 'ledger.jsonl'), '{"usage":1}')
  return { root, server, protectedPaths: [works, devices, ledger] }
}

function publish(server, version, commitSha, options = {}) {
  return publishVersion({
    repoRoot: server,
    serverRoot: server,
    version,
    commitSha,
    git: fakeGit,
    publishedAt: '2026-12-27T00:00:00.000Z',
    startupCheck: passingStartupCheck(),
    runtimeBundleDir: options.runtimeBundleDir ?? (options.artifactPath ? undefined : runtimeBundle(server, commitSha)),
    ...options,
  })
}

test('发布写入服务端版本清单、安装包与改动范围', () => {
  const { root, server } = fixture()
  try {
    const published = publish(server, 'v0.1.0-preview.26', commitA)
    assert.equal(published.ok, true)
    assert.equal(published.version, 'v0.1.0-preview.26')
    assert.match(published.artifact_sha256, /^[0-9a-f]{64}$/)
    const { manifest, digest: serverDigest } = readServerManifest(server)
    assert.equal(manifest.entries.length, 1)
    assert.equal(manifest.entries[0].commit_sha, commitA)
    assert.equal(manifest.entries[0].artifact_sha256, published.artifact_sha256)
    assert.equal(manifest.entries[0].manifest_sha256, published.manifest_sha256)
    assert.equal(serverDigest, published.server_manifest_sha256)
    const versionManifest = JSON.parse(readFileSync(join(server, 'downloads', 'v0.1.0-preview.26', 'manifest.json'), 'utf8'))
    assert.equal(versionManifest.commit_sha, commitA)
    assert.deepEqual(versionManifest.changed_files, [{ path: 'payload/app.txt', status: 'A' }])
    assert.deepEqual(versionManifest.startup_check, passingStartupCheck())
    assert.deepEqual(manifest.entries[0].startup_check, passingStartupCheck())
    assert.equal(versionManifest.manifest_sha256, versionManifestDigest(versionManifest))
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('安装校验清单与安装包摘要，成功后切换当前版本', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    const installed = installVersion({
      serverRoot: server,
      version: 'v0.1.0-preview.26',
      clientVersion: 'v0.1.0-preview.26',
      protectedPaths,
    })
    assert.equal(installed.ok, true)
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')
    assert.equal(installed.data_preservation.unchanged, true)
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'studio-local.exe')))
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('安装包摘要不符时停止更新并保留当前可用版本', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths })
    publish(server, 'v0.1.0-preview.27', commitB)
    const artifact = join(server, 'downloads', 'v0.1.0-preview.27', '1214juben-v0.1.0-preview.27.zip')
    const bytes = readFileSync(artifact)
    const tampered = Buffer.from(bytes)
    tampered[tampered.length - 1] ^= 0xff
    writeFileSync(artifact, tampered)
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.27', clientVersion: 'v0.1.0-preview.27', protectedPaths }),
      error => error.code === 'artifact_digest_mismatch',
    )
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')
    assert.equal(readState(server).installed_version, 'v0.1.0-preview.26')
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('清单摘要被改写时停止更新', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    const manifestPath = join(server, 'manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    manifest.entries[0].artifact_sha256 = 'c'.repeat(64)
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths }),
      /清单摘要与清单内容不一致/,
    )
    assert.equal(readPointer(server, 'current'), null)
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('安装包损坏时停止更新，不改当前版本', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    const download = join(server, 'downloads', 'v0.1.0-preview.26')
    writeFileSync(join(download, '1214juben-v0.1.0-preview.26.zip'), Buffer.from('不是 zip 的内容'))
    const versionManifestPath = join(download, 'manifest.json')
    const versionManifest = JSON.parse(readFileSync(versionManifestPath, 'utf8'))
    versionManifest.artifact_sha256 = digest(readFileSync(join(download, '1214juben-v0.1.0-preview.26.zip')))
    versionManifest.manifest_sha256 = versionManifestDigest(versionManifest)
    writeFileSync(versionManifestPath, JSON.stringify(versionManifest, null, 2) + '\n', 'utf8')
    const { manifest } = readServerManifest(server)
    writeServerManifest(server, buildServerManifest([{
      ...manifest.entries[0],
      artifact_sha256: versionManifest.artifact_sha256,
      manifest_sha256: versionManifest.manifest_sha256,
    }]))
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths }),
      error => error.code === 'artifact_corrupt',
    )
    assert.equal(readPointer(server, 'current'), null)
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('客户端版本不兼容时停止更新', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA, { minClientVersion: 'v0.1.0-preview.30' })
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths }),
      error => error.code === 'incompatible_client',
    )
    assert.equal(readPointer(server, 'current'), null)
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('启动自检失败时回滚并保留当前可用版本与作品数据', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths })
    publish(server, 'v0.1.0-preview.27', commitB, { startupCheck: failingStartupCheck() })
    assert.throws(
      () => installVersion({
        serverRoot: server,
        version: 'v0.1.0-preview.27',
        clientVersion: 'v0.1.0-preview.27',
        protectedPaths,
      }),
      error => error.code === 'startup_check_failed',
    )
    const state = readState(server)
    assert.equal(state.rollback_reason, 'startup_check_failed')
    assert.equal(state.rollback_result, 'kept_current_v0.1.0-preview.26')
    assert.equal(state.data_preservation.unchanged, true)
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'studio-local.exe')))
    assert.equal(readFileSync(join(protectedPaths[0], 'draft.md'), 'utf8'), '作者原稿')
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('声明的启动自检在真实安装路径上执行，副作用可见', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    const startupCheck = passingStartupCheck()
    publish(server, 'v0.1.0-preview.26', commitA, { startupCheck })
    const { manifest } = readServerManifest(server)
    assert.deepEqual(manifest.entries[0].startup_check, startupCheck)
    const installed = installVersion({
      serverRoot: server,
      version: 'v0.1.0-preview.26',
      clientVersion: 'v0.1.0-preview.26',
      protectedPaths,
    })
    assert.equal(installed.self_check.executed, true)
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'selfcheck.marker')))
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('逐版元数据被改写时拒绝安装', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    const versionManifestPath = join(server, 'downloads', 'v0.1.0-preview.26', 'manifest.json')
    const versionManifest = JSON.parse(readFileSync(versionManifestPath, 'utf8'))
    versionManifest.commit_sha = commitB
    versionManifest.manifest_sha256 = versionManifestDigest(versionManifest)
    writeFileSync(versionManifestPath, JSON.stringify(versionManifest, null, 2) + '\n', 'utf8')
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths }),
      error => error.code === 'version_manifest_not_from_server',
    )
    assert.equal(readPointer(server, 'current'), null)
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('重装当前版本不覆盖 previous，且仍可回滚到真正的上一可用版本', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths })
    publish(server, 'v0.1.0-preview.27', commitB)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.27', clientVersion: 'v0.1.0-preview.27', protectedPaths })
    assert.equal(readPointer(server, 'previous').version, 'v0.1.0-preview.26')
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.27', clientVersion: 'v0.1.0-preview.27', protectedPaths })
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.27')
    assert.equal(readPointer(server, 'previous').version, 'v0.1.0-preview.26')
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'studio-local.exe')))
    const rolled = rollbackVersion({ serverRoot: server, reason: 'reinstall_keep_previous', protectedPaths })
    assert.equal(rolled.rolled_back_to, 'v0.1.0-preview.26')
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'studio-local.exe')))
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('正式发布命令按 --startup-check 声明执行自检并在失败时保留旧版本，且不注入替身', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    const { repo, commitSha: realCommit } = realGitRepo(root)
    const marker = join(root, 'cli-selfcheck.marker')
    runCommand(['publish', '--repo', repo, '--server', server, '--version', 'v0.1.0-preview.26', '--commit', realCommit,
      '--runtime-bundle', runtimeBundle(server, realCommit), '--startup-check', JSON.stringify(passingStartupCheck())])
    runCommand(['install', '--server', server, '--version', 'v0.1.0-preview.26', '--client', 'v0.1.0-preview.26',
      '--protected', protectedPaths.join(',')])
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'selfcheck.marker')))

    const failing = { command: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)},'ran');process.exit(5)`] }
    runCommand(['publish', '--repo', repo, '--server', server, '--version', 'v0.1.0-preview.27', '--commit', realCommit,
      '--runtime-bundle', runtimeBundle(server, realCommit), '--startup-check', JSON.stringify(failing)])
    const { manifest } = readServerManifest(server)
    assert.deepEqual(manifest.entries.find(e => e.version === 'v0.1.0-preview.27').startup_check, failing)
    let failed = false
    try {
      runCommand(['install', '--server', server, '--version', 'v0.1.0-preview.27', '--client', 'v0.1.0-preview.27',
        '--protected', protectedPaths.join(',')])
    } catch (error) {
      failed = true
      assert.equal(error.code, 'startup_check_failed')
    }
    assert.equal(failed, true, '安装自检失败必须抛错而非判成功')
    assert.ok(existsSync(marker), '自检命令确实被执行（通过副作用文件证明，不靠注入）')
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')
    assert.equal(readState(server).rollback_reason, 'startup_check_failed')
    assert.equal(readFileSync(join(protectedPaths[0], 'draft.md'), 'utf8'), '作者原稿')
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('正式发布入口拒绝未知参数 --payload，安装包只由 RuntimeBundle 生成', () => {
  const { root, server } = fixture()
  try {
    const { repo, commitSha } = realGitRepo(root)

    const foreignPayload = join(root, 'foreign-payload')
    mkdirSync(foreignPayload, { recursive: true })
    writeFileSync(join(foreignPayload, 'foreign.txt'), '未进仓库的旁路内容', 'utf8')

    assert.throws(
      () => runCommand(['publish', '--repo', repo, '--server', server, '--version', 'v0.1.0-preview.26', '--commit', commitSha,
        '--payload', foreignPayload]),
      /无法识别的参数：--payload/,
    )
    runCommand(['publish', '--repo', repo, '--server', server, '--version', 'v0.1.0-preview.26', '--commit', commitSha,
      '--runtime-bundle', runtimeBundle(server, commitSha), '--startup-check', JSON.stringify(passingStartupCheck())])
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26' })
    const payloadDir = join(server, 'versions', 'v0.1.0-preview.26', 'payload')
    assert.equal(readFileSync(join(payloadDir, 'studio-local.exe'), 'utf8'), '版本内容')
    assert.equal(existsSync(join(payloadDir, 'foreign.txt')), false, '--payload 内容不得进入安装包')
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('回滚回到上一可用版本并下架失败版本', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths })
    publish(server, 'v0.1.0-preview.27', commitB)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.27', clientVersion: 'v0.1.0-preview.27', protectedPaths })
    assert.equal(readState(server).installed_version, 'v0.1.0-preview.27')
    const result = rollbackVersion({ serverRoot: server, reason: 'install_failed', protectedPaths })
    assert.equal(result.rolled_back_to, 'v0.1.0-preview.26')
    assert.equal(result.removed_version, 'v0.1.0-preview.27')
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')
    const after = readState(server)
    assert.equal(after.rollback_reason, 'install_failed')
    assert.equal(after.rollback_result, 'rolled_back_to_v0.1.0-preview.26')
    assert.equal(after.data_preservation.unchanged, true)
    assert.equal(existsSync(join(server, 'downloads', 'v0.1.0-preview.27')), false)
    assert.deepEqual(
      readServerManifest(server).manifest.entries.map(entry => entry.version),
      ['v0.1.0-preview.26'],
    )
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('服务器保留最新发布版本与指针引用的回滚目标', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths })
    publish(server, 'v0.1.0-preview.27', commitB)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.27', clientVersion: 'v0.1.0-preview.27', protectedPaths })
    publish(server, 'v0.1.0-preview.28', commitA)
    const { manifest } = readServerManifest(server)
    assert.deepEqual(manifest.entries.map(entry => entry.version), ['v0.1.0-preview.26', 'v0.1.0-preview.27', 'v0.1.0-preview.28'])
    assert.equal(manifest.retain_count, 3)
    assert.equal(existsSync(join(server, 'downloads', 'v0.1.0-preview.26')), true)
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'studio-local.exe')))
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('发布新版本后回滚目标仍在服务器上并可回滚', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths })
    publish(server, 'v0.1.0-preview.27', commitB)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.27', clientVersion: 'v0.1.0-preview.27', protectedPaths })
    publish(server, 'v0.1.0-preview.28', commitA)
    assert.equal(readPointer(server, 'previous').version, 'v0.1.0-preview.26')
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'studio-local.exe')))
    const result = rollbackVersion({ serverRoot: server, reason: 'install_failed', protectedPaths })
    assert.equal(result.rolled_back_to, 'v0.1.0-preview.26')
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'studio-local.exe')))
    assert.equal(existsSync(join(server, 'downloads', 'v0.1.0-preview.28')), true)
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('安装包带签名信息但没有公钥时拒绝安装', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    const versionManifestPath = join(server, 'downloads', 'v0.1.0-preview.26', 'manifest.json')
    const versionManifest = JSON.parse(readFileSync(versionManifestPath, 'utf8'))
    versionManifest.signature = { algorithm: 'RSA-SHA256', key_id: 'test', value: 'AAAA' }
    versionManifest.manifest_sha256 = versionManifestDigest(versionManifest)
    writeFileSync(versionManifestPath, JSON.stringify(versionManifest, null, 2) + '\n', 'utf8')
    const { manifest } = readServerManifest(server)
    writeServerManifest(server, buildServerManifest([{
      ...manifest.entries[0],
      signature: versionManifest.signature,
      manifest_sha256: versionManifest.manifest_sha256,
    }]))
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', publicKeyPath: join(root, 'missing-public.pem'), protectedPaths }),
      error => error.code === 'signature_key_missing',
    )
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('固定提交不在 origin/main 上时停止发布', () => {
  const { root, server } = fixture()
  try {
    assert.throws(
      () => publishVersion({
        repoRoot: server,
        serverRoot: server,
        version: 'v0.1.0-preview.26',
        commitSha: commitA,
        startupCheck: passingStartupCheck(),
        git: (args) => {
          if (args[0] === 'merge-base') throw new Error('not ancestor')
          return fakeGit(args)
        },
      }),
      error => error.code === 'commit_not_on_main',
    )
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('发布未声明启动自检时拒绝发布；未知参数被拒绝；未声明自检的旧包安装如实记录 executed=false', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    assert.throws(
      () => publishVersion({
        repoRoot: server,
        serverRoot: server,
        version: 'v0.1.0-preview.26',
        commitSha: commitA,
        git: fakeGit,
      }),
      error => error.code === 'startup_check_required',
    )
    assert.throws(
      () => runCommand(['publish', '--server', server, '--version', 'v0.1.0-preview.26', '--commit', commitA,
        '--startup-chek', JSON.stringify(passingStartupCheck())]),
      /无法识别的参数：--startup-chek/,
    )
    assert.throws(
      () => runCommand(['install', '--server', server, '--version', 'v0.1.0-preview.26', '--client', 'v0.1.0-preview.26', '--extra', 'x']),
      /无法识别的参数：--extra/,
    )
    publish(server, 'v0.1.0-preview.26', commitA)
    const versionManifestPath = join(server, 'downloads', 'v0.1.0-preview.26', 'manifest.json')
    const versionManifest = JSON.parse(readFileSync(versionManifestPath, 'utf8'))
    versionManifest.startup_check = null
    versionManifest.manifest_sha256 = versionManifestDigest(versionManifest)
    writeFileSync(versionManifestPath, JSON.stringify(versionManifest, null, 2) + '\n', 'utf8')
    const { manifest } = readServerManifest(server)
    writeServerManifest(server, buildServerManifest([{
      ...manifest.entries[0],
      startup_check: null,
      manifest_sha256: versionManifest.manifest_sha256,
    }]))
    const installed = installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths })
    assert.equal(installed.ok, true)
    assert.equal(installed.self_check.executed, false)
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('重装当前版本自检失败时保留当前可用版本的项目文件与指针', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths })
    publish(server, 'v0.1.0-preview.27', commitB)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.27', clientVersion: 'v0.1.0-preview.27', protectedPaths })
    publish(server, 'v0.1.0-preview.27', commitB, { startupCheck: failingStartupCheck() })
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.27', clientVersion: 'v0.1.0-preview.27', protectedPaths }),
      error => error.code === 'startup_check_failed',
    )
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.27')
    assert.equal(readPointer(server, 'previous').version, 'v0.1.0-preview.26')
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.27', 'payload', 'studio-local.exe')),
      '重装失败不得删掉当前版本已经可用的程序文件')
    assert.equal(readFileSync(join(server, 'versions', 'v0.1.0-preview.27', 'payload', 'studio-local.exe'), 'utf8'), '版本内容')
    const state = readState(server)
    assert.equal(state.rollback_reason, 'startup_check_failed')
    assert.equal(state.rollback_result, 'kept_current_v0.1.0-preview.27')
    assert.equal(state.installed_version, 'v0.1.0-preview.27')
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('服务端清单摘要文件缺失或为空时拒绝安装', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    const digestPath = join(server, 'manifest.sha256')
    writeFileSync(digestPath, '', 'utf8')
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths }),
      /清单摘要缺失或为空/,
    )
    writeFileSync(digestPath, '   \n\n', 'utf8')
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths }),
      /清单摘要缺失或为空/,
    )
    writeFileSync(digestPath, '0'.repeat(64) + '\n', 'utf8')
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths }),
      /版本清单摘要与清单内容不一致/,
    )
    assert.equal(readPointer(server, 'current'), null)
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('回滚后 state.installed_version 同步为回滚目标；上一版本程序文件缺失时拒绝回滚', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', protectedPaths })
    publish(server, 'v0.1.0-preview.27', commitB)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.27', clientVersion: 'v0.1.0-preview.27', protectedPaths })
    assert.equal(readState(server).installed_version, 'v0.1.0-preview.27')
    const rolled = rollbackVersion({ serverRoot: server, reason: 'install_failed', protectedPaths })
    assert.equal(rolled.rolled_back_to, 'v0.1.0-preview.26')
    assert.equal(readState(server).installed_version, 'v0.1.0-preview.26')
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')

    publish(server, 'v0.1.0-preview.28', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.28', clientVersion: 'v0.1.0-preview.28', protectedPaths })
    assert.equal(readPointer(server, 'previous').version, 'v0.1.0-preview.26')
    const previousPayload = join(server, 'versions', 'v0.1.0-preview.26', 'payload')
    execFileSync(process.execPath, ['-e', `require('fs').rmSync(${JSON.stringify(previousPayload)},{recursive:true,force:true})`], { windowsHide: true })
    assert.throws(
      () => rollbackVersion({ serverRoot: server, reason: 'install_failed', protectedPaths }),
      error => error.code === 'previous_payload_missing',
    )
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.28')
    assert.equal(readState(server).installed_version, 'v0.1.0-preview.28')
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('预发布序号按数字自然排序：preview.10 可在 preview.9 之后发布', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.9', commitA)
    installVersion({ serverRoot: server, version: 'v0.1.0-preview.9', clientVersion: 'v0.1.0-preview.9', protectedPaths })
    const published = publish(server, 'v0.1.0-preview.10', commitB)
    assert.equal(published.ok, true)
    const { manifest } = readServerManifest(server)
    assert.deepEqual(manifest.entries.map(entry => entry.version), ['v0.1.0-preview.9', 'v0.1.0-preview.10'])
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.9')
    assert.throws(() => publish(server, 'v0.1.0-preview.8', commitA), error => error.code === 'version_not_newest')
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('带真实签名时逐版元数据摘要与服务端清单绑定、签名校验可同时通过', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    publish(server, 'v0.1.0-preview.26', commitA)
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const publicKeyPath = join(root, 'release-public.pem')
    writeFileSync(publicKeyPath, publicKey.export({ type: 'spki', format: 'pem' }), 'utf8')
    const versionManifestPath = join(server, 'downloads', 'v0.1.0-preview.26', 'manifest.json')
    const versionManifest = JSON.parse(readFileSync(versionManifestPath, 'utf8'))
    const payloadBytes = Buffer.from(canonicalJson(signingPayload({ ...versionManifest, manifest_sha256: versionManifestDigest(versionManifest) })), 'utf8')
    const signer = createSign('RSA-SHA256')
    signer.update(payloadBytes)
    versionManifest.signature = { algorithm: 'RSA-SHA256', key_id: 'test-key', value: signer.sign(privateKey, 'base64') }
    versionManifest.manifest_sha256 = versionManifestDigest(versionManifest)
    writeFileSync(versionManifestPath, JSON.stringify(versionManifest, null, 2) + '\n', 'utf8')
    const { manifest } = readServerManifest(server)
    writeServerManifest(server, buildServerManifest([{
      ...manifest.entries[0],
      signature: versionManifest.signature,
      manifest_sha256: versionManifest.manifest_sha256,
    }]))
    const installed = installVersion({
      serverRoot: server,
      version: 'v0.1.0-preview.26',
      clientVersion: 'v0.1.0-preview.26',
      publicKeyPath,
      protectedPaths,
    })
    assert.equal(installed.signature, 'signature_valid')
    assert.equal(readPointer(server, 'current').version, 'v0.1.0-preview.26')

    versionManifest.signature.value = Buffer.from('篡改后的签名').toString('base64')
    versionManifest.manifest_sha256 = versionManifestDigest(versionManifest)
    writeFileSync(versionManifestPath, JSON.stringify(versionManifest, null, 2) + '\n', 'utf8')
    writeServerManifest(server, buildServerManifest([{
      ...manifest.entries[0],
      signature: versionManifest.signature,
      manifest_sha256: versionManifest.manifest_sha256,
    }]))
    assert.throws(
      () => installVersion({ serverRoot: server, version: 'v0.1.0-preview.26', clientVersion: 'v0.1.0-preview.26', publicKeyPath, protectedPaths }),
      error => error.code === 'signature_invalid',
    )
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('RuntimeBundle 的提交与程序摘要绑定不符时拒绝发布', () => {
  const { root, server } = fixture()
  try {
    const bundle = runtimeBundle(server, commitB)
    assert.throws(
      () => publish(server, 'v0.1.0-preview.26', commitA, { runtimeBundleDir: bundle }),
      error => error.code === 'build_commit_mismatch',
    )
    const matching = runtimeBundle(server, commitA)
    const buildPath = join(matching, 'build.json')
    const build = JSON.parse(readFileSync(buildPath, 'utf8'))
    build.sha256 = '0'.repeat(64)
    writeFileSync(buildPath, JSON.stringify(build) + '\n', 'utf8')
    assert.throws(
      () => publish(server, 'v0.1.0-preview.26', commitA, { runtimeBundleDir: matching }),
      error => error.code === 'build_sha256_mismatch',
    )
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})

test('发布从 RuntimeBundle 构建可校验的正式 Windows 安装器并支持签名', () => {
  const { root, server, protectedPaths } = fixture()
  try {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const privatePath = join(root, 'temporary-release-key.pem')
    const publicPath = join(root, 'temporary-release-public.pem')
    writeFileSync(privatePath, privateKey.export({ type: 'pkcs8', format: 'pem' }), 'utf8')
    writeFileSync(publicPath, publicKey.export({ type: 'spki', format: 'pem' }), 'utf8')
    const bundle = runtimeBundle(server, commitA)
    const built = createWindowsInstaller({
      runtimeBundleDir: bundle,
      version: 'v0.1.0-preview.26',
      commitSha: commitA,
      templateDir: join(workspaceRoot, 'ops', 'release', 'installer-template'),
    })
    assert.equal(readInstallerZip(built.bytes, { version: 'v0.1.0-preview.26', commitSha: commitA }).ok, true)
    const artifactPath = join(root, 'candidate-setup.zip')
    writeFileSync(artifactPath, built.bytes)
    const published = publish(server, 'v0.1.0-preview.26', commitA, {
      artifactPath,
      signingKeyPath: privatePath,
    })
    assert.equal(published.signature.algorithm, 'RSA-SHA256')
    const installed = installVersion({
      serverRoot: server,
      version: 'v0.1.0-preview.26',
      clientVersion: 'v0.1.0-preview.26',
      publicKeyPath: publicPath,
      protectedPaths,
    })
    assert.equal(installed.signature, 'signature_valid')
    assert.ok(existsSync(join(server, 'versions', 'v0.1.0-preview.26', 'payload', 'studio-local.exe')))
  } finally {
    removeTempDirectory(workspaceRoot, root)
  }
})
