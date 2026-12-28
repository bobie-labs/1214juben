import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { challengePayload, deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { VOUCHER_TIERS } from '../../apps/gateway/src/activation/voucher.mjs'
import { startGateway } from '../../apps/gateway/src/http/server.mjs'
import { newDeviceCredential, openGatewayClient } from '../../ops/preview/gateway-client.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const ownerOf = credential => createHash('sha256').update(Buffer.from(credential, 'hex')).digest('hex')
const auth = credential => ({ authorization: 'Bearer ' + credential })
const task = { operation: 'write-1', task: 'task-a', slot: 'primary', direct: true, maxTokens: 512,
  messages: [{ role: 'user', content: '末班车' }] }

// 竞兑子进程有两种角色：
// block  占住写锁，让并发兑换请求排在同一个写锁后面，制造确定的并发窗口；
// redeem 等对方握锁后提交兑换，各自带自己的挑战、兑换码与幂等键。
const RACE_SCRIPT = `
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
const [mode, root, file, ready, locked, ...rest] = process.argv.slice(1)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
if (mode === 'block') {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file)
  db.exec('BEGIN IMMEDIATE')
  writeFileSync(locked, 'locked')
  await sleep(2000)
  db.exec('COMMIT')
  db.close()
} else {
  const { pathToFileURL } = await import('node:url')
  const { openLedger } = await import(pathToFileURL(root + 'apps/gateway/src/usage/ledger.mjs').href)
  const { deviceKeyFromCredential } =
    await import(pathToFileURL(root + 'apps/gateway/src/activation/device-key.mjs').href)
  const [credential, voucher, challengeId, challengeNonce, signature, idempotencyKey] = rest
  const key = deviceKeyFromCredential(credential)
  const ledger = openLedger(file)
  try {
    writeFileSync(ready, 'ready')
    const deadline = Date.now() + 15000
    while (!existsSync(locked) && Date.now() < deadline) await sleep(20)
    const result = ledger.redeem(
      createHash('sha256').update(Buffer.from(credential, 'hex')).digest('hex'),
      voucher,
      {
        idempotencyKey, devicePublicKey: key.publicKey,
        challenge: { id: challengeId, nonce: challengeNonce, signature },
      },
    )
    console.log(JSON.stringify({ outcome: 'redeemed', grant_tokens: result.receipt.grant_tokens }))
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'rejected', message: error.message }))
  } finally {
    ledger.close()
  }
}
`

function childOutput(child) {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('exit', code => {
      if (code !== 0) reject(new Error(stderr || `子进程退出码 ${code}`))
      else resolve(stdout.trim())
    })
  })
}

