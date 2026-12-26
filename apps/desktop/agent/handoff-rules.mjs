// Pure delegation domain rules. No Shelf, journal or session I/O and no such imports.
// Callers pass state snapshots and already-read receipt/page data in.

import { createHash } from 'node:crypto'

export const HANDOFF_STATE_FORMAT = 1
export const HANDOFF_DOCUMENT = 'handoff'
export const HANDOFF_ROLES = ['chief', 'arc-editor', 'episode-writer', 'episode-editor']
export const HANDOFF_AUTHORITIES = Object.freeze({
  'episode-draft': Object.freeze({ role:'episode-writer', kinds:['compose'], output:'draft' }),
  'episode-edit': Object.freeze({ role:'episode-editor', kinds:['preview'], output:'episode' }),
  'arc-merge': Object.freeze({ role:'arc-editor', kinds:['preview'], output:'arc' }),
  'chief-edit': Object.freeze({ role:'chief', kinds:['preview'], output:'series' }),
})
export function authorityContext(authority) {
  const capability = HANDOFF_AUTHORITIES[authority]
  if (!capability) return null
  return {
    authority,
    inputBoundary:{ source:'handoff-cards-only', autoRecall:false, callerPrompt:false },
    outputBoundary:{ scope:capability.output, kinds:[...capability.kinds] },
  }
}
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

export const hashText = value => createHash('sha256').update(String(value), 'utf8').digest('hex')

export const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
export const positiveInt = value => Number.isSafeInteger(value) && value > 0
export const nonEmpty = value => typeof value === 'string' && Boolean(value.trim())
export const isUuid = value => typeof value === 'string' && uuidPattern.test(value)

export const ok = value => ({ ok:true, value })
export const fail = (code, message = code, extra) => ({ ok:false, code, message, ...(extra ? { extra } : {}) })

export const sameTarget = (a, b) => Boolean(a && b) &&
  a.project === b.project && a.season === b.season &&
  a.episode === b.episode && a.document === b.document

export const sameRevision = (a, b) => Boolean(a && b) &&
  a.project === b.project && a.season === b.season &&
  a.entry === b.entry && a.number === b.number

export function handoffStateTarget(project, season) {
  return { project, season, document:HANDOFF_DOCUMENT }
}

export function validTarget(target, project) {
  if (!isObject(target) || target.project !== project) return false
  if (positiveInt(target.episode)) return positiveInt(target.season) && target.document === undefined
  if (!['world','characters'].includes(target.document)) return positiveInt(target.season) &&
    ['inspiration','brief','summary','outline'].includes(target.document)
  return target.season === undefined
}

export function checkHandoffRegistration(input, chiefSupervisorId) {
  const project = input.project
  if (typeof project !== 'string' || !isUuid(project)) return fail('INVALID_PROJECT')
  if (!positiveInt(input.season)) return fail('INVALID_SEASON')
  if (!HANDOFF_ROLES.includes(input.role))
    return fail('HANDOFF_ROLE_FORBIDDEN', '交接角色必须是 chief/arc-editor/episode-writer/episode-editor')
  const authority = input.authority === undefined ? null : HANDOFF_AUTHORITIES[input.authority]
  if (input.authority !== undefined && !authority)
    return fail('HANDOFF_AUTHORITY_FORBIDDEN', '交接 authority 无效')
  if (authority && authority.role !== input.role)
    return fail('HANDOFF_AUTHORITY_ROLE_MISMATCH', '交接 authority 与 role 不匹配')
  if (authority?.output === 'episode' && input.episode === undefined)
    return fail('HANDOFF_EPISODE_REQUIRED', 'episode-edit 必须绑定单集')
  if (!nonEmpty(input.sessionId)) return fail('INVALID_SESSION_ID', '交接须指定执行会话 sessionId')
  const supervisorId = input.supervisorId ?? chiefSupervisorId
  if (!nonEmpty(supervisorId)) return fail('INVALID_SUPERVISOR')
  if (!nonEmpty(input.commission)) return fail('INVALID_COMMISSION', '交接须写明委托词 commission')
  if (!nonEmpty(input.decisionRef)) return fail('INVALID_DECISION_REF', '交接须绑定 decisionRef')
  if (input.chiefId !== undefined && !nonEmpty(input.chiefId)) return fail('INVALID_SUPERVISOR', 'chiefId 必须是非空字符串')
  if (input.episode !== undefined && !positiveInt(input.episode)) return fail('HANDOFF_EPISODE_OUT_OF_SCOPE')
  const range = input.allowedEpisodeRange ?? (input.episode ? { start:input.episode, end:input.episode } : null)
  if (range && (!positiveInt(range.start) || !positiveInt(range.end) || range.start > range.end))
    return fail('HANDOFF_EPISODE_OUT_OF_SCOPE', 'allowedEpisodeRange 无效')
  if (!Array.isArray(input.cardRefs)) return fail('INVALID_CARD_REF', 'cardRefs 必须是数组')
  return ok({ supervisorId, range, authority:input.authority ?? null })
}

