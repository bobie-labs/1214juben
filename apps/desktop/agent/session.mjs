import { prepareConversation } from './conversation.mjs'
import { inspectScene } from './review.mjs'
import { prepareWriting, currentSources, recordedDependencies, citesSource } from './writing.mjs'
import { comparisons } from './comparison.mjs'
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

const writing = ['compose','preview','discuss','review','retake']

export function studioAgent({ shelf, journal, write, research, methods, memory, taskUsage }) {
  const active = new Set()
  const running = session => session.project + '/' + session.season

  async function read(data) {
    const result = await shelf(data)
    if (!result.ok) throw new Error('作品库读取失败')
    return result.value
  }

  const trials=comparisons({journal,read,shelf,write,methods,memory,taskUsage})
  function comparison(input) {
    const key=scope(input)
    requireThat(input.action==='status' || !active.has(running(key)))
    return trials.control(key,input)
  }

  function room(input) {
    const key = scope(input)
    requireThat(input.part==null || Number.isInteger(input.part) || ['world','characters','outline','summary','brief'].includes(input.part))
    const turns = journal.page(key,input.part)
    const techniques=Number.isInteger(input.part) && input.market && methods ?
      methods({market:input.market,task:'episode',experiment:true})
        .map(({id,version,title,technique,example,avoid,source})=>({id,version,title,technique,example,avoid,source})) : []
    const archiveOnly=Number.isInteger(input.part) && (!write || !techniques.length) && trials.has(key,input.part)
    return { enabled:Boolean(write), techniques, archiveOnly, turns:turns.map(t => t.state === 'running' && !active.has(running(key))
      ? { ...t, state:'interrupted' } : t) }
  }

  async function run(input, send, signal, task) {
    const key = scope(input)
    const { kind } = input
    requireThat(['talk','ideas','brief','summary','compare',...writing].includes(kind))
    const request = { ...key, operation:operation(input.operation), kind, prompt:authorText(input.prompt),
      after:input.after == null ? null : operation(input.after) }
    if (kind==='compare') {
      const channel=running(key)
      requireThat(input.part>0 && Number.isSafeInteger(input.revision) && !active.has(channel))
      active.add(channel)
      try {
        const {part,revision,method}=input
        return await trials.draft(key,{...request,part,revision,method:{id:method?.id,version:method?.version}},send,signal)
      } finally { active.delete(channel) }
    }
    const isWriting = writing.includes(kind)
    if (kind === 'brief' && input.responded === true) request.responded = true
    if (input.method!==undefined) {
      const {id,version}=input.method ?? {}
      requireThat(kind==='preview' && Number.isSafeInteger(input.part) && typeof id==='string' && Number.isSafeInteger(version))
      request.method={id,version}
    }
    if (kind==='retake') {
      const {start,end}=input.cut ?? {}
      requireThat(Number.isSafeInteger(input.part) && Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
        start>=0 && start<end && end<=48_000)
      request.cut={start,end}
    }
    if (kind==='review') {
      request.reviewRoute = input.reviewRoute ?? 'primary'
      requireThat(['primary','backup'].includes(request.reviewRoute))
    }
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
      events.append(previous.turn.meta?.fragment ?? previous.turn.body)
      events.end(previous.turn.state)
      return
    }
    const channel = running(key)
    requireThat(write && !active.has(channel))
    active.add(channel)
    try {
      const history = journal.page(key,request.part)
      const last = history.at(-1)
      requireThat((last?.operation ?? null) === request.after)
      const project = (await read({ action:'list' })).find(p => p.id === key.project)
      requireThat(project)
      const prepare = isWriting ? prepareWriting : prepareConversation
      const { target, base, briefBase, dependencies, context, messages, assemble, boards = [], references = [], discussion = [] } =
        await prepare({ request, key, history:history.filter(t=>!t.meta?.notSent), project, read, research, methods, memory,
          idea:task?.idea, range:task?.range, fragment:task?.fragment })
      if (kind==='review') requireThat(context?.current && Number.isInteger(request.part))
      const exists = journal.begin({ ...request, target, base, dependencies,
        prompt:task ? task.title : request.prompt, input:JSON.stringify(request) })
      requireThat(!exists)
      events.start()
      let body = ''
      let stored = 0
      const began = Date.now()
      let result
      try {
        signal?.throwIfAborted()
        // A paused Goal discards late text but drains this one billed request for its receipt.
        const settings = { operation:request.operation, task:task?.id, messages, direct:true,
          maxTokens:isWriting || kind === 'summary' ? 4500 : 1600, signal:task ? undefined : signal }
        const deliver = delta => {
          if (signal?.aborted) return
          body += delta
          if (body.length - stored >= 64) {
            journal.record(request.operation,'running',body,{ boards, references })
            stored = body.length
          }
          events.append(delta)
        }
        result = kind==='review' ? await inspectScene(write,{...settings,slot:request.reviewRoute},context,request.prompt,deliver) :
          await write(settings,deliver)
      } catch (error) {
        journal.record(request.operation,signal?.aborted ? 'stopped' : 'interrupted',body,{ boards, references })
        throw error
      }
      let state = signal?.aborted ? 'stopped' : result.status
      let fragment
      if (assemble && state==='written') {
        const page=assemble(body)
        if (page) { fragment=body; body=page }
        else state='unverified'
      }
      journal.record(request.operation,state,body,{
        ...(state === 'written' && briefBase ? { briefBase, offer:/^\s*创作简报[ \t]*\r?\n\s*\S/u.test(body) } : {}),
        ...(state === 'written' && kind === 'compose' && target.episode !== undefined && !task && input.typed === true ? { typed: true } : {}),
        ...(state === 'written' && kind === 'discuss' ? { discussion } : {}),
        boards, references, fragment, edits:result.edits, notSent:result.notSent, usage:result.usage,
        route:result.slot, requested:result.requested, model:result.reported, elapsed:Date.now()-began,
      })
      events.end(state)
    } finally {
      active.delete(channel)
    }
  }

  async function accept(input) {
    const key = scope(input)
    const turn = journal.page(key,input.part).at(-1)
    requireThat(turn?.operation === operation(input.operation) && !active.has(running(key)))
    const asBrief = input.asBrief === true
    requireThat(turn.state === 'written' && (asBrief ? turn.kind === 'talk' && turn.meta?.briefBase :
      ['brief','summary','compose','preview','review','retake'].includes(turn.kind)))
    const { operation:id } = turn
    const target = asBrief ? { ...key, document:'brief' } : turn.target
    const base = asBrief ? turn.meta.briefBase : turn.base
    const text = authorText(input.text)
    if (turn.kind==='review') requireThat(!!turn.meta?.edits?.length && text===turn.body)
    if (turn.kind==='retake') requireThat(text===turn.body)
    const dependencies = recordedDependencies(key, turn.dependencies)
    if (asBrief || turn.kind === 'brief' || turn.kind === 'summary') {
      const saved = await read({ action:'read', target })
      const replay = saved.status === 'saved' && saved.receipt?.operation === id && saved.text === text
      if (!replay && saved.revision?.number === base?.number) {
        const source = (await currentSources(key, read)).at(-1)
        if (!dependencies || !citesSource(dependencies, source))
          return { ok:false, value:{ code:'stale_inputs', message:'创作依据已有更新，保留候选。' } }
      }
    }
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
  return { room, run, accept, remember, comparison }
}