async function waitForMarker(file, errorText) {
  const deadline = Date.now() + 10_000
  while (!existsSync(file) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(existsSync(file), true, errorText)
}

// 在写锁被占住时启动两个兑换子进程，释放锁后它们同时进入兑换事务。
async function raceRedemptions(directory, file, requests) {
  const locked = join(directory, 'locked')
  const blocker = spawn(process.execPath, [
    '--input-type=module', '--eval', RACE_SCRIPT,
    'block', root, file, join(directory, 'blocker-ready'), locked,
  ], { cwd: root, windowsHide: true })
  const blockerDone = childOutput(blocker)
  const children = []
  try {
    await waitForMarker(locked, '阻塞子进程未占住写锁')
    for (const [index, request] of requests.entries()) {
      children.push(spawn(process.execPath, [
        '--input-type=module', '--eval', RACE_SCRIPT,
        'redeem', root, file, join(directory, `ready-${index}`), locked, ...request,
      ], { cwd: root, windowsHide: true }))
    }
    await Promise.all(children.map((child, index) => waitForMarker(
      join(directory, `ready-${index}`), `竞兑子进程 ${index} 未就绪`,
    )))
  } finally {
    blocker.kill()
  }
  await blockerDone.catch(() => {})
  return Promise.all(children.map(childOutput))
}

function raceRequest(credential, voucher, issued, key, idempotencyKey) {
  return [
    credential, voucher, issued.id, issued.nonce,
    key.sign(challengePayload(issued.id, issued.nonce, 'redeem')), idempotencyKey,
  ]
}

async function withGateway(run, options = {}) {
  const directory = createTempDirectory(root, 'activation-')
  const ledger = openLedger(join(directory, 'gateway.sqlite'))
  const calls = []
  const provider = async (request, onText) => {
    calls.push(request)
    const result = typeof options.result === 'function' ? options.result(request) : options.result
    if (result?.text !== undefined) await onText(result.text)
    return result ?? { status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
      text: '正文', usage: { input: 10, output: 5 } }
  }
  const gateway = await startGateway({ ledger, provider })
  const credentialA = newDeviceCredential()
  const credentialB = newDeviceCredential()
  try {
    return await run({
      ledger, gateway, calls, directory, credentialA, credentialB,
      ownerA: ownerOf(credentialA), ownerB: ownerOf(credentialB),
      clientA: openGatewayClient({ origin: gateway.origin, credential: credentialA }),
      clientB: openGatewayClient({ origin: gateway.origin, credential: credentialB }),
    })
  } finally {
    await gateway.close()
    ledger.close()
    removeTempDirectory(root, directory)
  }
}

function raw(origin, { method = 'POST', path, headers = {}, body } = {}) {
  const url = new URL(origin)
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: '127.0.0.1', port: Number(url.port), method, path, agent: false,
      headers: {
        host: url.host,
        ...headers,
        'content-type': 'application/json',
        ...(payload === undefined ? {} : { 'content-length': String(payload.length) }),
      },
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({
        status: response.statusCode, text: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    request.on('error', reject)
    request.end(payload)
  })
}

async function challenge(origin, credential, scope) {
  const response = await raw(origin, { path: '/v1/challenge', headers: auth(credential), body: { scope } })
  assert.equal(response.status, 200)
  return JSON.parse(response.text)
}

function signed(key, issued, scope) {
  return {
    id: issued.id, nonce: issued.nonce,
    signature: key.sign(challengePayload(issued.id, issued.nonce, scope)),
  }
}

function voucherBody(code, credential, key, issued, extra = {}) {
  return {
    voucher: code,
    idempotencyKey: 'key-' + code.slice(0, 8),
    devicePublicKey: key.publicKey,
    challenge: signed(key, issued, 'redeem'),
    ...extra,
  }
}

test('#348 三档兑换码只发放本档额度，明文只在发放那一刻出现一次', async () => {
  await withGateway(async ({ ledger, gateway, clientA, credentialA }) => {
    const key = deviceKeyFromCredential(credentialA)
    let balance = 0
    for (const tier of [1, 2, 3]) {
      const code = ledger.issue(tier, 'operator')
      const issued = await challenge(gateway.origin, credentialA, 'redeem')
      const response = await raw(gateway.origin, {
        path: '/v1/voucher', headers: auth(credentialA), body: voucherBody(code, credentialA, key, issued),
      })
      assert.equal(response.status, 200)
      const receipt = JSON.parse(response.text).receipt
      balance += VOUCHER_TIERS[tier]
      assert.equal(receipt.tier, tier)
      assert.equal(receipt.grant_tokens, VOUCHER_TIERS[tier])
      assert.equal(receipt.added, VOUCHER_TIERS[tier])
      assert.equal(JSON.parse(response.text).balance.balance_tokens, balance)
    }
    assert.equal((await clientA.balance()).balance, balance)
    // 服务端只留摘要与档位，列表里没有明文码，也没有可再次使用的凭据。
    const rows = ledger.vouchers()
    assert.equal(rows.length, 3)
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(),
        ['code_id', 'grant_tokens', 'issued_at', 'issued_by', 'reason', 'redeemed_at', 'redeemed_by',
          'state', 'tier', 'test'].sort())
      assert.equal(row.state, 'redeemed')
      assert.equal(row.test, false)
    }
    const listed = JSON.stringify(rows)
    for (const row of rows) {
      assert.equal(listed.includes(row.code_id), true)
      assert.equal(listed.includes(row.redeemed_by), true)
    }
    assert.equal(listed.includes('digest'), false)
  })
})

