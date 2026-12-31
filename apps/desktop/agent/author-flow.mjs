import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  adoptionPlan, adoptionTarget, adoptionText, batchReceiptCheck, batchReviseIntent, beforeSaveCheck,
  candidateReference, isAuthorWritingKind, manualSaveIntent, readbackCheck, conversationBasis, sameTarget,
  saveDisposition, saveOutcome,
} from '../planning/author-flow-core.mjs'
import { planningLabel } from '../planning/candidate-core.mjs'
import { mapAdoption, mapAdoptionMatches, mapSelectionOf } from '../planning/adoption.mjs'
import { parseMap, serializeMap } from '../planning/story-map-core.mjs'
import { manuscript } from '../planning/material-plan-core.mjs'

function requireThat(valid) {
  if (!valid) throw new RangeError('操作与当前作品不一致')
}

class FormalReferenceUnavailable extends Error {}

function operation(id) {
  requireThat(typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
  return id
}

function projectId(id) {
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

const metadataSchema = JSON.parse(readFileSync(new URL('./writing-metadata-schema.json', import.meta.url), 'utf8'))
const revisionShapes = metadataSchema.revisionShapes

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key))
}

function validateReference(reference, project) {
  requireThat(reference && typeof reference === 'object' && !Array.isArray(reference) &&
    exactKeys(reference, ['target', 'revision']))
  const target = reference.target
  requireThat(target && typeof target === 'object' && !Array.isArray(target) && projectId(target.project) === project)
  if (target.document === 'map') {
    requireThat(exactKeys(target, metadataSchema.reference.mapTarget.required) && typeof target.entry === 'string' && target.entry)
    requireThat(exactKeys(reference.revision, metadataSchema.reference.mapRevision.required) &&
      Number.isSafeInteger(reference.revision.number) && reference.revision.number > 0)
    return true
  }
  requireThat(target.document === undefined)
  requireThat(exactKeys(target, metadataSchema.reference.episodeTarget.required) &&
    Number.isSafeInteger(target.season) && target.season > 0 && Number.isSafeInteger(target.episode) && target.episode > 0)
  requireThat(exactKeys(reference.revision, metadataSchema.reference.episodeRevision.required) &&
    projectId(reference.revision.project) === project && typeof reference.revision.season === 'string' &&
    typeof reference.revision.entry === 'string' && Number.isSafeInteger(reference.revision.number) &&
    reference.revision.number > 0)
  return true
}

function validateFullRevision(revision) {
  requireThat(revision && exactKeys(revision, revisionShapes.full) &&
    projectId(revision.project) &&
    typeof revision.season === 'string' && revision.season &&
    typeof revision.entry === 'string' && revision.entry &&
    Number.isSafeInteger(revision.number) && revision.number > 0)
  return true
}

// Every save and adoption failure carries the two conclusions the interface projects.
const saveConclusion = (code, message, context = {}) => {
  const failure = { ...context, message }
  return {
    disposition: saveDisposition({ code, context: failure }),
    outcome: saveOutcome({ code, context: failure }),
  }
}

// The top level keeps the facts the interface reads; the conclusions read their own context.
const refusal = (code, message, extra = {}, legacyCount = undefined) => {
  const context = { ...extra }
  if (legacyCount !== undefined) context.legacyCount = legacyCount
  return {
    ok: false,
    value: { code, message, ...extra, ...saveConclusion(code, message, context) },
  }
}

// A failure the works library returned itself still leaves with the same conclusion.
const failed = (failure, legacyCount = undefined) => {
  const value = failure?.value ?? {}
  const context = { ...value }
  if (legacyCount !== undefined) context.legacyCount = legacyCount
  return { ...failure, value: { ...value, ...saveConclusion(value.code, value.message, context) } }
}

// The author's old-work transfer count is one integer. It reaches the conclusions only,
// so the disposition stays the single place the interface reads it from.
const legacyCountOf = plan =>
  Number.isSafeInteger(plan?.legacyCount) ? plan.legacyCount : undefined

const pendingVerify = (extra = {}) => refusal('verify',
  '还不能确认这版集纲是否已保存，候选已保留；请稍后重新打开核对，不要重复提交。', extra)

