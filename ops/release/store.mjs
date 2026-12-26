import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { serverManifestDigest } from './manifest.mjs'

export function serverLayout(root) {
  const base = resolve(root)
  return {
    root: base,
    manifest: join(base, 'manifest.json'),
    manifestDigest: join(base, 'manifest.sha256'),
    downloads: join(base, 'downloads'),
    versions: join(base, 'versions'),
    current: join(base, 'current.json'),
    previous: join(base, 'previous.json'),
    state: join(base, 'state.json'),
  }
}

export function insideRoot(root, ...parts) {
  const base = resolve(root)
  const target = resolve(base, ...parts)
  const relation = relative(base, target)
  if (!relation || relation.startsWith('..') || relation.split(sep).includes('..')) {
    throw new Error(`目标不在受控服务器目录内：${target}`)
  }
  return target
}

function writeAtomic(path, bytes) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = path + '.tmp'
  writeFileSync(temporary, bytes)
  renameSync(temporary, path)
}

function readJson(path) {
  if (!existsSync(path)) return null
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function ensureServerRoot(root) {
  const layout = serverLayout(root)
  mkdirSync(layout.root, { recursive: true })
  mkdirSync(layout.downloads, { recursive: true })
  mkdirSync(layout.versions, { recursive: true })
  return layout
}

export function readServerManifest(root) {
  const layout = serverLayout(root)
  if (!existsSync(layout.manifest)) throw new Error('服务端版本清单不存在，停止更新。')
  const manifest = JSON.parse(readFileSync(layout.manifest, 'utf8'))
  const expected = existsSync(layout.manifestDigest)
    ? readFileSync(layout.manifestDigest, 'utf8').trim()
    : ''
  if (!expected) {
    throw new Error('服务端清单摘要缺失或为空，停止更新。')
  }
  const actual = serverManifestDigest(manifest)
  if (expected !== actual) {
    throw new Error('版本清单摘要与清单内容不一致，停止更新。')
  }
  return { manifest, digest: actual }
}

export function writeServerManifest(root, manifest) {
  const layout = serverLayout(root)
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  writeAtomic(layout.manifest, bytes)
  writeAtomic(layout.manifestDigest, Buffer.from(serverManifestDigest(manifest) + '\n', 'utf8'))
  return serverManifestDigest(manifest)
}

export function readPointer(root, name) {
  const layout = serverLayout(root)
  const path = name === 'current' ? layout.current : layout.previous
  return readJson(path)
}

export function writePointer(root, name, value) {
  const layout = serverLayout(root)
  const path = name === 'current' ? layout.current : layout.previous
  writeAtomic(path, Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8'))
}

export function readState(root) {
  const layout = serverLayout(root)
  return readJson(layout.state) ?? { rollback_reason: null, rollback_result: null, updated_at: null }
}

export function writeState(root, value) {
  const layout = serverLayout(root)
  writeAtomic(layout.state, Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8'))
}

export function listDirectoryNames(path) {
  if (!existsSync(path)) return []
  return readdirSync(path, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
}

export function removeVersion(root, version, { downloads = true, versions = true } = {}) {
  const layout = serverLayout(root)
  if (versions) rmSync(insideRoot(layout.root, 'versions', version), { recursive: true, force: true })
  if (downloads) rmSync(insideRoot(layout.root, 'downloads', version), { recursive: true, force: true })
}