export function findHandoff(state, handoffId, handoffRevision) {
  const handoff = state.handoffs.find(item => item.handoffId === handoffId)
  if (!handoff) return fail('UNKNOWN_HANDOFF', '交接记录不存在')
  if (handoffRevision !== undefined && handoff.handoffRevision !== handoffRevision)
    return fail('STALE_HANDOFF', `交接当前版本为 ${handoff.handoffRevision}，请求的是 ${handoffRevision}`)
  return ok(handoff)
}

export function checkDelegationRequest(delegation, { kind, task, forbiddenFields = [] } = {}) {
  if (!isObject(delegation)) return fail('INVALID_DELEGATION', '委派参数必须是对象')
  const keys = Object.keys(delegation).sort()
  const allowed = ['handoffId','handoffRevision','taskId']
  if (keys.some(k => !allowed.includes(k))) return fail('INVALID_DELEGATION_FIELD', '委派只接受 handoffId、handoffRevision 和 taskId')
  if (!isUuid(delegation.handoffId) || !positiveInt(delegation.handoffRevision))
    return fail('INVALID_DELEGATION', '委派 handoffId 或 handoffRevision 无效')
  if (delegation.taskId !== undefined && !nonEmpty(delegation.taskId))
    return fail('INVALID_TASK_ID', '委派 taskId 必须是非空字符串')
  if (kind !== undefined && kind !== 'compose' && kind !== 'preview')
    return fail('HANDOFF_KIND_FORBIDDEN', '委派入口只接受 compose/preview 正文任务')
  if (task || forbiddenFields.some(name => name !== undefined))
    return fail('DELEGATION_FORBIDDEN_EXTRA', '委派入口拒绝调用方附带 cards/role/sessionId/task 覆盖')
  return ok({
    handoffId:delegation.handoffId,
    handoffRevision:delegation.handoffRevision,
    ...(delegation.taskId !== undefined ? { taskId:delegation.taskId } : {}),
  })
}

