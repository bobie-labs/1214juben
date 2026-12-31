import { DatabaseSync } from 'node:sqlite'

export function openJournal(file) {
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS turns (
      operation TEXT PRIMARY KEY, project TEXT NOT NULL, season INTEGER NOT NULL, request TEXT NOT NULL,
      state TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', meta TEXT, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_season ON turns(project,season,created);
    CREATE INDEX IF NOT EXISTS by_page ON turns(project,season,json_extract(request,'$.part'));`)
  const get = db.prepare('SELECT * FROM turns WHERE operation=?')
  const byPart = `SELECT * FROM turns WHERE project=? AND season=?
    AND coalesce(json_extract(request,'$.writingSessionId'), json_extract(request,'$.part')) IS ? ORDER BY rowid`
  const list = db.prepare(byPart)
  const latest = db.prepare(byPart+' DESC LIMIT 1')
  const sequence=db.prepare(`SELECT operation,created FROM turns WHERE project=? AND season=?
    AND coalesce(json_extract(request,'$.writingSessionId'), json_extract(request,'$.part')) IS ? ORDER BY rowid DESC`)
  const start = db.prepare(`INSERT INTO turns(operation,project,season,request,state,created)
    VALUES(?,?,?,?,'running',?) ON CONFLICT(operation) DO NOTHING`)
  const update = db.prepare(`UPDATE turns SET state=?,body=?,meta=? WHERE operation=? AND state='running'`)
  function view({ operation, request, state, body, meta, created }) {
    const payload = JSON.parse(request)
    const { kind, prompt, base, target, dependencies, responded, after, chatClosing, arcId, writingSessionId } = payload
    // The summary request is accepted only against the saved brief identified by "after".
    const source = kind === 'summary' && after ? { briefOperation:after } : {}
    const plan = kind === 'episode-plan' ? {
      ...(payload.scene ? { scene:payload.scene } : {}),
      ...(Array.isArray(payload.episodes) ? { episodes:payload.episodes } : {}),
      ...(payload.annotate !== undefined ? { annotate:payload.annotate } : {}),
    } : kind === 'arc' ? { stageId:payload.stageId } : {}
    return { operation, kind, prompt, base, target, ...(arcId ? { arcId } : {}), ...(writingSessionId ? { writingSessionId } : {}),
      dependencies,
      ...(chatClosing ? { chatClosing } : {}),
      ...(Array.isArray(payload.planReferences) && payload.planReferences.length ? { planReferences:payload.planReferences } : {}),
      responded, state, body, meta:JSON.parse(meta), created, ...source, ...plan }
  }
  return {
    find: operation => {
      const row = get.get(operation)
      return row && { input: JSON.parse(row.request).input, turn:view(row) }
    },
    page: ({project,season,writingSessionId},part) => list.all(project,season,writingSessionId ?? part ?? null).map(view),
    last({project,season,writingSessionId},part) {
      const row=latest.get(project,season,writingSessionId ?? part ?? null)
      return row && view(row)
    },
    sequence:({project,season,writingSessionId},part)=>sequence.all(project,season,writingSessionId ?? part),
    begin(request) {
      const input = JSON.stringify(request)
      if (start.run(request.operation,request.project,request.season,input,Date.now()).changes) return null
      const row = get.get(request.operation)
      if (row.request !== input) throw new Error('操作编号与内容不符')
      return view(row)
    },
    record(operation, state, body, meta = null) {
      if (!update.run(state,body,JSON.stringify(meta),operation).changes)
        throw new Error('此操作已结束')
    },
    decide(operation,choice) {
      const change=db.prepare(`UPDATE turns SET state='decided', meta=json_set(meta,'$.decision',json(?))
        WHERE operation=? AND state='written' AND json_extract(request,'$.kind')='compare'`)
      return change.run(JSON.stringify(choice),operation).changes===1
    },
    observe(operation,items) {
      const append=db.prepare(`UPDATE turns SET meta=json_set(meta,'$.audience',json(?))
        WHERE operation=? AND state='decided' AND json_extract(request,'$.kind')='compare'
        AND coalesce(json_array_length(meta,'$.audience'),0)=?`)
      return append.run(JSON.stringify(items),operation,items.length-1).changes===1
    },
    close: () => db.close(),
  }
}
