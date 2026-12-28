import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseVersion } from './manifest.mjs'
import { extractZip, safeEntryPath, writeZip } from './zip.mjs'

export const installerKind = '1214juben-windows-installer'
export const installerPlatform = 'windows-x64'
export const requiredInstallerFiles = [
  'Install.cmd',
  'Install.ps1',
  'Rollback.cmd',
  'Rollback.ps1',
  'studio-local.exe',
  'build.json',
  'installer.json',
]
const digestInstallerFiles = requiredInstallerFiles.filter(name => name !== 'installer.json')
const serverPayloadFiles = requiredInstallerFiles.filter(name => name === 'studio-local.exe' || name === 'build.json')
const sha256Pattern = /^[0-9a-f]{64}$/
const utf8Bom = Buffer.from([0xef, 0xbb, 0xbf])
const powershellTemplates = new Set(['Install.ps1', 'Rollback.ps1'])

function fail(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

export function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function sha256File(path) {
  return sha256Bytes(readFileSync(path))
}

function parseJsonBytes(bytes, label) {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw fail('artifact_invalid', `${label} 不是有效 JSON：${error instanceof Error ? error.message : error}`)
  }
}

export function validateRuntimeBundle({ runtimeBundleDir, commitSha }) {
  if (typeof runtimeBundleDir !== 'string' || !runtimeBundleDir) {
    throw fail('runtime_bundle_required', '发布必须具备 RuntimeBundle 目录：--runtime-bundle <dir>')
  }
  const directory = resolve(runtimeBundleDir)
  const manifestPath = join(directory, 'build.json')
  const binaryPath = join(directory, 'studio-local.exe')
  if (!existsSync(manifestPath) || !existsSync(binaryPath) ||
      !statSync(manifestPath).isFile() || !statSync(binaryPath).isFile()) {
    throw fail('runtime_bundle_incomplete', `RuntimeBundle 缺少普通文件 build.json 或 studio-local.exe：${directory}`)
  }
  const manifestBytes = readFileSync(manifestPath)
  const executableBytes = readFileSync(binaryPath)
  const build = parseJsonBytes(manifestBytes, 'RuntimeBundle/build.json')
  if (!build || typeof build !== 'object' || Array.isArray(build)) {
    throw fail('artifact_invalid', 'RuntimeBundle/build.json 必须是 JSON 对象')
  }
  if (typeof build.commit !== 'string' || !/^[0-9a-f]{40}$/.test(build.commit)) {
    throw fail('invalid_build_commit', `build.json.commit 必须为 40 位小写提交号：${build.commit}`)
  }
  if (build.commit !== commitSha) {
    throw fail('build_commit_mismatch', `RuntimeBundle 提交与发布提交不一致：build.json=${build.commit}，publish=${commitSha}`)
  }
  if (typeof build.sha256 !== 'string' || !sha256Pattern.test(build.sha256)) {
    throw fail('invalid_build_sha256', `build.json.sha256 必须为 64 位小写 SHA256：${build.sha256}`)
  }
  const actual = sha256Bytes(executableBytes)
  if (actual !== build.sha256) {
    throw fail('build_sha256_mismatch', `studio-local.exe SHA256 与 build.json 不符：build.json=${build.sha256}，实际=${actual}`)
  }
  return { build, manifestBytes, executableBytes, executableSha256: actual }
}

export function installerMetadata({ version, commitSha, build, buildBytes, templates }) {
  const normalized = parseVersion(version).raw
  if (typeof commitSha !== 'string' || !/^[0-9a-f]{40}$/.test(commitSha)) {
    throw fail('invalid_commit', `发布提交无效：${commitSha}`)
  }
  const files = {
    'studio-local.exe': build.sha256,
    'build.json': sha256Bytes(buildBytes),
    'Install.cmd': sha256Bytes(templates.installCmd),
    'Install.ps1': sha256Bytes(templates.installPs1),
    'Rollback.cmd': sha256Bytes(templates.rollbackCmd),
    'Rollback.ps1': sha256Bytes(templates.rollbackPs1),
  }
  const body = {
    kind: installerKind,
    platform: installerPlatform,
    installer_version: normalized,
    version: normalized,
    commit_sha: commitSha,
    build_commit: build.commit,
    build_sha256: build.sha256,
    files,
  }
  return body
}

