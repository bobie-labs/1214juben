import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { step } from '../../apps/desktop/agent/goals/step.mjs'

const PROJECT = '00000000-0000-4000-8000-000000000001'
const OPERATION = '00000000-0000-4000-8000-000000000002'

function page(target, text, revision) {
  return {
    status: 'saved', text,
    revision: target.episode !== undefined
      ? { project:target.project, season:'s' + target.season, entry:'ep' + target.episode, number:revision }
      : { project:target.project, season:target.season === undefined ? 'series' : 's' + target.season, entry:target.document, number:revision },
    receipt: null,
  }
}

function targetKey(target) {
  if (target.episode !== undefined) return `${target.project}:${target.season}:${target.episode}`
  if (['map', 'world', 'characters'].includes(target.document)) return `${target.project}:${target.document}`
  return `${target.project}:${target.season}:${target.document}`
}

test('阶段B写作装配：仅part合法，episode字段在正式边界拒绝且不消耗operation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'juben-stage-b-request-'))
  const journal = openJournal(join(directory, 'conversation.sqlite'))
  const calls = []
  const targets = new Map([
    [`${PROJECT}:1:1`, page({ project:PROJECT, season:1, episode:1 }, '第1集正式底稿。', 1)],
    [`${PROJECT}:map`, page({ project:PROJECT, season:1, document:'map' }, '', 0)],
    [`${PROJECT}:1:summary`, page({ project:PROJECT, season:1, document:'summary' }, '本季总结。', 1)],
    [`${PROJECT}:world`, page({ project:PROJECT, document:'world' }, '世界设定。', 1)],
    [`${PROJECT}:characters`, page({ project:PROJECT, document:'characters' }, '人物设定。', 1)],
    [`${PROJECT}:1:outline`, page({ project:PROJECT, season:1, document:'outline' }, '篇章提纲。', 1)],
  ])
  const shelf = async request => {
    if (request.action === 'list') return { ok:true, value:[{ id:PROJECT, title:'潮汐档案', market:'CN' }] }
    if (request.action === 'history') return { ok:true, value:[] }
    if (request.action === 'read') return { ok:true, value:targets.get(targetKey(request.target)) ?? page(request.target, '', 0) }
    throw new Error('unexpected shelf action: ' + request.action)
  }
  const write = async (settings, output) => {
    calls.push(settings)
    output('第1集候选正文。')
    return { status:'written', usage:{ input:1, output:1 }, slot:'primary', requested:'fixture', reported:'fixture' }
  }
  const agent = studioAgent({ shelf, journal, write })
  t.after(async () => {
    journal.close()
    await rm(directory, { recursive:true, force:true })
  })

  const base = { project:PROJECT, season:1, kind:'compose', prompt:'写第1集。', operation:OPERATION }
  await assert.rejects(agent.run({ ...base, episode:1, revision:1, after:null }, () => {}), /操作与当前作品不一致/)
  assert.equal(calls.length, 0)
  assert.equal(journal.find(OPERATION), undefined)
  assert.equal(agent.room({ project:PROJECT, season:1, part:1 }).turns.length, 0)

  await assert.rejects(agent.run({ ...base, part:1, episode:1, revision:1, after:null }, () => {}), /操作与当前作品不一致/)
  assert.equal(calls.length, 0)
  assert.equal(journal.find(OPERATION), undefined)
  assert.equal(agent.room({ project:PROJECT, season:1, part:1 }).turns.length, 0)

  targets.set(`${PROJECT}:1:1`, page({ project:PROJECT, season:1, episode:1 }, '第1集正式底稿。', 2))
  await assert.rejects(agent.run({ ...base, part:1, revision:1, after:null }, () => {}), /作者已经改动稿纸/)
  assert.equal(calls.length, 0)
  assert.equal(journal.find(OPERATION), undefined)
  assert.equal(agent.room({ project:PROJECT, season:1, part:1 }).turns.length, 0)

  targets.set(`${PROJECT}:1:1`, page({ project:PROJECT, season:1, episode:1 }, '第1集正式底稿。', 1))
  await agent.run({ ...base, part:1, revision:1, after:null }, () => {})
  assert.equal(calls.length, 1)
  assert.equal(calls[0].operation, OPERATION)
  const turn = agent.room({ project:PROJECT, season:1, part:1 }).turns.at(-1)
  assert.equal(turn.operation, OPERATION)
  assert.equal(turn.target.episode, 1)
  assert.equal(turn.base.number, 1)
  assert.equal(JSON.parse(journal.find(OPERATION).input).after, null)
})

