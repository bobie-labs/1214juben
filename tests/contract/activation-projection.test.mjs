import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDeviceActivationProjection, readActivationAccount } from '../../apps/desktop/local/activation-projection.mjs'
import { openActivationCore } from '../../apps/desktop/local/activation-core.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { projectAccount } from '../../apps/gateway/src/activation/device-client.mjs'
import { challengePayload, deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { serveCredits } from '../../ops/preview/credits.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const OWNER = 'a'.repeat(64)
const OTHER_OWNER = 'b'.repeat(64)

function fixture(t) {
  const dir = createTempDirectory(root, 'activation-')
  t.after(() => removeTempDirectory(root, dir))
  return dir
}

// 设备归属摘要只能由受保护设备原件的安全入口给出；测试用替身固定归属，不碰系统凭据。
function projection(dir, digest = OWNER) {
  return openDeviceActivationProjection({ directory: dir, identity: () => digest })
}

test('#349 服务端读回后关闭重开能读回已保存的非敏感状态', async t => {
  const dir = fixture(t)
  const first = projection(dir)
  const result = await readActivationAccount({
    store: first,
    fetchAccount: async () => ({ activated: true, balance: 150_000_000, last: [] }),
  })
  assert.equal(result.verification, 'verified')
  assert.equal(result.reason, null)
  assert.equal(result.state, 'active')
  assert.equal(result.balance, 150_000_000)
  assert.equal(result.saved, true)
  assert.ok(Number.isSafeInteger(result.readAt) && result.readAt > 0)

  const reopened = projection(dir)
  const record = await reopened.read()
  assert.equal(record.state, 'active')
  assert.equal(record.balance, 150_000_000)
  assert.equal(record.pending, null)
  assert.equal(record.owner, OWNER)
  assert.equal(record.readAt, result.readAt)

  const body = await readFile(first.file, 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(body)).sort(), ['balance', 'owner', 'pending', 'readAt', 'state', 'stateVersion'])
})

test('#349 activation-core 通过唯一入口保存服务端状态版本并在重开时读回', async t => {
  const dir = fixture(t)
  const core = openActivationCore({
    directory: dir,
    classify: () => 'unavailable',
    fetchAccount: async () => ({ activation_state: 'active', balance_tokens: 12, state_version: 7 }),
  })
  const saved = await core.read()
  assert.equal(saved.verification, 'verified')
  assert.equal(saved.stateVersion, 7)
  const reopened = openActivationCore({
    directory: dir,
    fetchAccount: async () => { throw new Error('断网') },
  })
  const offline = await reopened.read()
  assert.equal(offline.verification, 'pending')
  assert.equal(offline.lastKnown.stateVersion, 7)
  assert.equal(offline.balance, null)
})

test('#349 非法服务端状态版本进入待核且不写入投影', async t => {
  const dir = fixture(t)
  const current = projection(dir)
  const result = await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activation_state: 'active', balance_tokens: 12, state_version: '' }),
  })
  assert.equal(result.verification, 'pending')
  assert.equal(result.reason, 'invalid')
  assert.equal(result.state, null)
  assert.equal(result.balance, null)
  assert.equal(result.saved, false)
  assert.equal(await current.read(), null)
})

test('#349 服务端撤销、失效或停用后重开不得显示 active', async t => {
  const dir = fixture(t)
  const current = projection(dir)
  await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activated: true, balance: 100 }),
  })
  for (const state of ['revoked', 'expired', 'disabled']) {
    // 布尔仍写着激活，明确的服务端状态优先：撤销后不得再按 active 呈现。
    const changed = await readActivationAccount({
      store: current,
      fetchAccount: async () => ({ activated: true, activation_state: state, balance: 100 }),
    })
    assert.equal(changed.verification, 'verified')
    assert.equal(changed.state, state)
  }
  const reopened = projection(dir)
  assert.equal((await reopened.read()).state, 'disabled')
})