test('#348 坏码、未知码、已兑换、已撤销、已失效的码一律拒绝，余额不变', async () => {
  await withGateway(async ({ ledger, gateway, clientA, clientB, credentialA, credentialB }) => {
    const key = deviceKeyFromCredential(credentialA)
    const unknown = 'f'.repeat(32)
    const revoked = ledger.issue(1, 'operator')
    const revokedId = ledger.vouchers()[0].code_id
    const expired = ledger.issue(1, 'operator')
    const expiredId = ledger.vouchers()[0].code_id
    const taken = ledger.issue(1, 'operator')
    ledger.revokeVoucher(revokedId, 'operator', '退款')
    ledger.expireVoucher(expiredId, 'operator', '过期')

    const before = (await clientA.balance()).balance
    const attempts = [
      [unknown, '没有找到这个兑换码。'],
      [revoked, '兑换码已撤销。'],
      [expired, '兑换码已失效。'],
    ]
    for (const [code, message] of attempts) {
      const issued = await challenge(gateway.origin, credentialA, 'redeem')
      const response = await raw(gateway.origin, {
        path: '/v1/voucher', headers: auth(credentialA), body: voucherBody(code, credentialA, key, issued),
      })
      assert.equal(response.status, 409)
      assert.equal(JSON.parse(response.text).message, message)
    }
    // 已被别的设备兑换的码：拒绝并记异常，不给第二台设备增加额度。
    await clientB.redeem(taken)
    const issued = await challenge(gateway.origin, credentialA, 'redeem')
    const bound = await raw(gateway.origin, {
      path: '/v1/voucher', headers: auth(credentialA), body: voucherBody(taken, credentialA, key, issued),
    })
    assert.equal(bound.status, 409)
    assert.equal(JSON.parse(bound.text).message, '兑换码已绑定另一台电脑。')
    assert.equal((await clientA.balance()).balance, before)
    assert.equal((await clientB.balance()).balance, VOUCHER_TIERS[1])
  })
})

test('#348 同一兑换码重放取回原回执，不二次增加额度', async () => {
  await withGateway(async ({ ledger, gateway, clientA, credentialA }) => {
    const key = deviceKeyFromCredential(credentialA)
    const code = ledger.issue(1, 'operator')
    const first = await challenge(gateway.origin, credentialA, 'redeem')
    const redeemed = await raw(gateway.origin, {
      path: '/v1/voucher', headers: auth(credentialA), body: voucherBody(code, credentialA, key, first),
    })
    assert.equal(redeemed.status, 200)
    assert.equal(JSON.parse(redeemed.text).receipt.replayed, false)
    const balance = (await clientA.balance()).balance
    // 回执丢失后原样重试：取回同一张回执，余额不再增加。
    const second = await challenge(gateway.origin, credentialA, 'redeem')
    const replay = await raw(gateway.origin, {
      path: '/v1/voucher', headers: auth(credentialA), body: voucherBody(code, credentialA, key, second),
    })
    assert.equal(replay.status, 200)
    assert.equal(JSON.parse(replay.text).receipt.replayed, true)
    assert.equal(JSON.parse(replay.text).receipt.added, VOUCHER_TIERS[1])
    assert.equal((await clientA.balance()).balance, balance)
    // 换一把幂等键再来一次：码已兑换，直接拒绝，余额不动。
    await assert.rejects(clientA.redeem(code), /兑换码已兑换/)
    assert.equal((await clientA.balance()).balance, balance)
  })
})

test('#348 撤销或失效后付费出站前拒绝，作品读写语义不变', async () => {
  await withGateway(async ({ ledger, gateway, calls, clientA, credentialA }) => {
    await clientA.redeem(ledger.issue(1, 'operator'))
    const before = (await clientA.balance()).balance
    ledger.revokeActivation(ownerOf(credentialA), 'operator', '退款撤销')
    const refused = await clientA.write({ ...task }, () => assert.fail('停用后不得出站'))
    assert.deepEqual(refused, { status: 'inactive', notSent: true })
    assert.equal(calls.length, 0)
    assert.equal((await clientA.balance()).balance, before)
    // 停用后读回与用量查询照常给出确定结果，作品读写不受影响。
    const readback = await clientA.balance()
    assert.equal(readback.activated, false)
    assert.deepEqual(await clientA.taskUsage('task-a'), { tokens: 0, paid: 0, pending: 0 })
    // 停用设备不能靠再兑换一张码自行恢复。
    await assert.rejects(clientA.redeem(ledger.issue(1, 'operator')), /设备激活已失效/)
    assert.equal(calls.length, 0)
  })
})