export function checkDelegationAccess({ handoff, key, kind, part, prompt, delegation }) {
  if (!handoff) return fail('UNKNOWN_HANDOFF', '交接记录不存在')
  if (handoff.project !== key.project || handoff.season !== key.season)
    return fail('HANDOFF_SCOPE_MISMATCH', '交接作品或季与当前请求不符')
  if (handoff.handoffRevision !== delegation.handoffRevision)
    return fail('STALE_HANDOFF', `交接当前版本为 ${handoff.handoffRevision}，请求的是 ${delegation.handoffRevision}`)
  if (!HANDOFF_ROLES.includes(handoff.role)) return fail('HANDOFF_ROLE_FORBIDDEN', '交接角色无效')
  const authority = handoff.authority ? HANDOFF_AUTHORITIES[handoff.authority] : null
  if (handoff.authority && !authority) return fail('HANDOFF_AUTHORITY_FORBIDDEN', '交接 authority 无效')
  if (authority && authority.role !== handoff.role)
    return fail('HANDOFF_AUTHORITY_ROLE_MISMATCH', '交接 authority 与 role 不匹配')
  if (authority && !authority.kinds.includes(kind))
    return fail('HANDOFF_ROLE_KIND_FORBIDDEN', `${handoff.authority} 不能执行 ${kind}`)
  if (kind !== 'compose' && kind !== 'preview') return fail('HANDOFF_KIND_FORBIDDEN', '委派写作只支持 compose 或 preview')
  if (!Number.isSafeInteger(part) || part < (handoff.allowedEpisodeRange?.start ?? 1) ||
      part > (handoff.allowedEpisodeRange?.end ?? 4294967295))
    return fail('HANDOFF_EPISODE_OUT_OF_SCOPE', '请求集号超出交接授权范围')
  if (handoff.episode != null && part !== handoff.episode)
    return fail('HANDOFF_EPISODE_OUT_OF_SCOPE', '请求集号不是交接指定集')
  if (delegation.taskId !== undefined && delegation.taskId !== handoff.taskId)
    return fail('TASK_ID_MISMATCH', 'taskId 与交接登记不符')
  if (prompt !== undefined && prompt !== '' && prompt !== handoff.commission)
    return fail('DELEGATION_PROMPT_OVERRIDE', '委派任务不能使用调用方 prompt 覆盖交接委托词')
  return ok({ prompt:handoff.commission, ...(authorityContext(handoff.authority) ?? {}) })
}

export function checkDelegatedCommit({ turn, text, authorEdit, handoff, staleCardCode = null }) {
  const delegation = turn?.meta?.delegation
  if (!delegation) return fail('NOT_DELEGATED')
  if (!handoff) return fail('UNKNOWN_HANDOFF')
  const authority = handoff.authority ? HANDOFF_AUTHORITIES[handoff.authority] : null
  if (handoff.authority && !authority) return fail('HANDOFF_AUTHORITY_FORBIDDEN', '交接 authority 无效')
  if (authority && authority.role !== handoff.role)
    return fail('HANDOFF_AUTHORITY_ROLE_MISMATCH', '交接 authority 与 role 不匹配')
  if (authority && !authority.kinds.includes(turn.kind))
    return fail('HANDOFF_ROLE_KIND_FORBIDDEN', `${handoff.authority} 不能采用 ${turn.kind}`)
  if (authority?.output === 'episode' &&
      (!turn.target || turn.target.episode !== handoff.episode))
    return fail('HANDOFF_OUTPUT_SCOPE', '单集改稿只能保存交接绑定的单集')
  if (handoff.handoffRevision !== delegation.handoffRevision)
    return fail('STALE_HANDOFF', '交接已升版，旧交接产出的候选不能直接采用')
  if (turn.meta.delegation.decisionRef !== undefined &&
      handoff.decisionRef !== turn.meta.delegation.decisionRef)
    return fail('STALE_DECISION', '交接决定已变化，旧候选不能直接采用')
  if (staleCardCode) return fail('stale_inputs', `已授权卡版本已变化（${staleCardCode}），拒绝按旧卡保存`)
  const body = text === undefined ? turn.body : text
  if (typeof body !== 'string' || !body.trim() || body.length > 48_000)
    return fail('INVALID_TEXT', '提交正文无效')
  const textOrigin = body === turn.body ? 'model' : 'author_edit'
  if (textOrigin === 'author_edit' && authorEdit !== true)
    return fail('selection_conflict', '受委派正文默认采用模型原文；作者手改须显式标记 author_edit，不能冒充模型交付')
  return ok({ text:body, textOrigin })
}

export function lateReportCode(handoff, input) {
  if (handoff && (input.handoffRevision !== handoff.handoffRevision || input.decisionRef !== handoff.decisionRef))
    return input.handoffRevision !== handoff.handoffRevision ? 'STALE_HANDOFF' : 'STALE_DECISION'
  return null
}

export const REPORT_CLAIM_TYPES = ['character_claim', 'pending_evidence']

function normalizeClaim(item) {
  if (!isObject(item)) return null
  const type = item.type
  if (!REPORT_CLAIM_TYPES.includes(type) || !nonEmpty(item.claim) || !nonEmpty(item.speaker)) return null
  const claim = { type, speaker:item.speaker.trim(), claim:item.claim.trim() }
  for (const key of ['listener', 'object', 'time', 'source']) {
    if (item[key] !== undefined) {
      if (!nonEmpty(item[key])) return null
      claim[key] = item[key].trim()
    }
  }
  return claim
}

