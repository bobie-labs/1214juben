import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey, createSign } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildServerManifest,
  buildVersionManifest,
  canonicalJson,
  compareVersions,
  parseVersion,
  retainedVersions,
  sortVersions,
  signingPayload,
  versionManifestDigest,
} from './manifest.mjs'
import { createWindowsInstaller, validateInstallerZip } from './installer.mjs'

const defaultInstallerTemplateDir = join(dirname(fileURLToPath(import.meta.url)), 'installer-template')
import {
  ensureServerRoot,
  insideRoot,
  listDirectoryNames,
  readPointer,
  readServerManifest,
  removeVersion,
  serverLayout,
  writeServerManifest,
} from './store.mjs'
import { writeZip } from './zip.mjs'

function fail(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function defaultGit(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

export function changedScope({ repoRoot, commitSha, previousCommit, git = defaultGit }) {
  if (!previousCommit) {
    const files = git(['ls-tree', '-r', '--name-only', commitSha], repoRoot).split('\n').filter(Boolean)
    return files.map(path => ({ path, status: 'A' }))
  }
  const output = git(['diff', '--name-status', `${previousCommit}..${commitSha}`], repoRoot)
  return output.split('\n').filter(Boolean).map(line => {
    const [status, ...rest] = line.split('\t')
    return { path: rest[rest.length - 1], status }
  })
}

export function publishVersion({
  repoRoot,
  serverRoot,
  version,
  commitSha,
  minClientVersion,
  compatibleClientVersions,
  publishedAt = new Date().toISOString(),
  startupCheck,
  artifactPath,
  runtimeBundleDir,
  installerTemplateDir,
  signingKeyPath,
  signingKeyId,
  git = defaultGit,
} = {}) {
  const layout = ensureServerRoot(serverRoot)
  const normalized = parseVersion(version).raw
  if (!startupCheck || typeof startupCheck.command !== 'string' || !startupCheck.command ||
      (startupCheck.args !== undefined && !Array.isArray(startupCheck.args))) {
    throw fail('startup_check_required', '发布新版本必须声明启动自检：{ command, args? }，停止发布。')
  }
  if (typeof commitSha !== 'string' || !/^[0-9a-f]{40}$/.test(commitSha)) {
    throw fail('invalid_commit', `固定提交无效：${commitSha}`)
  }
  try {
    git(['cat-file', '-e', `${commitSha}^{commit}`], repoRoot)
  } catch (error) {
    throw fail('unknown_commit', `固定提交在仓库中不存在：${commitSha}`)
  }
  try {
    git(['merge-base', '--is-ancestor', commitSha, 'origin/main'], repoRoot)
  } catch (error) {
    throw fail('commit_not_on_main', `固定提交不在 origin/main 上，停止发布：${commitSha}`)
  }

  const existing = existsSync(layout.manifest)
    ? readServerManifest(serverRoot).manifest
    : buildServerManifest([])
  const newestExisting = sortVersions(existing.entries.map(entry => entry.version)).at(-1) ?? null
  if (newestExisting && compareVersions(normalized, newestExisting) < 0) {
    throw fail('version_not_newest', `只允许发布不早于 ${newestExisting} 的版本，停止发布：${normalized}`)
  }

  if (artifactPath !== undefined && runtimeBundleDir !== undefined) {
    throw fail('artifact_ambiguous', '只能提供 --artifact 或 --runtime-bundle 其中一个')
  }
  if (typeof artifactPath !== 'string' && typeof runtimeBundleDir !== 'string') {
    throw fail('runtime_bundle_required', '发布必须提供真实安装器 --artifact <path> 或 RuntimeBundle --runtime-bundle <dir>')
  }

  const artifactName = `1214juben-${normalized}.zip`
  const downloadDir = insideRoot(layout.root, 'downloads', normalized)
  mkdirSync(downloadDir, { recursive: true })
  const outputArtifactPath = join(downloadDir, artifactName)
  let artifactBytes
  if (typeof runtimeBundleDir === 'string') {
    try {
      artifactBytes = createWindowsInstaller({
        runtimeBundleDir,
        version: normalized,
        commitSha,
        templateDir: installerTemplateDir ?? defaultInstallerTemplateDir,
      }).bytes
    } catch (error) {
      throw fail(error?.code ?? 'artifact_invalid', error instanceof Error ? error.message : String(error))
    }
  } else {
    const sourceArtifact = artifactPath
    if (!existsSync(sourceArtifact)) throw fail('artifact_missing', `安装器不存在：${sourceArtifact}`)
    artifactBytes = readFileSync(sourceArtifact)
    try {
      validateInstallerZip(artifactBytes, { version: normalized, commitSha })
    } catch (error) {
      throw fail(error?.code ?? 'artifact_invalid', error instanceof Error ? error.message : String(error))
    }
  }
  writeFileSync(outputArtifactPath, artifactBytes)
  const artifactSha256 = createHash('sha256').update(artifactBytes).digest('hex')

  const previousEntry = existing.entries.find(entry => entry.version === normalized)
  const previousCommit = previousEntry?.commit_sha ?? null
  const scope = changedScope({ repoRoot, commitSha, previousCommit, git })
  const versionManifest = buildVersionManifest({
    version: normalized,
    commitSha,
    artifactName,
    artifactSha256,
    minClientVersion,
    compatibleClientVersions,
    publishedAt,
    changedFiles: scope,
    startupCheck,
  })
  if (signingKeyPath !== undefined) {
    if (typeof signingKeyPath !== 'string' || !signingKeyPath || !existsSync(signingKeyPath)) {
      throw fail('signing_key_missing', `签名私钥不存在或不可读：${signingKeyPath}`)
    }
    try {
      const privateKeyBytes = readFileSync(signingKeyPath)
      const privateKey = createPrivateKey(privateKeyBytes)
      const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' })
      const keyId = typeof signingKeyId === 'string' && signingKeyId
        ? signingKeyId
        : createHash('sha256').update(publicKey).digest('hex').slice(0, 16)
      const signer = createSign('RSA-SHA256')
      signer.update(Buffer.from(canonicalJson(signingPayload(versionManifest)), 'utf8'))
      versionManifest.signature = {
        algorithm: 'RSA-SHA256',
        key_id: keyId,
        value: signer.sign(privateKey, 'base64'),
      }
      versionManifest.manifest_sha256 = versionManifestDigest(versionManifest)
    } catch (error) {
      throw fail('signing_failed', `版本清单签名失败：${error instanceof Error ? error.message : error}`)
    }
  }
  writeFileSync(join(downloadDir, 'manifest.json'), JSON.stringify(versionManifest, null, 2) + '\n', 'utf8')

  const entries = existing.entries.filter(entry => entry.version !== normalized)
  entries.push({
    version: normalized,
    commit_sha: versionManifest.commit_sha,
    artifact_name: versionManifest.artifact_name,
    artifact_sha256: versionManifest.artifact_sha256,
    manifest_sha256: versionManifest.manifest_sha256,
    min_client_version: versionManifest.min_client_version,
    compatible_client_versions: versionManifest.compatible_client_versions,
    published_at: versionManifest.published_at,
    signature: versionManifest.signature,
    startup_check: versionManifest.startup_check ?? null,
  })
  const current = readPointer(serverRoot, 'current')
  const previous = readPointer(serverRoot, 'previous')
  const kept = retainedVersions({
    newestPublished: normalized,
    current: current?.version ?? null,
    previous: previous?.version ?? null,
  })
  for (const name of listDirectoryNames(layout.downloads)) {
    if (!kept.includes(name)) removeVersion(serverRoot, name, { versions: false })
  }
  for (const name of listDirectoryNames(layout.versions)) {
    if (!kept.includes(name)) removeVersion(serverRoot, name, { downloads: false })
  }
  const manifest = buildServerManifest(entries.filter(entry => kept.includes(entry.version)))
  const digest = writeServerManifest(serverRoot, manifest)
  return {
    ok: true,
    version: normalized,
    commit_sha: commitSha,
    artifact_name: artifactName,
    artifact_sha256: artifactSha256,
    manifest_sha256: versionManifest.manifest_sha256,
    signature: versionManifest.signature ?? null,
    server_manifest_sha256: digest,
    changed_files: scope.length,
    retained: kept,
  }
}

export function releaseAssets({ serverRoot, version }) {
  const layout = serverLayout(serverRoot)
  const normalized = parseVersion(version).raw
  const { manifest } = readServerManifest(serverRoot)
  const entry = manifest.entries.find(item => item.version === normalized)
  if (!entry) throw fail('unknown_version', `版本清单中没有 ${normalized} 的条目`)
  const downloadDir = join(layout.downloads, normalized)
  return {
    version: normalized,
    artifact: join(downloadDir, entry.artifact_name),
    version_manifest: join(downloadDir, 'manifest.json'),
    server_manifest: layout.manifest,
    server_manifest_digest: layout.manifestDigest,
  }
}
