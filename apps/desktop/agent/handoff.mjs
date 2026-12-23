import { createHash, randomUUID } from 'node:crypto'
import { parseMap, entryMeaning } from '../planning/story-map-core.mjs'
import { episodeFields } from '../planning/episode-plan-core.mjs'
import { parseArcBody } from '../planning/arc-core.mjs'

const HANDOFF_STATE_FORMAT = 1
const HANDOFF_ROLES = ['chief', 'arc-editor', 'episode-writer']
const handoffDocument = 'handoff'
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

export const hashText = value => createHash('sha256').update(String(value), 'utf8').digest('hex')

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const positiveInt = value => Number.isSafeInteger(value) && value > 0
const nonEmpty = value => typeof value === 'string' && Boolean(value.trim())
const isUuid = value => typeof value === 'string' && uuidPattern.test(value)

const ok = value => ({ ok:true, value })
const fail = (code, message = code, extra) => ({ ok:false, code, message, ...(extra ? { extra } : {}) })

const sameTarget = (a, b) => Boolean(a && b) &&
  a.project === b.project && a.season === b.season &&
  a.episode === b.episode && a.document === b.document

const sameRevision = (a, b) => Boolean(a && b) &&
  a.project === b.project && a.season === b.season &&
  a.entry === b.entry && a.number === b.number

function handoffStateTarget(project, season) {
  return { project, season, document:handoffDocument }
}

function validTarget(target, project) {
  if (!isObject(target) || target.project !== project) return false
  if (positiveInt(target.episode)) return positiveInt(target.season) && target.document === undefined
  if (!['world','characters'].includes(target.document)) return positiveInt(target.season) &&
    ['inspiration','brief','summary','outline'].includes(target.document)
  return target.season === undefined
}

// ---------------------------------------------------------------------------
// Pure rules. No shelf, journal or map I/O lives in this section.
// Callers read the live page/map and pass them in.
// ---------------------------------------------------------------------------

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

function checkCardRef(ref, project) {
  if (!isObject(ref)) return fail('INVALID_CARD_REF')
  if (ref.kind === 'page') {
    if (!validTarget(ref.target, project) || ref.target.document === handoffDocument)
      return fail('CARD_TARGET_FORBIDDEN', '页卡 target 不属于本作品或不许引用交接记录页')
    if (!isObject(ref.revision) || !positiveInt(ref.revision.number) ||
        ref.revision.project !== project)
      return fail('INVALID_CARD_REVISION', '页卡必须钉住已保存的 revision')
    return ok({
      kind:'page', target:{ ...ref.target }, revision:{ ...ref.revision },
      ...(nonEmpty(ref.name) || typeof ref.name === 'number' ? { name:ref.name } : {}),
    })
  }
  if (ref.kind === 'map-entry') {
    if (!nonEmpty(ref.entryId)) return fail('INVALID_CARD_REF', '地图条目卡缺 entryId')
    if (ref.entry !== undefined && ref.entry !== ref.entryId) return fail('ENTRY_MISMATCH', 'entry 与 entryId 不一致')
    if (ref.target !== undefined && (!isObject(ref.target) || ref.target.project !== project || ref.target.document !== 'map'))
      return fail('CARD_TARGET_FORBIDDEN', '地图条目卡 target 不属于本作品 map')
    if (!positiveInt(ref.entryRevision)) return fail('INVALID_CARD_REVISION', '地图条目卡缺 entryRevision')
    if (typeof ref.quoteHash !== 'string' || !/^[a-f0-9]{64}$/.test(ref.quoteHash))
      return fail('INVALID_QUOTE_HASH', '地图条目卡缺有效 quoteHash')
    return ok({ kind:'map-entry', entryId:ref.entryId, entryRevision:ref.entryRevision, quoteHash:ref.quoteHash })
  }
  return fail('INVALID_CARD_REF')
}

export function checkDelegationAccess({ handoff, key, kind, part, prompt, delegation }) {
  if (!handoff) return fail('UNKNOWN_HANDOFF', '交接记录不存在')
  if (handoff.project !== key.project || handoff.season !== key.season)
    return fail('HANDOFF_SCOPE_MISMATCH', '交接作品或季与当前请求不符')
  if (handoff.handoffRevision !== delegation.handoffRevision)
    return fail('STALE_HANDOFF', `交接当前版本为 ${handoff.handoffRevision}，请求的是 ${delegation.handoffRevision}`)
  if (!HANDOFF_ROLES.includes(handoff.role)) return fail('HANDOFF_ROLE_FORBIDDEN', '交接角色无效')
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
  return ok({ prompt:handoff.commission })
}

