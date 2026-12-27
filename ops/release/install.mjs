import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildServerManifest,
  checkCompatibility,
  digest,
  findEntry,
  retainedVersions,
  versionManifestDigest,
  verifyServerEntryBinding,
  verifySignature,
} from './manifest.mjs'
import {
  ensureServerRoot,
  insideRoot,
  listDirectoryNames,
  readPointer,
  readServerManifest,
  readState,
  removeVersion,
  serverLayout,
  writePointer,
  writeServerManifest,
  writeState,
} from './store.mjs'
import { installerPayload } from './installer.mjs'

const defaultPublicKeyPath = join(fileURLToPath(new URL('.', import.meta.url)), 'release-signing-public.pub')

function fail(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

export function fileDigest(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function auditProtectedPaths(paths = []) {
  const snapshot = []
  for (const path of paths) {
    if (!existsSync(path)) {
      snapshot.push({ path, exists: false, files: 0 })
      continue
    }
    const files = readdirSync(path, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath ?? entry.path, entry.name))
      .sort()
    snapshot.push({ path, exists: true, files: files.length, names: files.map(file => file.slice(path.length)) })
  }
  return snapshot
}

export function sameProtectedSnapshot(before, after) {
  if (before.length !== after.length) return false
  return before.every((entry, index) => JSON.stringify(entry) === JSON.stringify(after[index]))
}

function writePayload(targetDir, files) {
  rmSync(targetDir, { recursive: true, force: true })
  mkdirSync(targetDir, { recursive: true })
  for (const file of files) {
    const target = join(targetDir, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.bytes)
  }
}

function declaredSelfCheck(entry, payloadDir) {
  if (!entry.startup_check) return { executed: false, detail: '该版本未声明启动自检' }
  const { command, args = [] } = entry.startup_check
  const result = spawnSync(command, args, { cwd: payloadDir, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) {
    throw fail('startup_check_failed', `启动自检未通过：${command} ${args.join(' ')}（退出码 ${result.status}）`)
  }
  return { executed: true, detail: `启动自检通过：${command} ${args.join(' ')}` }
}

export function installVersion({
  serverRoot,
  version,
  artifactPath,
  clientVersion,
  publicKeyPath = defaultPublicKeyPath,
  protectedPaths = [],
  runSelfCheck = declaredSelfCheck,
  now = () => new Date().toISOString(),
} = {}) {
  const layout = ensureServerRoot(serverRoot)
  const before = auditProtectedPaths(protectedPaths)
  const { manifest } = readServerManifest(serverRoot)
  const entry = findEntry(manifest, version)
  const artifact = artifactPath ?? insideRoot(layout.root, 'downloads', entry.version, entry.artifact_name)
  if (!existsSync(artifact) || !statSync(artifact).isFile()) {
    throw fail('artifact_missing', `安装包缺失：${artifact}`)
  }
  const actual = fileDigest(artifact)
  if (actual !== entry.artifact_sha256) {
    throw fail('artifact_digest_mismatch', `安装包 SHA256 不符：清单 ${entry.artifact_sha256}，实际 ${actual}`)
  }
  const versionManifestPath = insideRoot(layout.root, 'downloads', entry.version, 'manifest.json')
  if (!existsSync(versionManifestPath)) {
    throw fail('version_manifest_missing', `版本 ${entry.version} 的元数据缺失，停止更新。`)
  }
  const versionManifest = JSON.parse(readFileSync(versionManifestPath, 'utf8'))
  if (versionManifest.manifest_sha256 && versionManifest.manifest_sha256 !== versionManifestDigest(versionManifest)) {
    throw fail('version_manifest_digest_mismatch', `版本 ${entry.version} 的元数据摘要与内容不一致，停止更新。`)
  }
  if (!entry.manifest_sha256 || versionManifestDigest(versionManifest) !== entry.manifest_sha256) {
    throw fail('version_manifest_not_from_server', `版本 ${entry.version} 的元数据与服务端清单摘要不一致，停止更新。`)
  }
  const signature = verifySignature({ manifest: versionManifest, signature: entry.signature, publicKeyPath })
  if (!signature.ok) throw fail(signature.code, signature.detail)
  const binding = verifyServerEntryBinding(entry, versionManifest)
  if (!binding.ok) throw fail(binding.code, binding.detail)
  const compatibility = checkCompatibility(entry, clientVersion)
  if (!compatibility.ok) throw fail(compatibility.code, compatibility.detail)

  const payloadDir = insideRoot(layout.root, 'versions', entry.version, 'payload')
  const stagingDir = insideRoot(layout.root, 'versions', entry.version, 'payload.staging')
  const backupDir = insideRoot(layout.root, 'versions', entry.version, 'payload.previous')
  let payload
  try {
    payload = installerPayload(readFileSync(artifact), { version: entry.version, commitSha: entry.commit_sha })
  } catch (error) {
    throw fail(error?.code ?? 'artifact_corrupt', `安装包校验失败：${error instanceof Error ? error.message : error}`)
  }
  try {
    writePayload(stagingDir, payload.files)
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true })
    throw fail('install_failed', `安装写入失败：${error instanceof Error ? error.message : error}`)
  }

  let selfCheck
  try {
    selfCheck = runSelfCheck(entry, stagingDir)
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true })
    const current = readPointer(serverRoot, 'current')
    const after = auditProtectedPaths(protectedPaths)
    writeState(serverRoot, {
      ...readState(serverRoot),
      rollback_reason: 'startup_check_failed',
      rollback_result: current ? `kept_current_${current.version}` : 'no_current_version',
      failed_version: entry.version,
      updated_at: now(),
      data_preservation: { checked: before.length, unchanged: sameProtectedSnapshot(before, after) },
    })
    throw fail('startup_check_failed', error instanceof Error ? error.message : String(error))
  }
  try {
    rmSync(backupDir, { recursive: true, force: true })
    if (existsSync(payloadDir)) renameSync(payloadDir, backupDir)
    renameSync(stagingDir, payloadDir)
    rmSync(backupDir, { recursive: true, force: true })
  } catch (error) {
    try {
      if (!existsSync(payloadDir) && existsSync(backupDir)) renameSync(backupDir, payloadDir)
    } catch {}
    rmSync(stagingDir, { recursive: true, force: true })
    throw fail('install_failed', `安装替换程序文件失败：${error instanceof Error ? error.message : error}`)
  }

  const current = readPointer(serverRoot, 'current')
  const previous = readPointer(serverRoot, 'previous')
  // 重装同一版本不改变 current，因此不得把 previous 改写成 current 自身；只有真正切换版本才前移指针。
  const switchingVersion = !current || current.version !== entry.version
  if (switchingVersion) {
    writePointer(serverRoot, 'previous', current ? { version: current.version, installed_at: current.installed_at } : null)
  }
  writePointer(serverRoot, 'current', { version: entry.version, installed_at: now() })
  const newestPublished = manifest.entries.at(-1)?.version ?? null
  const retainedPrevious = switchingVersion ? current?.version ?? null : previous?.version ?? null
  const keep = retainedVersions({
    newestPublished,
    current: entry.version,
    previous: retainedPrevious,
  })
  for (const name of listDirectoryNames(layout.versions)) {
    if (!keep.includes(name)) removeVersion(serverRoot, name, { downloads: false })
  }
  for (const name of listDirectoryNames(layout.downloads)) {
    if (!keep.includes(name)) removeVersion(serverRoot, name, { versions: false })
  }
  const next = buildServerManifest(manifest.entries.filter(item => keep.includes(item.version)))
  writeServerManifest(serverRoot, next)
  const after = auditProtectedPaths(protectedPaths)
  writeState(serverRoot, {
    ...readState(serverRoot),
    rollback_reason: null,
    rollback_result: null,
    installed_version: entry.version,
    updated_at: now(),
    data_preservation: { checked: before.length, unchanged: sameProtectedSnapshot(before, after) },
  })
  return {
    ok: true,
    version: entry.version,
    previous: current?.version ?? null,
    retained: keep,
    manifest_sha256: entry.manifest_sha256,
    artifact_sha256: actual,
    signature: signature.code,
    self_check: selfCheck,
    data_preservation: { checked: before.length, unchanged: sameProtectedSnapshot(before, after) },
  }
}