test('#348 挑战签名失败、跨设备复用与重放都拒绝并留审计', async () => {
  await withGateway(async ({ ledger, gateway, clientA, credentialA, credentialB }) => {
    await clientA.redeem(ledger.issue(1, 'operator'))
    const key = deviceKeyFromCredential(credentialA)
    const other = deviceKeyFromCredential(credentialB)
    const code = ledger.issue(1, 'operator')
    // 签名不是本机私钥签的：拒绝并记一次连续失败。
    const issued = await challenge(gateway.origin, credentialA, 'redeem')
    const forged = await raw(gateway.origin, {
      path: '/v1/voucher', headers: auth(credentialA),
      body: voucherBody(code, credentialA, other, issued),
    })
    assert.equal(forged.status, 409)
    assert.equal(JSON.parse(forged.text).message, '挑战签名无效。')
    // 别的设备的挑战不能拿来用。
    const foreign = await challenge(gateway.origin, credentialB, 'redeem')
    const crossed = await raw(gateway.origin, {
      path: '/v1/voucher', headers: auth(credentialA),
      body: voucherBody(code, credentialA, key, foreign),
    })
    assert.equal(crossed.status, 409)
    assert.equal(JSON.parse(crossed.text).message, '挑战签名无效。')
    // 同一挑战重放：一次性挑战用过即作废。
    const good = await challenge(gateway.origin, credentialA, 'redeem')
    const body = voucherBody(code, credentialA, key, good)
    assert.equal((await raw(gateway.origin, { path: '/v1/voucher', headers: auth(credentialA), body })).status, 200)
    const replay = await raw(gateway.origin, { path: '/v1/voucher', headers: auth(credentialA), body })
    assert.equal(replay.status, 409)
    assert.equal(JSON.parse(replay.text).message, '挑战已失效，请重新确认设备。')
    const failures = ledger.auditEvents({ action: 'challenge_fail' })
    assert.equal(failures.length, 2)
    assert.equal(failures.every(event => event.actor === ownerOf(credentialA)), true)
  })
})

test('#348 连续签名失败自动停用并留停用审计', async () => {
  await withGateway(async ({ ledger, gateway, calls, clientA, credentialA }) => {
    await clientA.redeem(ledger.issue(1, 'operator'))
    const other = deviceKeyFromCredential('b'.repeat(64))
    const code = ledger.issue(1, 'operator')
    for (let attempt = 0; attempt < 3; attempt++) {
      const issued = await challenge(gateway.origin, credentialA, 'redeem')
      const response = await raw(gateway.origin, {
        path: '/v1/voucher', headers: auth(credentialA), body: voucherBody(code, credentialA, other, issued),
      })
      assert.equal(response.status, 409)
      assert.equal(JSON.parse(response.text).message, '挑战签名无效。')
    }
    assert.equal(ledger.activation(ownerOf(credentialA)).state, 'revoked')
    assert.equal(ledger.auditEvents({ action: 'anomaly_disable' }).length, 1)
    const refused = await clientA.write({ ...task }, () => assert.fail('异常停用后不得出站'))
    assert.deepEqual(refused, { status: 'inactive', notSent: true })
    assert.equal(calls.length, 0)
  })
})

test('#348 缓存命中按 0 计入消耗，余额公式只认实际消耗', async () => {
  await withGateway(async ({ ledger, gateway, clientA, credentialA }) => {
    await clientA.redeem(ledger.issue(1, 'operator'))
    const receipt = await clientA.write({ ...task }, () => {})
    assert.deepEqual(receipt.usage, { input: 40, output: 20 })
    const balance = ledger.balance(ownerOf(credentialA))
    assert.equal(balance.grant_total_tokens, VOUCHER_TIERS[1])
    assert.equal(balance.consumed_tokens, 60)
    assert.equal(balance.balance_tokens, VOUCHER_TIERS[1] - 60)
    assert.equal(balance.cache_input_tokens, 60)
    assert.equal(balance.cache_counted_tokens, 0)
    assert.equal(balance.last[0].input, 40)
  }, { result: { status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
    text: '正文', usage: { input: 100, output: 20, cache: 60 } } })
})