test('#349 断网或服务异常返回可区分的待核状态，旧余额不升级为当前可用', async t => {
  const dir = fixture(t)
  const current = projection(dir)
  const good = await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activated: true, balance: 100 }),
  })
  assert.equal(good.verification, 'verified')

  const offline = await readActivationAccount({
    store: current,
    fetchAccount: async () => { throw new Error('网关请求未完成。') },
  })
  assert.equal(offline.verification, 'pending')
  assert.equal(offline.reason, 'unavailable')
  assert.equal(offline.state, null)
  assert.equal(offline.balance, null)
  assert.equal(offline.readAt, null)
  assert.equal(offline.saved, false)
  assert.equal(offline.lastKnown.state, 'active')
  assert.equal(offline.lastKnown.balance, 100)
  assert.equal(offline.lastKnown.readAt, good.readAt)
  assert.equal((await current.read()).balance, 100)

  const refused = await readActivationAccount({
    store: current,
    fetchAccount: async () => { throw new Error('兑换码已绑定另一台电脑。') },
    classify: error => error.message.includes('绑定另一台') ? 'rejected' : 'unavailable',
  })
  assert.equal(refused.verification, 'pending')
  assert.equal(refused.reason, 'rejected')
  assert.equal(refused.balance, null)
})

test('#349 服务端给出本机不认识的激活状态时明确拒绝，不折算也不落盘', async t => {
  const dir = fixture(t)
  const current = projection(dir)
  await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activated: true, balance: 100 }),
  })
  const result = await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activated: true, activation_state: 'suspended', balance: 100 }),
  })
  assert.equal(result.verification, 'pending')
  assert.equal(result.reason, 'unsupported')
  assert.equal(result.state, null)
  assert.equal(result.balance, null)
  // 盘上仍是上次服务端读回，没有被不支持的状态改写，也没有当成当前可用。
  const record = await current.read()
  assert.equal(record.state, 'active')
  assert.equal(record.balance, 100)
})

test('#349 余额只认服务端读回，本机不算也不造', async t => {
  const dir = fixture(t)
  const current = projection(dir)
  const broken = [
    {},
    { activated: true },
    { activated: true, balance: -1 },
    { activated: true, balance: '100' },
    { activated: true, balance: 1.5 },
    { activated: true, balance_tokens: 100, balance: 200 },
  ]
  for (const response of broken) {
    const result = await readActivationAccount({ store: current, fetchAccount: async () => response })
    assert.equal(result.verification, 'pending')
    assert.equal(result.reason, 'invalid')
    assert.equal(result.balance, null)
  }
  // 没有服务端读回就没有余额，投影里也不许凭空多出余额。
  assert.equal(await current.read(), null)

  const ok = await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activated: true, balance_tokens: 200, balance: 200 }),
  })
  assert.equal(ok.verification, 'verified')
  assert.equal(ok.balance, 200)
})

test('#349 换机不继承旧设备的公钥归属', async t => {
  const dir = fixture(t)
  const before = projection(dir)
  await readActivationAccount({
    store: before,
    fetchAccount: async () => ({ activated: true, balance: 100 }),
  })
  assert.equal((await before.read()).state, 'active')

  // 同一处设备目录换了受保护原件：归属摘要变了，旧投影不继承。
  const after = projection(dir, OTHER_OWNER)
  assert.equal(await after.read(), null)
  await readActivationAccount({
    store: after,
    fetchAccount: async () => ({ activated: false, balance: 0 }),
  })
  const record = await after.read()
  assert.equal(record.owner, OTHER_OWNER)
  assert.equal(record.state, 'unactivated')
  assert.equal(record.balance, 0)
  assert.equal(await before.read(), null)
})

test('#349 本机文件不落私钥、Bearer 或上游凭据', async t => {
  const dir = fixture(t)
  assert.throws(() => openDeviceActivationProjection({ directory: dir, identity: () => 'Bearer abc' }),
    /设备归属摘要无效/)
  assert.throws(() => openDeviceActivationProjection({ directory: dir, identity: () => `${'c'.repeat(64)}x` }),
    /设备归属摘要无效/)

  const current = projection(dir)
  const result = await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activated: true, balance: 100 }),
  })
  const body = await readFile(current.file, 'utf8')
  assert.doesNotMatch(body, /Bearer|PRIVATE KEY|sk-|secret|token/i)
  assert.doesNotMatch(JSON.stringify(result), /Bearer|PRIVATE KEY|sk-|secret/i)
})

