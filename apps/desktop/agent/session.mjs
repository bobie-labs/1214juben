import { randomUUID } from 'node:crypto'
import { prepareConversation } from './conversation.mjs'
import { inspectScene } from './review.mjs'
import { prepareWriting, manuscript, recordedDependencies, sameTarget } from './writing.mjs'
import { comparisons } from './comparison.mjs'
import { eventsFor } from './events.mjs'
import { planningLabel } from '../planning/candidate-core.mjs'
import { isAuthorWritingKind } from '../planning/author-flow-core.mjs'
import { openAuthorFlow } from './author-flow.mjs'
import { mapAdoption, mapAdoptionMatches, mapSelectionOf } from '../planning/adoption.mjs'
import { parseMap, serializeMap } from '../planning/story-map-core.mjs'
import { createHandoffStore, checkDelegationRequest } from './handoff.mjs'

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

function internalMapText(text, project) {
  requireThat(typeof text === 'string' && text.trim() && parseMap(text, project))
  return text
}

const writing = ['compose','preview','discuss','review','retake']

export function studioAgent({ shelf, journal, write, research, methods, memory, taskUsage, handoffs, chiefSupervisorId }) {
  const active = new Map()
  const adoptions = new Map()
  const authorFlow = openAuthorFlow({ shelf, journal })
  let handoffStore = handoffs ?? null
  const getHandoffStore = () => handoffStore ??= createHandoffStore({ shelf, journal, chiefSupervisorId })
  const running = session => session.project + '/' + session.season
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
  async function readQuiet(data) {
    try {
      const result = await shelf(data)
      return result?.ok ? result.value : null
    } catch { return null }
  }
  async function lookupQuiet(target, id) {
    try { return await shelf({ action:'lookup', target, operation:id }) } catch { return null }
  }
  const refusal = (code, message, extra = {}) => ({ ok:false, value:{ code, message, ...extra } })
  const pendingVerify = (extra = {}) => refusal('verify',
    '还不能确认这版集纲是否已保存，候选已保留；请稍后重新打开核对，不要重复提交。', extra)

  const trials=comparisons({journal,read,authorFlow,write,methods,memory,taskUsage})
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
      return { enabled:Boolean(write), techniques, archiveOnly, turns:turns.map(t => t.state === 'running' && !active.has(running(key))
        ? { ...t, state:'interrupted' } : t) }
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
        requireThat(book && Array.isArray(book.entries))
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
      const prepare = isWriting ? prepareWriting : prepareConversation
      const { target, base, briefBase, dependencies, handoffDependencies = dependencies, chatClosing,
        planReferences = [],
        context, messages, assemble, boards = [], references = [], discussion = [], episodeDraft = false } =
        await prepare({ request, key, history:history.filter(t=>!t.meta?.notSent), project, read, research, methods, memory,
          entries, range:task?.range, fragment:task?.fragment,
          ...(source ? { proposal:source, conversation } : {}),
          ...(delegationContext ? { handoff:delegationContext } : {}) })
      if (kind==='review') requireThat(context?.current && Number.isInteger(request.part))
      const exists = journal.begin({ ...request, target, base, dependencies:handoffDependencies,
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
      let state = signal?.aborted ? 'stopped' : result.status
      let draftOperation
      if (state === 'proposed') {
        if (proposal) draftOperation = randomUUID()
        else state = 'incomplete'
      }
      let fragment
      if (assemble && state==='written') {
        const page=assemble(body)
        if (page) { fragment=body; body=page }
        else state='unverified'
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

  async function commit(input, key, { internalMap } = {}) {
    const turn = journal.page(key,input.part).at(-1)
    requireThat(turn?.operation === operation(input.operation) && !active.has(running(key)))
    const asBrief = input.asBrief === true
    const isDelegated = Boolean(turn.meta?.delegation)
    const allowed = asBrief ? turn.kind === 'talk' && turn.meta?.briefBase :
      isDelegated ? ['brief','summary','premise','structure','arc','episode-plan','compose','preview','review','retake'].includes(turn.kind) :
      ['brief','summary','premise','structure','arc','episode-plan'].includes(turn.kind)
    requireThat(turn.state === 'written' && allowed)
    const { operation:id } = turn
    const target = asBrief ? { ...key, document:'brief' } : turn.target
    const base = asBrief ? turn.meta.briefBase : turn.base
    if (internalMap !== undefined)
      requireThat(!isDelegated && planningLabel(turn.kind) && target?.project===key.project && target?.document==='map')
    let text, delegatedOrigin = null
    if (isDelegated) {
      const decision = await getHandoffStore().verifyHandoffAdoption({
        key, turn, text:input.text, authorEdit:input.author_edit === true,
      })
      if (!decision.ok) return refusal(decision.code ?? 'stale_inputs', decision.message ?? '交接核验未通过')
      text = decision.value.text
      delegatedOrigin = decision.value.textOrigin
    } else {
      text = internalMap === undefined ? authorText(input.text) : internalMapText(internalMap, key.project)
      if (internalMap === undefined) requireThat(!planningLabel(turn.kind))
    }
    if (turn.kind==='review') requireThat(!!turn.meta?.edits?.length && text===turn.body)
    if (turn.kind==='retake') requireThat(text===turn.body)
    const dependencies = recordedDependencies(key, turn.dependencies)
    if (dependencies && (asBrief || turn.kind === 'brief' || turn.kind === 'summary')) {
      const summary = manuscript(key, 'summary')
      if (!dependencies.some(dep => sameTarget(dep?.target, summary))) {
        const page = await read({ action:'read', target:summary })
        dependencies.push({ target:summary, revision:{ ...page.revision, number:0 } })
      }
    }
    const planReferences = Array.isArray(turn.planReferences) ? turn.planReferences : []
    const result = await shelf({ action:'save', target, operation:id, base, text, dependencies,
      ...(planReferences.length ? { references:planReferences } : {}) })
    if (!result.ok) return result
    const saved = await read({ action:'read', target })
    requireThat(saved.status === 'saved' && saved.receipt.operation === id && saved.text === text)
    if (isDelegated) {
      return { ok:true, value:{ ...saved, handoffReceipt:{
        handoffId:turn.meta.delegation.handoffId, handoffRevision:turn.meta.delegation.handoffRevision,
        receiptOperation:id, savedRevision:saved.revision.number, textOrigin:delegatedOrigin,
      } } }
    }
    return { ok:true, value:saved }
  }

  async function verifyStored(saved, turn, entry, key, target, { interrupted = false } = {}) {
    if (!saved) return pendingVerify()
    if (saved.status === 'candidate')
      return refusal('edited', '原操作只查到未正式入库的冲突副本，当前地图没有被覆盖；候选可回看，请核对最新版本。',
        { storedStatus:'candidate' })
    if (saved.status !== 'saved') return pendingVerify()
    const match = mapAdoptionMatches(saved, turn, entry.intent, key)
    if (match === null) return pendingVerify()
    if (!match)
      return refusal('selection_conflict', '这次候选已经按另一组选择保存过，不能当作同一次成功；请重新打开核对。')
    const current = await readQuiet({ action:'read', target })
    if (!current) return pendingVerify({ savedRevision:saved.revision?.number })
    const savedNumber = saved.revision?.number
    const currentNumber = current.revision?.number
    if (!Number.isSafeInteger(savedNumber) || !Number.isSafeInteger(currentNumber) || currentNumber < savedNumber)
      return pendingVerify({ savedRevision:savedNumber })
    if (currentNumber === savedNumber) {
      if (current.text !== saved.text || current.receipt?.operation !== saved.receipt?.operation)
        return pendingVerify({ savedRevision:savedNumber })
      return { ok:true, value:{ ...saved, adoption: interrupted
        ? { state:'verified', via:'lookup', message:'读回中断，已按原操作号核对落库。' }
        : { state:'replayed', via:'stored', message:'这版候选已保存过，已核对本机记录。' } } }
    }
    return { ok:true, value:{ ...saved, adoption:{ state:'superseded', via:'stored',
      message:'这版候选已保存过；当前地图已有新版，没有覆盖。', currentRevision:currentNumber } } }
  }

  async function performAdoption(entry, turn, input, key, target) {
    const id = turn.operation
    const summaryTarget = { project:key.project, season:key.season, document:'summary' }
    const prior = await lookupQuiet(target, id)
    if (!prior) return pendingVerify()
    if (prior.ok) return verifyStored(prior.value, turn, entry, key, target)
    if (prior.value?.code !== 'unknown') return pendingVerify()
    if (entry.text === null) {
      let mapPage, summaryPage
      try {
        mapPage = await read({ action:'read', target })
        summaryPage = await read({ action:'read', target:summaryTarget })
      } catch {
        return refusal('unavailable', '作品库读取失败，候选已保留；请稍后再试。')
      }
      let doc
      try { doc = parseMap(mapPage.text, key.project) } catch {
        return refusal('format', '当前故事地图格式无法核对，候选已保留。')
      }
      const planned = mapAdoption(turn, entry.intent, {
        project:key.project, season:key.season,
        summaryRevision: summaryPage.revision?.number ?? 0,
        mapRevision: mapPage.revision?.number ?? 0,
        mapOperation: mapPage.receipt?.operation,
        doc,
      })
      if (!planned.ok) return { ok:false, value:{ code:planned.code, message:planned.message } }
      entry.text = serializeMap(planned.doc, key.project)
    }
    try {
      const result = await commit(input, key, { internalMap:entry.text })
      if (result.ok) {
        return { ok:true, value:{ ...result.value,
          adoption:{ state:'saved', via:'readback', message:planningLabel(turn.kind) + '已保存，已从本机读回。' } } }
      }
      if (result.value?.code === 'verify' || result.value?.code === 'operation_conflict') {
        const stored = await lookupQuiet(target, id)
        if (stored?.ok) return verifyStored(stored.value, turn, entry, key, target, { interrupted:true })
        if (result.value?.code === 'operation_conflict') return result
        return pendingVerify()
      }
      return result
    } catch {
      const stored = await lookupQuiet(target, id)
      if (stored?.ok) return verifyStored(stored.value, turn, entry, key, target, { interrupted:true })
      return pendingVerify()
    }
  }

  async function acceptSelection(input, key) {
    const id = operation(input.operation)
    if (input.part !== 'map') return refusal('different_entry', '规划候选采用只针对故事地图。')
    const latest = journal.page(key, input.part).at(-1)
    if (!latest || latest.operation !== id || !planningLabel(latest.kind) || active.has(running(key)))
      return refusal('stale_candidate', '这版候选已不是当前最新候选，或作品正在写入；请重新打开核对。')
    const intent = mapSelectionOf(latest, input)
    if (!intent.ok) return { ok:false, value:{ code:intent.code, message:intent.message } }
    const target = latest.target
    if (target?.project !== key.project || target?.document !== 'map')
      return refusal('different_entry', '候选不属于当前故事地图。')
    const akey = key.project + '/' + key.season + '/' + id
    let entry = adoptions.get(akey)
    if (entry && entry.intentKey !== intent.key)
      return refusal('selection_conflict', '同一候选只能按一次选择提交；换选择不能冒充同一次成功，请重新生成候选。')
    if (entry?.pending) return entry.pending
    if (!entry) {
      entry = { intent, intentKey:intent.key, text:null, pending:null }
      adoptions.set(akey, entry)
    }
    const job = performAdoption(entry, latest, input, key, target)
      .then(result => {
        if (result.ok || result.value?.code !== 'verify') {
          if (adoptions.get(akey) === entry) adoptions.delete(akey)
          entry.text = null
        }
        return result
      })
      .finally(() => { if (entry.pending === job) entry.pending = null })
    entry.pending = job
    return job
  }

  async function accept(input) {
    const key = scope(input)
    const latest = journal.page(key, input.part).at(-1)
    if (planningLabel(latest?.kind)) return acceptSelection(input, key)
    if (isAuthorWritingKind(latest?.kind) && !latest.meta?.delegation) {
      operation(input.operation)
      return authorFlow.accept(input, { busy: active.has(running(key)) })
    }
    return commit(input, key)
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
  return { room, run, accept, save, remember, comparison }
}
