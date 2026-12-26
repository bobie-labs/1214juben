import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildServerManifest,
  buildVersionManifest,
  compareVersions,
  parseVersion,
  retainedVersions,
  sortVersions,
} from './manifest.mjs'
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

function collectDirectoryFiles(directory) {
  const files = []
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolute = join(current, entry.name)
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(absolute, name)
      else if (entry.isFile()) files.push({ name, bytes: readFileSync(absolute) })
    }
  }
  walk(directory, '')
  return files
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
  payloadDirectory,
  startupCheck,
  git = defaultGit,
} = {}) {
  const layout = ensureServerRoot(serverRoot)
  const normalized = parseVersion(version).raw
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

  const artifactName = `1214juben-${normalized}.zip`
  const downloadDir = insideRoot(layout.root, 'downloads', normalized)
  mkdirSync(downloadDir, { recursive: true })
  const artifactPath = join(downloadDir, artifactName)
  if (payloadDirectory) {
    if (!existsSync(payloadDirectory) || !statSync(payloadDirectory).isDirectory()) {
      throw fail('invalid_payload', `安装包源目录不存在：${payloadDirectory}`)
    }
    writeFileSync(artifactPath, writeZip(collectDirectoryFiles(payloadDirectory)))
  } else {
    git(['archive', '--format=zip', '--output', artifactPath, commitSha], repoRoot)
  }
  const artifactSha256 = createHash('sha256').update(readFileSync(artifactPath)).digest('hex')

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
