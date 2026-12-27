import { createHash, createVerify } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const serverManifestKind = '1214juben-server-version-manifest'
export const versionPattern = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?$/
// 服务器最多保留的可下载版本数：最新发布 + 已安装 current + 已安装 previous。
export const retainCount = 3

// 服务器保留规则（唯一实现）：最新发布的可安装版本、已安装的 current 与 previous 指针目标都不得被裁剪，
// 否则回滚会指向一个没有程序文件的版本。
export function retainedVersions({ newestPublished = null, current = null, previous = null } = {}) {
  const keep = []
  for (const version of [newestPublished, current, previous]) {
    if (version && !keep.includes(version)) keep.push(version)
  }
  return keep
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort()
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export function digest(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(canonicalJson(value), 'utf8')
  return createHash('sha256').update(bytes).digest('hex')
}

export function parseVersion(value) {
  if (typeof value !== 'string' || !versionPattern.test(value)) throw new Error(`版本号无效：${value}`)
  const core = value.startsWith('v') ? value.slice(1) : value
  const [numbers, prerelease] = core.split('-')
  const [major, minor, patch] = numbers.split('.').map(Number)
  if (![major, minor, patch].every(Number.isInteger)) throw new Error(`版本号无效：${value}`)
  return { raw: value, core, major, minor, patch, prerelease: prerelease ?? null }
}

export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
  }
  if (a.prerelease === b.prerelease) return 0
  if (!a.prerelease) return 1
  if (!b.prerelease) return -1
  return comparePrereleaseIdentifiers(a.prerelease, b.prerelease)
}

function comparePrereleaseIdentifiers(left, right) {
  const a = left.split('.')
  const b = right.split('.')
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    if (index >= a.length) return -1
    if (index >= b.length) return 1
    const x = a[index]
    const y = b[index]
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) {
      const difference = Number(x) - Number(y)
      if (difference !== 0) return difference < 0 ? -1 : 1
      continue
    }
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

export function sortVersions(versions) {
  return [...versions].sort(compareVersions)
}

export function checkCompatibility(entry, clientVersion) {
  const client = parseVersion(clientVersion)
  const minimum = entry.min_client_version
  if (minimum && compareVersions(client.raw, parseVersion(minimum).raw) < 0) {
    return { ok: false, code: 'incompatible_client', detail: `客户端 ${client.raw} 低于最低版本 ${minimum}` }
  }
  const allowed = entry.compatible_client_versions ?? []
  if (allowed.length && !allowed.includes(client.raw)) {
    return { ok: false, code: 'incompatible_client', detail: `客户端 ${client.raw} 不在兼容版本 ${allowed.join('、')} 内` }
  }
  return { ok: true, client_version: client.raw }
}

export function buildVersionManifest({
  version,
  commitSha,
  artifactName,
  artifactSha256,
  minClientVersion,
  compatibleClientVersions,
  publishedAt,
  changedFiles,
  startupCheck,
  signature,
}) {
  parseVersion(version)
  if (typeof commitSha !== 'string' || !/^[0-9a-f]{40}$/.test(commitSha)) {
    throw new Error(`固定提交无效：${commitSha}`)
  }
  if (typeof artifactName !== 'string' || !artifactName || artifactName.includes('/') || artifactName.includes('\\')) {
    throw new Error(`安装包文件名无效：${artifactName}`)
  }
  if (typeof artifactSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(artifactSha256)) {
    throw new Error(`安装包摘要无效：${artifactSha256}`)
  }
  const manifest = {
    kind: '1214juben-version-manifest',
    version: parseVersion(version).raw,
    commit_sha: commitSha,
    artifact_name: artifactName,
    artifact_sha256: artifactSha256,
    min_client_version: minClientVersion ? parseVersion(minClientVersion).raw : null,
    compatible_client_versions: (compatibleClientVersions ?? []).map(value => parseVersion(value).raw),
    published_at: publishedAt,
    changed_files: changedFiles ?? [],
    startup_check: startupCheck ?? null,
    signature: signature ?? null,
  }
  manifest.manifest_sha256 = versionManifestDigest(manifest)
  return manifest
}

