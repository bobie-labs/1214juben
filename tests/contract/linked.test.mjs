import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { linkDesk } from '../../apps/desktop/agent/goals/linked.mjs'
import { readLinks, splitPages } from '../../apps/desktop/agent/goals/linked-pages.mjs'

function book(t, answer) {
  const projects = new Map()
  const commits = [], calls = [], journal = openJournal(':memory:')
  const credits = {
    taskUsage: () => null,
    write: async (request, send) => {
      calls.push(request)
      const payload = JSON.parse(request.messages[1].content)
      const reply = answer ? await answer(payload, calls.length) : {
        edits: payload.稿件.flatMap(page => page.原稿.includes('17号票') ? [{
          page: page.page, before: '17号票', after: '71号票', reason: '只改票号', target: { project: randomUUID() },
        }] : []),
      }
      send(JSON.stringify(reply))
      return { status: 'written' }
    },
  }
  const shelf = async query => {
    const entry = projects.get(query.project)
    assert.ok(entry, 'unknown project')
    const { text, pages } = entry
    if (query.action === 'manuscripts') return { ok: true, value: pages.map(page => page.receipt).reverse() }
    if (query.action === 'sources') return { ok: true, value: query.operations.map(operation => pages.find(page => page.receipt.operation === operation)) }
    assert.equal(query.action, 'revise')
    if (query.basis !== pages.at(-1).receipt.operation) return { ok: false, value: { code: 'stale_inputs' } }
    commits.push(query)
    for (const edit of query.edits) {
      const page = pages.find(item => JSON.stringify(item.receipt.target) === JSON.stringify(edit.target))
      assert.equal(page.revision.number, edit.base.number)
      page.receipt = { ...page.receipt, operation: edit.operation }
      page.revision = { number: page.revision.number + 1 }
      page.text = edit.replacement.text ?? text[pages.indexOf(page)]
    }
    return { ok: true, value: query.edits }
  }
  const open = () => linkDesk({ shelf, journal, credits })
  const addProject = (project = randomUUID(), texts = ['父亲留了17号票。', '她乘17路车。', '她把17号票带回家。'], targets) => {
    const pages = texts.map((text, index) => ({
      text, status: 'saved', revision: { number: 2 },
      receipt: { operation: randomUUID(), target: targets?.[index] ?? (index ? { project, season: index, episode: 1 } : { project, document: 'characters' }) },
    }))
    projects.set(project, { text: texts, pages })
    return { project, pages, request: { project, operation: randomUUID(), action: 'propose', basis: pages.at(-1).receipt.operation, prompt: '票号从17改为71，车次不变。' } }
  }
  const first = addProject()
  t.after(() => journal.close())
  return { request: first.request, open, pages: first.pages, commits, calls, journal, addProject }
}

test('提议只调用 provider，预览不改稿，采用和撤回不再调用 provider', async t => {
  const { open, request, pages, commits, calls } = book(t)
  const desk = open()
  const scope = await desk({ ...request, action: 'scope', query: '号票' })
  assert.deepEqual([scope.selected, scope.total, scope.requests, calls.length], [2, 3, 1, 0])
  const first = await desk(request)
  assert.equal(first.state, 'proposed')
  assert.equal(commits.length, 0)
  assert.equal((await open()(request)).state, 'proposed')
  assert.equal((await desk({ ...request, action: 'apply' })).state, 'applied')
  assert.equal(commits[0].edits.length, 2)
  assert.deepEqual(pages.map(page => page.text), ['父亲留了71号票。', '她乘17路车。', '她把71号票带回家。'])
  assert.equal((await desk({ ...request, action: 'undo' })).state, 'restored')
  assert.deepEqual(pages.map(page => page.text), ['父亲留了17号票。', '她乘17路车。', '她把17号票带回家。'])
  assert.equal(calls.length, 1)
})

test('提议发现稿件已变化时拒绝采用', async t => {
  const { open, request, pages, commits } = book(t)
  const desk = open()
  await desk(request)
  pages.at(-1).receipt.operation = randomUUID()
  assert.equal((await desk({ ...request, action: 'status' })).state, 'stale')
  await assert.rejects(desk({ ...request, action: 'apply' }))
  assert.equal(commits.length, 0)
})

test('重复原句、越界页码和假原句都拒绝批量替换', () => {
  const group = [{ text: '周晴说周晴', receipt: {}, revision: {} }]
  for (const [page, before] of [[1, '周晴'], [1, '无此句'], [2, '周晴说']])
    assert.throws(() => readLinks(group, JSON.stringify({ edits: [{ page, before, after: '阿晴', reason: '姓名' }] })))
})

test('停止只结已发部分，后批失败不提交半份提案', async t => {
  for (const stop of [true, false]) {
    const abort = new AbortController()
    const { request, open, pages, calls, commits } = book(t, (_, number) => {
      if (stop) abort.abort()
      return number === 1 ? { edits: [{ page: 1, before: '票号', after: '新号', reason: '提案' }] } : {}
    })
    pages[0].text = '票号' + '甲'.repeat(14998)
    assert.equal(splitPages(pages).length, 2)
    const result = await open()(request, abort.signal)
    assert.equal(result.state, 'failed')
    await assert.rejects(open()({ ...request, action: 'apply' }))
    assert.equal(calls.length, stop ? 1 : 2)
    assert.equal(commits.length, 0)
  }
})
