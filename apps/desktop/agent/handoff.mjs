// Handoff storage adapter and the stable public entry used by session.mjs.
// Pure delegation rules live in handoff-rules.mjs; card/plan selection rules in handoff-cards.mjs.
// Formal state lives ONLY on SeasonDocument 'handoff' ({project, season, document:'handoff'})
// and every mutation uses Shelf CAS `base` and re-reads on conflict. No second ledger exists here.

import { randomUUID } from 'node:crypto'
import { parseMap } from '../planning/story-map-core.mjs'
import {
  HANDOFF_STATE_FORMAT, hashText, positiveInt, isUuid, sameTarget,
  handoffStateTarget, ok, fail, checkHandoffRegistration, findHandoff,
  checkDelegationRequest, checkDelegationAccess, checkDelegatedCommit,
  authorityContext,
  lateReportCode, checkReportSubmission, checkUpstreamReports, checkUpstreamReportSource,
  renderVerifiedReportPrompt, listCoordinationReports, reviewReportTransition,
  buildMissingCardRequest, decideMissingCardTransition,
} from './handoff-rules.mjs'
import {
  checkCardRef, checkPinnedCard, mapEntryCardRef, candidateMissingCardRef,
  resolveEntryArcId, collectCardMaterials, formalResultCard, delegatedPlanFromCards,
} from './handoff-cards.mjs'

export { hashText, mapEntryCardRef }
export {
  checkDelegationRequest, checkDelegationAccess, checkDelegatedCommit,
  reviewReportTransition, decideMissingCardTransition,
} from './handoff-rules.mjs'
export { checkCardRef, checkPinnedCard } from './handoff-cards.mjs'

