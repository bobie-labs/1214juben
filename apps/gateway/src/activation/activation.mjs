import { randomBytes } from 'node:crypto'
import { challengePayload, keyDigest, verifySignature } from './device-key.mjs'
import { isVoucherCode, voucherDigest } from './voucher.mjs'

// 一次性挑战有效期与连续失败停用阈值。失败只针对设备确认，不把超时当成可疑复制。
export const CHALLENGE_TTL_MS = 60_000
export const ANOMALY_LIMIT = 3

function accountKey(owner) {
  verify(typeof owner === 'string' && /^[a-f0-9]{64}$/.test(owner), '设备凭据无效')
}
function verify(condition, message) {
  if (!condition) throw new RangeError(message)
}

export function createActivation(db, { audit, vouchers, account, atomic, balance, activation, testMode = false }) {
  const challengeInsert = db.prepare(`INSERT INTO challenges(id,owner,scope,nonce,issued_at,expires_at)
    VALUES(?,?,?,?,?,?)`)
  const challengeRow = db.prepare('SELECT * FROM challenges WHERE id=?')
  const challengeUse = db.prepare('UPDATE challenges SET used_at=? WHERE id=? AND used_at IS NULL')
  const resetAnomaly = db.prepare('UPDATE accounts SET anomaly_fails=0 WHERE owner=?')

  function issueChallenge(owner, scope) {
    accountKey(owner)
    verify(typeof scope === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(scope), '挑战范围无效。')
    const id = 'chal_' + randomBytes(12).toString('hex')
    const nonce = randomBytes(16).toString('hex')
    const issued_at = Date.now()
    const expires_at = issued_at + CHALLENGE_TTL_MS
    challengeInsert.run(id, owner, scope, nonce, issued_at, expires_at)
    return { id, nonce, expires_at }
  }

  function deviceKey(owner) {
    return account.get(owner)?.device_public_key ?? null
  }

  function noteFailure(owner, reason) {
    account.ensure(owner)
    const fails = account.bumpAnomaly(owner)
    audit.record({
      actor: owner, action: 'challenge_fail', target: null,
      before: { anomaly_fails: fails - 1 }, after: { anomaly_fails: fails }, reason,
    })
    if (fails >= ANOMALY_LIMIT) disable(owner, reason)
    return fails
  }

  function disable(owner, reason) {
    const current = account.get(owner)
    if (!current || current.activation_state !== 'active') return
    const at = Date.now()
    account.setState(owner, 'revoked', { at, reason })
    audit.record({
      actor: owner, action: 'anomaly_disable', target: current.code_id ?? null,
      before: { activation_state: 'active' }, after: { activation_state: 'revoked' }, reason,
    })
  }

  // 一次性挑战：同一设备用私钥签过即作废，签名不符计入连续失败。
  // 只做核对与占用，不写审计：失败审计要留在事务外，否则会被回滚吞掉。
  function takeChallenge(owner, request, scope, publicKey) {
    const id = request?.id
    const nonce = request?.nonce
    const row = typeof id === 'string' ? challengeRow.get(id) : null
    if (!row || row.owner !== owner || row.scope !== scope || nonce !== row.nonce) {
      return { failure: '挑战签名无效。', challengeFail: true }
    }
    if (row.used_at || row.expires_at <= Date.now()) {
      return { failure: '挑战已失效，请重新确认设备。' }
    }
    if (!verifySignature(publicKey, challengePayload(id, nonce, scope), request?.signature)) {
      return { failure: '挑战签名无效。', challengeFail: true }
    }
    // 条件更新只在一行真正被占用时才算用过；拿不到行说明已被别的请求用掉。
    if (challengeUse.run(Date.now(), id).changes !== 1) {
      return { failure: '挑战已失效，请重新确认设备。' }
    }
    resetAnomaly.run(owner)
    return {}
  }

  function verifyChallenge(owner, request, scope, publicKey) {
    accountKey(owner)
    // 占用挑战单独占一段事务：并发重放同一挑战时只有一段能拿到那一行。
    const outcome = atomic(() => takeChallenge(owner, request, scope, publicKey))
    if (outcome.failure) {
      if (outcome.challengeFail) noteFailure(owner, outcome.failure)
      throw new RangeError(outcome.failure)
    }
    return true
  }

  // 兑换即首次激活：服务端核码状态、归属设备与幂等键，成功后只把本档额度计入一次。
  function redeem(owner, code, request) {
    accountKey(owner)
    verify(isVoucherCode(code), '请核对兑换码。')
    const idempotencyKey = request?.idempotencyKey
    verify(typeof idempotencyKey === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(idempotencyKey), '兑换请求无效。')
    const publicKey = request?.devicePublicKey
    const digest = keyDigest(publicKey)
    const outcome = atomic(() => {
      // 设备状态、挑战占用、码状态与额度发放在同一事务里判定：
      // 并发兑换时不会拿事务外的旧状态决定绑定与放行。
      const current = account.get(owner)
      const state = current?.activation_state ?? 'unactivated'
      if (state === 'revoked' || state === 'expired') {
        return { failure: '设备激活已失效，请联系管理员。' }
      }
      const challenge = takeChallenge(owner, request.challenge, 'redeem',
        state === 'active' ? current.device_public_key : publicKey)
      if (challenge.failure) return challenge
      if (state === 'active' && current.device_public_key !== publicKey) {
        return { failure: '设备公钥与激活不匹配。', anomaly: true }
      }
      const row = vouchers.findByDigest(voucherDigest(code))
      if (!row) return { failure: '没有找到这个兑换码。' }
      if (row.test === 1 && testMode !== true) return { failure: '测试兑换码仅在本地测试环境可用。' }
      if (row.state === 'revoked') return { failure: '兑换码已撤销。' }
      if (row.state === 'expired') return { failure: '兑换码已失效。' }
      if (state === 'active' && current.code_id && (vouchers.findById(current.code_id)?.test === 1) !== (row.test === 1)) {
        return { failure: '测试额度与正式额度不能混用。' }
      }
      if (row.state === 'redeemed') {
        if (row.redeemed_by === owner && row.idempotency_key === idempotencyKey) {
          return { receipt: { ...JSON.parse(row.receipt), replayed: true } }
        }
        if (row.redeemed_by !== owner) return { failure: '兑换码已绑定另一台电脑。', anomaly: true }
        return { failure: '兑换码已兑换。' }
      }
      const grant = row.grant_tokens
      account.ensure(owner)
      account.grant(owner, grant)
      const receipt = {
        code_id: row.code_id,
        tier: row.tier,
        grant_tokens: grant,
        added: grant,
        redeemed_at: Date.now(),
        activation_receipt_id: 'receipt_' + randomBytes(8).toString('hex'),
        replayed: false,
        test: row.test === 1,
      }
      vouchers.markRedeemed(row, owner, idempotencyKey, receipt)
      if (state !== 'active') {
        account.activate(owner, {
          publicKey, digest, codeId: row.code_id, receiptId: receipt.activation_receipt_id, at: receipt.redeemed_at,
        })
      }
      audit.record({
        actor: owner, action: 'redeem', target: row.code_id,
        before: { state: 'unused' },
        after: { state: 'redeemed', tier: row.tier, grant_tokens: grant, test: row.test === 1 }, reason: null,
      })
      return { receipt }
    })
    if (outcome.failure) {
      // 失败审计与异常计数写在事务外，回滚不会把可疑记录吞掉。
      if (outcome.anomaly || outcome.challengeFail) noteFailure(owner, outcome.failure)
      throw new RangeError(outcome.failure)
    }
    return { receipt: outcome.receipt, activation: activation(owner), balance: balance(owner) }
  }

  function setState(owner, state, actor, reason) {
    accountKey(owner)
    const current = account.get(owner)
    verify(current, '没有找到这个设备激活。')
    verify(current.activation_state === 'active', '设备激活已失效。')
    const at = Date.now()
    account.setState(owner, state, { at, reason })
    const event = audit.record({
      actor, action: state === 'revoked' ? 'revoke' : 'expire', target: current.code_id ?? owner,
      before: { activation_state: 'active' }, after: { activation_state: state }, reason,
    })
    return { owner, state, audit_event_id: event.audit_event_id }
  }

  function adjust(owner, delta, actor, reason) {
    accountKey(owner)
    verify(Number.isSafeInteger(delta) && delta !== 0, '调整额度无效。')
    const current = account.ensure(owner)
    const grant = current.grant_total_tokens + delta
    verify(grant >= current.consumed_tokens && Number.isSafeInteger(grant), '余额超限，请联系管理员。')
    db.prepare('UPDATE accounts SET grant_total_tokens=? WHERE owner=?').run(grant, owner)
    audit.record({
      actor, action: 'adjust', target: owner,
      before: { grant_total_tokens: current.grant_total_tokens }, after: { grant_total_tokens: grant }, reason,
    })
    return {
      owner,
      grant_total_tokens: grant,
      consumed_tokens: current.consumed_tokens,
      balance_tokens: grant - current.consumed_tokens,
    }
  }

  return {
    redeem,
    issueChallenge,
    verifyChallenge,
    deviceKey,
    revoke: (owner, actor, reason) => setState(owner, 'revoked', actor, reason),
    expire: (owner, actor, reason) => setState(owner, 'expired', actor, reason),
    disable,
    adjust,
  }
}
