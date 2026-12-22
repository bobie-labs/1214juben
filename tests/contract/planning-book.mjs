import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

export const episodeTarget = (project, season, episode) => ({ project, season, episode })
export const seasonDoc = (project, season, document) => ({ project, season, document })
export const seriesDoc = (project, document) => ({ project, document })

// Each case owns its journal, shelf, model calls and operation receipts.
export function planningBook(t, { file = ':memory:', title, response, usage }) {
  const dir = file === ':memory:' ? null : createTempDirectory(workspaceRoot, 'planning-')
  const journalFile = file === ':memory:' ? file : join(dir, 'journal.sqlite')
  let journal = openJournal(journalFile)
  const pages = new Map()
  const operations = new Map()
  const histories = new Map()
  const books = new Map()
  const actions = []
  const modelCalls = []
  let reply = async (_, emit) => {
    emit(JSON.stringify(response))
    return { status:'written', usage, reported:'fixture' }
  }
  const keyOf = target => JSON.stringify([target.project, target.season ?? null, target.episode ?? null, target.document ?? null])
  const blank = target => ({
    status:'empty', text:'',
    revision:{
      project:target.project,
      season:target.episode !== undefined ? 's'+target.season : target.season === undefined ? 'series' : 's'+target.season,
      entry:target.episode !== undefined ? 'ep'+target.episode : target.document,
      number:0,
    },
  })
  const pageOf = target => pages.get(keyOf(target)) ?? blank(target)
  function addBook(id, name = title) {
    books.set(id, { id, title:name, market:'CN' })
    return { id, title:name, market:'CN' }
  }
  const project = randomUUID()
  addBook(project, title)
  function saveRaw(target, text, { operation = randomUUID() } = {}) {
    const current = pageOf(target)
    const page = {
      status:'saved', text,
      revision:{ ...current.revision, number:current.revision.number + 1 },
      receipt:{ operation, target },
    }
    pages.set(keyOf(target), page)
    operations.set(operation, { target, page, text })
    const list = histories.get(keyOf(target)) ?? []
    list.push({ operation, target, base:current.revision.number, sha256:'fixture' })
    histories.set(keyOf(target), list)
    return page
  }
  async function shelf(command) {
    actions.push(command)
    const ok = value => ({ ok:true, value })
    const fail = (code, message) => ({ ok:false, value:{ code, message } })
    if (command.action === 'list') return ok([...books.values()])
    if (command.action === 'catalog') return ok([...books.values()].map(book => ({
      project:{ ...book }, updated_ms:0,
      entries:[...pages.values()].flatMap(page => page.receipt?.target?.project === book.id
        ? [page.receipt.target] : []),
    })))
    if (command.action === 'read') return ok(pageOf(command.target))
    if (command.action === 'history') return ok([...(histories.get(keyOf(command.target)) ?? [])])
    if (command.action === 'lookup') {
      const old = operations.get(command.operation)
      if (!old || keyOf(old.target) !== keyOf(command.target))
        return fail('unknown', '没有找到这次操作记录')
      return ok(old.page)
    }
    if (command.action === 'save') {
      const { target, operation, base, text, dependencies = [] } = command
      if (operations.has(operation)) {
        const old = operations.get(operation)
        if (keyOf(old.target) === keyOf(target) && old.text === text) return ok(old.page)
        return fail('operation_conflict', '同一操作号对应不同写入')
      }
      const current = pageOf(target)
      if (base.number !== current.revision.number)
        return fail('edited', '原稿已经更新。本次文字另存为候选，请对照最新版本。')
      for (const dep of dependencies) {
        if (!dep?.target || dep.target.project !== target.project) return fail('stale_inputs', '创作依据已有更新，保留候选。')
        const page = pageOf(dep.target)
        if (page.revision.number !== dep.revision.number ||
            page.revision.project !== dep.revision.project ||
            page.revision.season !== dep.revision.season ||
            page.revision.entry !== dep.revision.entry)
          return fail('stale_inputs', '创作依据已有更新，保留候选。')
      }
      if (!text.trim()) return fail('empty', '空白内容未覆盖原稿')
      return ok(saveRaw(target, text, { operation }))
    }
    throw new Error('unexpected shelf action ' + command.action)
  }
  async function write(request, emit) {
    modelCalls.push(request)
    return await reply(request, emit, modelCalls.length)
  }
  function make({ model = write, storage = shelf } = {}) {
    return studioAgent({ shelf:storage, journal, write:model })
  }
  let agent = make()
  t.after(() => {
    journal.close()
    if (dir) removeTempDirectory(workspaceRoot, dir)
  })
  return {
    project, shelf, actions, modelCalls, journalFile,
    get agent() { return agent },
    setReply(fn) { reply = fn },
    addBook, seed:saveRaw, pageOf, make,
    readMap(id = project) { return pageOf(seriesDoc(id, 'map')) },
    mapTarget(id = project) { return seriesDoc(id, 'map') },
    summaryTarget(id = project, season = 1) { return seasonDoc(id, season, 'summary') },
    reopen() {
      journal.close()
      journal = openJournal(journalFile)
      agent = make()
      return agent
    },
    room(season = 1, part = 'map', extra = {}) { return agent.room({ project, season, part, ...extra }) },
  }
}
