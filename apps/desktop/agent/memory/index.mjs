import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'

function validate(page, project, operation) {
  const r = page?.receipt
  if (page?.status !== 'saved' || !r?.target.episode || r.target.project !== project ||
      r.operation !== operation || createHash('sha256').update(page.text).digest('hex') !== r.sha256)
    throw new Error('前文与版本不符，不能作为创作依据')
}

function correctionsFile(file) {
  if (file === ':memory:') return null
  return file.replace(/(\.sqlite)?$/i, '-ledger.sqlite')
}

export function openIndex(file, shelf) {
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=3000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS episodes(
      project TEXT NOT NULL, season INTEGER NOT NULL, episode INTEGER NOT NULL,
      operation TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL,
      note TEXT, PRIMARY KEY(project,season,episode), UNIQUE(project,operation)
    );`)
  const ledgerFile = correctionsFile(file)
  const ledger = ledgerFile ? new DatabaseSync(ledgerFile) : db
  ledger.exec(`PRAGMA busy_timeout=3000;
    ${ledgerFile ? 'PRAGMA journal_mode=WAL;' : ''}
    CREATE TABLE IF NOT EXISTS corrections(
      project TEXT NOT NULL, season INTEGER NOT NULL, episode INTEGER NOT NULL,
      source_key TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY(project,season,episode,source_key)
    );`)
  const known = db.prepare('SELECT operation,digest FROM episodes WHERE project=?')
  const drop = db.prepare('DELETE FROM episodes WHERE project=? AND operation=?')
  const insert = db.prepare('INSERT INTO episodes VALUES(?,?,?,?,?,?,?,NULL)')
  const records = db.prepare('SELECT * FROM episodes WHERE project=? ORDER BY season,episode')
  const recordNote = db.prepare('UPDATE episodes SET note=? WHERE project=? AND operation=?')
  const listCorrections = ledger.prepare('SELECT season,episode,source_key,data FROM corrections WHERE project=? ORDER BY season,episode')
  const putCorrection = ledger.prepare(`INSERT INTO corrections(project,season,episode,source_key,data,created)
    VALUES(?,?,?,?,?,?) ON CONFLICT(project,season,episode,source_key) DO UPDATE SET data=excluded.data`)
  const removeCorrection = ledger.prepare('DELETE FROM corrections WHERE project=? AND season=? AND episode=? AND source_key=?')
  const read = async request => {
    const result = await shelf(request)
    if (!result.ok) throw new Error(result.value.message)
    return result.value
  }
  async function confirm(project, pages) {
    const confirmed = []
    for (let i = 0; i < pages.length; i += 24) {
      const batch = pages.slice(i, i + 24)
      const originals = await read({ action: 'sources', project, operations: batch.map(p => p.operation) })
      for (const [j, page] of batch.entries()) {
        const original = originals[j]
        validate(original, project, page.operation)
        const { season, episode } = original.receipt.target
        if (season !== page.season || episode !== page.episode ||
            original.revision.number !== page.revision || original.text !== page.body)
          throw new Error('前文索引与原文不符，请重建本机索引。')
        confirmed.push(original)
      }
    }
    return confirmed
  }
  const queues = new Map()
  async function synchronize(project) {
    const previous = new Map(known.all(project).map(p => [p.operation, p.digest]))
    const heads = await read({ action: 'episodes', project })
    const current = new Map(heads.map(h => [h.operation, h.sha256]))
    const changes = heads.filter(h => previous.get(h.operation) !== h.sha256)
    const fetched = []
    for (let i = 0; i < changes.length; i += 24) {
      const operations = changes.slice(i, i + 24).map(h => h.operation)
      const batch = await read({ action: 'sources', project, operations })
      for (const [j, id] of operations.entries()) {
        validate(batch[j], project, id)
        fetched.push(batch[j])
      }
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const now = known.all(project)
      if (now.length !== previous.size || now.some(p => previous.get(p.operation) !== p.digest))
        throw new Error('另一窗口正在更新前文，请重新打开。')
      for (const old of now)
        if (current.get(old.operation) !== old.digest) drop.run(project, old.operation)
      for (const { receipt: r, revision, text } of fetched)
        insert.run(project, r.target.season, r.target.episode, r.operation, revision.number, r.sha256, text)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return currentPages(project)
  }

  function currentPages(project) {
    return records.all(project).map(p => ({ ...p, note: p.note ? JSON.parse(p.note) : null }))
  }

  function pages(project) {
    if (!queues.has(project)) {
      const op = synchronize(project).finally(() => queues.delete(project))
      queues.set(project, op)
    }
    return queues.get(project)
  }

  async function rebuild(project) {
    if (queues.has(project)) await queues.get(project)
    const saved = db.prepare('SELECT operation,digest,note FROM episodes WHERE project=?').all(project)
    db.prepare('DELETE FROM episodes WHERE project=?').run(project)
    await synchronize(project)
    const restore = db.prepare('UPDATE episodes SET note=? WHERE project=? AND operation=? AND digest=?')
    for (const row of saved)
      if (row.note) restore.run(row.note, project, row.operation, row.digest)
    return currentPages(project)
  }

  function store(project, notes) {
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const { operation, note } of notes)
        if (!recordNote.run(JSON.stringify(note), project, operation).changes)
          throw new Error('前文已改，这次整理没有覆盖新版。')
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function corrections(project) {
    return listCorrections.all(project).map(row => ({
      season: row.season, episode: row.episode, sourceKey: row.source_key, ...JSON.parse(row.data),
    }))
  }

  function setCorrection(project, { season, episode, sourceKey, decision, fields, basis = '' }) {
    putCorrection.run(
      project, season, episode, sourceKey,
      JSON.stringify({ decision, ...(fields ? { fields } : {}), basis }), Date.now(),
    )
  }

  function deleteCorrection(project, { season, episode, sourceKey }) {
    removeCorrection.run(project, season, episode, sourceKey)
  }

  return {
    pages, store, confirm, rebuild, corrections, setCorrection, deleteCorrection,
    close() {
      if (ledgerFile) ledger.close()
      db.close()
    },
  }
}