// live for a page ref: { page }. live for a map-entry ref: { entry, mapPage }.
export function checkPinnedCard(ref, project, live) {
  const checked = checkCardRef(ref, project)
  if (!checked.ok) return checked
  const normalized = checked.value
  if (normalized.kind === 'page') {
    const page = live?.page
    if (!page || page.status !== 'saved') return fail('CARD_NOT_SAVED', '授权页卡尚未正式保存')
    if (!sameRevision(page.revision, normalized.revision))
      return fail('CARD_REVISION_STALE', `页卡当前 revision=${page.revision?.number}，钉住=${normalized.revision.number}`)
    const target = normalized.target
    const name = normalized.name ?? (target.episode !== undefined ? target.episode : target.document)
    return ok({
      card:{ kind:'page', name, text:page.text, target:{ ...target }, revision:{ ...page.revision } },
      dependency:{ target:{ ...target }, revision:{ ...page.revision } },
    })
  }
  const entry = live?.entry
  const mapPage = live?.mapPage
  if (!mapPage?.revision) return fail('CARD_MAP_UNREADABLE', '故事地图页不可读')
  if (!entry) return fail('CARD_ENTRY_MISSING', `地图条目 ${normalized.entryId} 不存在`)
  if (entry.revision !== normalized.entryRevision || hashText(entry.body) !== normalized.quoteHash)
    return fail('CARD_ENTRY_REVISION_STALE',
      `地图条目 ${normalized.entryId} 已改版（当前 rev=${entry.revision}）`)
  const entryName = entry.layer === 'arc' ? 'arc-card' : entry.kind
  return ok({
    card:{
      kind:'map-entry', entryId:entry.id, entryRevision:entry.revision, quoteHash:hashText(entry.body),
      name:entryName, text:entry.body, layer:entry.layer, entryKind:entry.kind,
      position:entry.position ?? null, range:entry.range ?? null,
      target:{ project, document:'map' }, revision:{ ...mapPage.revision },
    },
    // Page-level map dependency: Rust check_inputs guards map page atomically under lock.
    // Known boundary: an unrelated map entry change advances map page revision and conservatively stales this draft.
    dependency:{ target:{ project, document:'map' }, revision:{ ...mapPage.revision } },
    mapEntry:entry,
  })
}

// Build the writing plan ONLY from cards explicitly pinned on this handoff.
function delegatedPlanFromCards({ cards, handoff, season, part }) {
  const mapCards = cards.filter(card => card.kind === 'map-entry')
  const epCard = mapCards.find(card => card.layer === 'episode' && card.entryKind === 'episode' &&
    card.position?.season === season && card.position?.episode === part)
  if (!epCard) return null
  const fields = episodeFields({ body:epCard.text })
  const plan = {
    status:'planned', season, episode:part, entryRevision:epCard.entryRevision,
    premise:[], endpoint:null,
    episode:fields?.blank ? null : fields,
    scenes:[],
  }
  if (handoff.arcId) {
    const arcCard = mapCards.find(card => card.layer === 'arc' && card.entryId === handoff.arcId)
    if (arcCard) {
      const values = parseArcBody(arcCard.text)
      if (values) {
        plan.arc = {
          ...(values.name ? { name:values.name } : {}),
          ...(values.goal ? { goal:values.goal } : {}),
        }
      }
    }
  }
  return plan
}

function buildPlanReference(project, fallbackSeason, entry) {
  const season = entry.position?.season ?? fallbackSeason
  return {
    target:{ project, season, document:'map', entry:entry.id },
    revision:{
      project, season:'s' + season, entry:entry.id,
      number:entry.revision, meaning:entryMeaning(entry),
    },
  }
}