export function validateInstallerMetadata(metadata, { version, commitSha } = {}) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw fail('artifact_invalid', '安装器缺少 installer.json 或其内容不是对象')
  }
  if (metadata.kind !== installerKind || metadata.platform !== installerPlatform) {
    throw fail('artifact_invalid', `不支持的安装器类型：${metadata.kind}/${metadata.platform}`)
  }
  if (typeof metadata.version !== 'string' || !metadata.version ||
      typeof metadata.commit_sha !== 'string' || !/^[0-9a-f]{40}$/.test(metadata.commit_sha) ||
      typeof metadata.installer_version !== 'string' || !metadata.installer_version) {
    throw fail('artifact_invalid', 'installer.json 缺少有效 version、installer_version 或 commit_sha')
  }
  if (metadata.version !== metadata.installer_version) {
    throw fail('artifact_invalid', 'installer.json.version 与 installer_version 必须一致')
  }
  parseVersion(metadata.version)
  if (version !== undefined && metadata.version !== version) {
    throw fail('artifact_version_mismatch', `安装器版本与发布版本不一致：${metadata.version} != ${version}`)
  }
  if (commitSha !== undefined && metadata.commit_sha !== commitSha) {
    throw fail('artifact_commit_mismatch', `安装器提交与发布提交不一致：${metadata.commit_sha} != ${commitSha}`)
  }
  if (metadata.build_commit !== metadata.commit_sha ||
      typeof metadata.build_sha256 !== 'string' || !sha256Pattern.test(metadata.build_sha256)) {
    throw fail('artifact_invalid', 'installer.json 的 build_commit 或 build_sha256 无效')
  }
  if (!metadata.files || typeof metadata.files !== 'object' || Array.isArray(metadata.files)) {
    throw fail('artifact_invalid', 'installer.json 缺少逐文件 SHA256 清单')
  }
  for (const name of digestInstallerFiles) {
    if (typeof metadata.files[name] !== 'string' || !sha256Pattern.test(metadata.files[name])) {
      throw fail('artifact_invalid', `installer.json 缺少 ${name} 的有效 SHA256`)
    }
  }
  if (metadata.files['studio-local.exe'] !== metadata.build_sha256) {
    throw fail('artifact_invalid', 'installer.json 的 studio-local.exe 摘要与 build_sha256 不一致')
  }
  return metadata
}

export function validateInstallerZip(bytes, { version, commitSha } = {}) {
  let files
  try {
    files = extractZip(bytes)
  } catch (error) {
    throw fail('artifact_corrupt', `安装包不是有效的 Windows 安装器 ZIP：${error instanceof Error ? error.message : error}`)
  }
  const byName = new Map()
  for (const file of files) {
    const safe = safeEntryPath(file.path)
    if (byName.has(safe)) throw fail('artifact_invalid', `安装器包含重复条目：${safe}`)
    byName.set(safe, file.bytes)
  }
  for (const name of requiredInstallerFiles) {
    if (!byName.has(name)) throw fail('artifact_invalid', `安装器缺少必需文件：${name}`)
  }
  const metadata = validateInstallerMetadata(parseJsonBytes(byName.get('installer.json'), 'installer.json'), { version, commitSha })
  for (const name of digestInstallerFiles) {
    if (metadata.files[name] !== sha256Bytes(byName.get(name))) {
      throw fail('artifact_file_digest_mismatch', `安装器内文件 ${name} 的 SHA256 与 installer.json 不符`)
    }
  }
  for (const name of powershellTemplates) {
    const bytes = byName.get(name)
    if (bytes.length < utf8Bom.length || !bytes.subarray(0, utf8Bom.length).equals(utf8Bom)) {
      throw fail('artifact_invalid', `安装器内 ${name} 必须以 UTF-8 BOM 开头，Windows PowerShell 5.1 才能按 UTF-8 解析`)
    }
  }
  const build = parseJsonBytes(byName.get('build.json'), 'build.json')
  if (build.commit !== metadata.build_commit || build.sha256 !== metadata.build_sha256 ||
      build.commit !== metadata.commit_sha || build.sha256 !== metadata.files['studio-local.exe']) {
    throw fail('artifact_build_binding_mismatch', '安装器内 build.json 与 commit / SHA256 绑定不一致')
  }
  return { metadata, files: byName }
}