export function createHandoffStore({ shelf, journal = null, chiefSupervisorId = 'chief-editor' }) {
  async function readState(project, season) {
    if (!positiveInt(season)) throw new RangeError('HANDOFF_SEASON_REQUIRED: 读取交接状态须指定 season')
    const r = await shelf({ action:'read', target:handoffStateTarget(project, season) })
    if (!r.ok) throw new Error('HANDOFF_STATE_READ_FAILED: ' + (r.value?.code ?? 'unknown'))
    let doc = null
    if (r.value.text.trim()) {
      try { doc = JSON.parse(r.value.text) } catch { throw new Error('HANDOFF_STATE_FORMAT: 交接记录 JSON 损坏') }
    }
    if (doc && (doc.kind !== 'j192-handoff-ledger' || doc.format !== HANDOFF_STATE_FORMAT ||
        !Array.isArray(doc.handoffs) || !Array.isArray(doc.reports) || !Array.isArray(doc.requests)))
      throw new Error('HANDOFF_STATE_FORMAT: 交接记录结构不符')
    return {
      base:r.value.revision,
      state:doc ?? { format:HANDOFF_STATE_FORMAT, kind:'j192-handoff-ledger', handoffs:[], reports:[], requests:[] },
    }
  }

  async function mutate(project, season, mutator) {
    if (!positiveInt(season)) return fail('HANDOFF_SEASON_REQUIRED', '读写交接状态须指定 season')
    for (let attempt = 0; attempt < 8; attempt++) {
      const { base, state } = await readState(project, season)
      const draft = structuredClone(state)
      const outcome = mutator(draft, state)
      if (!outcome?.patch && outcome?.result && !outcome.result.ok) return outcome.result
      if (outcome?.patch) outcome.patch(draft)
      const clean = JSON.parse(JSON.stringify(draft))
      const saved = await shelf({
        action:'save', target:handoffStateTarget(project, season), operation:randomUUID(),
        base, text:JSON.stringify(clean), dependencies:[],
      })
      if (saved.ok && saved.value.status === 'saved') {
        return { ...(outcome.result ?? ok(null)), committed:true, stateRevision:saved.value.revision.number }
      }
      if (saved.ok && saved.value.status === 'candidate') continue
      if (['edited','stale_inputs'].includes(saved.value?.code)) continue
      return fail(saved.value?.code ?? 'state_save_failed', saved.value?.message ?? '交接状态写入失败')
    }
    return fail('state_cas_exhausted', '交接状态并发更新超过重试上限，未写入')
  }

  async function readMap(project) {
    const r = await shelf({ action:'read', target:{ project, document:'map' } })
    if (!r.ok) throw new Error('MAP_READ_FAILED: ' + (r.value?.code ?? 'unknown'))
    return { page:r.value, doc:parseMap(r.value.text, project) }
  }

  async function resolveLive(ref, project, mapCache = null) {
    if (ref.kind === 'page') {
      const r = await shelf({ action:'read', target:ref.target })
      return { page:r.ok ? r.value : null }
    }
    if (!mapCache.value) mapCache.value = await readMap(project)
    const { page:mapPage, doc } = mapCache.value
    return { entry:doc.entries.find(e => e.id === ref.entryId), mapPage }
  }

  async function anchorUpstreamReport(report) {
    if (!report.target || !report.receiptOperation) return fail('NO_SAVED_TARGET', '上游已发生结果回报缺保存回执')
    const lk = await shelf({ action:'lookup', target:report.target, operation:report.receiptOperation })
    if (!lk.ok || lk.value?.status !== 'saved' || hashText(lk.value.text) !== hashText(report.text))
      return fail('UPSTREAM_RECEIPT_STALE', '上游回报的正文回执已无法在作品库核对')
    const current = await shelf({ action:'read', target:report.target })
    if (!current.ok || current.value?.status !== 'saved' || !Number.isSafeInteger(report.savedRevision))
      return fail('UPSTREAM_REPORT_READ_FAILED', '上游回报对应的当前正式稿不可读')
    if (current.value.revision?.number !== report.savedRevision)
      return fail('UPSTREAM_REPORT_STALE',
        `上游回报钉住源稿 revision=${report.savedRevision}，当前正式稿 revision=${current.value.revision?.number}，旧回报拒绝下发`)
    return ok({ target:{ ...report.target }, revision:{ ...current.value.revision } })
  }

  async function registerHandoff(input) {
    const reg = checkHandoffRegistration(input, chiefSupervisorId)
    if (!reg.ok) return reg
    const { supervisorId, range } = reg.value

    const normalizedRefs = []
    const mapCache = { value:null }
    for (const rawRef of input.cardRefs) {
      const refCheck = checkCardRef(rawRef, input.project)
      if (!refCheck.ok) return refCheck
      const resolved = checkPinnedCard(refCheck.value, input.project, await resolveLive(refCheck.value, input.project, mapCache))
      if (!resolved.ok) return fail('CARD_UNRESOLVABLE', resolved.code + ': ' + resolved.message)
      normalizedRefs.push(refCheck.value)
    }

    return mutate(input.project, input.season, (draft, current) => {
      const upstream = checkUpstreamReports({ state:current, inputReportIds:input.inputReportIds })
      if (!upstream.ok) return { result:upstream }
      const handoffId = input.handoffId ?? randomUUID()
      if (!isUuid(handoffId)) return { result:fail('INVALID_HANDOFF_ID') }
      const existing = current.handoffs.find(h => h.handoffId === handoffId)
      if (existing && existing.role !== input.role)
        return { result:fail('HANDOFF_ROLE_CONFLICT', '同一 handoffId 不能更换角色，请新建 handoffId') }
      if (existing && (existing.project !== input.project || existing.season !== input.season))
        return { result:fail('HANDOFF_SCOPE_MISMATCH') }
      const record = {
        handoffId, handoffRevision:existing ? existing.handoffRevision + 1 : 1,
        project:input.project, season:input.season, role:input.role,
        ...(reg.value.authority ? { authority:reg.value.authority } : {}),
        sessionId:input.sessionId, supervisorId,
        chiefId:input.chiefId ?? existing?.chiefId ?? chiefSupervisorId,
        arcId:input.arcId ?? null, episode:input.episode ?? null,
        taskId:input.taskId ?? null,
        allowedEpisodeRange:range,
        cardRefs:normalizedRefs,
        commission:input.commission, decisionRef:input.decisionRef,
        inputReportIds:[...(input.inputReportIds ?? [])],
        createdAt:Date.now(),
      }
      const next = draft.handoffs.filter(h => h.handoffId !== handoffId)
      next.push(record)
      draft.handoffs = next
      return { result:ok(record) }
    })
  }

  // Called by studioAgent.run only when request.delegation is present.
  async function resolveHandoff({ key, request, delegation }) {
    const delCheck = checkDelegationRequest(delegation)
    if (!delCheck.ok) throw new RangeError(delCheck.code + ': ' + delCheck.message)
    const { state } = await readState(key.project, key.season)
    const found = findHandoff(state, delegation.handoffId, delegation.handoffRevision)
    if (!found.ok) throw new RangeError(found.code + ': ' + found.message)
    const handoff = found.value
    const access = checkDelegationAccess({
      handoff, key, kind:request.kind, part:request.part,
      prompt:request.prompt, delegation:delCheck.value,
    })
    if (!access.ok) throw new RangeError(access.code + ': ' + access.message)
    if (request.range || request.fragment || request.proposal)
      throw new RangeError('DELEGATION_FORBIDDEN_EXTRA: 委派正文拒绝附带 range/fragment/proposal')

    const mapCache = { value:null }
    const resolvedCards = []
    for (const ref of handoff.cardRefs) {
      const resolved = checkPinnedCard(ref, key.project, await resolveLive(ref, key.project, mapCache))
      if (!resolved.ok)
        throw new RangeError('CARD_UNRESOLVABLE: ' + resolved.code + ': ' + resolved.message)
      resolvedCards.push(resolved.value)
    }
    const { cards, dependencies, planReferences } = collectCardMaterials(resolvedCards, { project:key.project, season:key.season })

    const upstream = checkUpstreamReports({ state, inputReportIds:handoff.inputReportIds })
    if (!upstream.ok) throw new RangeError(upstream.code + ': ' + upstream.message)
    for (const report of upstream.value) {
      const source = checkUpstreamReportSource(state, report)
      if (!source.ok) throw new RangeError(source.code + ': ' + source.message)
      const anchored = await anchorUpstreamReport(report)
      if (!anchored.ok) throw new RangeError(anchored.code + ': ' + anchored.message)
      if (!dependencies.some(d => sameTarget(d.target, anchored.value.target)))
        dependencies.push(anchored.value)
      cards.push(formalResultCard(report))
    }

    const plan = delegatedPlanFromCards({ cards, handoff, season:key.season, part:request.part })
    return {
      handoffId:handoff.handoffId, handoffRevision:handoff.handoffRevision,
      role:handoff.role, sessionId:handoff.sessionId, supervisorId:handoff.supervisorId,
      ...(handoff.authority ? { authority:handoff.authority } : {}),
      commission:handoff.commission, decisionRef:handoff.decisionRef,
      taskId:handoff.taskId, cards, dependencies, planReferences, plan,
      ...(authorityContext(handoff.authority) ?? {}),
    }
  }

  // Pre-save check for studioAgent.commit. Rust check_inputs still enforces page deps under lock.
  async function verifyHandoffAdoption({ key, turn, text, authorEdit }) {
    const delegation = turn.meta?.delegation
    if (!delegation) return fail('NOT_DELEGATED')
    const { state } = await readState(key.project, key.season)
    const found = findHandoff(state, delegation.handoffId, delegation.handoffRevision)
    if (!found.ok) return fail(found.code, found.message)
    const handoff = found.value
    let staleCardCode = null
    if (handoff) {
      const mapCache = { value:null }
      for (const ref of handoff.cardRefs) {
        const resolved = checkPinnedCard(ref, key.project, await resolveLive(ref, key.project, mapCache))
        if (!resolved.ok) { staleCardCode = resolved.code; break }
      }
      if (!staleCardCode) {
        const upstream = checkUpstreamReports({ state, inputReportIds:handoff.inputReportIds })
        if (!upstream.ok) staleCardCode = upstream.code
        else {
          for (const report of upstream.value) {
            const anchored = await anchorUpstreamReport(report)
            if (!anchored.ok) { staleCardCode = anchored.code; break }
          }
        }
      }
    }
    return checkDelegatedCommit({ turn, text, authorEdit, handoff, staleCardCode })
  }

  async function submitReport(input) {
    const project = input.project
    const season = input.season
    const { state } = await readState(project, season)
    const handoff = state.handoffs.find(h => h.handoffId === input.handoffId) ?? null
    // Record rejected stale/decision-mismatched late reports as non-consumable trace, never as verified.
    const lateCode = lateReportCode(handoff, input)
    if (lateCode) {
      return mutate(project, season, draft => {
        draft.reports.push({
          reportId:input.reportId ?? randomUUID(), handoffId:input.handoffId,
          handoffRevision:input.handoffRevision, status:'rejected', reasonCode:lateCode,
          decisionRef:input.decisionRef ?? null, createdAt:Date.now(),
        })
        return { result:fail(lateCode, '旧交接版本或旧决定的迟到回报已拒收并留痕') }
      })
    }

    let lookupPage = null, readPage = null, journalTurn = null
    if (input.receiptOperation && input.target) {
      lookupPage = await shelf({ action:'lookup', target:input.target, operation:input.receiptOperation })
      readPage = await shelf({ action:'read', target:input.target })
      journalTurn = journal?.find(input.receiptOperation)?.turn ?? null
    }
    const checked = checkReportSubmission({ state, handoff, input, lookupPage, readPage, journalTurn })
    if (!checked.ok) return checked

    const reportId = input.reportId ?? randomUUID()
    if (!isUuid(reportId)) return fail('INVALID_REPORT_ID')
    const rec = {
      reportId, handoffId:input.handoffId, handoffRevision:input.handoffRevision,
      taskSessionId:handoff.sessionId, role:handoff.role,
      ...checked.value,
      text:input.text ?? '', decisionRef:input.decisionRef,
      declaredTextOrigin:input.textOrigin ?? 'model',
      status:'pending', createdAt:Date.now(),
    }
    return mutate(project, season, draft => {
      if (draft.reports.some(r => r.reportId === reportId))
        return { result:fail('REPORT_ID_CONFLICT', '同一 reportId 已存在，重报须换新 reportId') }
      draft.reports.push(rec)
      return { result:ok(rec) }
    })
  }

  async function reviewReport(input) {
    return mutate(input.project, input.season, draft => reviewReportTransition(draft, input))
  }

  async function requestMissingCard(input) {
    const project = input.project
    const { state } = await readState(project, input.season)
    const handoff = state.handoffs.find(h => h.handoffId === input.handoffId)
    if (!handoff) return fail('UNKNOWN_HANDOFF')
    let targetArcId = null
    if (input.entryId) {
      const { doc } = await readMap(project)
      const arc = resolveEntryArcId(doc, input.entryId)
      if (!arc.ok) return arc
      targetArcId = arc.value
    }
    const built = buildMissingCardRequest({ state, handoff, input, targetArcId })
    if (!built.ok) return built
    const req = {
      requestId:randomUUID(), ...built.value, status:'pending', createdAt:Date.now(),
    }
    return mutate(project, input.season, draft => {
      draft.requests.push(req)
      return { result:ok(req) }
    })
  }

  async function decideMissingCard(input) {
    const project = input.project
    const { state:currentState } = await readState(project, input.season)
    const req = currentState.requests.find(r => r.requestId === input.requestId)
    if (!req) return fail('UNKNOWN_REQUEST')
    if (req.status !== 'pending') return fail('REQUEST_ALREADY_DECIDED')
    if (input.decision === 'rejected') {
      return mutate(project, input.season, draft => decideMissingCardTransition({
        state:draft, request:draft.requests.find(r => r.requestId === input.requestId),
        approverId:input.approverId, decision:'rejected',
      }))
    }

    const mapCache = { value:null }
    let candidateRef = candidateMissingCardRef(input, req)
    if (candidateRef && (candidateRef.kind === 'page' || (!candidateRef.kind && req.target))) {
      const target = candidateRef.target ?? req.target
      const cur = await shelf({ action:'read', target })
      if (!cur.ok || cur.value.status !== 'saved') return fail('CARD_NOT_SAVED')
      candidateRef = { kind:'page', target:{ ...target }, revision:{ ...cur.value.revision } }
    }
    if (candidateRef && (candidateRef.kind === 'map-entry' || input.approvedEntryId || req.entryId)) {
      const entryId = candidateRef.entryId ?? req.entryId
      if (!mapCache.value) mapCache.value = await readMap(project)
      const entry = mapCache.value.doc.entries.find(e => e.id === entryId)
      if (!entry) return fail('CARD_ENTRY_MISSING')
      candidateRef = mapEntryCardRef(entry)
    }
    const validRef = checkCardRef(candidateRef, project)
    if (!validRef.ok) return validRef
    const normalizedRef = validRef.value
    const resolved = checkPinnedCard(normalizedRef, project, await resolveLive(normalizedRef, project, mapCache))
    if (!resolved.ok) return resolved

    const handoff = currentState.handoffs.find(h => h.handoffId === req.handoffId)
    let existingCardsFresh = true
    if (handoff) {
      for (const old of handoff.cardRefs) {
        const sameCard = normalizedRef.kind === 'map-entry'
          ? old.kind === 'map-entry' && old.entryId === normalizedRef.entryId
          : old.kind === 'page' && sameTarget(old.target, normalizedRef.target)
        if (sameCard) continue
        const check = checkPinnedCard(old, project, await resolveLive(old, project, mapCache))
        if (!check.ok) { existingCardsFresh = false; break }
      }
    }

    return mutate(project, input.season, draft => {
      const transition = decideMissingCardTransition({
        state:draft, request:draft.requests.find(r => r.requestId === input.requestId),
        approverId:input.approverId, decision:input.decision ?? 'approved',
        ref:normalizedRef, pinnedRef:normalizedRef, existingCardsFresh,
      })
      return transition.patch ? transition : { result:transition.result }
    })
  }

  async function renderHandoffPrompt(project, season, handoffId) {
    const { state } = await readState(project, season)
    return renderVerifiedReportPrompt(state, handoffId)
  }

  async function readHandoff({ project, season, handoffId, handoffRevision }) {
    const { state } = await readState(project, season)
    const found = findHandoff(state, handoffId, handoffRevision)
    if (!found.ok) return found
    const handoff = found.value
    const context = handoff.authority ? authorityContext(handoff.authority) : null
    if (handoff.authority && !context) return fail('HANDOFF_AUTHORITY_FORBIDDEN', '交接 authority 无效')
    return ok({ ...handoff, ...(context ?? {}) })
  }

  async function listCoordinationFor(project, season, supervisorId) {
    const { state } = await readState(project, season)
    return listCoordinationReports(state, supervisorId)
  }

  return {
    stateTargetFor:handoffStateTarget,
    registerHandoff, resolveHandoff, verifyHandoffAdoption,
    submitReport, reviewReport, requestMissingCard, decideMissingCard,
    renderHandoffPrompt, listCoordinationFor,
    readHandoff,
  }
}
