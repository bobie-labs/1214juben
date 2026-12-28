import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { testModeFromEnvironment } from '../../apps/gateway/src/usage/test-mode.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { startGateway } from '../../apps/gateway/src/http/server.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { newDeviceCredential, openGatewayClient } from '../../ops/preview/gateway-client.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const ownerOf = credential => createHash('sha256').update(Buffer.from(credential, 'hex')).digest('hex')
const auth = credential => ({Authorization: 'Bearer ' + credential})
const post = (origin, path, body) => fetch(origin + path, {
  method: 'POST',
  headers: {Origin: origin, 'Content-Type': 'application/json', 'X-Studio-Request': 'desktop'},
  body: JSON.stringify(body),
})

function temp(t, prefix) {
  const directory = createTempDirectory(root, prefix)
  t.after(() => removeTempDirectory(root, directory))
  return directory
}

async function challenge(origin, credential, scope) {
  const server = await fetch(origin + '/v1/challenge', {
    method: 'POST', headers: {...auth(credential), 'Content-Type': 'application/json'},
    body: JSON.stringify({scope}),
  })
  assert.equal(server.status, 200)
  return await server.json()
}

function signed(key, issued, scope) {
  return {
    id: issued.id,
    nonce: issued.nonce,
    signature: key.sign(`${issued.id}.${issued.nonce}.${scope}`),
  }
}

function voucherBody(code, idempotencyKey, key, issued) {
  return {
    voucher: code,
    idempotencyKey,
    devicePublicKey: key.publicKey,
    challenge: signed(key, issued, 'redeem'),
  }
}

async function rawVoucher(origin, credential, body) {
  const response = await fetch(origin + '/v1/voucher', {
    method: 'POST',
    headers: {...auth(credential), 'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  })
  return {status: response.status, data: await response.json()}
}

test('item390 测试模式必须显式声明本地或测试环境，生产环境默认拒绝', () => {
  assert.equal(testModeFromEnvironment({}), false)
  assert.equal(testModeFromEnvironment({NODE_ENV: 'production'}), false)
  assert.equal(testModeFromEnvironment({STUDIO_ENV: 'local'}), false)
  assert.equal(testModeFromEnvironment({STUDIO_TEST_MODE: '1', STUDIO_ENV: 'local'}), true)
  assert.equal(testModeFromEnvironment({STUDIO_TEST_MODE: '1', STUDIO_ENV: 'test'}), true)
  for (const env of [
    {STUDIO_TEST_MODE: '1'},
    {STUDIO_TEST_MODE: '1', STUDIO_ENV: 'production'},
    {STUDIO_TEST_MODE: '1', STUDIO_ENV: 'local', NODE_ENV: 'production'},
    {STUDIO_TEST_MODE: 'true', STUDIO_ENV: 'local'},
    {STUDIO_TEST_MODE: '1', STUDIO_ENV: 'staging'},
  ]) {
    assert.throws(() => testModeFromEnvironment(env), /测试模式/)
  }
})

test('item390 默认账本不能生成测试码，显式测试模式可按额度生成且只留标记与审计', t => {
  const production = openLedger(':memory:')
  t.after(production.close)
  assert.throws(() => production.issueTest(500), /测试兑换码仅在本地测试环境可用/)

  const ledger = openLedger(':memory:', {testMode: true})
  t.after(ledger.close)
  for (const tokens of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, '100']) {
    assert.throws(() => ledger.issueTest(tokens), /测试额度无效/)
  }
  const code = ledger.issueTest(12345, 'qa')
  const rows = ledger.vouchers()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].test, true)
  assert.equal(rows[0].tier, null)
  assert.equal(rows[0].grant_tokens, 12345)
  assert.equal(rows[0].state, 'unused')
  assert.deepEqual(Object.keys(rows[0]).sort(),
    ['code_id', 'grant_tokens', 'issued_at', 'issued_by', 'reason', 'redeemed_at', 'redeemed_by', 'state', 'test', 'tier'])
  const listed = JSON.stringify(rows)
  assert.equal(listed.includes(code), false)
  assert.equal(listed.includes('digest'), false)
  const events = ledger.auditEvents({action: 'issue'})
  assert.equal(events.length, 1)
  assert.deepEqual(events[0].after, {state: 'unused', tier: null, grant_tokens: 12345, test: true})
})

