import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

export function requirePlan(valid, message) {
  if (!valid) throw new RangeError(message)
}

export function planStore(file) {
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, season INTEGER NOT NULL,
      version INTEGER NOT NULL, body TEXT NOT NULL, active INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sections (
      plan TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(plan,name)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS active_plan ON plans(project,season) WHERE active=1;`)
  const latest = db.prepare('SELECT body FROM plans WHERE project=? AND season=? ORDER BY rowid DESC LIMIT 1')
  const add = db.prepare('INSERT OR IGNORE INTO plans VALUES(?,?,?,?,?,1)')
  const change = db.prepare('UPDATE plans SET body=?,version=?,active=? WHERE id=? AND version=?')
  function current({project,season}) {
    const row = latest.get(project,season)
    return row && JSON.parse(row.body)
  }
  const put=db.prepare('INSERT OR REPLACE INTO sections VALUES(?,?,?)')
  const part=db.prepare('SELECT body FROM sections WHERE plan=? AND name=?')
  const latestPlans=db.prepare(`SELECT body FROM plans WHERE rowid IN (
    SELECT MAX(rowid) FROM plans GROUP BY project, season)`)
  const states=new Set(['running','stopping','paused','done','ended'])
  function summaries() {
    const list=[]
    for (const row of latestPlans.all()) {
      try {
        const plan=JSON.parse(row.body)
        if (!plan || typeof plan.id!=='string' || typeof plan.project!=='string' ||
            !Number.isSafeInteger(plan.season) || !states.has(plan.state)) continue
        const start=Number.isSafeInteger(plan.start) ? plan.start : 1
        const end=Number.isSafeInteger(plan.end) ? plan.end : start
        list.push({
          id:plan.id, project:plan.project, season:plan.season, state:plan.state,
          phase:typeof plan.phase==='string' ? plan.phase : 'write',
          cursor:Number.isSafeInteger(plan.cursor) ? plan.cursor : start, start, end,
          saved:Number.isSafeInteger(plan.saved) ? plan.saved : 0,
          skipped:Number.isSafeInteger(plan.skipped) ? plan.skipped : 0,
          onlyPolish:plan.onlyPolish===true,
          level:typeof plan.level==='string' ? plan.level : null,
          total:Number.isSafeInteger(plan.total) ? plan.total : null,
          finishedItems:Number.isSafeInteger(plan.finishedItems) ? plan.finishedItems : 0,
          finished:Number.isSafeInteger(plan.finished) ? plan.finished : null,
          began:Number.isSafeInteger(plan.began) ? plan.began : 0,
          pid:Number.isSafeInteger(plan.pid) ? plan.pid : null,
        })
      } catch { /* Old or damaged rows must not hide other progress. */ }
    }
    return list
  }
  function get(id,name) {
    const row=part.get(id,name)
    return row && JSON.parse(row.body)
  }
  function create({project,season,start,end,prompt,requestId,level,onlyPolish,continuity,planAhead}) {
    const plan = {id:requestId, project,season,start,end,prompt,cursor:start,
      level,onlyPolish,continuity,planAhead,phase:onlyPolish?'prepare':planAhead?'sketch':'write',
      version:0, state:'running', pid:process.pid, saved:0, skipped:0, began:Date.now() }
    requirePlan(add.run(plan.id,project,season,0,JSON.stringify(plan)).changes,'这项委托已经收到，请查看当前进度。')
    return plan
  }
  function save(plan, patch, attachment) {
    const next = {...plan,...patch,version:plan.version+1}
    const active = ['done','ended'].includes(next.state) ? 0 : 1
    db.exec('BEGIN IMMEDIATE')
    try {
      requirePlan(change.run(JSON.stringify(next),next.version,active,plan.id,plan.version).changes,
        '这份计划已经更新，请核对最新进度。')
      if (attachment) put.run(plan.id,attachment.key,JSON.stringify(attachment.data))
      db.exec('COMMIT')
    } catch(error) {
      db.exec('ROLLBACK')
      throw error
    }
    Object.assign(plan,next)
  }
  return { current, create, save, get, summaries, close:()=>db.close() }
}

export function attempt(plan, after) {
  return {operation:randomUUID(), episode:plan.cursor, after}
}
