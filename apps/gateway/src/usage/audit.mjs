import { randomBytes } from 'node:crypto'

// 服务端审计不可被客户端改写。每条事件留操作者、动作、前后值与原因。
export const AUDIT_ACTIONS = Object.freeze([
  'issue', 'redeem', 'revoke', 'expire', 'settle', 'adjust', 'challenge_fail', 'anomaly_disable',
])

export function createAudit(db) {
  const insert = db.prepare(`INSERT INTO audit
    (audit_event_id,actor,action,target,before,after,timestamp,reason) VALUES(?,?,?,?,?,?,?,?)`)
  const select = db.prepare('SELECT * FROM audit ORDER BY timestamp, rowid')

  function record({ actor, action, target = null, before = null, after = null, reason = null }) {
    if (!AUDIT_ACTIONS.includes(action)) throw new RangeError('审计动作无效。')
    const event = {
      audit_event_id: 'audit_' + randomBytes(8).toString('hex'),
      actor: String(actor ?? ''),
      action,
      target: target === null ? null : String(target),
      before: before === null ? null : JSON.stringify(before),
      after: after === null ? null : JSON.stringify(after),
      timestamp: Date.now(),
      reason: reason === null ? null : String(reason),
    }
    insert.run(event.audit_event_id, event.actor, event.action, event.target,
      event.before, event.after, event.timestamp, event.reason)
    return event
  }

  function events({ action, target } = {}) {
    return select.all()
      .filter(row => (action === undefined || row.action === action) &&
        (target === undefined || row.target === target))
      .map(row => ({
        ...row,
        before: row.before ? JSON.parse(row.before) : null,
        after: row.after ? JSON.parse(row.after) : null,
      }))
  }

  return { record, events }
}