// The single formal save application action: plans come from pure rules and the works library stays the only source.
export async function applySave(plan, shelf, suppliedCurrent = undefined) {
  const legacy = legacyCountOf(plan)
  let currentResult
  if (suppliedCurrent !== undefined) currentResult = { ok:true, value:suppliedCurrent }
  else {
    try { currentResult = await shelf({ action: 'read', target: plan.target }) }
    catch { return refusal('unavailable', '作品库读取失败，尚未保存。', {}, legacy) }
  }
  if (!currentResult?.ok)
    return refusal(currentResult?.value?.code ?? 'unavailable',
      currentResult?.value?.message ?? '作品库读取失败，尚未保存。', {}, legacy)
  const current = currentResult.value
  const before = beforeSaveCheck({ plan, current })
  if (!before.ok) {
    const { ok, code, message, ...extra } = before
    return refusal(code, message, extra, legacy)
  }
  if (before.state === 'replayed')
    return { ok: true, state: 'replayed', saved: current, current }
  const request = plan.action === 'restore'
    ? { action: 'restore', target: plan.target, operation: plan.operation, base: plan.base, from: plan.from }
    : {
        action: 'save', target: plan.target, operation: plan.operation, base: plan.base, text: plan.text,
        ...(plan.dependencies !== undefined ? { dependencies: plan.dependencies } : {}),
        ...(plan.references?.length ? { references: plan.references } : {}),
      }
  let result
  try { result = await shelf(request) }
  catch (error) {
    return refusal('verify',
      `保存请求未完成：${error?.message ?? '作品库连接中断'}。请保留文字，再点“核对保存”会核对同一次操作。`, {}, legacy)
  }
  if (!result?.ok)
    return result ? failed(result, legacy)
      : refusal('verify', '保存请求未完成。请保留文字，再点“核对保存”会核对同一次操作。', {}, legacy)
  let readbackResult
  try { readbackResult = await shelf({ action: 'read', target: plan.target }) }
  catch (error) {
    return refusal('verify',
      `已提交保存，但写后读回失败：${error?.message ?? '作品库连接中断'}。请保留文字，再点“核对保存”会核对同一次操作。`,
      { savedRevision: result.value?.revision?.number }, legacy)
  }
  if (!readbackResult?.ok) {
    const reason = readbackResult?.value?.message ?? readbackResult?.value?.code ?? '作品库未返回结果'
    return refusal('verify',
      `已提交保存，但写后读回失败：${reason}。请保留文字，再点“核对保存”会核对同一次操作。`,
      { savedRevision: result.value?.revision?.number }, legacy)
  }
  const checked = readbackCheck({ plan, saved: result.value, current: readbackResult.value })
  if (!checked.ok)
    return refusal(checked.code, checked.message, {
      savedRevision: result.value?.revision?.number,
      readbackRevision: readbackResult.value?.revision?.number,
    }, legacy)
  if (checked.state === 'superseded')
    return { ok: true, state: 'superseded', saved: result.value, current: readbackResult.value,
      currentRevision: checked.currentRevision }
  return { ok: true, state: 'saved', saved: result.value, current: readbackResult.value }
}

// The single formal batch application action: one revise request for one atomic works-library commit.
export async function applyBatch(intent, shelf) {
  const request = batchReviseIntent(intent)
  const result = await shelf(request)
  if (!result?.ok)
    return result?.value?.code ? failed(result) : refusal('verify', '批量保存请求未完成，请保留改动并重新打开核对。')
  const checked = batchReceiptCheck({ plan: request, receipts: result.value })
  if (!checked.ok) return refusal(checked.code, checked.message)
  return { ok: true, value: result.value }
}

function adoptionResult(result, message = '这版候选已保存过；当前稿件已有新版，没有覆盖。') {
  const adoption = result.state === 'replayed'
    ? { state:'replayed', via:'read', message:'这版候选已保存过，已核对本机记录。' }
    : result.state === 'superseded'
      ? { state:'superseded', via:'stored', message, currentRevision:result.currentRevision }
      : { state:'saved', via:'readback', message:'已保存，已从本机读回。' }
  return { ok:true, value:{ ...result.current, adoption } }
}

