import { DatabaseSync } from 'node:sqlite'
import { summarize } from './receipts.mjs'
import { createAudit } from './audit.mjs'
import { createVouchers } from '../activation/voucher.mjs'
import { createActivation } from '../activation/activation.mjs'
import { ensureLedgerSchema } from './schema.mjs'

function accountKey(owner) {
  verify(typeof owner === 'string' && /^[a-f0-9]{64}$/.test(owner), '设备凭据无效')
}
function verify(condition, message) {
  if (!condition) throw new RangeError(message)
}

export function openLedger(file, { testMode = false } = {}) {
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=4000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA foreign_keys=ON;`)
  try {
    ensureLedgerSchema(db)
  } catch (error) {
    db.close()
    throw error
  }
  function atomic(update) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = update()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const audit = createAudit(db)
  const vouchers = createVouchers(db, audit, testMode === true)

  const account = {
    get(owner) {
      return db.prepare('SELECT * FROM accounts WHERE owner=?').get(owner) ?? null
    },
    ensure(owner) {
      db.prepare(`INSERT INTO accounts(owner,activation_state) VALUES(?,'unactivated')
        ON CONFLICT(owner) DO NOTHING`).run(owner)
      return account.get(owner)
    },
    activate(owner, { publicKey, digest, codeId, receiptId, at }) {
      db.prepare(`UPDATE accounts SET activation_state='active',device_public_key=?,device_key_digest=?,
        code_id=?,first_activation_at=COALESCE(first_activation_at,?),activation_receipt_id=? WHERE owner=?`)
        .run(publicKey, digest, codeId, at, receiptId, owner)
    },
    setState(owner, state, { at, reason }) {
      const column = state === 'revoked' ? 'revoked_at' : 'expired_at'
      db.prepare(`UPDATE accounts SET activation_state=?,${column}=?,disabled_at=?,disabled_reason=? WHERE owner=?`)
        .run(state, at, at, reason ?? null, owner)
    },
    bumpAnomaly(owner) {
      db.prepare('UPDATE accounts SET anomaly_fails=anomaly_fails+1 WHERE owner=?').run(owner)
      return account.get(owner)?.anomaly_fails ?? 1
    },
    grant(owner, tokens) {
      db.prepare('UPDATE accounts SET grant_total_tokens=grant_total_tokens+? WHERE owner=?').run(tokens, owner)
    },
    consume(owner, tokens) {
      db.prepare('UPDATE accounts SET consumed_tokens=consumed_tokens+? WHERE owner=?').run(tokens, owner)
    },
  }

  const find = db.prepare('SELECT * FROM charges WHERE call=?')
  const outstanding = db.prepare("SELECT state FROM charges WHERE owner=? AND state IN ('running','unknown')")
  const settledCache = db.prepare("SELECT TOTAL(cache) AS tokens FROM charges WHERE owner=? AND state='settled'")

  function snapshot(call, model, usage, details = null, fallbackStatus = 'written') {
    const receipt = {
      status: typeof details?.status === 'string' ? details.status : fallbackStatus,
      slot: call.route,
      requested: details ? typeof details.requested === 'string' ? details.requested : null : model,
      reported: details ? typeof details.reported === 'string' ? details.reported : null : model,
      usage,
    }
    if (Number.isSafeInteger(details?.http)) receipt.http = details.http
    if (details?.proposal && typeof details.proposal === 'object' && !Array.isArray(details.proposal))
      receipt.proposal = details.proposal
    if (typeof details?.authority === 'string') receipt.authority = details.authority
    if (details?.inputBoundary && typeof details.inputBoundary === 'object') receipt.inputBoundary = details.inputBoundary
    if (details?.outputBoundary && typeof details.outputBoundary === 'object') receipt.outputBoundary = details.outputBoundary
    return JSON.stringify(receipt)
  }

  // 唯一产品余额公式：balance_tokens = grant_total_tokens - consumed_tokens。
  // 缓存命中单独记录、按 0 计入消耗；上游成本真源不在本账本内。
  function balance(owner) {
    accountKey(owner)
    const row = account.get(owner)
    if (testMode !== true && voucherFor(row)?.test === 1) {
      return {
        grant_total_tokens: 0, consumed_tokens: 0, balance_tokens: 0,
        cache_input_tokens: 0, cache_counted_tokens: 0, last: [],
      }
    }
    const grant = row?.grant_total_tokens ?? 0
    const consumed = row?.consumed_tokens ?? 0
    const last = db.prepare(`SELECT started,route,state,model,rate,input,output,paid,cache FROM charges
      WHERE owner=? ORDER BY rowid DESC LIMIT 6`).all(owner)
      .map(row => ({
        started: row.started, route: row.route, state: row.state, model: row.model, rate: row.rate,
        input: row.input === null ? null : row.input - (row.cache ?? 0),
        output: row.output, paid: row.paid,
      }))
    return {
      grant_total_tokens: grant,
      consumed_tokens: consumed,
      balance_tokens: grant - consumed,
      cache_input_tokens: settledCache.get(owner)?.tokens ?? 0,
      cache_counted_tokens: 0,
      pending: outstanding.get(owner)?.state,
      last,
    }
  }

  function activationState(owner) {
    accountKey(owner)
    const row = account.get(owner)
    const voucher = voucherFor(row)
    if (testMode !== true && voucher?.test === 1) {
      return {
        state: 'unactivated', code_id: null, device_key_digest: null,
        first_activation_at: null, activation_receipt_id: null, revoked_at: null, expired_at: null,
      }
    }
    return {
      state: row?.activation_state ?? 'unactivated',
      code_id: row?.code_id ?? null,
      device_key_digest: row?.device_key_digest ?? null,
      first_activation_at: row?.first_activation_at ?? null,
      activation_receipt_id: row?.activation_receipt_id ?? null,
      revoked_at: row?.revoked_at ?? null,
      expired_at: row?.expired_at ?? null,
      ...(testMode === true && voucher?.test === 1 ? { test: true } : {}),
    }
  }

  function taskUsage(owner, task) {
    accountKey(owner)
    if (testMode !== true && voucherFor(account.get(owner))?.test === 1)
      return { tokens: 0, paid: 0, pending: 0 }
    const usage = db.prepare(`SELECT TOTAL(CASE WHEN state='settled' THEN input+output-coalesce(cache,0) END) AS tokens,
      TOTAL(CASE WHEN state='settled' THEN paid END) AS paid,
      COUNT(CASE WHEN state IN ('running','unknown') THEN 1 END) AS pending
      FROM charges WHERE owner=? AND task=?`).get(owner,task)
    return usage.pending ? { tokens:null, paid:null, pending:usage.pending } : usage
  }

  function voucherFor(row) {
    return row?.code_id ? vouchers.findById(row.code_id) : null
  }

  const activationService = createActivation(db, {
    audit, vouchers, account, atomic, balance, activation: activationState, testMode: testMode === true,
  })

  function begin(owner, id, route, task = id) {
    accountKey(owner)
    for (const key of [id,task])
      verify(typeof key==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(key),'调用编号无效')
    verify(['primary','backup'].includes(route),'线路不明')
    const attempt = atomic(()=>{
      const old = find.get(id)
      if (old) {
        verify(old.owner===owner && old.route===route && old.task===task,'调用归属冲突')
        const attempt = { state:old.state, send:false }
        if (old.receipt && (old.state==='settled' || old.state==='rejected'))
          attempt.receipt = JSON.parse(old.receipt)
        return attempt
      }
      const current = account.get(owner)
      if (activationState(owner).state !== 'active') return { state:'inactive', send:false }
      // 同一设备已有在途或待核调用时再次发起新付费动作，按 S7 判并发超限：
      // 就地停用设备并写审计，提交后在事务外抛公开业务错误，不再降级成可重试锁定。
      if (outstanding.get(owner)) {
        activationService.disable(owner, '并发超限：同一设备已有在途或待核调用。')
        return { concurrency: true }
      }
      const available = (current.grant_total_tokens ?? 0) - (current.consumed_tokens ?? 0)
      if (available <= 0) return { state:'exhausted', send:false }
      db.prepare(`INSERT INTO charges(call,owner,started,route,task,state)
        VALUES(?,?,?,?,?,'running')`).run(id,owner,Date.now(),route,task)
      return { state:'running', send:true }
    })
    if (attempt.concurrency) throw new RangeError('设备并发超限，激活已停用，请联系管理员。')
    return attempt
  }

  function finish(owner, id, receipt, model = null, details = null) {
    accountKey(owner)
    verify(model === null || (typeof model==='string' && model.length<=256),'模型名称异常')
    return atomic(()=>{
      const call = find.get(id)
      verify(call && call.owner===owner,'调用归属不符')
      if (call.state==='rejected') {
        if (!receipt) return balance(owner)
        verify(false,'回执冲突，请核对用量。')
      }
      if (!receipt) {
        if (call.state!=='settled')
          db.prepare("UPDATE charges SET state='unknown' WHERE call=?").run(id)
        return balance(owner)
      }
      const { input, output, cache } = receipt
      const { tokens } = summarize([{ id, input, output, cache }])
      if (call.state==='settled') {
        verify(call.input===input && call.output===output,'回执冲突，请核对用量。')
        return balance(owner)
      }
      const current = account.get(owner)
      const available = (current?.grant_total_tokens ?? 0) - (current?.consumed_tokens ?? 0)
      verify(available >= 0, '余额超限，请联系管理员。')
      const paid = Math.max(0, Math.min(available, tokens))
      account.consume(owner, paid)
      db.prepare(`UPDATE charges SET state='settled',input=?,output=?,cache=?,paid=?,closed=?,model=?,receipt=?
        WHERE call=?`).run(input,output,cache ?? null,paid,Date.now(),model,
        snapshot(call,model,{ input: input - (cache ?? 0), output },details),id)
      audit.record({
        actor: owner, action: 'settle', target: id,
        before: { consumed_tokens: current?.consumed_tokens ?? 0 },
        after: { consumed_tokens: (current?.consumed_tokens ?? 0) + paid, paid, tokens },
        reason: null,
      })
      return balance(owner)
    })
  }

  function reject(owner, id, model = null, details = null) {
    accountKey(owner)
    verify(model === null || (typeof model==='string' && model.length<=256),'模型名称异常')
    return atomic(()=>{
      const call = find.get(id)
      verify(call && call.owner===owner,'调用归属不符')
      if (call.state==='running')
        db.prepare("UPDATE charges SET state='rejected',closed=?,model=?,receipt=? WHERE call=?")
          .run(Date.now(),model,snapshot(call,model,null,details,'rejected'),id)
      return balance(owner)
    })
  }

  // Operator only. Never expose reconciliation through the author's API.
  function pending() {
    return db.prepare("SELECT call,task,started,route,state FROM charges WHERE state IN ('running','unknown')").all()
  }

  function reconcile(id, receipt, model) {
    const call = find.get(id)
    verify(call && receipt && model,'请提供原调用与供应商确认回执')
    verify(call.state!=='rejected','回执冲突，请核对用量。')
    finish(call.owner,id,receipt,model)
  }

  return {
    issue: vouchers.issue,
    issueTest: vouchers.issueTest,
    vouchers: vouchers.list,
    revokeVoucher: (codeId, actor, reason) => vouchers.setState(codeId, 'revoked', actor, reason),
    expireVoucher: (codeId, actor, reason) => vouchers.setState(codeId, 'expired', actor, reason),
    revokeActivation: (owner, actor, reason) => activationService.revoke(owner, actor, reason),
    expireActivation: (owner, actor, reason) => activationService.expire(owner, actor, reason),
    adjust: activationService.adjust,
    auditEvents: audit.events,
    redeem: activationService.redeem,
    issueChallenge: activationService.issueChallenge,
    verifyChallenge: activationService.verifyChallenge,
    deviceKey: activationService.deviceKey,
    activation: activationState,
    balance,
    begin,
    finish,
    reject,
    pending,
    reconcile,
    taskUsage,
    close:()=>db.close(),
  }
}
