import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { activeCredits, inactiveCredits } from '../journeys/activation-harness.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const journeys = join(root, 'tests', 'journeys')
const source = name => readFileSync(join(journeys, name), 'utf8')

test('旅程激活走真实兑换签名：未激活先拒绝，兑换只加一次额度，签名写入按新余额扣减', async t => {
  const ledger = openLedger(':memory:')
  t.after(() => ledger.close())
  const owner = 'a'.repeat(64)
  const calls = []
  const provider = async (request, onText) => {
    calls.push(request)
    await onText('妹妹捏紧车票，')
    return { status: 'written', usage: { input: 20, output: 6 }, reported: 'fixture' }
  }

  const inactive = inactiveCredits(ledger, owner, provider)
  assert.deepEqual(inactive.balance(), { activated: false, balance: 0, last: [] })
  assert.deepEqual(await inactive.write({ operation: 'inactive-probe' }, () => {}),
    { status: 'inactive', notSent: true })
  assert.equal(calls.length, 0, '未激活不得发出模型调用')

  const code = ledger.issue()
  const redeemed = inactive.redeem(code)
  assert.equal(redeemed.added, 100_000_000)
  assert.equal(redeemed.activated, true)
  assert.equal(redeemed.balance, 100_000_000)
  assert.equal(ledger.activation(owner).state, 'active')
  const credited = ledger.balance(owner)
  assert.equal(credited.grant_total_tokens, 100_000_000)
  assert.equal(credited.consumed_tokens, 0)
  assert.equal(credited.balance_tokens, 100_000_000)

  const replay = inactive.redeem(code)
  assert.equal(replay.added, 0, '同一张码重放不得二次加额')
  assert.equal(replay.balance, 100_000_000)
  assert.equal(ledger.balance(owner).balance_tokens, 100_000_000)

  const written = await inactive.write({ operation: 'signed-write' }, () => {})
  assert.equal(written.status, 'written')
  assert.equal(calls.length, 1)
  const spent = ledger.balance(owner)
  assert.equal(spent.grant_total_tokens, 100_000_000)
  assert.equal(spent.consumed_tokens, 26)
  assert.equal(spent.balance_tokens, 99_999_974)

  const other = 'b'.repeat(64)
  const activated = await activeCredits(ledger, other, provider)
  assert.equal(activated.balance().activated, true)
  assert.equal(activated.balance().balance, 100_000_000)
  assert.equal(ledger.activation(other).state, 'active')
})

test('旅程源码不再出现旧账本字段：旧余额、旧兑换入口与旧文案都不得回流', () => {
  const files = readdirSync(journeys).filter(name => name.endsWith('.mjs'))
  const banned = [
    [/\bledger\.status\s*\(/, '旧账本状态读回'],
    [/\bcredits\.balance\(\)\.balance\b/, '旧余额字段'],
    [/\.balance\([^)]*\)\.balance\b/, '旧余额字段'],
    [/\bledger\.redeem\s*\(/, '绕过设备签名的兑换入口'],
    [/\b(?:200_000_000|199_999_974|199_994_000|199_988_000)\b/, '旧单档两亿口径'],
    [/1,999\./, '旧余额文案'],
    [/2,000 积分/, '旧兑换文案'],
  ]
  for (const name of files) {
    const text = source(name)
    for (const [pattern, label] of banned) {
      assert.equal(pattern.test(text), false, name + ' 仍带' + label)
    }
  }

  const gateway = source('gateway.mjs')
  assert.match(gateway, /ledger\.balance\(owner\)/)
  assert.match(gateway, /grant_total_tokens/)
  assert.match(gateway, /consumed_tokens/)
  assert.match(gateway, /balance_tokens/)
  assert.equal(gateway.includes('999\\.99974 积分'), true)

  const inspiration = source('inspiration.mjs')
  assert.match(inspiration, /100_000_000 - writingCalls \* 26 - planCost/)
  assert.match(inspiration, /ledger\.balance\(owner\)\.balance_tokens/)
  assert.equal(inspiration.includes('999\\.99792 积分'), true)

  const harness = source('activation-harness.mjs')
  assert.match(harness, /openDeviceClient\(/)
  assert.match(harness, /deviceKeyFromCredential\(owner\)/)
  assert.match(harness, /await credits\.redeem\(ledger\.issue\(\)\)/)

  const window = source('window.mjs')
  assert.match(window, /deviceCredential/)
  assert.match(window, /openDeviceClient/)

  const preview = readFileSync(join(root, 'ops', 'preview', 'gateway.mjs'), 'utf8')
  assert.doesNotMatch(preview, /\bledger\.status\s*\(/)
  assert.doesNotMatch(preview, /\bcredits\.balance\b/)
  assert.doesNotMatch(preview, /\b200_000_000\b/)
})