export function openAuthorFlow({ shelf, handoff = null }) {
  const pending = new Map()
  const adoptions = new Map()
  const getHandoff = () => typeof handoff === 'function' ? handoff() : handoff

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

  async function acceptCandidate(input, { key, candidate }) {
    const id = input.operation
    if (candidate?.kind !== 'compare' && Number.isSafeInteger(candidate?.target?.episode))
      requireThat(input.part === candidate.target.episode)
    if (Number.isSafeInteger(candidate?.target?.season))
      requireThat(input.season === candidate.target.season)
    const info = adoptionTarget(key, candidate, {
      operation: id, ...(input.asBrief === true ? { asBrief: true } : {}),
    })
    const compare = candidate.kind === 'compare'
    const text = compare ? candidate.text : input.text ?? candidate.text
    if (!compare && input.text === undefined && !candidate.text?.trim()) {
      if (candidate.kind === 'review' || candidate.kind === 'retake')
        adoptionPlan({ key, candidate, ...info, text: candidate.text })
      return refusal('empty_candidate', '这集没有新正文，已保留回复。请看过后再决定要不要重写本集。')
    }
    const plan = adoptionPlan({ key, candidate, ...info, text })

    const channel = [key.project, key.season, input.part, id].join('/')
    if (pending.has(channel)) return pending.get(channel)

    async function run() {
      const result = await applySave(plan, shelf)
      if (!result.ok) return result
      const progress = await advanceSessionProgress(shelf, key, plan.target, result, id)
      if (!progress.ok) return progress
      return adoptionResult(result)
    }

    let job
    job = run().finally(() => { if (pending.get(channel) === job) pending.delete(channel) })
    pending.set(channel, job)
    return job
  }

  async function commit(input, { key, turn, internalMap, isBusy = () => false,
    latest = () => turn } = {}) {
    const current = typeof latest === 'function' ? latest() : turn
    requireThat(current?.operation === operation(input.operation) && !isBusy())
    turn = current
    const asBrief = input.asBrief === true
    const isDelegated = Boolean(turn.meta?.delegation)
    const allowed = asBrief ? turn.kind === 'talk' && turn.meta?.briefBase :
      isDelegated ? ['brief','summary','premise','structure','arc','episode-plan','compose','preview','review','retake'].includes(turn.kind) :
      ['brief','summary','premise','structure','arc','episode-plan'].includes(turn.kind)
    requireThat(turn.state === 'written' && allowed)
    const { operation: id } = turn
    const target = asBrief
      ? (({ writingSessionId: _writingSessionId, ...formalKey }) => ({ ...formalKey, document:'brief' }))(key)
      : turn.target
    const base = asBrief ? turn.meta.briefBase : turn.base
    if (internalMap !== undefined)
      requireThat(!isDelegated && planningLabel(turn.kind) && target?.project === key.project && target?.document === 'map')
    let text, delegatedOrigin = null
    if (isDelegated) {
      const decision = await getHandoff().verifyHandoffAdoption({
        key, turn, text: input.text, authorEdit: input.author_edit === true,
      })
      if (!decision.ok) return refusal(decision.code ?? 'stale_inputs', decision.message ?? '交接核验未通过')
      text = decision.value.text
      delegatedOrigin = decision.value.textOrigin
    } else {
      text = internalMap === undefined ? authorText(input.text) : internalMapText(internalMap, key.project)
      if (internalMap === undefined) requireThat(!planningLabel(turn.kind))
    }
    adoptionText({ kind: turn.kind, text, body: turn.body, edits: turn.meta?.edits })
    const dependencies = conversationBasis(key, turn)
    if (asBrief || turn.kind === 'brief' || turn.kind === 'summary') {
      if (!dependencies) return refusal('stale_inputs', '缺少创作依据，请重新核对后再采用。')
      const summary = manuscript(key, 'summary')
      if (!dependencies.some(dep => sameTarget(dep?.target, summary))) {
        const page = await read({ action: 'read', target: summary })
        if (page.status === 'saved')
          return refusal('stale_inputs', '这条旧记录没有记录当时的正式总结版本，不能在总结更新后继续采用。')
        dependencies.push({ target: summary, revision: page.revision })
      }
    }
    const planReferences = Array.isArray(turn.planReferences) ? turn.planReferences : []
    const plan = { action:'save', target, operation:id, base, text, dependencies,
      ...(planReferences.length ? { references: planReferences } : {}) }
    const result = await applySave(plan, shelf)
    if (!result.ok) return result
    const progress = await advanceSessionProgress(shelf, key, plan.target, result, id)
    if (!progress.ok) return progress
    const projected = adoptionResult(result, '这版已保存过；当前稿件已有新版，没有覆盖。')
    if (isDelegated) {
      return { ok:true, value:{ ...projected.value, handoffReceipt:{
        handoffId: turn.meta.delegation.handoffId, handoffRevision: turn.meta.delegation.handoffRevision,
        receiptOperation: id, savedRevision: result.saved.revision.number, textOrigin: delegatedOrigin,
      } } }
    }
    return projected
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

  async function performAdoption(entry, turn, input, key, target, isBusy, latest) {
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
      if (!planned.ok) return refusal(planned.code, planned.message)
      entry.text = serializeMap(planned.doc, key.project)
    }
    try {
      const result = await commit(input, { key, turn, internalMap:entry.text, isBusy, latest })
      if (result.ok) {
        if (result.value?.adoption?.state && result.value.adoption.state !== 'saved') return result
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

  async function acceptSelection(input, { key, turn, isBusy, latest }) {
    const id = operation(input.operation)
    if (input.part !== 'map') return refusal('different_entry', '规划候选采用只针对故事地图。')
    if (!turn || turn.operation !== id || !planningLabel(turn.kind) || isBusy())
      return refusal('stale_candidate', '这版候选已不是当前最新候选，或作品正在写入；请重新打开核对。')
    const intent = mapSelectionOf(turn, input)
    if (!intent.ok) return refusal(intent.code, intent.message)
    const target = turn.target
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
    const job = performAdoption(entry, turn, input, key, target, isBusy, latest)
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

  async function accept(input, { key, turn, candidate, busy = false, latest } = {}) {
    const scope = key ?? { project: input.project, season: input.season }
    const isBusy = typeof busy === 'function' ? busy : () => busy === true
    if (turn !== undefined) {
      if (planningLabel(turn?.kind))
        return acceptSelection(input, { key: scope, turn, isBusy, latest: latest ?? (() => turn) })
      if (isAuthorWritingKind(turn?.kind) && !turn.meta?.delegation) {
        operation(input.operation)
        requireThat(!isBusy())
        return acceptCandidate(input, { key: scope, candidate: candidateReference(scope, turn) })
      }
      return commit(input, { key: scope, turn, isBusy, latest: latest ?? (() => turn) })
    }
    requireThat(!isBusy())
    return acceptCandidate(input, { key: scope, candidate })
  }

  async function save(input) {
    const plan = manualSaveIntent(input)
    const result = await applySave(plan, shelf)
    if (!result.ok) return result
    if (result.state === 'superseded')
      return { ok:true, value:{ ...result.saved, readback:{
        state:'superseded', current:result.current, currentRevision:result.currentRevision,
      } } }
    return { ok:true, value:{ ...result.saved, readback:{ state:'confirmed' } } }
  }

  return { accept, save }
}

const metadataTarget = (key, document) => ({
  project: key.project,
  season: key.season,
  document,
})

function sessionProgressOperation(operation, target) {
  const hex = createHash('sha256')
    .update(`writing-session-progress:${operation}:${target.project}:${target.season}:${target.episode}`)
    .digest('hex')
    .slice(0, 32)
  const bytes = Buffer.from(hex, 'hex')
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const value = bytes.toString('hex')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

function sessionProgressMarkerOperation(progressOperation) {
  const hex = createHash('sha256')
    .update(`writing-session-progress-marker:${progressOperation}`)
    .digest('hex')
    .slice(0, 32)
  const bytes = Buffer.from(hex, 'hex')
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const value = bytes.toString('hex')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

async function advanceSessionProgress(shelf, key, target, result, operation) {
  if (!key?.writingSessionId || !Number.isSafeInteger(target?.episode)) return { ok:true }
  let found
  const progressOperation = sessionProgressOperation(operation, target)
  try {
    found = await findSession(shelf, key, key.writingSessionId)
    const current = found?.value
    if (!current || current.sessionId !== key.writingSessionId || current.status !== 'open')
      return refusal('stale_inputs', '篇章 Session 已关闭或不存在，正文已保存，进度待核。', { progressPending:true })
    const progressRef = { target:{ ...target }, revision:{ ...result.current.revision } }
    const currentSeason = current.progressRef?.target?.season
    const currentEpisode = current.progressRef?.target?.episode
    const currentRevision = current.progressRef?.revision?.number
    const nextSeason = progressRef.target.season
    const nextEpisode = progressRef.target.episode
    const nextRevision = progressRef.revision.number
    if (current.progressRef && (currentSeason > nextSeason ||
      (currentSeason === nextSeason && (currentEpisode > nextEpisode ||
        (currentEpisode === nextEpisode && currentRevision >= nextRevision)))))
      return { ok:true, value:current }
    const saved = await saveMetadata(shelf, found.target, {
      ...current, progressRef, lastConfirmedRevision:progressRef.revision,
      progressPending:false, pendingProgressRef:null, pendingProgressOperation:null,
    }, progressOperation)
    return { ok:true, value:saved }
  } catch (error) {
    let markerError = null
    try {
      const latest = found && await findSession(shelf, key, key.writingSessionId)
      const current = latest?.value
      if (latest && current?.status === 'open') {
        await saveMetadata(shelf, latest.target, {
          ...current, progressPending:true,
          pendingProgressRef:{ target:{ ...target }, revision:{ ...result.current.revision } },
          pendingProgressOperation:sessionProgressOperation(operation, target),
        }, sessionProgressMarkerOperation(sessionProgressOperation(operation, target)), { expectedStatus:'open', refresh:true })
      }
    } catch (failure) { markerError = failure }
    const message = markerError
      ? `正文已保存，但篇章 Session 进度待核，待核标记也未能落库：${error?.message ?? '作品库写入失败'}；${markerError.message ?? '作品库写入失败'}`
      : `正文已保存，但篇章 Session 进度待核：${error?.message ?? '作品库写入失败'}`
    return refusal('verify', message, {
      progressPending:true, savedRevision:result.current.revision?.number,
    })
  }
}

function metadataObject(text, document) {
  if (!text) return null
  let value
  try { value = JSON.parse(text) } catch { throw new RangeError(`${document} 文档不是有效 JSON`) }
  requireThat(value && value.kind === document && value.format === 1)
  const schema = metadataSchema[document]
  requireThat(schema && Object.keys(value).every(key => schema.allowed?.includes(key) ?? schema.required.includes(key)) &&
    schema.required.every(key => Object.hasOwn(value, key)))
  const project = value.structureRefs?.[0]?.target?.project ?? value.sourceRefs?.[0]?.target?.project
  requireThat(typeof project === 'string' && project)
  if (document === 'writing_session') {
    requireThat(value.format === 1 && value.kind === document &&
      typeof value.sessionId === 'string' && typeof value.arcId === 'string' &&
      ['open', 'closed'].includes(value.status) && typeof value.creationOperation === 'string' &&
      typeof value.createdAt === 'string' && (value.closedAt === null || typeof value.closedAt === 'string') &&
      (value.closeReason === null || typeof value.closeReason === 'string') &&
      (value.progressPending === undefined || typeof value.progressPending === 'boolean'))
    operation(value.sessionId)
    operation(value.creationOperation)
    if (value.sourceSessionId !== null) operation(value.sourceSessionId)
    if (value.closingOperation !== null) operation(value.closingOperation)
    if (value.progressPending === true)
    requireThat(value.pendingProgressRef && typeof value.pendingProgressOperation === 'string')
    requireThat(exactKeys(value.seasonRange, ['start', 'end']) &&
      Number.isSafeInteger(value.seasonRange.start) && value.seasonRange.start > 0 &&
      Number.isSafeInteger(value.seasonRange.end) && value.seasonRange.end > 0)
    requireThat(Array.isArray(value.structureRefs) && value.structureRefs.every(reference => validateReference(reference, project)))
    requireThat(value.progressRef === null || (value.progressRef && validateReference(value.progressRef, project)))
    requireThat(!Object.hasOwn(value, 'pendingProgressRef') || value.pendingProgressRef === null ||
      (value.pendingProgressRef && validateReference(value.pendingProgressRef, project)))
    requireThat(value.createdFormalRevision === null ||
      (value.createdFormalRevision && exactKeys(value.createdFormalRevision, revisionShapes.short) &&
        Number.isSafeInteger(value.createdFormalRevision.number) && value.createdFormalRevision.number > 0))
    requireThat(value.lastConfirmedRevision === null || (value.lastConfirmedRevision && validateFullRevision(value.lastConfirmedRevision)))
    requireThat(!Object.hasOwn(value, 'pendingProgressOperation') || value.pendingProgressOperation === null ||
      (typeof value.pendingProgressOperation === 'string' && operation(value.pendingProgressOperation)))
  } else {
    requireThat(Array.isArray(value.sourceRefs) && value.sourceRefs.every(reference => validateReference(reference, project)))
    requireThat(exactKeys(value.authorConfirmation, metadataSchema.author_handoff.authorConfirmation) &&
      typeof value.authorConfirmation.operation === 'string' &&
      (value.authorConfirmation.sourceOperation === null || typeof value.authorConfirmation.sourceOperation === 'string') &&
      typeof value.authorConfirmation.confirmedAt === 'string' && typeof value.authorConfirmation.contentSha256 === 'string')
    validateFullRevision(value.authorConfirmation.confirmedFormalRevision)
    requireThat(Number.isSafeInteger(value.handoffRevision) && value.handoffRevision > 0)
    operation(value.handoffId)
    operation(value.authorConfirmation.operation)
    if (value.sourceSessionId !== null) operation(value.sourceSessionId)
    if (value.sourceHandoffId !== undefined && value.sourceHandoffId !== null) operation(value.sourceHandoffId)
    if (value.authorConfirmation.sourceOperation !== null) operation(value.authorConfirmation.sourceOperation)
    for (const field of ['confirmedFacts', 'unresolvedItems', 'downstreamConstraints', 'commitments'])
      requireThat(Array.isArray(value[field]) && value[field].every(item => typeof item === 'string'))
    requireThat(Array.isArray(value.exclusions) && value.exclusions.every(item => item && exactKeys(item, ['candidateId', 'reason']) &&
      typeof item.candidateId === 'string' && typeof item.reason === 'string'))
  }
  return value
}

async function metadataHistory(shelf, target) {
  const result = await shelf({ action: 'history', target })
  if (!result?.ok) throw new Error(result?.value?.message ?? '元数据历史读取失败')
  const pages = []
  for (const receipt of result.value) {
    const page = await shelf({ action: 'lookup', target, operation: receipt.operation })
    if (!page?.ok) throw new Error(page?.value?.message ?? '元数据版本读取失败')
    pages.push({ receipt, value: metadataObject(page.value.text, target.document) })
  }
  return pages
}

async function saveMetadata(shelf, target, value, operation = randomUUID(), { expectedStatus = null, refresh = false } = {}) {
  const current = await shelf({ action: 'read', target })
  if (!current?.ok) throw new Error(current?.value?.message ?? '元数据当前版本读取失败')
  if (expectedStatus !== null) {
    const currentValue = current.value.status === 'saved' && current.value.text
      ? metadataObject(current.value.text, target.document)
      : null
    if (currentValue?.status !== expectedStatus) throw new Error('篇章 Session 已关闭，待核标记未写入')
  }
  const result = await applySave({
    action: 'save', target, operation, base: current.value.revision,
    text: JSON.stringify(value), dependencies: [], references: [],
  }, shelf, refresh ? undefined : current.value)
  if (!result.ok) throw new Error(result.value?.message ?? '元数据保存失败')
  return result.current
}

function referenceNumber(reference) {
  requireThat(reference && typeof reference === 'object' && !Array.isArray(reference) &&
    reference.revision && Number.isSafeInteger(reference.revision.number) && reference.revision.number > 0)
  return reference.revision.number
}

async function readFormalReference(shelf, project, reference) {
  validateReference(reference, project)
  const target = reference.target
  const expected = referenceNumber(reference)
  if (target.document === 'map' && typeof target.entry === 'string' && target.entry) {
    const page = await shelf({ action:'read', target:{ project, document:'map' } })
    if (!page?.ok) throw new FormalReferenceUnavailable(page?.value?.message ?? '作品库暂时无法读取故事地图')
    if (page.value.status !== 'saved' || !page.value.text)
      throw new RangeError('正式引用的故事地图不存在')
    const map = parseMap(page.value.text, project)
    const entry = map.entries.find(item => item.id === target.entry)
    if (!entry) throw new RangeError('正式引用的故事地图不存在')
    if (entry.revision !== expected) throw new RangeError('正式引用版本已变化')
    return { target:{ ...target }, revision:{ number:entry.revision } }
  }
  const page = await shelf({ action:'read', target })
  if (!page?.ok) throw new FormalReferenceUnavailable(page?.value?.message ?? '作品库暂时无法读取正式稿')
  if (page.value.status !== 'saved' || !page.value.text)
    throw new RangeError('正式引用的稿件不存在')
  if (page.value.revision?.number !== expected) throw new RangeError('正式引用版本已变化')
  return { target:{ ...target }, revision:{ ...page.value.revision } }
}

async function readMetadata(shelf, key, document) {
  const target = metadataTarget(key, document)
  const result = await shelf({ action:'read', target })
  if (!result?.ok) throw new Error(result?.value?.message ?? `${document} 读取失败`)
  if (result.value.status !== 'saved' || !result.value.text) return null
  return metadataObject(result.value.text, document)
}

async function canonicalSha256(shelf, value) {
  const result = await shelf({ action: 'canonical_sha256', value })
  if (!result?.ok || typeof result.value !== 'string')
    throw new Error(result?.value?.message ?? '无法生成作者确认摘要')
  return result.value
}

async function metadataSeasons(shelf, key, arcId = null) {
  const page = await shelf({ action:'read', target:{ project:key.project, document:'map' } })
  if (!page?.ok || page.value.status !== 'saved' || !page.value.text)
    throw new RangeError('正式引用的故事地图不存在')
  const map = parseMap(page.value.text, key.project)
  const entries = arcId ? map.entries.filter(entry => entry.id === arcId) : map.entries
  const seasons = new Set([key.season])
  for (const entry of entries) {
    if (Number.isSafeInteger(entry.range?.start?.season)) seasons.add(entry.range.start.season)
  }
  return [...seasons].sort((left, right) => left - right)
}

async function findMetadata(shelf, key, document, predicate, arcId = null) {
  for (const season of await metadataSeasons(shelf, key, arcId)) {
    const target = metadataTarget({ ...key, season }, document)
    const pages = await metadataHistory(shelf, target)
    for (const page of [...pages].reverse()) {
      if (predicate(page.value)) return { target, value:page.value }
  }
  }
  return null
}

async function findSession(shelf, key, sessionId = null, arcId = null) {
  const matches = value => value && (sessionId === null || value.sessionId === sessionId) && (!arcId || value.arcId === arcId)
  const directTarget = metadataTarget(key, 'writing_session')
  const direct = await shelf({ action:'read', target:directTarget })
  if (direct?.ok && direct.value.status === 'saved' && direct.value.text) {
    const value = metadataObject(direct.value.text, 'writing_session')
    if (matches(value)) return { target:directTarget, value }
  }
  return findMetadata(shelf, key, 'writing_session', matches, arcId)
}

async function findActiveSession(shelf, key) {
  const target = metadataTarget(key, 'writing_session')
  const direct = await shelf({ action:'read', target })
  if (direct?.ok && direct.value.status === 'saved' && direct.value.text) {
    const value = metadataObject(direct.value.text, 'writing_session')
    if (value.status === 'open') return { target, value }
  }
  const map = await shelf({ action:'read', target:{ project:key.project, document:'map' } })
  if (!map?.ok || map.value.status !== 'saved' || !map.value.text) return null
  return findMetadata(shelf, key, 'writing_session', value => value?.status === 'open')
}

async function latestFormalEpisodeForSession(shelf, key, session, sessionTarget) {
  const creation = await shelf({ action:'lookup', target:sessionTarget, operation:session.creationOperation })
  const creationVersion = creation?.ok ? creation.value?.receipt?.project_version : null
  const mapPage = await shelf({ action:'read', target:{ project:key.project, document:'map' } })
  if (!mapPage?.ok || mapPage.value.status !== 'saved' || !mapPage.value.text)
    throw new FormalReferenceUnavailable(mapPage?.value?.message ?? '作品库暂时无法读取故事地图')
  const map = parseMap(mapPage.value.text, key.project)
  const arc = map.entries.find(entry => entry.id === session.arcId)
  if (!arc?.range?.start || !arc.range.end) throw new RangeError('篇章正式引用不存在')
  const heads = await shelf({ action:'episodes', project:key.project })
  if (!heads?.ok || !Array.isArray(heads.value))
    throw new FormalReferenceUnavailable(heads?.value?.message ?? '作品库暂时无法读取正式稿')
  const inArc = heads.value
    .filter(change => change?.target?.project === key.project && Number.isSafeInteger(change.target.season) &&
      Number.isSafeInteger(change.target.episode))
    .filter(change => {
      const position = { season:change.target.season, episode:change.target.episode }
      const beforeEnd = position.season < arc.range.end.season ||
        (position.season === arc.range.end.season && position.episode <= arc.range.end.episode)
      const afterStart = position.season > arc.range.start.season ||
        (position.season === arc.range.start.season && position.episode >= arc.range.start.episode)
      return beforeEnd && afterStart
    })
    .filter(change => Number.isSafeInteger(change.project_version) &&
      (creationVersion === null || change.project_version > creationVersion))
    .sort((left, right) => left.target.season - right.target.season || left.target.episode - right.target.episode)
  const latest = inArc.at(-1)
  if (!latest) return null
  const reference = await readFormalReference(shelf, key.project, {
    target:{ ...latest.target }, revision:{
      project:key.project,
      season:`s${latest.target.season}`,
      entry:`ep${latest.target.episode}`,
      number:latest.base + 1,
    },
  })
  const current = session.progressRef
  if (current && (current.target.season > reference.target.season ||
    (current.target.season === reference.target.season && (current.target.episode > reference.target.episode ||
      (current.target.episode === reference.target.episode && current.revision.number >= reference.revision.number)))))
    return null
  if (current && current.target.season === reference.target.season &&
    current.target.episode === reference.target.episode && current.revision.number === reference.revision.number)
    return null
  return { reference, operation:latest.operation }
}

export function openWritingFlow({ shelf }) {
  async function openSession({ key, arcId, seasonStart, seasonEnd, structureRefs = [] }) {
    requireThat(key && typeof key.project === 'string' && Number.isInteger(key.season) && typeof arcId === 'string' && arcId)
    const mapPage = await shelf({ action:'read', target:{ project:key.project, document:'map' } })
    if (!mapPage?.ok || mapPage.value.status !== 'saved' || !mapPage.value.text)
      throw new RangeError('正式引用的故事地图不存在')
    const map = parseMap(mapPage.value.text, key.project)
    const arc = map.entries.find(entry => entry.id === arcId)
    if (!arc?.range?.start || !arc.range?.end)
      throw new RangeError('正式引用的故事地图不存在')
    const checkedStructureRefs = [await readFormalReference(shelf, key.project, {
      target:{ project:key.project, document:'map', entry:arcId },
      revision:{ number:arc.revision },
    })]
    const beforeOrAt = (left, right) => left.season < right.season ||
      (left.season === right.season && left.episode <= right.episode)
    const afterOrAt = (left, right) => left.season > right.season ||
      (left.season === right.season && left.episode >= right.episode)
    const stageRefs = map.entries.filter(entry => entry.layer === 'structure' && entry.kind === 'stage' &&
      entry.range?.start && entry.range?.end &&
      beforeOrAt(entry.range.start, arc.range.end) && afterOrAt(entry.range.end, arc.range.start))
      .map(entry => ({ target:{ project:key.project, document:'map', entry:entry.id }, revision:{ number:entry.revision } }))
    checkedStructureRefs.push(...await Promise.all([...stageRefs, ...structureRefs]
      .filter((reference, index, all) => all.findIndex(item => JSON.stringify(item.target) === JSON.stringify(reference.target)) === index)
      .map(reference => readFormalReference(shelf, key.project, reference))))
    const target = metadataTarget({ ...key, season:arc.range.start.season }, 'writing_session')
    const pages = await metadataHistory(shelf, target)
    if (pages.some(({ value }) => value.status === 'open' && value.arcId === arcId))
      throw new RangeError('同一篇章已有打开的 writing_session')
    const creationOperation = randomUUID()
    const value = {
      format: 1, kind: 'writing_session', sessionId: randomUUID(), sourceSessionId: null,
      arcId, seasonRange:{ start:arc.range.start.episode, end:arc.range.end.episode }, structureRefs:checkedStructureRefs, progressRef: null,
      createdFormalRevision: checkedStructureRefs.at(-1)?.revision ?? null,
      createdAt:new Date().toISOString(), creationOperation,
      status: 'open', closedAt: null, closeReason:null, closingOperation:null, lastConfirmedRevision: null,
      progressPending:false, pendingProgressRef:null, pendingProgressOperation:null,
    }
    return saveMetadata(shelf, target, value, creationOperation)
  }

  async function closeSession({ key, sessionId }) {
    const found = await findSession(shelf, key, sessionId)
    requireThat(found)
    const { target, value } = found
    requireThat(value?.sessionId === sessionId && value.status === 'open')
    const closingOperation = randomUUID()
    const closed = { ...value, status: 'closed', closedAt: new Date().toISOString(), closeReason:'author_closed',
      closingOperation, progressRef:value.progressRef, lastConfirmedRevision: value.lastConfirmedRevision }
    return saveMetadata(shelf, target, closed, closingOperation)
  }

  async function confirmAuthorHandoff({ key, handoff }) {
    requireThat(handoff && typeof handoff === 'object' &&
      typeof handoff.toArcId === 'string' && handoff.toArcId)
    requireThat(Object.keys(handoff).every(key => [
      'toArcId', 'confirmedFacts', 'unresolvedItems', 'downstreamConstraints', 'commitments', 'exclusions',
    ].includes(key)))
    for (const field of ['confirmedFacts', 'unresolvedItems', 'downstreamConstraints', 'commitments']) {
      if (handoff[field] !== undefined) {
        requireThat(Array.isArray(handoff[field]) && handoff[field].every(item => typeof item === 'string'))
      }
    }
    if (handoff.exclusions !== undefined) {
      requireThat(Array.isArray(handoff.exclusions))
      for (const item of handoff.exclusions) {
        requireThat(item && typeof item === 'object' && Object.keys(item).every(key => key === 'candidateId' || key === 'reason') &&
          typeof item.candidateId === 'string' && typeof item.reason === 'string')
      }
    }
    const session = key.writingSessionId
      ? await readSession({ key, sessionId:key.writingSessionId })
      : null
    requireThat(session?.status === 'open' && typeof session.arcId === 'string' && session.arcId)
    const fromArcId = session.arcId
    const mapPage = await shelf({ action:'read', target:{ project:key.project, document:'map' } })
    requireThat(mapPage?.ok && mapPage.value.status === 'saved' && mapPage.value.text)
    const map = parseMap(mapPage.value.text, key.project)
    const fromArc = map.entries.find(entry => entry.id === fromArcId)
    const toArc = map.entries.find(entry => entry.id === handoff.toArcId)
    requireThat(fromArc && toArc)
    const end = fromArc.range?.end
    requireThat(end && Number.isSafeInteger(end.season) && Number.isSafeInteger(end.episode))
    const structureRef = await readFormalReference(shelf, key.project, {
      target:{ project:key.project, document:'map', entry:fromArc.id },
      revision:{ number:fromArc.revision },
    })
    const episodeTarget = { project:key.project, season:end.season, episode:end.episode }
    const episodePage = await shelf({ action:'read', target:episodeTarget })
    requireThat(episodePage?.ok && episodePage.value.status === 'saved' && episodePage.value.revision)
    const episodeRef = await readFormalReference(shelf, key.project, {
      target:episodeTarget, revision:episodePage.value.revision,
    })
    const checkedSourceRefs = [structureRef, episodeRef]
    const confirmedFormalRevision = episodeRef.revision
    const last = checkedSourceRefs.at(-1)
    requireThat(Number.isSafeInteger(confirmedFormalRevision?.number) &&
      confirmedFormalRevision.number === last.revision.number &&
      last.target.episode !== undefined)
    const target = metadataTarget(key, 'author_handoff')
    const operation = randomUUID()
    const content = {
      fromArcId, toArcId:handoff.toArcId, sourceRefs:checkedSourceRefs,
      confirmedFacts:handoff.confirmedFacts ?? [], unresolvedItems:handoff.unresolvedItems ?? [],
      downstreamConstraints:handoff.downstreamConstraints ?? [], commitments:handoff.commitments ?? [],
      exclusions:(handoff.exclusions ?? []).map(item => {
        requireThat(item && typeof item.candidateId === 'string' && typeof item.reason === 'string')
        requireThat(Object.keys(item).every(key => key === 'candidateId' || key === 'reason'))
        return { candidateId:item.candidateId, reason:item.reason }
      }),
    }
    const contentSha256 = await canonicalSha256(shelf, content)
    const current = await shelf({ action:'read', target })
    if (!current?.ok) throw new Error(current?.value?.message ?? 'author_handoff 读取失败')
    const value = {
      ...content, format: 1, kind: 'author_handoff', handoffId:randomUUID(),
      handoffRevision:current.value.revision.number + 1, sourceSessionId:session.sessionId,
      authorConfirmation: {
        operation, sourceOperation: null, confirmedAt: new Date().toISOString(),
        confirmedFormalRevision, contentSha256,
      },
    }
    return saveMetadata(shelf, target, value, operation)
  }

  async function readAuthorHandoff({ key, arcId }) {
    const value = await readMetadata(shelf, key, 'author_handoff')
    if (!value) return null
    requireThat(value.toArcId === arcId && value.authorConfirmation?.operation)
    const mapPage = await shelf({ action:'read', target:{ project:key.project, document:'map' } })
    requireThat(mapPage?.ok && mapPage.value.status === 'saved' && mapPage.value.text)
    const map = parseMap(mapPage.value.text, key.project)
    const fromArc = map.entries.find(entry => entry.id === value.fromArcId)
    requireThat(fromArc?.range?.end && Number.isSafeInteger(fromArc.range.end.season) &&
      Number.isSafeInteger(fromArc.range.end.episode))
    const checkedSourceRefs = []
    for (const reference of value.sourceRefs ?? [])
      checkedSourceRefs.push(await readFormalReference(shelf, key.project, reference))
    const structureRefs = checkedSourceRefs.filter(reference =>
      reference.target?.document === 'map' && reference.target.entry === value.fromArcId)
    const last = checkedSourceRefs.at(-1)
    requireThat(structureRefs.length > 0 && last?.target?.episode !== undefined &&
      last.target.season === fromArc.range.end.season && last.target.episode === fromArc.range.end.episode &&
      value.authorConfirmation.confirmedFormalRevision?.number === last.revision.number &&
      JSON.stringify(value.authorConfirmation.confirmedFormalRevision) === JSON.stringify(last.revision))
    const content = {
      fromArcId:value.fromArcId, toArcId:value.toArcId, sourceRefs:checkedSourceRefs,
      confirmedFacts:value.confirmedFacts ?? [], unresolvedItems:value.unresolvedItems ?? [],
      downstreamConstraints:value.downstreamConstraints ?? [], commitments:value.commitments ?? [],
      exclusions:value.exclusions ?? [],
    }
    const digest = await canonicalSha256(shelf, content)
    requireThat(digest === value.authorConfirmation.contentSha256)
    return value
  }

  async function readSession({ key, sessionId, closeStale = false }) {
    const found = await findSession(shelf, key, sessionId)
    const value = found?.value
    requireThat(value?.sessionId === sessionId && value.status === 'open')
    if (value.progressPending === true) throw new RangeError('篇章 Session 进度待核，请先完成正式回执核对')
    const inferredPending = await latestFormalEpisodeForSession(shelf, key, value, found.target)
    if (inferredPending) throw new RangeError('篇章 Session 进度待核，请先完成正式回执核对')
    try {
      for (const reference of value.structureRefs ?? [])
        await readFormalReference(shelf, key.project, reference)
    } catch (error) {
      const stale = error instanceof RangeError && /正式引用.*(?:不存在|版本已变化)/u.test(error.message)
      if (closeStale && stale) {
        const closed = { ...value, status:'closed', closedAt:new Date().toISOString(),
          closeReason:'structure_changed', closingOperation:randomUUID() }
        await saveMetadata(shelf, found.target, closed, closed.closingOperation)
      }
      if (stale) throw new RangeError('篇章结构已变化，当前 Session 已失效，请重新开启')
      if (error instanceof FormalReferenceUnavailable) throw error
      throw error
    }
    return value
  }

  async function recoverSessionProgress({ key, sessionId }) {
    const found = await findSession(shelf, key, sessionId)
    const current = found?.value
    if (!current || current.sessionId !== sessionId) return current
    const inferred = current.progressPending
      ? null
      : await latestFormalEpisodeForSession(shelf, key, current, found.target)
    if (!current.progressPending && !inferred) return current
    const pending = current.pendingProgressRef ?? inferred.reference
    requireThat(pending)
    const checked = await readFormalReference(shelf, key.project, pending)
    const currentSeason = current.progressRef?.target?.season ?? 0
    const currentEpisode = current.progressRef?.target?.episode ?? 0
    const currentNumber = current.progressRef?.revision?.number ?? 0
    const pendingSeason = checked.target.season
    const pendingEpisode = checked.target.episode
    const pendingNumber = checked.revision.number
    const next = currentSeason > pendingSeason ||
      (currentSeason === pendingSeason && (currentEpisode > pendingEpisode ||
        (currentEpisode === pendingEpisode && currentNumber >= pendingNumber)))
      ? current
      : { ...current, progressRef:checked, lastConfirmedRevision:checked.revision }
    const recoveryOperation = current.pendingProgressOperation ??
      sessionProgressOperation(inferred.operation, pending.target)
    return saveMetadata(shelf, found.target, {
      ...next, progressPending:false, pendingProgressRef:null, pendingProgressOperation:null,
    }, recoveryOperation)
  }

  async function discoverSession({ key, arcId }) {
    const found = await findSession(shelf, key, null, arcId)
    if (!found || found.value.status !== 'open') return null
    return readSession({ key, sessionId:found.value.sessionId, closeStale:true })
  }

  async function discoverActiveSession({ key }) {
    const found = await findActiveSession(shelf, key)
    if (!found) return null
    return readSession({ key, sessionId:found.value.sessionId, closeStale:true })
  }

  return { openSession, closeSession, confirmAuthorHandoff, readAuthorHandoff, readSession, discoverSession, discoverActiveSession, recoverSessionProgress }
}