test('item390 测试码兑换带 test 标记，同幂等键重放不重复加额，读回脱敏且 activated=true', async t => {
  const directory = createTempDirectory(root, 'test-voucher-flow-')
  const file = join(directory, 'gateway.sqlite')
  const ledger = openLedger(file, {testMode: true})
  const calls = []
  const provider = async request => {
    calls.push(request)
    return {status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
      usage: {input: 10, output: 5}}
  }
  const gateway = await startGateway({ledger, provider})
  const credential = newDeviceCredential()
  const other = newDeviceCredential()
  const key = deviceKeyFromCredential(credential)
  const client = openGatewayClient({origin: gateway.origin, credential})
  const otherClient = openGatewayClient({origin: gateway.origin, credential: other})
  try {
    const code = ledger.issueTest(4321, 'qa')
    const issued = await challenge(gateway.origin, credential, 'redeem')
    const first = await rawVoucher(gateway.origin, credential, voucherBody(code, 'same-key', key, issued))
    assert.equal(first.status, 200)
    assert.deepEqual(first.data.receipt,
      {code_id: first.data.receipt.code_id, tier: null, grant_tokens: 4321, added: 4321,
        redeemed_at: first.data.receipt.redeemed_at,
        activation_receipt_id: first.data.receipt.activation_receipt_id, replayed: false, test: true})
    assert.equal(first.data.activation.state, 'active')
    assert.equal(first.data.balance.balance_tokens, 4321)

    const replayChallenge = await challenge(gateway.origin, credential, 'redeem')
    const replay = await rawVoucher(gateway.origin, credential, voucherBody(code, 'same-key', key, replayChallenge))
    assert.equal(replay.status, 200)
    assert.equal(replay.data.receipt.replayed, true)
    assert.equal(replay.data.receipt.added, 4321)
    assert.equal(replay.data.receipt.test, true)
    assert.equal(replay.data.balance.balance_tokens, 4321)
    assert.equal(ledger.balance(ownerOf(credential)).grant_total_tokens, 4321)
    assert.equal(ledger.balance(ownerOf(credential)).balance_tokens, 4321)

    const readback = await client.balance()
    assert.equal(readback.activated, true)
    assert.equal(readback.balance, 4321)
    assert.equal(readback.test, true)
    const publicRead = await (await fetch(gateway.origin + '/v1/activation', {
      method: 'POST', headers: {...auth(credential), 'Content-Type': 'application/json'}, body: '{}',
    })).json()
    const exposed = JSON.stringify(publicRead)
    for (const leak of [credential, code, key.publicKey, 'voucherDigest', 'owner']) {
      assert.equal(exposed.includes(leak), false, leak + ' 泄漏到 /v1/activation')
    }
    assert.equal(publicRead.activation.state, 'active')
    assert.equal(publicRead.activation.test, true)
    assert.equal(publicRead.balance.balance_tokens, 4321)
    const otherRead = await otherClient.balance()
    assert.equal(otherRead.activated, false)
    assert.equal(otherRead.balance, 0)
    assert.equal(calls.length, 0)
  } finally {
    await gateway.close()
    ledger.close()
    removeTempDirectory(root, directory)
  }
})

test('item390 测试码可撤销、可过期并留 test 审计标记，已撤销或过期后拒绝兑换', async t => {
  const ledger = openLedger(':memory:', {testMode: true})
  t.after(ledger.close)
  const revokedCode = ledger.issueTest(1000, 'qa')
  const expiredCode = ledger.issueTest(2000, 'qa')
  const rows = ledger.vouchers()
  const revoked = rows.find(row => row.grant_tokens === 1000)
  const expired = rows.find(row => row.grant_tokens === 2000)
  ledger.revokeVoucher(revoked.code_id, 'qa', '清理测试码')
  ledger.expireVoucher(expired.code_id, 'qa', '到期')
  assert.equal(ledger.vouchers().find(row => row.code_id === revoked.code_id).state, 'revoked')
  assert.equal(ledger.vouchers().find(row => row.code_id === expired.code_id).state, 'expired')
  const revokeEvent = ledger.auditEvents({action: 'revoke'})[0]
  const expireEvent = ledger.auditEvents({action: 'expire'})[0]
  assert.equal(revokeEvent.after.test, true)
  assert.equal(expireEvent.after.test, true)

  const key = deviceKeyFromCredential('a'.repeat(64))
  const owner = ownerOf('a'.repeat(64))
  const issuedRevoked = ledger.issueChallenge(owner, 'redeem')
  assert.throws(() => ledger.redeem(owner, revokedCode, {
    idempotencyKey: 'revoked-key', devicePublicKey: key.publicKey,
    challenge: signed(key, issuedRevoked, 'redeem'),
  }), /兑换码已撤销/)
  const issuedExpired = ledger.issueChallenge(owner, 'redeem')
  assert.throws(() => ledger.redeem(owner, expiredCode, {
    idempotencyKey: 'expired-key', devicePublicKey: key.publicKey,
    challenge: signed(key, issuedExpired, 'redeem'),
  }), /兑换码已失效/)
  assert.equal(ledger.balance(owner).balance_tokens, 0)
  assert.equal(ledger.activation(owner).state, 'unactivated')
})

