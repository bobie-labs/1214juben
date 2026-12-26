import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

export const identifier = s => typeof s==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
export const number = n => Number.isSafeInteger(n) && n>0 && n<=4294967295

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
  const byIdentity=db.prepare('SELECT body FROM plans WHERE id=?')
  const historyBySeason=db.prepare('SELECT body FROM plans WHERE project=? AND season=? ORDER BY rowid DESC')
  const latestPlans=db.prepare(`SELECT body FROM plans WHERE rowid IN (
    SELECT MAX(rowid) FROM plans GROUP BY project, season)`)
  const states=new Set(['running','stopping','paused','done','ended'])
  const count=n=>Number.isSafeInteger(n)&&n>=0
  const time=n=>Number.isSafeInteger(n)&&n>0
  function summary(row) {
    let plan
    try { plan=JSON.parse(row.body) } catch { return }
    if (!plan || typeof plan!=='object') return
    if (!identifier(plan.id) || !identifier(plan.project) || !number(plan.season) ||
        !number(plan.start) || !number(plan.end) || plan.start>plan.end ||
        !number(plan.cursor) || !count(plan.saved) || !count(plan.skipped) ||
        !states.has(plan.state) || !number(plan.pid) || !time(plan.began)) return
    if (plan.phase!==undefined && typeof plan.phase!=='string') return
    if (plan.onlyPolish!==undefined && typeof plan.onlyPolish!=='boolean') return
    if (plan.level!=null && typeof plan.level!=='string') return
    if (plan.total!=null && !count(plan.total)) return
    if (plan.finishedItems!=null && !count(plan.finishedItems)) return
    if (plan.finished!=null && !time(plan.finished)) return
    if (plan.state==='done' && plan.finished==null) return
    // id and pid stay internal for live-state checks; the engine strips them from the homepage summary.
    return {
      id:plan.id, pid:plan.pid,
      project:plan.project, season:plan.season, state:plan.state,
      phase:plan.phase ?? 'write',
      cursor:plan.cursor, start:plan.start, end:plan.end,
      saved:plan.saved, skipped:plan.skipped,
      onlyPolish:plan.onlyPolish===true,
      level:plan.level ?? null,
      total:plan.total ?? null,
      finishedItems:plan.finishedItems ?? null,
      finished:plan.finished ?? null,
      began:plan.began,
    }
  }
  function summaries() {
    const list=[]
    for (const row of latestPlans.all()) {
      const plan=summary(row)
      if (plan) list.push(plan)
    }
    return list
  }
  function get(id,name) {
    const row=part.get(id,name)
    return row && JSON.parse(row.body)
  }
  function create({project,season,start,end,prompt,requestId,level,onlyPolish,confirmed,standalone,handoffRefs}) {
    const plan = {id:requestId, project,season,start,end,prompt,cursor:start,
      level,onlyPolish,phase:onlyPolish?'prepare':'write',
      ...(confirmed ? {confirmed} : {}), ...(standalone ? {standalone:true} : {}),
      ...(handoffRefs ? {handoffRefs} : {}),
      version:0, state:'running', pid:process.pid, saved:0, skipped:0, began:Date.now() }
    requirePlan(add.run(plan.id,project,season,0,JSON.stringify(plan)).changes,'这项委托已经收到，请查看当前进度。')
    return plan
  }
  function byId(id) {
    const row=byIdentity.get(id)
    if (!row) return
    try { return JSON.parse(row.body) } catch { return }
  }
  function latestBy(project,season,onlyPolish) {
    for (const row of historyBySeason.all(project,season)) {
      try {
        const plan=JSON.parse(row.body)
        if (plan && (plan.onlyPolish===true)===onlyPolish) return plan
      } catch {}
    }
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
  return { current, byId, latestBy, create, save, get, summaries, close:()=>db.close() }
}

export function attempt(plan, after) {
  return {operation:randomUUID(), episode:plan.cursor, after}
}