test('#348 末笔只扣到零，余额不为负，额度用尽后不再出站', async () => {
  await withGateway(async ({ ledger, gateway, calls, clientA, credentialA }) => {
    await clientA.redeem(ledger.issue(1, 'operator'))
    ledger.adjust(ownerOf(credentialA), -(VOUCHER_TIERS[1] - 30), 'operator', '测试额度上限')
    const receipt = await clientA.write({ ...task }, () => {})
    assert.deepEqual(receipt.usage, { input: 90, output: 10 })
    const balance = ledger.balance(ownerOf(credentialA))
    assert.equal(balance.grant_total_tokens, 30)
    assert.equal(balance.consumed_tokens, 30)
    assert.equal(balance.balance_tokens, 0)
    const refused = await clientA.write({ ...task, operation: 'write-2' }, () => assert.fail('额度用尽后不得出站'))
    assert.deepEqual(refused, { status: 'exhausted', notSent: true })
    assert.equal(calls.length, 1)
    assert.equal(ledger.balance(ownerOf(credentialA)).balance_tokens, 0)
  }, { result: { status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
    text: '正文', usage: { input: 90, output: 10 } } })
})

test('#348 客户端不得自造档位、生成兑换码或拿到上游凭据', async () => {
  await withGateway(async ({ ledger, gateway, clientA, credentialA }) => {
    const key = deviceKeyFromCredential(credentialA)
    const code = ledger.issue(1, 'operator')
    const issued = await challenge(gateway.origin, credentialA, 'redeem')
    for (const extra of [{ tier: 3 }, { grantTokens: 999_999_999 }, { balance: 999_999_999 },
      { apiKey: 'secret' }]) {
      const response = await raw(gateway.origin, {
        path: '/v1/voucher', headers: auth(credentialA), body: voucherBody(code, credentialA, key, issued, extra),
      })
      assert.equal(response.status, 400)
      assert.equal(JSON.parse(response.text).message, '请求内容无效。')
    }
    // 服务端没有发放兑换码的对外入口。
    const issue = await raw(gateway.origin, {
      path: '/v1/voucher/issue', headers: auth(credentialA), body: { tier: 3 },
    })
    assert.equal(issue.status, 404)
    const readback = await raw(gateway.origin, { path: '/v1/activation', headers: auth(credentialA), body: {} })
    assert.equal(readback.status, 200)
    const value = JSON.parse(readback.text)
    assert.deepEqual(Object.keys(value).sort(), ['activation', 'balance'])
    assert.deepEqual(Object.keys(value.activation).sort(),
      ['activation_receipt_id', 'code_id', 'device_key_digest', 'expired_at', 'first_activation_at',
        'revoked_at', 'state'])
    assert.deepEqual(Object.keys(value.balance).sort(),
      ['balance_tokens', 'cache_counted_tokens', 'cache_input_tokens', 'consumed_tokens',
        'grant_total_tokens', 'last'])
    const exposed = JSON.stringify(value)
    assert.equal(exposed.includes(credentialA), false)
    assert.equal(exposed.includes(key.publicKey), false)
    assert.equal(exposed.includes('BEGIN'), false)
  })
})

test('#348 审计留全发放、兑换、结算、调整、撤销、失效与异常动作', async () => {
  await withGateway(async ({ ledger, gateway, clientA, credentialA, ownerA }) => {
    const code = ledger.issue(1, 'operator')
    const revoked = ledger.issue(1, 'operator')
    const revokedId = ledger.vouchers()[0].code_id
    const expired = ledger.issue(1, 'operator')
    const expiredId = ledger.vouchers()[0].code_id
    await clientA.redeem(code)
    await clientA.write({ ...task }, () => {})
    ledger.adjust(ownerA, -1, 'operator', '手工调整')
    ledger.revokeVoucher(revokedId, 'operator', '退款')
    ledger.expireVoucher(expiredId, 'operator', '过期')
    ledger.revokeActivation(ownerA, 'operator', '撤销激活')
    const actions = new Set(ledger.auditEvents().map(event => event.action))
    for (const action of ['issue', 'redeem', 'settle', 'adjust', 'revoke', 'expire']) {
      assert.equal(actions.has(action), true, action)
    }
    for (const event of ledger.auditEvents()) {
      assert.equal(typeof event.audit_event_id, 'string')
      assert.equal(typeof event.actor, 'string')
      assert.equal(Number.isSafeInteger(event.timestamp), true)
      assert.equal(event.target === null || typeof event.target === 'string', true)
      assert.equal(event.before === null || typeof event.before === 'object', true)
      assert.equal(event.after === null || typeof event.after === 'object', true)
    }
    const settle = ledger.auditEvents({ action: 'settle' })
    assert.equal(settle.length, 1)
    assert.equal(settle[0].after.consumed_tokens, 15)
    const states = new Map(ledger.vouchers().map(row => [row.code_id, row.state]))
    assert.equal(states.get(revokedId), 'revoked')
    assert.equal(states.get(expiredId), 'expired')
    assert.equal([...states.values()].filter(state => state === 'redeemed').length, 1)
  })
})