export function versionManifestDigest(manifest) {
  const { manifest_sha256, signature, ...rest } = manifest
  return digest(rest)
}

export function buildServerManifest(entries) {
  const sorted = sortVersions(entries.map(entry => entry.version))
  const byVersion = new Map(entries.map(entry => [entry.version, entry]))
  return {
    kind: serverManifestKind,
    retain_count: retainCount,
    entries: sorted.map(version => ({
      version,
      commit_sha: byVersion.get(version).commit_sha,
      artifact_name: byVersion.get(version).artifact_name,
      artifact_sha256: byVersion.get(version).artifact_sha256,
      manifest_sha256: byVersion.get(version).manifest_sha256,
      min_client_version: byVersion.get(version).min_client_version ?? null,
      compatible_client_versions: byVersion.get(version).compatible_client_versions ?? [],
      published_at: byVersion.get(version).published_at,
      signature: byVersion.get(version).signature ?? null,
      startup_check: byVersion.get(version).startup_check ?? null,
    })),
  }
}

export function serverManifestDigest(manifest) {
  return digest(manifest)
}

export function signingPayload(manifest) {
  const { signature, ...rest } = manifest
  return rest
}

export function verifySignature({ manifest, signature, publicKeyPath }) {
  if (!signature) return { ok: true, code: 'unsigned', detail: '该版本未附签名信息' }
  if (typeof publicKeyPath !== 'string' || !publicKeyPath) {
    return { ok: false, code: 'signature_key_missing', detail: '该版本带签名信息，但未提供校验公钥' }
  }
  const algorithm = signature.algorithm ?? 'RSA-SHA256'
  if (algorithm !== 'RSA-SHA256') {
    return { ok: false, code: 'signature_invalid', detail: `签名算法不受支持：${algorithm}` }
  }
  let key
  try {
    key = readFileSync(publicKeyPath)
  } catch {
    return { ok: false, code: 'signature_key_missing', detail: '校验公钥缺失或不可读' }
  }
  if (typeof signature.key_id !== 'string' || !signature.key_id) {
    return { ok: false, code: 'signature_invalid', detail: `签名缺少 key_id（${algorithm}）` }
  }
  let verified = false
  try {
    verified = createVerify(algorithm).update(Buffer.from(canonicalJson(signingPayload(manifest)), 'utf8'))
      .verify(key, Buffer.from(signature.value ?? '', 'base64'))
  } catch {
    verified = false
  }
  if (!verified) return { ok: false, code: 'signature_invalid', detail: `签名校验未通过（${algorithm}）` }
  return { ok: true, code: 'signature_valid', detail: `签名校验通过（${algorithm}）` }
}

// 服务端 entry 是客户端直接读取的清单行；它必须与内层已签名的逐版 manifest.json 完全一致，
// 否则只改 entry.artifact_sha256（并重算服务端清单摘要）就能把同提交的另一份安装器冒充成受签版本。
export const serverEntryFields = [
  'version',
  'commit_sha',
  'artifact_name',
  'artifact_sha256',
  'manifest_sha256',
  'min_client_version',
  'compatible_client_versions',
  'published_at',
  'startup_check',
  'signature',
]

export function verifyServerEntryBinding(entry, versionManifest) {
  for (const field of serverEntryFields) {
    const expected = versionManifest[field] ?? null
    const actual = entry[field] ?? null
    if (canonicalJson(expected) !== canonicalJson(actual)) {
      return { ok: false, code: 'server_entry_mismatch', detail: `服务端版本清单条目的 ${field} 与已签名版本元数据不一致，停止更新。` }
    }
  }
  return { ok: true, code: 'entry_bound', detail: '服务端清单条目与已签名版本元数据逐字段一致' }
}

export function findEntry(manifest, version) {
  const wanted = parseVersion(version).raw
  const entry = manifest.entries.find(item => item.version === wanted)
  if (!entry) throw new Error(`版本清单中没有 ${wanted} 的条目`)
  return entry
}