test('item390 测试码在非测试账本中不得兑换，已绑定的测试额度也不得出站或计费', async t => {
  const directory = createTempDirectory(root, 'test-voucher-isolation-')
  const file = join(directory, 'gateway.sqlite')
  const testLedger = openLedger(file, {testMode: true})
  const code = testLedger.issueTest(900, 'qa')
  const credential = newDeviceCredential()
  const key = deviceKeyFromCredential(credential)
  const owner = ownerOf(credential)
  const issued = testLedger.issueChallenge(owner, 'redeem')
  testLedger.redeem(owner, code, {
    idempotencyKey: 'test-redeem', devicePublicKey: key.publicKey,
    challenge: signed(key, issued, 'redeem'),
  })
  testLedger.close()

  const production = openLedger(file)
  t.after(() => {
    production.close()
    removeTempDirectory(root, directory)
  })
  assert.equal(production.activation(owner).state, 'unactivated')
  assert.equal(production.begin(owner, 'blocked-1', 'primary', 'task-a').state, 'inactive')
  assert.equal(production.begin(owner, 'blocked-1', 'primary', 'task-a').send, false)
  assert.deepEqual(production.pending(), [])
  assert.equal(production.balance(owner).consumed_tokens, 0)
  assert.equal(production.balance(owner).balance_tokens, 0)
  assert.equal(production.balance(owner).grant_total_tokens, 0)
  assert.equal(production.activation(owner).code_id, null)
  assert.deepEqual({...production.taskUsage(owner, 'task-a')}, {tokens: 0, paid: 0, pending: 0})

  const freshCredential = newDeviceCredential()
  const freshKey = deviceKeyFromCredential(freshCredential)
  const freshOwner = ownerOf(freshCredential)
  const challenge = production.issueChallenge(freshOwner, 'redeem')
  assert.throws(() => production.redeem(freshOwner, code, {
    idempotencyKey: 'production-redeem', devicePublicKey: freshKey.publicKey,
    challenge: signed(freshKey, challenge, 'redeem'),
  }), /测试兑换码仅在本地测试环境可用/)
  assert.equal(production.activation(freshOwner).state, 'unactivated')
  assert.equal(production.balance(freshOwner).balance_tokens, 0)

  const formalCode = production.issue(1, 'qa')
  const formalChallenge = production.issueChallenge(owner, 'redeem')
  assert.throws(() => production.redeem(owner, formalCode, {
    idempotencyKey: 'production-mixed', devicePublicKey: key.publicKey,
    challenge: signed(key, formalChallenge, 'redeem'),
  }), /测试额度与正式额度不能混用/)
  assert.equal(production.balance(owner).balance_tokens, 0)
  assert.equal(production.activation(owner).state, 'unactivated')
})