export function formatClaimText(claim) {
  const details = [
    claim.object ? `对象：${claim.object}` : '',
    claim.time ? `时点：${claim.time}` : '',
    claim.source ? `来源：${claim.source}` : '',
    claim.listener ? `听者：${claim.listener}` : '',
    `类型：${claim.type}`,
  ].filter(Boolean).join('；')
  return `${claim.speaker}：「${claim.claim}」${details ? `（${details}）` : ''}`
}

// Single projection of a report's fact vs claim/conflict sections. Never drops conflicts or labels claims as facts.
export function reportFactSections(report) {
  const rawHappened = Array.isArray(report.happened) ? report.happened : []
  const claims = Array.isArray(report.claims) ? report.claims : []
  const happened = rawHappened.filter(nonEmpty)
  const conflicts = Array.isArray(report.conflicts) ? report.conflicts.filter(nonEmpty) : []
  const isCoordination = report.kind === 'coordination' || report.scope === 'cross_arc'
  const formalOnly = !isCoordination && claims.length === 0 && conflicts.length === 0 &&
    rawHappened.every(nonEmpty) && happened.length > 0
  return { formalOnly, isCoordination, happened, claims, conflicts }
}

// Pure report shape, decision and text-origin checks. Receipt anchoring data is passed in.
export function checkReportSubmission({ state, handoff, input, lookupPage, readPage, journalTurn }) {
  if (!handoff) return fail('STALE_HANDOFF', '交接记录不存在')
  if (handoff.handoffRevision !== input.handoffRevision)
    return fail('STALE_HANDOFF', `交接当前版本为 ${handoff.handoffRevision}，旧交接迟到回报被拒`)
  if (handoff.decisionRef !== input.decisionRef) return fail('STALE_DECISION', '回报 decisionRef 不是当前交接决定')

  const kind = input.kind ?? 'result'
  const rawHappened = input.happened ?? []
  const rawClaims = input.claims ?? []
  if (!['result','coordination'].includes(kind)) return fail('INVALID_REPORT_KIND')
  if (!Array.isArray(rawHappened) || rawHappened.some(x => !nonEmpty(x)))
    return fail('INVALID_REPORT', 'happened 只收非空事实文字字符串；人物主张只能放入 claims')
  if (!Array.isArray(rawClaims)) return fail('INVALID_REPORT', 'claims 须为对象数组')
  const claims = rawClaims.map(item => normalizeClaim(item))
  if (claims.some(c => !c))
    return fail('INVALID_CLAIM', '人物主张须为对象并带非空 speaker、claim 和有效 type（character_claim/pending_evidence）')
  const happened = [...rawHappened]
  const conflicts = [...(Array.isArray(input.conflicts) ? input.conflicts : []),
    ...(Array.isArray(input.blockers) ? input.blockers : [])]
  if (!Array.isArray(input.conflicts ?? []) || !Array.isArray(input.blockers ?? []) ||
      conflicts.some(x => !nonEmpty(x)))
    return fail('INVALID_REPORT', 'conflicts/blockers 须为文字数组')
  if ((kind === 'coordination' || !happened.length) && !conflicts.length)
    return fail('INVALID_REPORT', kind === 'coordination'
      ? '跨篇协调上报必须携带 conflicts 或 blockers'
      : '结果回报须列出 happened；跨篇冲突或人物主张可留空 happened 但须带 conflicts/blockers')
  const textOrigin = input.textOrigin ?? 'model'
  if (!['model','author_edit'].includes(textOrigin)) return fail('INVALID_TEXT_ORIGIN')

  const isEscalation = kind === 'coordination' || input.scope === 'cross_arc' || happened.length === 0
  const effectiveKind = isEscalation ? 'coordination' : kind
  const scope = isEscalation ? 'cross_arc' : 'local'
  const supervisorId = isEscalation ? handoff.chiefId : handoff.supervisorId

  if (effectiveKind === 'coordination' && !input.target && !input.receiptOperation) {
    return ok({
      kind:effectiveKind, happened, claims, conflicts, textOrigin, effectiveOrigin:textOrigin,
      target:null, receiptOperation:null, savedRevision:null, supervisorId, scope,
    })
  }
  if (!validTarget(input.target, handoff.project)) return fail('RECEIPT_WRONG_TARGET', '回报 target 不属于本作品')
  if (!isUuid(input.receiptOperation)) return fail('NO_RECEIPT_OPERATION', '回报缺 receiptOperation')
  if (typeof input.text !== 'string' || !input.text) return fail('RECEIPT_TEXT_MISMATCH', '回报缺正文')
  const lookup = lookupPage?.value
  if (!lookupPage?.ok || !lookup) return fail('RECEIPT_NOT_IN_SHELF', '作品库 lookup 查不到该回执操作')
  if (lookup.status !== 'saved' || !lookup.receipt?.operation || lookup.receipt.project_version === null)
    return fail('RECEIPT_NOT_FORMAL', 'lookup 到的记录不是正式保存稿')
  if (lookup.receipt.operation !== input.receiptOperation)
    return fail('RECEIPT_OPERATION_MISMATCH', 'lookup 返回的 receipt operation 不一致')
  const receiptTarget = lookup.receipt.target
  if (receiptTarget && !sameTarget(receiptTarget, input.target))
    return fail('RECEIPT_WRONG_TARGET', '作品库回执 target 与回报 target 不一致')
  if (hashText(lookup.text) !== hashText(input.text) ||
      (lookup.receipt.sha256 && lookup.receipt.sha256 !== hashText(input.text)))
    return fail('RECEIPT_TEXT_MISMATCH', '保存正文 sha256 与回报正文不一致')
  if (!readPage?.ok || !readPage.value?.revision ||
      !Number.isSafeInteger(lookup.revision?.number) ||
      !Number.isSafeInteger(readPage.value.revision.number))
    return fail('RECEIPT_READBACK_FAILED', '作品库 read 未能核对保存 revision')
  if (readPage.value.revision.number !== lookup.revision.number ||
      !sameRevision(readPage.value.revision, lookup.revision) ||
      readPage.value.text !== lookup.text)
    return fail('REPORT_SOURCE_REVISION_STALE',
      `回报钉住 revision ${lookup.revision.number}，但当前正式稿已是 revision ${readPage.value.revision.number}，须按当前正式稿重新核对回报`)

  let effectiveOrigin = textOrigin
  if (journalTurn) {
    const del = journalTurn.meta?.delegation
    if (!del || del.handoffId !== handoff.handoffId || del.handoffRevision !== handoff.handoffRevision)
      return fail('RECEIPT_WRONG_HANDOFF', '保存回执对应的模型 turn 不属于本 handoffRevision')
    if (!sameTarget(journalTurn.target, input.target))
      return fail('RECEIPT_WRONG_TARGET', '模型 turn 的 target 与回执 target 不符')
    effectiveOrigin = journalTurn.body === input.text ? 'model' : 'author_edit'
    if (textOrigin === 'model' && effectiveOrigin !== 'model')
      return fail('MODEL_ORIGIN_MISMATCH', '保存文本不是模型原稿，作者手改须声明 author_edit')
  } else if (textOrigin === 'model') {
    return fail('MODEL_TURN_NOT_FOUND', 'journal 查不到对应模型 turn，不能标为模型原稿')
  }

  return ok({
    kind:effectiveKind, happened, claims, conflicts, textOrigin:effectiveOrigin, effectiveOrigin,
    target:{ ...input.target }, receiptOperation:input.receiptOperation,
    savedRevision:lookup.revision.number, supervisorId, scope,
  })
}

