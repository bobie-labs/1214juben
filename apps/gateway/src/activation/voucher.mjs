import { createHash, randomBytes } from 'node:crypto'

// 三档兑换额度。服务端管理员发放，客户端不得自造档位、不得生成码。
export const VOUCHER_TIERS = Object.freeze({ 1: 100_000_000, 2: 1_000_000_000, 3: 5_000_000_000 })

export function voucherGrant(tier) {
  const size = VOUCHER_TIERS[tier]
  if (!size) throw new RangeError('兑换码档位无效。')
  return size
}

function testGrant(tokens) {
  if (!Number.isSafeInteger(tokens) || tokens <= 0) throw new RangeError('测试额度无效。')
  return tokens
}

export function newVoucherCode() {
  return randomBytes(16).toString('hex')
}

export function newVoucherId() {
  return 'code_' + randomBytes(12).toString('hex')
}

export function isVoucherCode(text) {
  return typeof text === 'string' && /^[0-9a-f]{32}$/i.test(text.trim())
}

export function voucherDigest(code) {
  return createHash('sha256').update(code.trim().toLowerCase()).digest('hex')
}

// 兑换码只存摘要、档位、测试标记、状态与时间戳，明文只在发放那一刻返回一次。
export function createVouchers(db, audit, testMode = false) {
  const byDigest = db.prepare('SELECT * FROM vouchers WHERE digest=?')
  const byId = db.prepare('SELECT * FROM vouchers WHERE code_id=?')
  const insert = db.prepare(`INSERT INTO vouchers
    (code_id,digest,tier,grant_tokens,state,issued_by,issued_at,test) VALUES(?,?,?,?,'unused',?,?,?)`)
  const markRedeemed = db.prepare(`UPDATE vouchers SET state='redeemed',redeemed_by=?,redeemed_at=?,
    idempotency_key=?,receipt=? WHERE code_id=? AND state='unused'`)
  const markState = db.prepare('UPDATE vouchers SET state=?,reason=?,audit_event_id=? WHERE code_id=?')

  function issueRow(tier, grant, actor, test) {
    const code = newVoucherCode()
    const code_id = newVoucherId()
    const issued_at = Date.now()
    insert.run(code_id, voucherDigest(code), tier, grant, actor, issued_at, test)
    const event = audit.record({
      actor, action: 'issue', target: code_id,
      before: null, after: { state: 'unused', tier, grant_tokens: grant, test: test === 1 }, reason: null,
    })
    db.prepare('UPDATE vouchers SET audit_event_id=? WHERE code_id=?').run(event.audit_event_id, code_id)
    return code
  }

  // 发放是服务端管理员动作；不指定档位时按最小一档发放，档位只有这里能定。
  function issue(tier = 1, actor = 'operator') {
    const grant = voucherGrant(tier)
    return issueRow(tier, grant, actor, 0)
  }

  function issueTest(grantTokens, actor = 'operator') {
    if (testMode !== true) throw new RangeError('测试兑换码仅在本地测试环境可用。')
    const grant = testGrant(grantTokens)
    return issueRow(null, grant, actor, 1)
  }

  function findByDigest(digest) {
    return byDigest.get(digest) ?? null
  }

  function findById(code_id) {
    return byId.get(code_id) ?? null
  }

  function markRedeemedNow(row, owner, idempotencyKey, receipt) {
    const result = markRedeemed.run(owner, Date.now(), idempotencyKey, JSON.stringify(receipt), row.code_id)
    if (result.changes !== 1) throw new RangeError('兑换码状态已变化，请重试。')
  }

  function setState(code_id, state, actor, reason) {
    const row = byId.get(code_id)
    if (!row) throw new RangeError('没有找到这个兑换码。')
    if (row.state === 'redeemed') throw new RangeError('兑换码已兑换，不能再变更状态。')
    if (row.state === state) return { code_id, state }
    const event = audit.record({
      actor, action: state === 'revoked' ? 'revoke' : 'expire', target: code_id,
      before: { state: row.state }, after: { state, test: row.test === 1 }, reason,
    })
    markState.run(state, reason ?? null, event.audit_event_id, code_id)
    return { code_id, state, audit_event_id: event.audit_event_id }
  }

  // 操作员读回只给状态、档位与测试标记，不给摘要或任何凭据，明文只在发放那一刻出现一次。
  function list() {
    return db.prepare(`SELECT code_id,tier,grant_tokens,state,issued_by,issued_at,redeemed_by,redeemed_at,reason,test
      FROM vouchers ORDER BY issued_at DESC, rowid DESC`).all()
      .map(row => ({ ...row, test: row.test === 1 }))
  }

  return { issue, issueTest, list, findByDigest, findById, markRedeemed: markRedeemedNow, setState }
}