test('#348 撤销与失效返回的服务端回执带真实 audit_event_id，并对应到审计事件', async () => {
  await withGateway(async ({ ledger, clientA, clientB, ownerA, ownerB }) => {
    await clientA.redeem(ledger.issue(1, 'operator'))
    await clientB.redeem(ledger.issue(1, 'operator'))
    const revoked = ledger.revokeActivation(ownerA, 'operator', '退款撤销')
    const expired = ledger.expireActivation(ownerB, 'operator', '到期失效')
    assert.equal(revoked.state, 'revoked')
    assert.equal(expired.state, 'expired')
    assert.match(revoked.audit_event_id, /^audit_[0-9a-f]{16}$/)
    assert.match(expired.audit_event_id, /^audit_[0-9a-f]{16}$/)
    assert.notEqual(revoked.audit_event_id, expired.audit_event_id)
    const revokeEvents = ledger.auditEvents({ action: 'revoke' }).filter(event => event.actor === 'operator')
    const expireEvents = ledger.auditEvents({ action: 'expire' }).filter(event => event.actor === 'operator')
    assert.equal(revokeEvents.length, 1)
    assert.equal(expireEvents.length, 1)
    assert.equal(revokeEvents[0].audit_event_id, revoked.audit_event_id)
    assert.equal(expireEvents[0].audit_event_id, expired.audit_event_id)
    assert.equal(revokeEvents[0].reason, '退款撤销')
    assert.equal(expireEvents[0].reason, '到期失效')
    assert.equal(ledger.activation(ownerA).state, 'revoked')
    assert.equal(ledger.activation(ownerB).state, 'expired')
  })
})

test('#348 两台设备并发抢同一张码只有一台成功，额度只加一次', async () => {
  const directory = createTempDirectory(root, 'activation-race-')
  const file = join(directory, 'gateway.sqlite')
  const ledger = openLedger(file)
  const code = ledger.issue(1, 'operator')
  const credentialA = newDeviceCredential()
  const credentialB = newDeviceCredential()
  const ownerA = ownerOf(credentialA)
  const ownerB = ownerOf(credentialB)
  const keyA = deviceKeyFromCredential(credentialA)
  const keyB = deviceKeyFromCredential(credentialB)
  const challengeA = ledger.issueChallenge(ownerA, 'redeem')
  const challengeB = ledger.issueChallenge(ownerB, 'redeem')
  try {
    const results = (await raceRedemptions(directory, file, [
      raceRequest(credentialA, code, challengeA, keyA, 'race-key-a'),
      raceRequest(credentialB, code, challengeB, keyB, 'race-key-b'),
    ])).map(text => JSON.parse(text))
    const winners = results.filter(result => result.outcome === 'redeemed')
    const losers = results.filter(result => result.outcome === 'rejected')
    assert.equal(winners.length, 1, JSON.stringify(results))
    assert.equal(losers.length, 1, JSON.stringify(results))
    assert.equal(winners[0].grant_tokens, VOUCHER_TIERS[1])
    assert.equal(losers[0].message, '兑换码已绑定另一台电脑。')
    const granted = ledger.balance(ownerA).grant_total_tokens + ledger.balance(ownerB).grant_total_tokens
    assert.equal(granted, VOUCHER_TIERS[1])
    assert.equal(ledger.vouchers()[0].state, 'redeemed')
    assert.equal(ledger.auditEvents({ action: 'redeem' }).length, 1)
    const winnerOwner = ledger.balance(ownerA).grant_total_tokens ? ownerA : ownerB
    const loserOwner = winnerOwner === ownerA ? ownerB : ownerA
    const anomalies = ledger.auditEvents({ action: 'challenge_fail' }).filter(event => event.actor === loserOwner)
    assert.equal(anomalies.length, 1)
    assert.equal(anomalies[0].reason, '兑换码已绑定另一台电脑。')
  } finally {
    ledger.close()
    removeTempDirectory(root, directory)
  }
})

