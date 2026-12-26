import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { installVersion, rollbackVersion } from './install.mjs'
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

function required(options, key) {
  const value = options[key]
  if (typeof value !== 'string' || !value) throw new Error(`缺少参数 --${key}`)
  return value
}

export function runCommand(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv
  const options = parseArguments(rest)
  if (command === 'publish') {
    return publishVersion({
      repoRoot: options.repo ?? workspaceRoot,
      serverRoot: required(options, 'server'),
      version: required(options, 'version'),
      commitSha: required(options, 'commit'),
      minClientVersion: typeof options['min-client'] === 'string' ? options['min-client'] : undefined,
      compatibleClientVersions: typeof options.compatible === 'string' ? options.compatible.split(',') : undefined,
      payloadDirectory: typeof options.payload === 'string' ? options.payload : undefined,
    })
  }
  if (command === 'install') {
    return installVersion({
      serverRoot: required(options, 'server'),
      version: required(options, 'version'),
      clientVersion: required(options, 'client'),
      artifactPath: typeof options.artifact === 'string' ? options.artifact : undefined,
      publicKeyPath: typeof options.key === 'string' ? options.key : undefined,
    })
  }
  if (command === 'rollback') {
    return rollbackVersion({
      serverRoot: required(options, 'server'),
      reason: typeof options.reason === 'string' ? options.reason : 'manual_rollback',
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
  throw new Error('用法：publish | install | rollback | verify | list')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(runCommand(), null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
