import assert from 'node:assert/strict'
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { buildServerManifest, buildVersionManifest } from '../../ops/release/manifest.mjs'
import { writeServerManifest } from '../../ops/release/store.mjs'
import { startGateway } from '../../apps/gateway/src/http/server.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'

const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url))

async function withGateway(run) {
  const directory = createTempDirectory(workspaceRoot, 'gateway-version-')
  const ledger = openLedger(':memory:')
  const entry = buildVersionManifest({
    version: 'v0.1.0', commitSha: 'a'.repeat(40), artifactName: 'app.zip',
    artifactSha256: 'b'.repeat(64), publishedAt: '2026-12-27T00:00:00.000Z',
  })
  writeServerManifest(directory, buildServerManifest([entry]))
  const gateway = await startGateway({ versionRoot: directory, ledger, provider: async () => ({}) })
  try { await run({ root: directory, origin: gateway.origin, entry }) }
  finally { await gateway.close(); ledger.close(); removeTempDirectory(workspaceRoot, directory) }
}

test('生产启动入口缺少版本根时明确返回 503', async () => {
  const ledger = openLedger(':memory:')
  const gateway = await startGateway({ ledger, provider: async () => ({}) })
  try {
    const response = await fetch(gateway.origin + '/v1/version')
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { message: '版本清单暂不可用。' })
  } finally {
    await gateway.close()
    ledger.close()
  }
})

test('网关通过真实 HTTP 读回并验证服务端版本清单', async () => {
  await withGateway(async ({ origin, entry }) => {
    const response = await fetch(origin + '/v1/version')
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.match(body.digest, /^[0-9a-f]{64}$/)
    assert.deepEqual(body.manifest, {
      kind: '1214juben-server-version-manifest', retain_count: 3, entries: [{
        version: entry.version, commit_sha: entry.commit_sha, artifact_name: entry.artifact_name,
        artifact_sha256: entry.artifact_sha256, manifest_sha256: entry.manifest_sha256,
        min_client_version: null, compatible_client_versions: [], published_at: entry.published_at,
        signature: null, startup_check: null,
      }],
    })
  })
})

test('版本清单摘要篡改或缺失时拒绝，不返回伪造清单', async () => {
  await withGateway(async ({ root, origin }) => {
    await writeFile(join(root, 'manifest.json'), '{"kind":"tampered"}\n', 'utf8')
    let response = await fetch(origin + '/v1/version')
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { message: '版本清单暂不可用。' })

    await unlink(join(root, 'manifest.json'))
    response = await fetch(origin + '/v1/version')
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { message: '版本清单暂不可用。' })
  })
})

test('未知路径仍明确 404，不能冒充版本路由', async () => {
  await withGateway(async ({ origin }) => {
    const response = await fetch(origin + '/v1/version/manifest')
    assert.equal(response.status, 404)
    assert.deepEqual(await response.json(), { message: '接口不存在。' })
  })
})