test('#348 同一挑战并发兑换两张不同码只有一张成功，一次性挑战不可复用', async () => {
  const directory = createTempDirectory(root, 'activation-challenge-race-')
  const file = join(directory, 'gateway.sqlite')
  const ledger = openLedger(file)
  const codeA = ledger.issue(1, 'operator')
  const codeB = ledger.issue(2, 'operator')
  const credential = newDeviceCredential()
  const owner = ownerOf(credential)
  const key = deviceKeyFromCredential(credential)
  const issued = ledger.issueChallenge(owner, 'redeem')
  try {
    const results = (await raceRedemptions(directory, file, [
      raceRequest(credential, codeA, issued, key, 'challenge-race-a'),
      raceRequest(credential, codeB, issued, key, 'challenge-race-b'),
    ])).map(text => JSON.parse(text))
    const winners = results.filter(result => result.outcome === 'redeemed')
    const losers = results.filter(result => result.outcome === 'rejected')
    assert.equal(winners.length, 1, JSON.stringify(results))
    assert.equal(losers.length, 1, JSON.stringify(results))
    assert.equal(losers[0].message, '挑战已失效，请重新确认设备。')
    assert.equal(ledger.balance(owner).grant_total_tokens, winners[0].grant_tokens)
    assert.equal(ledger.auditEvents({ action: 'redeem' }).length, 1)
    assert.equal(ledger.auditEvents({ action: 'challenge_fail' }).length, 0)
    const redeemedIds = ledger.vouchers().filter(row => row.state === 'redeemed').map(row => row.code_id)
    assert.equal(redeemedIds.length, 1)
    assert.equal(ledger.auditEvents({ action: 'redeem' })[0].target, redeemedIds[0])
  } finally {
    ledger.close()
    removeTempDirectory(root, directory)
  }
})

test('#348 公开拒绝只有一条提示，不泄漏内部实现', async () => {
  await withGateway(async ({ ledger, gateway, credentialA, credentialB }) => {
    const keyA = deviceKeyFromCredential(credentialA)
    const keyB = deviceKeyFromCredential(credentialB)
    const code = ledger.issue(1, 'operator')
    const revoked = ledger.issue(1, 'operator')
    ledger.revokeVoucher(ledger.vouchers()[0].code_id, 'operator', '退款')
    const expired = ledger.issue(1, 'operator')
    ledger.expireVoucher(ledger.vouchers()[0].code_id, 'operator', '过期')

    const cases = []
    const attempt = async (credential, voucher, extra = {}) => {
      const issued = await challenge(gateway.origin, credential, 'redeem')
      const response = await raw(gateway.origin, {
        path: '/v1/voucher', headers: auth(credential),
        body: voucherBody(voucher, credential, keyA, issued, extra),
      })
      cases.push(response)
      return response
    }
    const malformed = await attempt(credentialA, 'not-a-code')
    const unknown = await attempt(credentialA, 'f'.repeat(32))
    const revokedResponse = await attempt(credentialA, revoked)
    const expiredResponse = await attempt(credentialA, expired)
    const badKey = await attempt(credentialA, code, { devicePublicKey: 'not-a-public-key' })
    // 公钥格式合法但不是本机私钥签的：签名校验先拦下。
    const wrongKey = await attempt(credentialA, code, { devicePublicKey: keyB.publicKey })

    const expected = [
      [malformed, 409, '请核对兑换码。'],
      [unknown, 409, '没有找到这个兑换码。'],
      [revokedResponse, 409, '兑换码已撤销。'],
      [expiredResponse, 409, '兑换码已失效。'],
      [badKey, 409, '设备公钥无效。'],
      [wrongKey, 409, '挑战签名无效。'],
    ]
    for (const [response, status, message] of expected) {
      assert.equal(response.status, status, message)
      const body = JSON.parse(response.text)
      // 公开形状只有一个提示字段，不带错误类型、堆栈或内部路径。
      assert.deepEqual(Object.keys(body), ['message'])
      assert.equal(body.message, message)
      for (const leak of ['RangeError', 'Error:', 'at ', 'sqlite', 'apps/', 'node_modules', credentialA, keyA.publicKey]) {
        assert.equal(response.text.includes(leak), false, leak + ' 泄漏到公开响应')
      }
    }
    // 请求形状错误走 400，认证错误走 401，形状同样只有一条提示。
    const shapeError = await raw(gateway.origin, {
      path: '/v1/voucher', headers: auth(credentialA), body: { voucher: code, tier: 3 },
    })
    assert.equal(shapeError.status, 400)
    assert.deepEqual(JSON.parse(shapeError.text), { message: '请求内容无效。' })
    const badIdempotency = await raw(gateway.origin, {
      path: '/v1/voucher', headers: auth(credentialA),
      body: { voucher: code, idempotencyKey: 'bad key!', devicePublicKey: 'x', challenge: {} },
    })
    assert.equal(badIdempotency.status, 400)
    assert.deepEqual(JSON.parse(badIdempotency.text), { message: '请求内容无效。' })
    const authError = await raw(gateway.origin, {
      path: '/v1/voucher', headers: { authorization: 'Bearer not-a-credential' }, body: {},
    })
    assert.equal(authError.status, 401)
    assert.deepEqual(JSON.parse(authError.text), { message: '设备凭据无效。' })
    assert.equal(cases.length, 6)
  })
})

