import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { summarize } from './receipts.mjs'

const recharge = 200_000_000
const hash = value => createHash('sha256').update(value).digest('hex')
function accountKey(owner) {
  verify(typeof owner === 'string' && /^[a-f0-9]{64}$/.test(owner),'设备凭据无效')
}
function verify(condition, message) {
  if (!condition) throw new RangeError(message)
}

export function openLedger(file) {
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=4000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS vouchers (
      digest TEXT PRIMARY KEY, owner TEXT, redeemed INTEGER, grant_size INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS accounts (
      owner TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK(balance>=0)
    );
    CREATE TABLE IF NOT EXISTS charges (
      call TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts,
      started INTEGER NOT NULL, route TEXT NOT NULL, state TEXT NOT NULL,
      rate INTEGER NOT NULL DEFAULT 1, model TEXT, task TEXT NOT NULL,
      input INTEGER, output INTEGER, paid INTEGER, closed INTEGER, receipt TEXT
    );
    CREATE INDEX IF NOT EXISTS by_owner ON charges(owner,started DESC);
    CREATE INDEX IF NOT EXISTS by_task ON charges(owner,task);`)
  if (!db.prepare('PRAGMA table_info(charges)').all().some(row => row.name === 'receipt'))
    db.exec('ALTER TABLE charges ADD COLUMN receipt TEXT')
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
  const activeIndex = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='one_active'").get()
  if (!activeIndex?.sql)
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_active ON charges(owner) WHERE state NOT IN ('settled','rejected')")
  else if (!activeIndex.sql.includes('rejected'))
    atomic(()=>{
      db.exec('DROP INDEX IF EXISTS one_active')
      db.exec("CREATE UNIQUE INDEX one_active ON charges(owner) WHERE state NOT IN ('settled','rejected')")
    })
  const account = db.prepare('SELECT balance FROM accounts WHERE owner=?')
  const outstanding = db.prepare("SELECT state FROM charges WHERE owner=? AND state IN ('running','unknown')")
  const find = db.prepare('SELECT * FROM charges WHERE call=?')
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
    return JSON.stringify(receipt)
  }
  function status(owner) {
    accountKey(owner)
    const value = account.get(owner)
    const last = db.prepare(`SELECT started, route, state, model, rate, input, output, paid FROM charges
      WHERE owner=? ORDER BY rowid DESC LIMIT 6`).all(owner)
    return { activated:Boolean(value), balance:value?.balance ?? 0, pending:outstanding.get(owner)?.state, last }
  }
  function taskUsage(owner, task) {
    accountKey(owner)
    const usage = db.prepare(`SELECT TOTAL(CASE WHEN state='settled' THEN input+output END) AS tokens,
      TOTAL(CASE WHEN state='settled' THEN paid END) AS paid,
      COUNT(CASE WHEN state IN ('running','unknown') THEN 1 END) AS pending
      FROM charges WHERE owner=? AND task=?`).get(owner,task)
    return usage.pending ? { tokens:null, paid:null, pending:usage.pending } : usage
  }
  function issue() {
    const voucher = randomBytes(16).toString('hex')
    db.prepare('INSERT INTO vouchers(digest,grant_size) VALUES(?,?)').run(hash(voucher),recharge)
    return voucher
  }
  function redeem(owner, text) {
    accountKey(owner)
    verify(typeof text === 'string' && /^[0-9a-f]{32}$/i.test(text.trim()),'请核对兑换码。')
    const key = hash(text.trim().toLowerCase())
    return atomic(()=>{
      const entry = db.prepare('SELECT * FROM vouchers WHERE digest=?').get(key)
      verify(entry,'没有找到这个兑换码。')
      verify(!entry.owner || entry.owner===owner,'兑换码已绑定另一台电脑。')
      if (!entry.owner) {
        const balance = (account.get(owner)?.balance ?? 0) + entry.grant_size
        verify(Number.isSafeInteger(balance),'余额超限，请联系管理员。')
        db.prepare('UPDATE vouchers SET owner=?,redeemed=? WHERE digest=?').run(owner,Date.now(),key)
        db.prepare(`INSERT INTO accounts VALUES(?,?)
          ON CONFLICT(owner) DO UPDATE SET balance=excluded.balance`).run(owner,balance)
      }
      return { ...status(owner), added:entry.owner ? 0 : entry.grant_size }
    })
  }

  function begin(owner, id, route, task = id) {
    accountKey(owner)
    for (const key of [id,task])
      verify(typeof key==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(key),'调用编号无效')
    verify(['primary','backup'].includes(route),'线路不明')
    return atomic(()=>{
      const old = find.get(id)
      if (old) {
        verify(old.owner===owner && old.route===route && old.task===task,'调用归属冲突')
        const attempt = { state:old.state, send:false }
        if (old.receipt && (old.state==='settled' || old.state==='rejected'))
          attempt.receipt = JSON.parse(old.receipt)
        return attempt
      }
      const current = status(owner)
      if (!current.activated) return { state:'inactive', send:false }
      if (!current.balance) return { state:'exhausted', send:false }
      if (current.pending) return { state:current.pending, send:false }
      db.prepare(`INSERT INTO charges(call,owner,started,route,task,state)
        VALUES(?,?,?,?,?,'running')`).run(id,owner,Date.now(),route,task)
      return { state:'running', send:true }
    })
  }
  function finish(owner, id, receipt, model = null, details = null) {
    accountKey(owner)
    verify(model === null || (typeof model==='string' && model.length<=256),'模型名称异常')
    return atomic(()=>{
      const call = find.get(id)
      verify(call && call.owner===owner,'调用归属不符')
      if (call.state==='rejected') {
        if (!receipt) return status(owner)
        verify(false,'回执冲突，请核对用量。')
      }
      if (!receipt) {
        if (call.state!=='settled')
          db.prepare("UPDATE charges SET state='unknown' WHERE call=?").run(id)
        return status(owner)
      }
      const { input, output } = receipt
      const { tokens } = summarize([{id,input,output}])
      if (call.state==='settled') {
        verify(call.input===input && call.output===output,'回执冲突，请核对用量。')
        return status(owner)
      }
      const paid = Math.min(account.get(owner).balance,tokens)
      db.prepare('UPDATE accounts SET balance=balance-? WHERE owner=?').run(paid,owner)
      db.prepare(`UPDATE charges SET state='settled',input=?,output=?,paid=?,closed=?,model=?,receipt=? WHERE call=?`)
        .run(input,output,paid,Date.now(),model,snapshot(call,model,{input,output},details),id)
      return status(owner)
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
      return status(owner)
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
  return { issue, redeem, status, begin, finish, reject, pending, reconcile, taskUsage, close:()=>db.close() }
}