export function readInstallerZip(bytes, options = {}) {
  const { metadata } = validateInstallerZip(bytes, options)
  return {
    ok: true,
    kind: metadata.kind,
    installer_version: metadata.installer_version,
    version: metadata.version,
    commit_sha: metadata.commit_sha,
    build_commit: metadata.build_commit,
    build_sha256: metadata.build_sha256,
    metadata,
  }
}

export function installerPayload(bytes, options = {}) {
  const { files, metadata } = validateInstallerZip(bytes, options)
  return {
    metadata,
    files: serverPayloadFiles.map(path => ({ path, bytes: files.get(path) })),
  }
}

export function createWindowsInstaller({ runtimeBundleDir, version, commitSha, templateDir }) {
  const bundle = validateRuntimeBundle({ runtimeBundleDir, commitSha })
  const templates = readInstallerTemplates(templateDir)
  const body = installerMetadata({ version, commitSha, build: bundle.build, buildBytes: bundle.manifestBytes, templates })
  const metadataBytes = Buffer.from(JSON.stringify(body, null, 2) + '\n', 'utf8')
  const files = [
    { name: 'Install.cmd', bytes: templates.installCmd },
    { name: 'Install.ps1', bytes: templates.installPs1 },
    { name: 'Rollback.cmd', bytes: templates.rollbackCmd },
    { name: 'Rollback.ps1', bytes: templates.rollbackPs1 },
    { name: 'studio-local.exe', bytes: bundle.executableBytes },
    { name: 'build.json', bytes: bundle.manifestBytes },
    { name: 'installer.json', bytes: metadataBytes },
  ]
  const zip = writeZip(files)
  const validated = readInstallerZip(zip, { version: body.version, commitSha })
  return { ...validated, bytes: zip, sha256: sha256Bytes(zip) }
}

export function buildWindowsInstaller({ runtimeBundleDir, version, commitSha, outputPath, templateDir }) {
  const built = createWindowsInstaller({ runtimeBundleDir, version, commitSha, templateDir })
  const output = resolve(outputPath)
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, built.bytes)
  return {
    ...built,
    output,
    byte_length: built.bytes.length,
    bytes: undefined,
  }
}

export function readInstallerTemplates(templateDir) {
  const directory = resolve(templateDir)
  const names = { installCmd: 'Install.cmd', installPs1: 'Install.ps1', rollbackCmd: 'Rollback.cmd', rollbackPs1: 'Rollback.ps1' }
  const templates = {}
  for (const [key, name] of Object.entries(names)) {
    const path = join(directory, name)
    if (!existsSync(path) || !statSync(path).isFile()) throw fail('installer_template_missing', `安装器模板缺失：${path}`)
    templates[key] = installerTemplateBytes(name, readFileSync(path))
  }
  return templates
}

function installerTemplateBytes(name, raw) {
  let content = raw
  if (powershellTemplates.has(name) && content.length >= utf8Bom.length && content.subarray(0, utf8Bom.length).equals(utf8Bom)) {
    content = content.subarray(utf8Bom.length)
  }
  if (powershellTemplates.has(name)) {
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(content)
    } catch {
      throw fail('installer_template_invalid', `安装器模板 ${name} 不是有效的 UTF-8 文本`)
    }
    if (name === 'Install.ps1') {
      const marker = '__REQUIRED_INSTALLER_FILES__'
      if (text.split(marker).length !== 2) {
        throw fail('installer_template_invalid', `安装器模板 ${name} 必须有且只有一个文件清单占位符：${marker}`)
      }
      text = text.replace(marker, requiredInstallerFiles.map(file => `'${file}'`).join(','))
    }
    return Buffer.concat([utf8Bom, Buffer.from(text, 'utf8')])
  }
  for (const byte of content) {
    if (byte > 0x7f) throw fail('installer_template_invalid', `安装器模板 ${name} 必须为纯 ASCII 才能被 cmd.exe 稳定执行`)
  }
  return Buffer.from(content)
}