test('item390 /api/credits 返回 activated=true 且 balance>0 的脱敏读回，/api/write 未激活 fail-closed 不落 written 不派发不扣费', async t => {
  const directory = createTempDirectory(root, 'test-voucher-preview-')
  const work = join(directory, 'work')
  mkdirSync(work)
  const ledger = openLedger(join(directory, 'gateway.sqlite'), {testMode: true})
  const calls = []
  const provider = async request => {
    calls.push(request)
    return {status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
      usage: {input: 10, output: 5}}
  }
  const gateway = await startGateway({ledger, provider})
  const credential = newDeviceCredential()
  const key = deviceKeyFromCredential(credential)
  const client = openGatewayClient({origin: gateway.origin, credential})
  const journal = openJournal(join(work, 'conversation.sqlite'))
  const project = '5a0f6d5c-1c8a-42f6-9ec3-0b0168265aa1'
  const shelfCalls = []
  const page = target => ({...target, text: '', status: 'empty', revision: {number: 0}})
  const shelf = async request => {
    shelfCalls.push(request.action)
    if (request.action === 'catalog') return {ok: true, value: [{
      project: {id: project, title: '末班车', market: 'CN'}, updated_ms: 0, entries: [],
    }]}
    if (request.action === 'read') return {ok: true, value: page(request.target)}
    if (request.action === 'episodes') return {ok: true, value: []}
    return {ok: true, value: {}}
  }
  const agent = studioAgent({shelf, journal, write: client.write, taskUsage: client.taskUsage})
  const host = await startPreview({shelf: async () => ({ok: true, value: {}}), agent, credits: client})
  try {
    const before = await post(host.origin, '/api/credits', {})
    assert.equal(before.status, 200)
    const beforeText = await before.text()
    assert.deepEqual(JSON.parse(beforeText), {enabled: true, activated: false, balance: 0, last: []})
    const operation = randomUUID()
    const beforeWrite = await post(host.origin, '/api/write', {
      operation, prompt: '写一段。', kind: 'talk', project, season: 1, after: null,
    })
    const beforeWriteText = await beforeWrite.text()
    assert.match(beforeWriteText, /RUN_ERROR/)
    assert.doesNotMatch(beforeWriteText, /RUN_FINISHED|status":"written"/)
    const turn = journal.find(operation)
    assert.equal(turn.turn.state, 'inactive')
    assert.equal(turn.turn.meta.notSent, true)
    assert.equal(turn.turn.body, '')
    assert.equal(shelfCalls.includes('save'), false)
    assert.equal(calls.length, 0)
    assert.deepEqual(ledger.pending(), [])
    assert.equal(ledger.balance(ownerOf(credential)).consumed_tokens, 0)

    const code = ledger.issueTest(777, 'qa')
    const redeemed = await post(host.origin, '/api/credits', {voucher: code})
    const redeemedText = await redeemed.text()
    assert.equal(redeemed.status, 200)
    const account = JSON.parse(redeemedText)
    assert.equal(account.enabled, true)
    assert.equal(account.activated, true)
    assert.ok(account.balance > 0)
    assert.equal(account.balance, 777)
    assert.equal(account.test, true)
    for (const leak of [credential, code, key.publicKey, ownerOf(credential), 'digest', 'publicKey']) {
      assert.equal(redeemedText.includes(leak), false, leak + ' 泄漏到 /api/credits')
    }
    const after = await post(host.origin, '/api/credits', {})
    const afterText = await after.text()
    assert.equal(after.status, 200)
    const afterAccount = JSON.parse(afterText)
    assert.deepEqual(afterAccount, {enabled: true, activated: true, balance: 777, last: [], test: true})
    for (const leak of [credential, code, key.publicKey, ownerOf(credential), 'digest', 'publicKey']) {
      assert.equal(afterText.includes(leak), false, leak + ' 泄漏到 /api/credits')
    }
  } finally {
    await host.close()
    journal.close()
    await gateway.close()
    ledger.close()
    removeTempDirectory(root, directory)
  }
})

test('item390 测试模式启动网关读取 STUDIO_MODELS_FILE 即拒绝，不加载真实模型配置', t => {
  const directory = temp(t, 'test-voucher-start-')
  const result = spawnSync(process.execPath, ['ops/preview/gateway.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      STUDIO_CREDITS_DIR: directory,
      STUDIO_MODELS_FILE: join(directory, 'models.md'),
      STUDIO_TEST_MODE: '1',
      STUDIO_ENV: 'local',
    },
    encoding: 'utf8', windowsHide: true, timeout: 10000,
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /测试模式不读取真实模型配置/)
  assert.equal(existsSync(join(directory, 'gateway.sqlite')), false)
})

test('item390 测试模式在生产环境启动配置下拒绝，不创建账本', t => {
  const directory = temp(t, 'test-voucher-production-')
  const result = spawnSync(process.execPath, ['ops/preview/gateway.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      STUDIO_CREDITS_DIR: directory,
      STUDIO_TEST_MODE: '1',
      STUDIO_ENV: 'local',
      NODE_ENV: 'production',
    },
    encoding: 'utf8', windowsHide: true, timeout: 10000,
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /测试模式/)
  assert.equal(existsSync(join(directory, 'gateway.sqlite')), false)
})
