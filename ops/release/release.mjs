import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { installVersion, rollbackVersion } from './install.mjs'
import { buildWindowsInstaller } from './installer.mjs'
import { publishVersion, releaseAssets } from './publish.mjs'
import { readPointer, readServerManifest, readState, serverLayout } from './store.mjs'

const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url))

function parseArguments(argv) {
  const options = {}
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    if (!token.startsWith('--')) throw new Error(`无法识别的参数：${token}`)
    const key = token.slice(2)
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) {
      options[key] = true
      continue
    }
    options[key] = next
    index += 1
  }
  return options
}

const allowedOptions = {
  publish: ['repo', 'server', 'version', 'commit', 'min-client', 'compatible', 'startup-check', 'artifact', 'runtime-bundle', 'installer-template', 'signing-key', 'signing-key-id'],
  'build-installer': ['runtime-bundle', 'version', 'commit', 'output', 'installer-template'],
  install: ['server', 'version', 'client', 'artifact', 'key', 'protected'],
  rollback: ['server', 'reason', 'protected'],
  verify: ['server', 'version'],
  list: ['server'],
}

function rejectUnknownOptions(options, allowed) {
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) throw new Error(`无法识别的参数：--${key}`)
  }
}

function required(options, key) {
  const value = options[key]
  if (typeof value !== 'string' || !value) throw new Error(`缺少参数 --${key}`)
  return value
}

function parseStartupCheck(raw) {
  if (raw === undefined) return undefined
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('--startup-check 必须是 JSON，形如 {"command":"node","args":["selfcheck.mjs"]}')
  }
  if (!parsed || typeof parsed.command !== 'string' || !parsed.command ||
      (parsed.args !== undefined && !Array.isArray(parsed.args))) {
    throw new Error('--startup-check 必须含非空 command 字符串与可选 args 数组')
  }
  return { command: parsed.command, args: parsed.args ?? [] }
}

function protectedPaths(options) {
  return typeof options.protected === 'string' && options.protected ? options.protected.split(',') : []
}

export function runCommand(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv
  const options = parseArguments(rest)
  if (!Object.hasOwn(allowedOptions, command ?? '')) {
    throw new Error('用法：publish | build-installer | install | rollback | verify | list')
  }
  rejectUnknownOptions(options, allowedOptions[command])
  if (command === 'publish') {
    return publishVersion({
      repoRoot: options.repo ?? workspaceRoot,
      serverRoot: required(options, 'server'),
      version: required(options, 'version'),
      commitSha: required(options, 'commit'),
      minClientVersion: typeof options['min-client'] === 'string' ? options['min-client'] : undefined,
      compatibleClientVersions: typeof options.compatible === 'string' ? options.compatible.split(',') : undefined,
      startupCheck: parseStartupCheck(options['startup-check']),
      artifactPath: typeof options.artifact === 'string' ? options.artifact : undefined,
      runtimeBundleDir: typeof options['runtime-bundle'] === 'string' ? options['runtime-bundle'] : undefined,
      installerTemplateDir: typeof options['installer-template'] === 'string' ? options['installer-template'] : undefined,
      signingKeyPath: typeof options['signing-key'] === 'string' ? options['signing-key'] : undefined,
      signingKeyId: typeof options['signing-key-id'] === 'string' ? options['signing-key-id'] : undefined,
    })
  }
  if (command === 'build-installer') {
    return buildWindowsInstaller({
      runtimeBundleDir: required(options, 'runtime-bundle'),
      version: required(options, 'version'),
      commitSha: required(options, 'commit'),
      outputPath: required(options, 'output'),
      templateDir: typeof options['installer-template'] === 'string' ? options['installer-template'] : join(workspaceRoot, 'ops', 'release', 'installer-template'),
    })
  }
  if (command === 'install') {
    return installVersion({
      serverRoot: required(options, 'server'),
      version: required(options, 'version'),
      clientVersion: required(options, 'client'),
      artifactPath: typeof options.artifact === 'string' ? options.artifact : undefined,
      publicKeyPath: typeof options.key === 'string' ? options.key : undefined,
      protectedPaths: protectedPaths(options),
    })
  }
  if (command === 'rollback') {
    return rollbackVersion({
      serverRoot: required(options, 'server'),
      reason: typeof options.reason === 'string' ? options.reason : 'manual_rollback',
      protectedPaths: protectedPaths(options),
    })
  }
  if (command === 'verify') {
    const serverRoot = required(options, 'server')
    const { manifest, digest } = readServerManifest(serverRoot)
    const version = typeof options.version === 'string' ? options.version : null
    const entry = version ? manifest.entries.find(item => item.version === version) : null
    const assets = version ? releaseAssets({ serverRoot, version }) : null
    return {
      ok: true,
      server_manifest_sha256: digest,
      retained_versions: manifest.entries.map(item => item.version),
      current: readPointer(serverRoot, 'current'),
      previous: readPointer(serverRoot, 'previous'),
      state: readState(serverRoot),
      entry,
      assets,
      artifact_present: assets ? existsSync(assets.artifact) : null,
    }
  }
  if (command === 'list') {
    const serverRoot = required(options, 'server')
    const layout = serverLayout(serverRoot)
    return {
      ok: true,
      manifest_present: existsSync(layout.manifest),
      current: readPointer(serverRoot, 'current'),
      previous: readPointer(serverRoot, 'previous'),
      state: readState(serverRoot),
    }
  }
  throw new Error('用法：publish | build-installer | install | rollback | verify | list')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(runCommand(), null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