export function checkUpstreamReports({ state, inputReportIds }) {
  if (inputReportIds === undefined) return ok([])
  if (!Array.isArray(inputReportIds)) return fail('INVALID_INPUT_REPORTS')
  const picked = []
  for (const id of inputReportIds) {
    const report = state.reports.find(item => item.reportId === id)
    if (!report || report.status !== 'verified')
      return fail('INPUT_REPORT_NOT_VERIFIED', `引用的上游回报 ${id} 不是已复核 verified 状态`)
    picked.push(report)
  }
  return ok(picked)
}

export function checkUpstreamReportSource(state, report) {
  const sourceHandoff = state.handoffs.find(h => h.handoffId === report.handoffId)
  if (!sourceHandoff || sourceHandoff.handoffRevision !== report.handoffRevision ||
      sourceHandoff.decisionRef !== report.decisionRef)
    return fail('STALE_UPSTREAM_REPORT', '上游回报所属交接已升版或决定已变更，不能当作当前已发生结果')
  return ok(true)
}

// Pure selection of verified current-revision reports (used for downstream prompt rendering).
export function selectCurrentVerifiedReports(state, handoffId) {
  const handoff = state.handoffs.find(item => item.handoffId === handoffId)
  if (!handoff) return fail('UNKNOWN_HANDOFF')
  const eligible = state.reports.filter(report =>
    report.status === 'verified' && report.handoffId === handoffId &&
    report.handoffRevision === handoff.handoffRevision &&
    report.decisionRef === handoff.decisionRef)
  return ok(eligible)
}