export function rollbackVersion({
  serverRoot,
  reason = 'manual_rollback',
  protectedPaths = [],
  now = () => new Date().toISOString(),
} = {}) {
  const layout = ensureServerRoot(serverRoot)
  const before = auditProtectedPaths(protectedPaths)
  const current = readPointer(serverRoot, 'current')
  const previous = readPointer(serverRoot, 'previous')
  if (!previous) throw fail('no_previous_version', '没有可回滚的上一版本')
  if (current && current.version === previous.version) {
    throw fail('no_previous_version', '当前版本与上一版本相同，没有可回滚的目标')
  }
  const previousPayload = insideRoot(layout.root, 'versions', previous.version, 'payload')
  if (!existsSync(previousPayload) || !statSync(previousPayload).isDirectory()) {
    throw fail('previous_payload_missing', `上一版本 ${previous.version} 的程序文件不存在，停止回滚。`)
  }
  writePointer(serverRoot, 'current', { version: previous.version, installed_at: now() })
  writePointer(serverRoot, 'previous', null)
  const failed = current?.version ?? null
  const { manifest } = readServerManifest(serverRoot)
  const newestPublished = manifest.entries.at(-1)?.version ?? null
  const keep = retainedVersions({ newestPublished, current: previous.version, previous: null })
    .filter(version => version !== failed)
  if (failed) removeVersion(serverRoot, failed)
  for (const name of listDirectoryNames(layout.versions)) {
    if (!keep.includes(name)) removeVersion(serverRoot, name, { downloads: false })
  }
  for (const name of listDirectoryNames(layout.downloads)) {
    if (!keep.includes(name)) removeVersion(serverRoot, name, { versions: false })
  }
  writeServerManifest(serverRoot, buildServerManifest(manifest.entries.filter(item => keep.includes(item.version))))
  const after = auditProtectedPaths(protectedPaths)
  const state = {
    ...readState(serverRoot),
    rollback_reason: reason,
    rollback_result: `rolled_back_to_${previous.version}`,
    failed_version: failed,
    installed_version: previous.version,
    updated_at: now(),
    data_preservation: { checked: before.length, unchanged: sameProtectedSnapshot(before, after) },
  }
  writeState(serverRoot, state)
  return {
    ok: true,
    rolled_back_to: previous.version,
    removed_version: failed,
    data_preservation: state.data_preservation,
  }
}