test('阶段B连续写作：正式shelf读回非零revision后原样传给请求，after沿用房间最新操作', async () => {
  const project = PROJECT
  const plan = { project, season:1, cursor:1, start:1, end:1, saved:0, skipped:0, prompt:'续写第1集。', id:'00000000-0000-4000-8000-000000000010', pending:null }
  const previous = '00000000-0000-4000-8000-000000000003'
  const pageTarget = { project, season:1, episode:1 }
  const mapTarget = { project, document:'map' }
  const requested = []
  const pending = []
  const saved = []
  const events = []
  let currentOperation
  const journal = {
    find: operation => operation && operation === currentOperation
      ? { turn:{ operation:currentOperation, state:'written', body:'正式第1集正文。' } }
      : undefined,
  }
  const agent = {
    room: () => ({ enabled:true, turns:[{ operation:previous }] }),
    run: async (request, stream, signal, task) => {
      requested.push({ request, task })
      pending.push(request.operation)
      currentOperation = request.operation
      stream?.({ type:'TEXT_MESSAGE_CONTENT', delta:'第1集正文。' })
    },
    accept: async request => {
      assert.equal(request.operation, currentOperation)
      saved.push({ target:pageTarget, revision:{ number:1 }, text:'正式第1集正文。' })
      return { ok:true }
    },
  }
  const read = async ({ action, target }) => {
    assert.equal(action, 'read')
    if (target.document === 'map') return { status:'saved', text:'', revision:{ number:0 } }
    return { status:'empty', text:'', revision:{ number:1 }, receipt:null }
  }
  const store = {
    save: (current, patch) => {
      events.push(patch)
      Object.assign(current, patch)
    },
  }
  const credits = { balance: async () => ({ activated:true, balance:10, pending:false }) }
  await step({ plan, store, journal, agent, read, shelf:async () => ({ ok:false, value:{ code:'unknown' } }), stream:() => {}, signal:new AbortController().signal, credits })

  assert.equal(requested.length, 1)
  assert.match(requested[0].request.operation, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.equal(requested[0].request.operation, pending[0])
  assert.deepEqual(Object.keys(requested[0].request).sort(), ['after', 'kind', 'operation', 'part', 'project', 'prompt', 'revision', 'season'])
  assert.deepEqual({ ...requested[0].request, operation:OPERATION }, {
    project, season:1, part:1, operation:OPERATION, kind:'compose', revision:1, after:previous, prompt:plan.prompt,
  })
  assert.equal(Object.hasOwn(requested[0].request, 'episode'), false)
  assert.equal(plan.state, 'done')
  assert.equal(plan.cursor, 2)
  assert.equal(plan.last, 1)
  assert.equal(saved.length, 1)
  assert.equal(events.at(-1).pending, null)
})

test('阶段B连续写作：首请求后无历史回合时after为null，revision仍来自正式读回', async () => {
  const project = PROJECT
  const plan = { project, season:1, cursor:1, start:1, end:1, saved:0, skipped:0, prompt:'首写第1集。', id:'00000000-0000-4000-8000-000000000011', pending:null }
  const requested = []
  const journal = {
    find: operation => operation && operation === requested.at(-1)?.operation
      ? { turn:{ operation, state:'written', body:'首写正文。' } }
      : undefined,
  }
  const agent = {
    room: () => ({ enabled:true, turns:[] }),
    run: async request => { requested.push(request) },
    accept: async () => ({ ok:true }),
  }
  const read = async ({ action, target }) => {
    assert.equal(action, 'read')
    if (target.document === 'map') return { status:'saved', text:'', revision:{ number:0 } }
    return { status:'empty', text:'', revision:{ number:1 }, receipt:null }
  }
  const store = {
    save: (current, patch) => {
      Object.assign(current, patch)
    },
  }
  const credits = { balance: async () => ({ activated:true, balance:10, pending:false }) }
  await step({ plan, store, journal, agent, read, shelf:async () => ({ ok:false, value:{ code:'unknown' } }), stream:() => {}, signal:new AbortController().signal, credits })

  assert.equal(requested.length, 1)
  assert.equal(requested[0].revision, 1)
  assert.equal(requested[0].after, null)
  assert.equal(requested[0].part, 1)
  assert.equal(Object.hasOwn(requested[0], 'episode'), false)
  assert.equal(plan.cursor, 2)
})