export function renderVerifiedReportPrompt(state, handoffId) {
  const selected = selectCurrentVerifiedReports(state, handoffId)
  if (!selected.ok) return selected
  const lines = selected.value.flatMap(r => {
    const sections = reportFactSections(r)
    if (sections.formalOnly) return sections.happened.map(item => `【已发生结果】${item}`)
    const out = []
    if (sections.isCoordination)
      out.push(`【跨篇协调上报（非已发生结果）】${sections.conflicts.join('；')}`)
    else if (sections.happened.length)
      out.push(...sections.happened.map(item => `【结果申报（待核，未确认为正式事实）】${item}`))
    out.push(...sections.claims.map(item => `【人物主张/待核（非已发生结果）】${formatClaimText(item)}`))
    if (!sections.isCoordination)
      out.push(...sections.conflicts.map(item => `【未解决冲突】${item}`))
    return out
  })
  return ok({ text:lines.join('\n'), reportIds:selected.value.map(r => r.reportId) })
}

export function listCoordinationReports(state, supervisorId) {
  return state.reports.filter(r => r.status === 'verified' && r.supervisorId === supervisorId &&
    (r.kind === 'coordination' || r.scope === 'cross_arc'))
}

// Pure review transition. Returns { patch, result } so storage layer can persist rejected stale reports too.
export function reviewReportTransition(state, { reportId, reviewerId, decision = 'verified', note = '' }) {
  const report = state.reports.find(item => item.reportId === reportId)
  if (!report) return { result:fail('UNKNOWN_REPORT') }
  if (report.status !== 'pending') return { result:fail('REPORT_NOT_PENDING', `当前状态 ${report.status}，不能重复复核或抢先消费`) }
  if (reviewerId === report.taskSessionId)
    return { result:fail('SELF_REVIEW_FORBIDDEN', '执行会话不得自审回报') }
  if (reviewerId !== report.supervisorId)
    return { result:fail('WRONG_REVIEWER', '只有该交接指定上级（或共同上级）可以复核回报') }
  if (decision !== 'verified' && decision !== 'rejected') return { result:fail('INVALID_DECISION') }

  const handoff = state.handoffs.find(item => item.handoffId === report.handoffId)
  if (!handoff || report.handoffRevision !== handoff.handoffRevision || report.decisionRef !== handoff.decisionRef) {
    const code = !handoff || report.handoffRevision !== handoff?.handoffRevision ? 'STALE_HANDOFF' : 'STALE_DECISION'
    return {
      patch:draft => {
        const target = draft.reports.find(item => item.reportId === reportId)
        target.status = 'rejected'
        target.reasonCode = code
        target.reviewNote = '旧交接版本或旧决定的回报作废留痕'
      },
      result:fail(code, '旧交接版本/旧决定的回报不能复核进新版'),
    }
  }
  return {
    patch:draft => {
      const target = draft.reports.find(item => item.reportId === reportId)
      target.status = decision
      target.reviewedBy = reviewerId
      target.reviewNote = note
    },
    result:ok({ ...report, status:decision, reviewedBy:reviewerId }),
  }
}

