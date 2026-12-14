import { prepareConversation } from './conversation.mjs'
import { prepareWriting } from './writing.mjs'
import { eventsFor } from './events.mjs'

function requireThat(valid) {
  if (!valid) throw new RangeError('操作与当前作品不一致')
}

function scope({ project, season }) {
  requireThat(typeof project === 'string' && /^[a-f0-9-]{36}$/.test(project))
  requireThat(Number.isInteger(season) && season > 0 && season <= 4294967295)
  return { project, season }
}

function operation(id) {
  requireThat(typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
  return id
}

function authorText(text) {
  requireThat(typeof text === 'string' && text.trim() && text.length <= 48_000)
  return text
}

const writing = ['compose','preview','discuss']
const onPage = (turn, part) => part == null ? !writing.includes(turn.kind) :
  writing.includes(turn.kind) && (turn.target.episode ?? turn.target.document) === part

export function studioAgent({ shelf, journal, write, research, methods, memory }) {
  const active = new Set()
  const running = session => session.project + '/' + session.season

  async function read(data) {
    const result = await shelf(data)
    if (!result.ok) throw new Error('作品库读取失败')
    return result.value
  }

  function room(input) {
    const key = scope(input)
    const turns = journal.recent(key).filter(t=>onPage(t,input.part))
    return { enabled:Boolean(write), turns:turns.map(t => t.state === 'running' && !active.has(running(key))
      ? { ...t, state:'interrupted' } : t) }
  }

  async function run(input, send, signal) {
    const key = scope(input)
    const { kind } = input
    requireThat(['talk','ideas','brief','summary',...writing].includes(kind))
    const request = { ...key, operation:operation(input.operation), kind, prompt:authorText(input.prompt),
      after:input.after == null ? null : operation(input.after) }
    const isWriting = writing.includes(kind)
    if (isWriting) {
      requireThat(input.part != null && Number.isSafeInteger(input.revision))
      request.part = input.part
      request.revision = input.revision
    }
    const events = eventsFor(request, send)
    const previous = journal.find(request.operation)
    if (previous) {
      requireThat(previous.input === JSON.stringify(request))
      events.start()
      events.append(previous.turn.body)
      events.end(previous.turn.state)
      return
    }
    const channel = running(key)
    requireThat(write && !active.has(channel))
    active.add(channel)
    try {
      const history = journal.recent(key).filter(t=>onPage(t,request.part))
      const last = history.at(-1)
      requireThat((last?.operation ?? null) === request.after)
      const project = (await read({ action:'list' })).find(p => p.id === key.project)
      requireThat(project)
      const prepare = isWriting ? prepareWriting : prepareConversation
      const { target, base, dependencies, messages, boards = [], references = [] } =
        await prepare({ request, key, history:history.filter(t=>!t.meta?.notSent), project, read, research, methods, memory })
      const exists = journal.begin({ ...request, target, base, dependencies, input:JSON.stringify(request) })
      requireThat(!exists)
      events.start()
      let body = ''
      let stored = 0
      const began = Date.now()
      let result
      try {
        result = await write({ operation:request.operation, messages, direct:true,
          maxTokens:isWriting || kind === 'summary' ? 4500 : 1600, signal }, delta => {
          signal?.throwIfAborted()
          body += delta
          if (body.length - stored >= 64) {
            journal.record(request.operation,'running',body,{ boards })
            stored = body.length
          }
          events.append(delta)
        })
      } catch (error) {
        journal.record(request.operation,signal?.aborted ? 'stopped' : 'interrupted',body,{ boards })
        throw error
      }
      const state = signal?.aborted ? 'stopped' : result.status
      journal.record(request.operation,state,body,{
        boards, references, notSent:result.notSent, usage:result.usage, model:result.reported, elapsed:Date.now()-began,
      })
      events.end(state)
    } finally {
      active.delete(channel)
    }
  }

  async function accept(input) {
    const key = scope(input)
    const turn = journal.recent(key).filter(t=>onPage(t,input.part)).at(-1)
    requireThat(turn?.operation === operation(input.operation) && !active.has(running(key)))
    requireThat(turn.state === 'written' && ['brief','summary','compose','preview'].includes(turn.kind))
    const { target, operation:id, base } = turn
    const text = authorText(input.text)
    const dependencies = turn.dependencies.map(dep=>dep.target ? dep : {
      target:{ ...key,document:dep.entry }, revision:dep,
    })
    const result = await shelf({ action:'save', target, operation:id, base, text, dependencies })
    if (!result.ok) return result
    const saved = await read({ action:'read', target })
    requireThat(saved.status === 'saved' && saved.receipt.operation === id && saved.text === text)
    return { ok:true, value:saved }
  }
  async function remember(input,signal) {
    if (!memory) throw new RangeError('当前没有连接前文索引。')
    const {project} = scope(input)
    const options = {project,query:input.query}
    if (input.operations !== undefined) {
      options.operation = operation(input.operation)
      options.operations = input.operations
    }
    return memory.lookup(options,signal)
  }
  return { room, run, accept, remember }
}