function checkUpstreamReports({ state, inputReportIds }) {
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

// Pure selection of verified current-revision reports (used for downstream prompt rendering).
function selectCurrentVerifiedReports(state, handoffId) {
  const handoff = state.handoffs.find(item => item.handoffId === handoffId)
  if (!handoff) return fail('UNKNOWN_HANDOFF')
  const eligible = state.reports.filter(report =>
    report.status === 'verified' && report.handoffId === handoffId &&
    report.handoffRevision === handoff.handoffRevision &&
    report.decisionRef === handoff.decisionRef)
  return ok(eligible)
}

// Pure commit rule for a delegated turn. Rust check_inputs still enforces page deps under lock.
export function checkDelegatedCommit({ turn, text, authorEdit, handoff, staleCardCode = null }) {
  const delegation = turn?.meta?.delegation
  if (!delegation) return fail('NOT_DELEGATED')
  if (!handoff) return fail('UNKNOWN_HANDOFF')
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

// Pure report shape, decision and text-origin checks. Receipt anchoring data is passed in.
function checkReportSubmission({ state, handoff, input, lookupPage, readPage, journalTurn }) {
  if (!handoff) return fail('STALE_HANDOFF', '交接记录不存在')
  if (handoff.handoffRevision !== input.handoffRevision)
    return fail('STALE_HANDOFF', `交接当前版本为 ${handoff.handoffRevision}，旧交接迟到回报被拒`)
  if (handoff.decisionRef !== input.decisionRef) return fail('STALE_DECISION', '回报 decisionRef 不是当前交接决定')

  const kind = input.kind ?? 'result'
  const happened = input.happened ?? []
  const conflicts = [...(Array.isArray(input.conflicts) ? input.conflicts : []),
    ...(Array.isArray(input.blockers) ? input.blockers : [])]
  if (!['result','coordination'].includes(kind)) return fail('INVALID_REPORT_KIND')
  if (!Array.isArray(happened) || happened.some(x => !nonEmpty(x))) return fail('INVALID_REPORT', 'happened 须为文字数组')
  if (conflicts.some(x => !nonEmpty(x))) return fail('INVALID_REPORT', 'conflicts/blockers 须为文字数组')
  if (kind === 'coordination' || !happened.length) {
    if (!conflicts.length)
      return fail('INVALID_REPORT', kind === 'coordination'
        ? '跨篇协调上报必须携带 conflicts 或 blockers'
        : '结果回报须列出 happened；跨篇冲突可留空 happened 但须带 conflicts/blockers')
  }
  const textOrigin = input.textOrigin ?? 'model'
  if (!['model','author_edit'].includes(textOrigin)) return fail('INVALID_TEXT_ORIGIN')

  const isEscalation = kind === 'coordination' || input.scope === 'cross_arc' || happened.length === 0
  const effectiveKind = isEscalation ? 'coordination' : kind
  const scope = isEscalation ? 'cross_arc' : 'local'
  const supervisorId = isEscalation ? handoff.chiefId : handoff.supervisorId

  if (effectiveKind === 'coordination' && !input.target && !input.receiptOperation) {
    return ok({
      kind:effectiveKind, happened, conflicts, textOrigin, effectiveOrigin:textOrigin,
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
      readPage.value.revision.number < lookup.revision.number)
    return fail('RECEIPT_READBACK_FAILED', '作品库 read 未能核对保存 revision')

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
    kind:effectiveKind, happened, conflicts, textOrigin:effectiveOrigin, effectiveOrigin,
    target:{ ...input.target }, receiptOperation:input.receiptOperation,
    savedRevision:lookup.revision.number, supervisorId, scope,
  })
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

function buildMissingCardRequest({ state, handoff, input, targetArcId = null }) {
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

// ---------------------------------------------------------------------------
// Shelf persistence adapter. Formal state lives on SeasonDocument 'handoff'
// (series-independent per-season document, excluded from manuscripts & catalog).
// Every state mutation uses Shelf CAS `base` and re-reads on conflict.
// ---------------------------------------------------------------------------

export function createHandoffStore({ shelf, journal = null, chiefSupervisorId = 'chief-editor' }) {
  async function readState(project, season) {
    if (!positiveInt(season)) throw new RangeError('HANDOFF_SEASON_REQUIRED: 读取交接状态须指定 season')
    const target = handoffStateTarget(project, season)
    const r = await shelf({ action:'read', target })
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
    const target = { project, document:'map' }
    const r = await shelf({ action:'read', target })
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

  function findHandoff(state, handoffId, handoffRevision) {
    const handoff = state.handoffs.find(item => item.handoffId === handoffId)
    if (!handoff) return fail('UNKNOWN_HANDOFF', '交接记录不存在')
    if (handoffRevision !== undefined && handoff.handoffRevision !== handoffRevision)
      return fail('STALE_HANDOFF', `交接当前版本为 ${handoff.handoffRevision}，请求的是 ${handoffRevision}`)
    return ok(handoff)
  }

  async function anchorUpstreamReport(report) {
    if (!report.target || !report.receiptOperation) return fail('NO_SAVED_TARGET', '上游已发生结果回报缺保存回执')
    const lk = await shelf({ action:'lookup', target:report.target, operation:report.receiptOperation })
    if (!lk.ok || lk.value?.status !== 'saved' || hashText(lk.value.text) !== hashText(report.text))
      return fail('UPSTREAM_RECEIPT_STALE', '上游回报的正文回执已无法在作品库核对')
    return ok(true)
  }

  async function registerHandoff(input) {
    const project = input.project
    if (typeof project !== 'string' || !isUuid(project)) return fail('INVALID_PROJECT')
    if (!positiveInt(input.season)) return fail('INVALID_SEASON')
    if (!HANDOFF_ROLES.includes(input.role)) return fail('HANDOFF_ROLE_FORBIDDEN', '交接角色必须是 chief/arc-editor/episode-writer')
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

    const normalizedRefs = []
    const mapCache = { value:null }
    for (const rawRef of input.cardRefs) {
      const refCheck = checkCardRef(rawRef, project)
      if (!refCheck.ok) return refCheck
      const resolved = checkPinnedCard(refCheck.value, project, await resolveLive(refCheck.value, project, mapCache))
      if (!resolved.ok) return fail('CARD_UNRESOLVABLE', resolved.code + ': ' + resolved.message)
      normalizedRefs.push(refCheck.value)
    }

    return mutate(project, input.season, (draft, current) => {
      const upstream = checkUpstreamReports({ state:current, inputReportIds:input.inputReportIds })
      if (!upstream.ok) return { result:upstream }
      const handoffId = input.handoffId ?? randomUUID()
      if (!isUuid(handoffId)) return { result:fail('INVALID_HANDOFF_ID') }
      const existing = current.handoffs.find(h => h.handoffId === handoffId)
      if (existing && existing.role !== input.role)
        return { result:fail('HANDOFF_ROLE_CONFLICT', '同一 handoffId 不能更换角色，请新建 handoffId') }
      if (existing && (existing.project !== project || existing.season !== input.season))
        return { result:fail('HANDOFF_SCOPE_MISMATCH') }
      const record = {
        handoffId, handoffRevision:existing ? existing.handoffRevision + 1 : 1,
        project, season:input.season, role:input.role,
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
  async function resolveHandoff({ key, request, delegation, read }) {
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

    const cards = []
    const dependencies = []
    const planReferences = []
    const seenDep = new Set()
    const mapCache = { value:null }
    for (const ref of handoff.cardRefs) {
      const resolved = checkPinnedCard(ref, key.project, await resolveLive(ref, key.project, mapCache))
      if (!resolved.ok)
        throw new RangeError('CARD_UNRESOLVABLE: ' + resolved.code + ': ' + resolved.message)
      const { card, dependency, mapEntry } = resolved.value
      cards.push(card)
      if (dependency) {
        const depKey = JSON.stringify([
          dependency.target.project, dependency.target.season ?? null,
          dependency.target.episode ?? null, dependency.target.document ?? null,
        ])
        if (!seenDep.has(depKey)) { seenDep.add(depKey); dependencies.push(dependency) }
      }
      if (mapEntry) {
        const refObj = buildPlanReference(key.project, key.season, mapEntry)
        if (!planReferences.some(r => r.target.entry === refObj.target.entry)) planReferences.push(refObj)
      }
    }

    const upstream = checkUpstreamReports({ state, inputReportIds:handoff.inputReportIds })
    if (!upstream.ok) throw new RangeError(upstream.code + ': ' + upstream.message)
    for (const report of upstream.value) {
      const sourceHandoff = state.handoffs.find(h => h.handoffId === report.handoffId)
      if (!sourceHandoff || sourceHandoff.handoffRevision !== report.handoffRevision ||
          sourceHandoff.decisionRef !== report.decisionRef)
        throw new RangeError('STALE_UPSTREAM_REPORT: 上游回报所属交接已升版或决定已变更，不能当作当前已发生结果')
      const anchored = await anchorUpstreamReport(report)
      if (!anchored.ok) throw new RangeError(anchored.code + ': ' + anchored.message)
      cards.push({
        kind:'formal-result', name:'已发生结果（上级已核验回报）',
        text:report.kind === 'coordination' ? report.conflicts.join('\n') : report.happened.join('\n'),
        reportId:report.reportId, sourceHandoffId:report.handoffId, sourceHandoffRevision:report.handoffRevision,
        textOrigin:report.textOrigin, receiptOperation:report.receiptOperation ?? null,
      })
    }

    const plan = delegatedPlanFromCards({ cards, handoff, season:key.season, part:request.part })
    return {
      handoffId:handoff.handoffId, handoffRevision:handoff.handoffRevision,
      role:handoff.role, sessionId:handoff.sessionId, supervisorId:handoff.supervisorId,
      commission:handoff.commission, decisionRef:handoff.decisionRef,
      taskId:handoff.taskId, cards, dependencies, planReferences, plan,
    }
  }

  // Pre-save check for studioAgent.commit. It checks handoff revision and entry quote hashes only.
  // Page-level atomic locking (including map page and target page) is enforced by Rust check_inputs
  // on the dependencies recorded at run time inside the Shelf write lock.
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
    }
    return checkDelegatedCommit({ turn, text, authorEdit, handoff, staleCardCode })
  }

  async function submitReport(input) {
    const project = input.project
    const season = input.season
    const { state } = await readState(project, season)
    const handoff = state.handoffs.find(h => h.handoffId === input.handoffId) ?? null
    // Record rejected stale/decision-mismatched late reports as non-consumable trace, never as verified.
    if (handoff && (input.handoffRevision !== handoff.handoffRevision || input.decisionRef !== handoff.decisionRef)) {
      const code = input.handoffRevision !== handoff.handoffRevision ? 'STALE_HANDOFF' : 'STALE_DECISION'
      return mutate(project, season, draft => {
        draft.reports.push({
          reportId:input.reportId ?? randomUUID(), handoffId:input.handoffId,
          handoffRevision:input.handoffRevision, status:'rejected', reasonCode:code,
          decisionRef:input.decisionRef ?? null, createdAt:Date.now(),
        })
        return { result:fail(code, '旧交接版本或旧决定的迟到回报已拒收并留痕') }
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
      const entry = doc.entries.find(e => e.id === input.entryId)
      if (!entry) return fail('CARD_ENTRY_MISSING')
      if (entry.layer === 'arc') targetArcId = entry.id
      else if (entry.parent) {
        let parent = doc.entries.find(e => e.id === entry.parent)
        while (parent) {
          if (parent.layer === 'arc') { targetArcId = parent.id; break }
          parent = doc.entries.find(e => e.id === parent.parent)
        }
      }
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

    const rawRef = input.cardRef ?? (input.approvedEntryId
      ? { kind:'map-entry', entryId:input.approvedEntryId }
      : (req.target ? { kind:'page', target:req.target } : null))
    let candidateRef = rawRef
    if (candidateRef && (candidateRef.kind === 'page' || (!candidateRef.kind && req.target))) {
      const target = candidateRef.target ?? req.target
      const cur = await shelf({ action:'read', target })
      if (!cur.ok || cur.value.status !== 'saved') return fail('CARD_NOT_SAVED')
      candidateRef = { kind:'page', target:{ ...target }, revision:{ ...cur.value.revision } }
    }

    const mapCache = { value:null }
    // Pin map-entry card to its live entryRevision and quoteHash.
    if (candidateRef && (candidateRef.kind === 'map-entry' || input.approvedEntryId || req.entryId)) {
      const entryId = candidateRef.entryId ?? req.entryId
      candidateRef = { kind:'map-entry', entryId }
      if (!mapCache.value) mapCache.value = await readMap(project)
      const entry = mapCache.value.doc.entries.find(e => e.id === entryId)
      if (!entry) return fail('CARD_ENTRY_MISSING')
      candidateRef = { kind:'map-entry', entryId, entryRevision:entry.revision, quoteHash:hashText(entry.body) }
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
    const selected = selectCurrentVerifiedReports(state, handoffId)
    if (!selected.ok) return selected
    const lines = selected.value.flatMap(r => [
      ...(r.kind === 'coordination'
        ? [`【跨篇协调上报】${r.conflicts.join('；')}`]
        : r.happened.map(item => `【已发生结果】${item}`)),
    ])
    return ok({ text:lines.join('\n'), reportIds:selected.value.map(r => r.reportId) })
  }

  async function listCoordinationFor(project, season, supervisorId) {
    const { state } = await readState(project, season)
    return state.reports.filter(r => r.status === 'verified' && r.supervisorId === supervisorId &&
      (r.kind === 'coordination' || r.scope === 'cross_arc'))
  }

  return {
    stateTargetFor:handoffStateTarget,
    registerHandoff, resolveHandoff, verifyHandoffAdoption,
    submitReport, reviewReport, requestMissingCard, decideMissingCard,
    renderHandoffPrompt, listCoordinationFor,
  }
}

// Re-exported so callers building map-entry cards do not hand-assemble hashes.
export function mapEntryCardRef(entry) {
  return { kind:'map-entry', entryId:entry.id, entryRevision:entry.revision, quoteHash:hashText(entry.body) }
}