export function buildMissingCardRequest({ state, handoff, input, targetArcId = null }) {
  if (!handoff || handoff.handoffRevision !== input.handoffRevision)
    return fail('STALE_HANDOFF', '缺卡申请须基于当前交接版本')
  if (!nonEmpty(input.entryId) && !input.target) return fail('MISSING_CARD_TARGET_REQUIRED', '缺卡申请须指明 entryId 或 target')
  if (input.target && !validTarget(input.target, handoff.project)) return fail('CARD_TARGET_FORBIDDEN')
  const crossArc = Boolean(targetArcId && handoff.arcId && targetArcId !== handoff.arcId) ||
    Boolean(input.scope?.arcId && handoff.arcId && input.scope.arcId !== handoff.arcId)
  return ok({
    handoffId:handoff.handoffId, handoffRevision:handoff.handoffRevision,
    requestedBy:handoff.sessionId, entryId:input.entryId ?? null,
    target:input.target ? { ...input.target } : null,
    reason:input.reason ?? '', crossArc,
    toSupervisor:crossArc ? handoff.chiefId : handoff.supervisorId,
  })
}

// existingCardsFresh: caller resolved current live state of the handoff's already-authorized cards.
export function decideMissingCardTransition({ state, request, approverId, decision = 'approved', ref, pinnedRef, existingCardsFresh = true }) {
  if (!request) return { result:fail('UNKNOWN_REQUEST') }
  if (request.status !== 'pending') return { result:fail('REQUEST_ALREADY_DECIDED') }
  if (approverId !== request.toSupervisor) return { result:fail('WRONG_SUPERVISOR', `须由 ${request.toSupervisor} 裁决`) }
  if (decision === 'rejected') {
    return {
      patch:draft => { draft.requests.find(r => r.requestId === request.requestId).status = 'rejected' },
      result:ok({ ...request, status:'rejected' }),
    }
  }
  if (decision !== 'approved') return { result:fail('INVALID_DECISION') }
  if (!ref) return { result:fail('CARD_REF_REQUIRED') }
  if (request.entryId) {
    if (ref.kind !== 'map-entry' || ref.entryId !== request.entryId)
      return { result:fail('ENTRY_MISMATCH', `申请条目 ${request.entryId} 与批准条目 ${ref.entryId} 不一致`) }
  } else if (!sameTarget(request.target, ref.target)) {
    return { result:fail('TARGET_MISMATCH', '批准页卡 target 与申请不一致') }
  }
  const handoff = state.handoffs.find(h => h.handoffId === request.handoffId)
  if (!handoff || handoff.handoffRevision !== request.handoffRevision)
    return { result:fail('STALE_HANDOFF', '交接已升版，须基于当前版本重新申请') }
  if (!pinnedRef) return { result:fail('PINNED_REF_REQUIRED', '批准卡必须钉住当前真实 revision 与 quoteHash') }
  if (!existingCardsFresh)
    return { result:fail('EXISTING_CARD_STALE', '既有已选卡已改版，须由上级显式重发交接，不能自动沿用') }

  return {
    patch:draft => {
      const req = draft.requests.find(r => r.requestId === request.requestId)
      const h = draft.handoffs.find(item => item.handoffId === request.handoffId)
      h.cardRefs = h.cardRefs.filter(old => ref.kind === 'map-entry'
        ? !(old.kind === 'map-entry' && old.entryId === ref.entryId)
        : !(old.kind === 'page' && sameTarget(old.target, ref.target)))
      h.cardRefs.push(pinnedRef)
      h.handoffRevision += 1
      req.status = 'approved'
      req.approvedBy = approverId
      req.pinnedRef = pinnedRef
      req.grantedHandoffRevision = h.handoffRevision
    },
    result:ok({ ...request, status:'approved', approvedBy:approverId, pinnedRef, grantedHandoffRevision:handoff.handoffRevision + 1 }),
  }
}