test('#348 同设备已有在途或待核交易时再发起新付费动作即并发超限：立即停用、写审计、后续出站拒绝', async () => {
  for (const state of ['running', 'unknown']) {
    await withGateway(async ({ ledger, gateway, calls, clientA, credentialA, ownerA }) => {
      await clientA.redeem(ledger.issue(1, 'operator'))
      const key = deviceKeyFromCredential(credentialA)
      const before = ledger.balance(ownerA)
      // 同一设备已有一笔在途/待核调用（服务端账本事实），此时再发起新的付费动作。
      assert.deepEqual(ledger.begin(ownerA, 'busy-1', 'primary', 'task-busy'), { state: 'running', send: true })
      if (state === 'unknown') ledger.finish(ownerA, 'busy-1', null)
      assert.equal(ledger.balance(ownerA).pending, state)

      const issued = await challenge(gateway.origin, credentialA, 'write-next')
      const response = await raw(gateway.origin, {
        path: '/v1/write', headers: auth(credentialA),
        body: { ...task, operation: 'write-next', task: 'task-next', challenge: signed(key, issued, 'write-next') },
      })
      // 公开错误形状只有一条 message，不泄漏内部实现或凭据。
      assert.equal(response.status, 409)
      assert.deepEqual(Object.keys(JSON.parse(response.text)), ['message'])
      assert.deepEqual(JSON.parse(response.text), { message: '设备并发超限，激活已停用，请联系管理员。' })
      for (const leak of ['RangeError', 'Error:', 'at ', 'sqlite', 'apps/', 'node_modules', credentialA, key.publicKey]) {
        assert.equal(response.text.includes(leak), false, leak + ' 泄漏到公开响应')
      }
      // 立即停用该设备/激活并写 anomaly_disable 审计；余额不被改动。
      assert.equal(ledger.activation(ownerA).state, 'revoked')
      const events = ledger.auditEvents({ action: 'anomaly_disable' })
      assert.equal(events.length, 1)
      assert.equal(events[0].actor, ownerA)
      assert.deepEqual(events[0].before, { activation_state: 'active' })
      assert.deepEqual(events[0].after, { activation_state: 'revoked' })
      assert.match(events[0].reason, /并发超限/)
      assert.equal(ledger.balance(ownerA).grant_total_tokens, before.grant_total_tokens)
      assert.equal(ledger.balance(ownerA).consumed_tokens, before.consumed_tokens)
      assert.equal(calls.length, 0)
      // 后续 device 出站拒绝，模型调用保持 0，余额不变。
      assert.deepEqual(await clientA.write({ ...task, operation: 'write-after', task: 'task-next' },
        () => assert.fail('停用后不得出站')), { status: 'inactive', notSent: true })
      assert.equal(calls.length, 0)
      assert.equal(ledger.balance(ownerA).balance_tokens, before.balance_tokens)
    })
  }
})
