import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'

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
  // 旧 ledger 只在文件已存在时只读打开供内存投影；打开索引不得新建 ledger 文件或表。
  let ledgerHandle = null
  function legacyDb() {
    if (!ledgerFile) return db
    if (!ledgerHandle && existsSync(ledgerFile))
      ledgerHandle = new DatabaseSync(ledgerFile, { readOnly: true })
    return ledgerHandle
  }
  const known = db.prepare('SELECT operation,digest FROM episodes WHERE project=?')
  const drop = db.prepare('DELETE FROM episodes WHERE project=? AND operation=?')
  const insert = db.prepare('INSERT INTO episodes VALUES(?,?,?,?,?,?,?,NULL)')
  const records = db.prepare('SELECT * FROM episodes WHERE project=? ORDER BY season,episode')
  const recordNote = db.prepare('UPDATE episodes SET note=? WHERE project=? AND operation=?')
  const read = async request => {
    const result = await shelf(request)
    if (!result.ok) throw new Error(result.value?.message || result.value?.code || '作品库读取失败')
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

  const factsTarget = project => ({ project, document: 'facts' })
  const keyOf = item => `${item.season}\u0000${item.episode}\u0000${item.sourceKey}`
  const sortCorrections = list => [...list].sort((a, b) =>
    a.season - b.season || a.episode - b.episode || a.sourceKey.localeCompare(b.sourceKey))

  function parseFactsText(text) {
    if (typeof text !== 'string') throw new Error('作者纠正记录格式不正确')
    if (!text.trim()) return null
    const doc = JSON.parse(text)
    if (!doc || doc.format !== 1 || !Array.isArray(doc.corrections))
      throw new Error('作者纠正记录格式不正确')
    return sortCorrections(doc.corrections.map(item => ({
      season: item.season, episode: item.episode, sourceKey: item.sourceKey,
      decision: item.decision, ...(item.fields ? { fields: item.fields } : {}), basis: item.basis ?? '',
    })))
  }

  function legacyCorrections(project) {
    const ledger = legacyDb()
    if (!ledger) return []
    const table = ledger.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='corrections'").get()
    if (!table) return []
    return sortCorrections(ledger.prepare('SELECT season,episode,source_key,data FROM corrections WHERE project=? ORDER BY season,episode')
      .all(project).map(row => ({
        season: row.season, episode: row.episode, sourceKey: row.source_key, ...JSON.parse(row.data),
      })))
  }

  function factsFingerprint({ target, base, sha256, restored_from, references }) {
    if (!target || typeof target !== 'object' || Array.isArray(target) ||
        typeof target.project !== 'string' || target.document !== 'facts' ||
        Object.hasOwn(target, 'season') || Object.hasOwn(target, 'episode'))
      throw new Error('作者纠正保存 target 不完整')
    if (!base || typeof base !== 'object' || Array.isArray(base) ||
        typeof base.project !== 'string' || typeof base.season !== 'string' ||
        typeof base.entry !== 'string' || !Number.isSafeInteger(base.number) || base.number < 0)
      throw new Error('作者纠正保存 base 不完整')
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))
      throw new Error('作者纠正保存 sha256 不完整')
    if (restored_from !== null)
      throw new Error('作者纠正保存 restored_from 不一致')
    if (!Array.isArray(references))
      throw new Error('作者纠正保存 references 不完整')
    return { target, base, sha256, restored_from, references }
  }

  function assertSavedFacts(page, request, fingerprint, corrections) {
    const receipt = page && page.receipt
    if (!page || page.status !== 'saved' || page.text !== request.text ||
        !receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
        !Object.hasOwn(receipt, 'operation') || !Object.hasOwn(receipt, 'target') ||
        !Object.hasOwn(receipt, 'base') || !Object.hasOwn(receipt, 'sha256') ||
        !Object.hasOwn(receipt, 'restored_from') ||
        receipt.operation !== request.operation ||
        JSON.stringify(receipt.target) !== JSON.stringify(fingerprint.target) ||
        receipt.base !== fingerprint.base.number ||
        receipt.sha256 !== fingerprint.sha256 ||
        receipt.restored_from !== fingerprint.restored_from)
      throw new Error('作者纠正保存回执与本次操作不一致，请核对作品库。')
    if (Object.hasOwn(receipt, 'references')) {
      if (!Array.isArray(receipt.references) ||
          JSON.stringify(receipt.references) !== JSON.stringify(fingerprint.references))
        throw new Error('作者纠正保存回执与本次引用不一致，请核对作品库。')
    } else if (fingerprint.references.length !== 0) {
      throw new Error('作者纠正保存回执缺少 references，请核对作品库。')
    }
    return JSON.stringify(parseFactsText(page.text)) === JSON.stringify(sortCorrections(corrections))
  }

  async function lookupFacts(request) {
    const result = await shelf({
      action: 'lookup', target: request.target, operation: request.operation,
    })
    if (!result.ok) {
      if (result.value?.code === 'unknown') return null
      throw new Error('作者纠正保存核对失败：' + (result.value?.message || result.value?.code || 'unknown'))
    }
    return result.value
  }

  async function saveFacts(project, page, corrections, operation) {
    const text = JSON.stringify({ format: 1, corrections: sortCorrections(corrections) })
    const fingerprint = factsFingerprint({
      target: factsTarget(project), base: page.revision,
      sha256: createHash('sha256').update(text).digest('hex'),
      restored_from: null, references: [],
    })
    const request = {
      action: 'save', target: fingerprint.target, operation, base: fingerprint.base,
      text, dependencies: [], references: fingerprint.references,
    }
    const saved = await shelf(request)
    if (!saved.ok) {
      if (saved.value?.code === 'edited') return false
      if (saved.value?.code === 'verify' || saved.value?.code === 'unknown') {
        const recovered = await lookupFacts(request)
        if (!recovered) return false
        if (!assertSavedFacts(recovered, request, fingerprint, corrections))
          throw new Error('作者纠正保存后读回不一致，请核对作品库。')
        return true
      }
      throw new Error('作者纠正保存失败：' + (saved.value?.message || saved.value?.code || 'unknown'))
    }
    if (saved.value?.status !== 'saved') throw new Error('作者纠正保存未确认，请重试。')
    let confirmed
    try {
      confirmed = await read({ action: 'read', target: factsTarget(project) })
    } catch (error) {
      const recovered = await lookupFacts(request)
      if (!recovered) throw error
      if (!assertSavedFacts(recovered, request, fingerprint, corrections))
        throw new Error('作者纠正保存后读回不一致，请核对作品库。')
      return true
    }
    if (!assertSavedFacts(confirmed, request, fingerprint, corrections))
      throw new Error('作者纠正保存后读回不一致，请核对作品库。')
    return true
  }

  async function currentFactList(project, page) {
    const stored = parseFactsText(page.text)
    if (stored) return stored
    if (page.revision?.number > 0) throw new Error('作者纠正记录为空，请检查作品库。')
    return legacyCorrections(project)
  }

  const writeQueues = new Map()
  function enqueueFacts(project, task) {
    const prior = writeQueues.get(project) ?? Promise.resolve()
    const run = prior.then(task, task)
    writeQueues.set(project, run)
    return run.finally(() => { if (writeQueues.get(project) === run) writeQueues.delete(project) })
  }

  // 纯读投影：已存正式 facts 优先，否则只读旧 ledger 在内存中投影；迁移只随下面的显式写入发生。
  function corrections(project) {
    return enqueueFacts(project, async () => {
      const page = await read({ action: 'read', target: factsTarget(project) })
      return currentFactList(project, page)
    })
  }

  function mutateCorrection(project, update) {
    return enqueueFacts(project, async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const page = await read({ action: 'read', target: factsTarget(project) })
        const next = update(await currentFactList(project, page))
        const operation = randomUUID()
        if (await saveFacts(project, page, next, operation)) return
      }
      throw new Error('作者纠正同时被其他窗口修改，请重试。')
    })
  }

  function setCorrection(project, { season, episode, sourceKey, decision, fields, basis = '' }) {
    const next = { season, episode, sourceKey, decision, ...(fields ? { fields } : {}), basis }
    const key = keyOf(next)
    return mutateCorrection(project, list => [...list.filter(item => keyOf(item) !== key), next])
  }

  function deleteCorrection(project, { season, episode, sourceKey }) {
    const key = keyOf({ season, episode, sourceKey })
    return mutateCorrection(project, list => list.filter(item => keyOf(item) !== key))
  }

  return {
    pages, store, confirm, rebuild, corrections, setCorrection, deleteCorrection,
    close() {
      if (ledgerHandle) ledgerHandle.close()
      db.close()
    },
  }
}