test('#349 旧作品正文、目录、历史与备份不受激活投影影响', async t => {
  const dir = fixture(t)
  const works = join(dir, 'works')
  const device = join(dir, 'device')
  await mkdir(works, { recursive: true })
  await mkdir(device, { recursive: true })
  for (const name of ['正文.md', '目录.json', '历史.json', '备份.zip'])
    await writeFile(join(works, name), `${name} 的原始内容\n`, 'utf8')
  const snapshot = async () => {
    const listing = (await readdir(works)).sort()
    const digests = []
    for (const name of listing)
      digests.push(`${name}:${createHash('sha256').update(await readFile(join(works, name))).digest('hex')}`)
    return `${listing.join(',')}|${digests.join(',')}`
  }
  const before = await snapshot()

  const current = projection(device)
  await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activated: true, balance: 100 }),
  })
  await readActivationAccount({
    store: current,
    fetchAccount: async () => { throw new Error('网关请求未完成。') },
  })
  assert.equal(await snapshot(), before)
  // 投影落在设备目录，不在作品目录里。
  assert.deepEqual((await readdir(works)).sort(), ['历史.json', '备份.zip', '正文.md', '目录.json'])
})

test('#349 损坏的本机投影明确报错，不当成没有投影', async t => {
  const dir = fixture(t)
  const current = projection(dir)
  await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activated: true, balance: 100 }),
  })
  await writeFile(current.file, '{ 这不是 JSON', 'utf8')
  await assert.rejects(current.read(), /已损坏/)

  // 服务端还能读回时，用服务端事实补回本机投影，不留半份状态。
  const repaired = await readActivationAccount({
    store: current,
    fetchAccount: async () => ({ activated: true, balance: 200 }),
  })
  assert.equal(repaired.verification, 'verified')
  assert.equal(repaired.saved, true)
  assert.equal((await current.read()).balance, 200)
})

test('#349 对齐现行网关账户读回', async t => {
  const dir = createTempDirectory(root, 'activation-')
  const db = openLedger(join(dir, 'gateway.sqlite'))
  t.after(() => {
    db.close()
    removeTempDirectory(root, dir)
  })
  const device = join(dir, 'device')
  await mkdir(device, { recursive: true })
  const owner = 'd'.repeat(64)
  const gateway = bindDevice(db, owner)
  const key = deviceKeyFromCredential(owner)
  const issued = db.issueChallenge(owner, 'redeem')
  db.redeem(owner, db.issue(), {
    idempotencyKey: 'projection-redeem-1', devicePublicKey: key.publicKey,
    challenge: { id: issued.id, nonce: issued.nonce,
      signature: key.sign(challengePayload(issued.id, issued.nonce, 'redeem')) },
  })

  // 本机设备归属摘要与服务端 owner 同源，同一台机器读回同一个账户。
  const current = projection(device, owner)
  const result = await readActivationAccount({
    store: current,
    fetchAccount: async () => projectAccount(gateway.activation()),
  })
  assert.equal(result.verification, 'verified')
  assert.equal(result.state, 'active')
  assert.equal(result.balance, 100_000_000)
  assert.equal(result.pending, null)

  // 另一台设备没有兑换过：服务端说是未激活，本机不得按上一台的余额呈现。
  const other = 'e'.repeat(64)
  const otherDevice = join(dir, 'other-device')
  await mkdir(otherDevice, { recursive: true })
  const fresh = await readActivationAccount({
    store: projection(otherDevice, other),
    fetchAccount: async () => projectAccount(bindDevice(db, other).activation()),
  })
  assert.equal(fresh.state, 'unactivated')
  assert.equal(fresh.balance, 0)
})

test('#349 正式 credits 入口保持原账户响应形状，不外送激活投影', async () => {
  const result = await serveCredits({
    balance: async () => ({ activated: false, balance: 0, last: [] }),
    activation: async () => ({ verification: 'pending', owner: 'must-not-leak' }),
  }, {})
  assert.deepEqual(result, { enabled: true, activated: false, balance: 0, last: [] })
})
