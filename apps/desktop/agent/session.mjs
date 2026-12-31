import { randomUUID } from 'node:crypto'
import { prepareConversation } from './conversation.mjs'
import { inspectScene } from './review.mjs'
import { prepareWriting } from './writing.mjs'
import { comparisons } from './comparison.mjs'
import { eventsFor } from './events.mjs'
import { runRecordOutcome, recoveredRunState } from './journal-state.mjs'
import { openAuthorFlow, openWritingFlow } from './author-flow.mjs'
import { createHandoffStore, checkDelegationRequest } from './handoff.mjs'

function requireThat(valid) {
  if (!valid) throw new RangeError('操作与当前作品不一致')
}

function scope({ project, season, writingSessionId }) {
  requireThat(typeof project === 'string' && /^[a-f0-9-]{36}$/.test(project))
  requireThat(Number.isInteger(season) && season > 0 && season <= 4294967295)
  requireThat(writingSessionId == null || (typeof writingSessionId === 'string' && writingSessionId.length > 0))
  return { project, season, ...(writingSessionId == null ? {} : { writingSessionId }) }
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

export function studioAgent({ shelf, journal, write, research, methods, memory, taskUsage, handoffs, chiefSupervisorId }) {
  const active = new Map()
  let handoffStore = handoffs ?? null
  const getHandoffStore = () => handoffStore ??= createHandoffStore({ shelf, journal, chiefSupervisorId })
  const authorFlow = openAuthorFlow({ shelf, handoff: getHandoffStore })
  const writingFlow = openWritingFlow({ shelf })
  const running = session => session.project + '/' + (session.writingSessionId ?? session.season)
  function enter(channel, id) {
    let settle
    const finished = new Promise(resolve => { settle = resolve })
    active.set(channel, { operation: id, finished })
    return () => {
      active.delete(channel)
      settle()
    }
  }

  async function read(data) {
    const result = await shelf(data)
    if (!result.ok) throw new Error('作品库读取失败')
    return result.value
  }

  const trials=comparisons({journal,read,authorFlow,write,methods,memory,taskUsage})

  async function resolveWritingSession(input, selected = null) {
    if (typeof shelf !== 'function') return null
    const sessionId = input.writingSessionId ?? selected?.writingSessionId
    const arcId = input.arcId ?? selected?.arcId
    if (sessionId) {
      await writingFlow.recoverSessionProgress({ key:{ project:input.project, season:input.season }, sessionId })
      return writingFlow.readSession({
        key:{ project:input.project, season:input.season, writingSessionId:sessionId },
        sessionId, closeStale:true,
      })
    }
    if (arcId) return writingFlow.discoverSession({
      key:{ project:input.project, season:input.season }, arcId,
    })
    return writingFlow.discoverActiveSession({ key:{ project:input.project, season:input.season } })
  }
  function comparison(input) {
    const key=scope(input)
    requireThat(input.action==='status' || !active.has(running(key)))
    return trials.control(key,input)
  }

  function room(input) {
    const key = scope(input)
    requireThat(input.part==null || Number.isInteger(input.part) || ['world','characters','outline','summary','brief','map'].includes(input.part))
    const view = () => {
      const turns = journal.page(key,input.part)
      const techniques=Number.isInteger(input.part) && input.market && methods ?
        methods({market:input.market,task:'episode',experiment:true})
          .map(({id,version,title,technique,example,avoid,source})=>({id,version,title,technique,example,avoid,source})) : []
      const archiveOnly=Number.isInteger(input.part) && (!write || !techniques.length) && trials.has(key,input.part)
      const live = active.get(running(key))?.operation
      return { enabled:Boolean(write), techniques, archiveOnly, turns:turns.map(t => {
        const state = recoveredRunState(t.state, { live:live === t.operation })
        return state === t.state ? t : { ...t, state }
      }) }
    }
    if (input.operation != null) {
      const id = operation(input.operation)
      const current = active.get(running(key))
      if (current?.operation === id) return current.finished.then(view)
    }
    return view()
  }

  function proposalTurn(request, key) {
    const turn = journal.last(key, null)
    requireThat(turn && turn.operation === request.proposal && turn.kind === 'talk' && turn.state === 'proposed')
    requireThat(turn.target?.project === key.project && turn.target?.season === key.season &&
      turn.target?.document === 'inspiration')
    const proposal = turn.meta?.proposal
    requireThat(proposal && proposal.episode === request.part &&
      (proposal.destination === 'sample' || proposal.destination === 'paper'))
    requireThat(turn.meta?.draftOperation === request.operation && turn.prompt === request.prompt)
    const destination = proposal.destination === 'paper' && request.revision === 0 ? 'compose' : 'preview'
    requireThat(request.kind === destination)
    return turn
  }

  async function run(input, send, signal, task) {
    const key = scope(input)
    const { kind } = input
    requireThat(['talk','ideas','brief','summary','premise','structure','arc','episode-plan','compare',...writing].includes(kind))
    let delegation = null
    if (input.delegation !== undefined) {
      const checked = checkDelegationRequest(input.delegation, {
        kind, task,
        forbiddenFields:[input.cards, input.role, input.sessionId],
      })
      if (!checked.ok) throw new RangeError(checked.code + ': ' + checked.message)
      delegation = checked.value
    }
    const promptText = delegation && input.prompt == null ? '' : authorText(input.prompt)
    const request = { ...key, operation:operation(input.operation), kind, prompt:promptText,
      after:input.after == null ? null : operation(input.after),
      ...(input.arcId == null ? {} : { arcId:input.arcId }),
      ...(delegation ? { delegation } : {}) }
    if (kind === 'premise' || kind === 'structure') request.part = 'map'
    if (kind === 'arc') {
      request.part = 'map'
      requireThat(typeof input.stageId === 'string' && input.stageId.trim())
      request.stageId = input.stageId
    }
    if (kind === 'episode-plan') {
      request.part = 'map'
      if (input.scene != null) {
        const scene = input.scene
        requireThat(typeof scene === 'object' && !Array.isArray(scene))
        requireThat(Number.isSafeInteger(scene.episode) && scene.episode > 0 && scene.episode <= 4294967295)
        requireThat(scene.beatId == null || (typeof scene.beatId === 'string' && scene.beatId.trim()))
        requireThat(scene.content == null || typeof scene.content === 'string')
        requireThat(input.episodes === undefined && input.annotate === undefined)
        request.scene = { episode:scene.episode, beatId:scene.beatId ?? null, content:scene.content ?? '' }
      } else {
        requireThat(Array.isArray(input.episodes) && input.episodes.length >= 1 && input.episodes.length <= 12)
        requireThat(input.episodes.every(n => Number.isSafeInteger(n) && n > 0 && n <= 4294967295))
        requireThat(input.annotate === undefined || typeof input.annotate === 'boolean')
        request.episodes = [...new Set(input.episodes)].sort((a, b) => a - b)
        if (input.annotate !== undefined) request.annotate = input.annotate
      }
    }
    if (kind==='compare') {
      const channel=running(key)
      requireThat(input.part>0 && Number.isSafeInteger(input.revision) && !active.has(channel))
      const leave=enter(channel,request.operation)
      try {
        const {part,revision,method}=input
        return await trials.draft(key,{...request,part,revision,method:{id:method?.id,version:method?.version}},send,signal)
      } finally { leave() }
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
      requireThat(!Object.hasOwn(input, 'episode'))
      requireThat(input.part != null && Number.isSafeInteger(input.revision))
      request.part = input.part
      request.revision = input.revision
    }
    if (input.proposal !== undefined) {
      requireThat(kind === 'compose' || kind === 'preview')
      request.proposal = operation(input.proposal)
    }
    const events = eventsFor(request, send)
    const previous = journal.find(request.operation)
    if (previous) {
      requireThat(previous.input === JSON.stringify(request))
      events.start()
      events.append(previous.turn.meta?.fragment ?? previous.turn.body)
      if (previous.turn.state === 'proposed')
        events.end('proposed', { proposal:previous.turn.meta?.proposal, replay:true })
      else events.end(previous.turn.state)
      return
    }
    const channel = running(key)
    requireThat(write && !active.has(channel))
    const leave = enter(channel, request.operation)
    try {
      const history = journal.page(key,request.part)
      const last = history.at(-1)
      if (!delegation) requireThat((last?.operation ?? null) === request.after)
      let project, entries
      if (kind === 'talk') {
        const book = (await read({ action:'catalog' })).find(item => item?.project?.id === key.project)
        requireThat(book && !book.damaged && Array.isArray(book.entries))
        project = book.project
        entries = book.entries
      } else {
        project = (await read({ action:'list' })).find(p => p.id === key.project)
        requireThat(project)
      }
      const source = request.proposal !== undefined ? proposalTurn(request, key) : undefined
      if (!source && (kind === 'compose' || kind === 'preview'))
        requireThat(!journal.page(key, null).some(t => t.state === 'proposed' && t.meta?.draftOperation === request.operation))
      const conversation = source ? journal.page(key, null) : []
      let delegationContext
      if (delegation) {
        delegationContext = await getHandoffStore().resolveHandoff({ key, request, delegation, read })
      }
      let authorHandoff
      if (isWriting) {
        const writingSession = await resolveWritingSession(input)
        if (!input.writingSessionId && writingSession)
          throw new RangeError('当前篇章已有 Session，请先恢复或关闭后再写作')
        if (writingSession) {
          authorHandoff = await writingFlow.readAuthorHandoff({ key, arcId:writingSession.arcId })
        }
      }
      const prepare = isWriting ? prepareWriting : prepareConversation
      const { target, base, briefBase, dependencies, chatClosing,
        planReferences = [],
        context, messages, assemble, boards = [], references = [], discussion = [], episodeDraft = false } =
        await prepare({ request, key, history:history.filter(t=>!t.meta?.notSent), project, read, research, methods, memory,
          entries, range:task?.range, fragment:task?.fragment,
          ...(source ? { proposal:source, conversation } : {}),
          ...(authorHandoff ? { authorHandoff } : {}),
          ...(delegationContext ? { handoff:delegationContext } : {}) })
      if (kind==='review') requireThat(context?.current && Number.isInteger(request.part))
      const exists = journal.begin({ ...request, target, base, dependencies,
        ...(Array.isArray(planReferences) && planReferences.length ? { planReferences } : {}),
        ...(chatClosing ? { chatClosing } : {}),
        prompt:delegationContext ? delegationContext.commission : (task ? task.title : request.prompt),
        input:JSON.stringify(request) })
      requireThat(!exists)
      events.start()
      let body = ''
      let stored = 0
      const began = Date.now()
      let result
      let proposal
      try {
        signal?.throwIfAborted()
        // A paused Goal discards late text but drains this one billed request for its receipt.
        const settings = { operation:request.operation, task:task?.id, messages, direct:true,
          maxTokens:isWriting || ['summary','premise','structure','arc','episode-plan'].includes(kind) ? 4500 : 1600, signal:task ? undefined : signal,
          ...(episodeDraft === true ? { episodeDraft:true } : {}) }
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
        if (result.status === 'proposed' && kind === 'talk' && episodeDraft === true && result.proposal) {
          proposal = result.proposal
          if (proposal.episode === 'next' && !signal?.aborted) {
            const heads = await read({ action:'episodes', project:key.project })
            let last = 0
            for (const { target } of heads) {
              if (target.project === key.project && target.season === key.season)
                last = Math.max(last, target.episode)
            }
            proposal = last < 4294967295 ? { ...proposal, episode:last + 1 } : null
          }
        }
      } catch (error) {
        journal.record(request.operation,signal?.aborted ? 'stopped' : 'interrupted',body,{
          boards, references,
          ...(result ? { usage:result.usage, route:result.slot, requested:result.requested,
            model:result.reported, elapsed:Date.now()-began } : {}),
        })
        throw error
      }
      let state = runRecordOutcome({
        status: signal?.aborted ? 'stopped' : result.status,
        hasProposal: Boolean(proposal),
      })
      if (state === 'written' && result.replayed)
        state = runRecordOutcome({ status: 'written', assembled: false })
      let draftOperation
      if (state === 'proposed') draftOperation = randomUUID()
      let fragment
      if (assemble && state === 'written') {
        const page = assemble(body)
        if (page) { fragment = body; body = page }
        else state = runRecordOutcome({ status:'written', assembled:false })
      }
      journal.record(request.operation,state,body,{
        ...(state === 'proposed' ? { proposal, draftOperation, discussion } : {}),
        ...(state === 'written' && briefBase ? { briefBase, offer:/^\s*创作简报[ \t]*\r?\n\s*\S/u.test(body) } : {}),
        ...(state === 'written' && kind === 'compose' && target.episode !== undefined && !task && (input.typed === true || source) ? { typed: true } : {}),
        ...(state === 'written' && kind === 'discuss' ? { discussion } : {}),
        boards, references, fragment, edits:result.edits, findings:result.findings, reviewPlan:result.reviewPlan, notSent:result.notSent, usage:result.usage,
        route:result.slot, requested:result.requested, model:result.reported, elapsed:Date.now()-began,
        ...(delegation ? { delegation:{ ...delegation, decisionRef:delegationContext.decisionRef } } : {}),
      })
      events.end(state, state === 'proposed' ? { proposal, draftOperation } : undefined)
    } finally {
      leave()
    }
  }

  async function accept(input) {
    let effectiveInput = input
    let key = scope(input)
    const selected = journal.find(input.operation)?.turn
    if (selected && writing.includes(selected.kind)) {
      const sessionId = input.writingSessionId ?? selected.writingSessionId
      const arcId = input.arcId ?? selected.arcId
      if (sessionId && !input.writingSessionId)
        effectiveInput = { ...input, writingSessionId:sessionId }
      key = scope(effectiveInput)
      const activeSession = await resolveWritingSession({ ...effectiveInput, arcId }, selected)
      if (!sessionId && activeSession) throw new RangeError('当前篇章已有 Session，请先恢复或关闭后再采用')
    }
    return authorFlow.accept(effectiveInput, {
      key,
      turn: selected,
      latest: () => selected,
      busy: () => active.has(running(key)),
    })
  }
  async function save(input) {
    return authorFlow.save(input)
  }
  async function remember(input,signal) {
    if (!memory) throw new RangeError('当前没有连接前文索引。')
    const {project,season} = scope(input)
    if (input.action === 'correct') return memory.correct(project,{...input,season})
    if (input.action === 'rebuild') return memory.rebuild(project)
    const options = {project,query:input.query}
    if (input.through !== undefined) options.through = input.through
    if (input.operations !== undefined) {
      options.operation = operation(input.operation)
      options.operations = input.operations
    }
    return memory.lookup(options,signal)
  }
  return {
    room, run, accept, save, remember, comparison,
    registerHandoff: input => getHandoffStore().registerHandoff(input),
    readHandoff: input => getHandoffStore().readHandoff(input),
    openWritingSession: input => writingFlow.openSession(input),
    closeWritingSession: input => writingFlow.closeSession(input),
    readWritingSession: input => writingFlow.discoverSession(input),
    confirmAuthorHandoff: input => writingFlow.confirmAuthorHandoff(input),
  }
}
