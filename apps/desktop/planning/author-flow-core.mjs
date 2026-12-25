const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const documentName = /^[a-z][a-z-]*$/

function requireThat(valid) {
  if (!valid) throw new RangeError('操作与当前作品不一致')
}

export const sameTarget = (a, b) => Boolean(a && b) && a.project === b.project && a.season === b.season &&
  a.episode === b.episode && a.document === b.document

export function recordedDependencies(key, dependencies) {
  if (!Array.isArray(dependencies)) return null
  return dependencies.map(dep => dep?.target ? dep : {
    target: { ...key, document: dep?.entry }, revision: dep,
  })
}

export function conversationBasis(key, turn) {
  const basis = recordedDependencies(key, turn.dependencies)
  if (basis && turn.state === 'written' && turn.chatClosing) basis.push(turn.chatClosing)
  return basis
}

const writingKinds = new Set(['compose', 'preview', 'review', 'retake'])

export function isAuthorWritingKind(kind) {
  return writingKinds.has(kind)
}


export function candidateReference(key, turn) {
  requireThat(turn && typeof turn === 'object' &&
    typeof turn.operation === 'string' && turn.operation.trim())
  requireThat(!turn.meta?.delegation)
  const operation = turn.operation
  const references = Array.isArray(turn.planReferences) ? { planReferences: turn.planReferences } : {}
  if (turn.kind === 'talk') {
    requireThat(turn.state === 'written' && turn.meta?.briefBase)
    return { operation, kind: 'talk', state: 'written',
      target: { project: key.project, season: key.season, document: 'brief' },
      base: turn.meta.briefBase, dependencies: turn.dependencies ?? null, edits: [],
      text: typeof turn.body === 'string' ? turn.body : '', briefBase: turn.meta.briefBase,
      ...references }
  }
  if (turn.kind === 'compare') {
    const choice = turn.meta?.decision?.choice
    requireThat(turn.state === 'decided' && (choice === 0 || choice === 1) &&
      turn.target?.project === key.project)
    const text = turn.meta?.versions?.[choice]?.text
    requireThat(typeof text === 'string')
    return { operation, kind: 'compare', state: 'decided', target: turn.target, base: turn.base,
      dependencies: turn.dependencies ?? null, edits: [], text, ...references }
  }
  requireThat(turn.state === 'written' && isAuthorWritingKind(turn.kind) &&
    turn.target?.project === key.project)
  return { operation, kind: turn.kind, state: 'written', target: turn.target, base: turn.base,
    dependencies: turn.dependencies ?? null,
    edits: Array.isArray(turn.meta?.edits) ? turn.meta.edits : [],
    text: typeof turn.body === 'string' ? turn.body : '', ...references }
}

export function adoptionText({ kind, text, body, edits = [] }) {
  requireThat(typeof text === 'string')
  if (kind === 'review') requireThat(Array.isArray(edits) && edits.length > 0 && text === body)
  if (kind === 'retake') requireThat(text === body)
  return text
}

export function adoptionTarget(key, candidate, input = {}) {
  requireThat(candidate?.operation === input.operation)
  const operation = candidate.operation
  if (input.asBrief === true) {
    requireThat(candidate.kind === 'talk' && candidate.state === 'written' && candidate.briefBase)
    return { asBrief: true, kind: 'talk', operation,
      target: candidate.target, base: candidate.base }
  }
  if (candidate.kind === 'compare') {
    requireThat(candidate.state === 'decided' && candidate.target?.project === key.project)
    return { asBrief: false, kind: 'compare', operation, target: candidate.target, base: candidate.base }
  }
  requireThat(candidate.state === 'written' && isAuthorWritingKind(candidate.kind) &&
    candidate.target?.project === key.project)
  return { asBrief: false, kind: candidate.kind, operation, target: candidate.target, base: candidate.base }
}

export function adoptionPlan({ key, candidate, asBrief, kind, operation, target, base, text }) {
  requireThat(asBrief ? candidate?.kind === 'talk' && candidate.state === 'written' &&
      candidate.briefBase && kind === 'talk'
    : kind === 'compare'
      ? candidate?.kind === 'compare' && candidate.state === 'decided'
      : isAuthorWritingKind(kind) && candidate?.kind === kind && candidate.state === 'written')
  requireThat(typeof text === 'string' && text.trim() && text.length <= 48_000)
  if (kind === 'compare') requireThat(text === candidate.text)
  adoptionText({ kind, text, body: candidate.text, edits: candidate.edits })
  const dependencies = recordedDependencies(key, candidate.dependencies) ?? []
  const references = Array.isArray(candidate.planReferences) ? candidate.planReferences : []
  return { action: 'save', target, operation, base, text, dependencies,
    rejectSame: kind === 'compare',
    ...(references.length ? { references } : {}) }
}

export function targetLabel(target) {
  const labels = { characters: '全剧人物', world: '世界观', outline: '故事大纲',
    inspiration: '创作灵感', summary: '本季总结', brief: '创作简报', map: '故事地图' }
  return Number.isInteger(target?.episode) ? '第 ' + target.episode + ' 集'
    : (labels[target?.document] ?? '当前页')
}

export function manualSaveIntent(input) {
  requireThat(input && ['save', 'restore'].includes(input.action))
  const { action, target, operation, base } = input
  requireThat(target && typeof target === 'object' && typeof target.project === 'string' &&
    uuid.test(target.project))
  if (target.episode !== undefined) {
    requireThat(Number.isSafeInteger(target.season) && target.season > 0 && target.season <= 4294967295 &&
      Number.isSafeInteger(target.episode) && target.episode > 0 && target.episode <= 4294967295 &&
      target.document === undefined)
  } else {
    requireThat(typeof target.document === 'string' && documentName.test(target.document))
  }
  requireThat(typeof operation === 'string' && uuid.test(operation))
  requireThat(base && typeof base === 'object' && Number.isSafeInteger(base.number) && base.number >= 0 &&
    (base.project === undefined || base.project === target.project))
  if (action === 'restore') {
    requireThat(Number.isSafeInteger(input.from) && input.from > 0)
    return { action: 'restore', target, operation, base, from: input.from }
  }
  requireThat(typeof input.text === 'string' && input.text.length <= 48_000)
  if (input.dependencies !== undefined) requireThat(Array.isArray(input.dependencies))
  if (input.references !== undefined) requireThat(Array.isArray(input.references))
  if (input.legacyCount !== undefined)
    requireThat(Number.isSafeInteger(input.legacyCount) && input.legacyCount >= 0)
  return { action: 'save', target, operation, base, text: input.text,
    ...(input.dependencies !== undefined ? { dependencies: input.dependencies } : {}),
    ...(input.references !== undefined ? { references: input.references } : {}),
    ...(input.legacyCount !== undefined ? { legacyCount: input.legacyCount } : {}) }
}

const seasonManuscripts = new Set(['summary', 'outline'])
const seriesManuscripts = new Set(['world', 'characters'])
const positiveNumber = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295

function manuscriptTarget(target, project) {
  if (!target || typeof target !== 'object' || target.project !== project) return false
  if (target.episode !== undefined)
    return target.document === undefined && positiveNumber(target.season) && positiveNumber(target.episode)
  if (typeof target.document !== 'string') return false
  if (target.season !== undefined)
    return seasonManuscripts.has(target.document) && positiveNumber(target.season)
  return seriesManuscripts.has(target.document)
}

// Builds the only revise request for batch apply/restore. The works library decides versions,
// dependencies and receipts under its lock; callers only submit intents.
export function batchReviseIntent(input) {
  requireThat(input && typeof input === 'object')
  const { project, edits, basis, dependencies } = input
  requireThat(typeof project === 'string' && uuid.test(project))
  requireThat(Array.isArray(edits) && edits.length > 0)
  const normalized = edits.map(edit => {
    requireThat(edit && typeof edit === 'object')
    requireThat(manuscriptTarget(edit.target, project))
    requireThat(typeof edit.operation === 'string' && uuid.test(edit.operation))
    requireThat(edit.base && typeof edit.base === 'object' && positiveNumber(edit.base.number) &&
      (edit.base.project === undefined || edit.base.project === project))
    const replacement = edit.replacement
    const keys = replacement && typeof replacement === 'object' && !Array.isArray(replacement)
      ? Object.keys(replacement) : []
    const text = keys.length === 1 && keys[0] === 'text' && typeof replacement.text === 'string'
    const restore = keys.length === 1 && keys[0] === 'restore' && positiveNumber(replacement.restore)
    requireThat(text || restore)
    return { target: edit.target, operation: edit.operation, base: edit.base,
      replacement: text ? { text: replacement.text } : { restore: replacement.restore } }
  })
  if (basis === undefined) requireThat(normalized.every(edit => edit.target.episode !== undefined))
  if (basis !== undefined) requireThat(typeof basis === 'string' && uuid.test(basis))
  if (dependencies !== undefined) requireThat(Array.isArray(dependencies))
  return { action: 'revise', project, edits: normalized,
    ...(basis !== undefined ? { basis } : {}),
    ...(dependencies !== undefined ? { dependencies } : {}) }
}

// Cheap head-page guard only. Version conflicts, dependency locks and historical
// operation receipts are decided atomically by the works library on write.
export function beforeSaveCheck({ plan, current }) {
  requireThat(plan && typeof plan === 'object')
  if (current?.receipt?.operation === plan.operation) {
    const sameContent = plan.action === 'restore'
      ? current.receipt?.restored_from === plan.from
      : current.text === plan.text
    const sameBase = !Number.isSafeInteger(current.receipt?.base) ||
      current.receipt.base === plan.base?.number
    if (!sameContent || !sameBase)
      return { ok: false, code: 'operation_conflict',
        message: '同一操作号已保存了不同正文或基准，不能冒充本次采用；请重开核对。',
        savedRevision: current.revision?.number }
    if (current.status !== 'saved' || !Number.isSafeInteger(current.revision?.number))
      return { ok: false, code: 'readback_mismatch',
        message: '作品库记录的操作与已保存状态不一致，不能确认这版已保存。',
        savedRevision: current.revision?.number }
    return { ok: true, state: 'replayed' }
  }
  if (plan.rejectSame && plan.action === 'save' && current.text === plan.text)
    return { ok: false, code: 'same', message: '这版和原稿相同，不重复存版。' }
  return { ok: true, state: 'write' }
}

// One place decides whether a saved receipt and a fresh read identify the same formal page.
export function readbackCheck({ plan, saved, current }) {
  const mismatch = () => ({ ok: false, code: 'readback_mismatch',
    message: '保存后的读回结果与提交内容不一致，不能确认已保存。' })
  const savedBase = Number.isSafeInteger(saved?.receipt?.base) ? saved.receipt.base : plan?.base?.number
  const expected = savedBase + 1
  if (!plan || !saved || saved.status !== 'saved' || saved.receipt?.operation !== plan.operation ||
      !sameTarget(saved.receipt?.target, plan.target) || saved.revision?.number !== expected ||
      (plan.action === 'save' && saved.text !== plan.text))
    return mismatch()
  if (!current || current.status !== 'saved' || !Number.isSafeInteger(current.revision?.number))
    return mismatch()
  if (current.revision.number > expected) {
    if (!sameTarget(current.receipt?.target, plan.target)) return mismatch()
    return { ok: true, state: 'superseded', currentRevision: current.revision.number }
  }
  if (current.revision.number !== expected || current.receipt?.operation !== plan.operation ||
      !sameTarget(current.receipt?.target, plan.target) || current.text !== saved.text)
    return mismatch()
  return { ok: true, state: 'confirmed' }
}

// One place checks that the works library returned one receipt for every submitted page and operation.
export function batchReceiptCheck({ plan, receipts }) {
  if (!plan || !Array.isArray(plan.edits) || plan.edits.length === 0)
    return { ok: false, code: 'empty', message: '没有改动，未提交保存。' }
  if (!Array.isArray(receipts) || receipts.length !== plan.edits.length)
    return { ok: false, code: 'readback_mismatch',
      message: '作品库没有返回本次整组回执，改稿保存结果待核实。' }
  for (let index = 0; index < plan.edits.length; index++) {
    const edit = plan.edits[index], receipt = receipts[index]
    if (!receipt || !sameTarget(receipt.target, edit.target))
      return { ok: false, code: 'readback_mismatch',
        message: '作品库回执的页面与提交不一致，改稿保存结果待核实。' }
    if (receipt.operation !== edit.operation)
      return { ok: false, code: 'readback_mismatch',
        message: '作品库回执的操作与提交不一致，改稿保存结果待核实。' }
  }
  return { ok: true }
}

// The author chain publishes the save conclusion; the interface only projects it.
// Unknown codes fall back to "nothing was written, the draft stays".
const genericSaveDisposition = {
  pending: false, keepPendingEntry: false, lockEditor: false, needsConflictCompare: false, keepDraft: true,
}

const saveDispositionRules = {
  verify: { pending: true, keepPendingEntry: true, lockEditor: true, needsConflictCompare: false, keepDraft: true },
  readback_mismatch: { pending: true, keepPendingEntry: true, lockEditor: true, needsConflictCompare: false, keepDraft: true },
  edited: { pending: false, keepPendingEntry: false, lockEditor: false, needsConflictCompare: true, keepDraft: true },
  stale_inputs: { pending: false, keepPendingEntry: false, lockEditor: false, needsConflictCompare: false, keepDraft: true },
  selection_conflict: { pending: false, keepPendingEntry: false, lockEditor: false, needsConflictCompare: false, keepDraft: true },
}

const saveOutcomeRules = {
  verify: { landed: 'unknown', reread: 'none',
    notice: '保存结果待核对，凭操作编号查现存结果，禁止再次写稿或再扣款。' },
  readback_mismatch: { landed: 'unknown', reread: 'none',
    notice: '保存结果待核对，凭操作编号查现存结果，禁止再次写稿或再扣款。' },
  edited: { landed: 'not_written', reread: 'current_page' },
  stale_inputs: { landed: 'not_written', reread: 'list' },
  selection_conflict: { landed: 'not_written', reread: 'none' },
}

function conclusionNotice(context) {
  if (typeof context?.notice === 'string' && context.notice) return context.notice
  if (typeof context?.message === 'string' && context.message) return context.message
  return ''
}

// The old-work transfer guidance the product spec gives for a refused save (spec/产品行为.md:37).
const legacyTransferNotice = '可在旧作转入页重新预览同一段并显式确认当前版本，' +
  '或删掉、替换对应旧稿文字后保存，保留草稿，磁盘地图、历史与正文不被改写'

// What the author keeps after a save failure: pending entry, locked editor, kept draft.
export function saveDisposition({ code, context = {} }) {
  const disposition = { ...(saveDispositionRules[code] ?? genericSaveDisposition) }
  const legacyCount = Number.isSafeInteger(context.legacyCount) ? context.legacyCount : 0
  if (code === 'stale_inputs') {
    const notice = legacyCount > 0 ? legacyTransferNotice : conclusionNotice(context)
    if (notice) disposition.notice = notice
  }
  if (legacyCount > 0) disposition.legacyCount = legacyCount
  return disposition
}

// What the write actually did: landed, what has to be reread, and the notice to show.
export function saveOutcome({ code, context = {} }) {
  const rule = saveOutcomeRules[code]
  if (rule) return { ...rule }
  const notice = conclusionNotice(context)
  return { landed: 'not_written', reread: 'none', ...(notice ? { notice } : {}) }
}

// The UI uses the same saved/candidate distinction without repeating save rules.
export function writingCandidateStatus(turn, page) {
  if (!turn || !isAuthorWritingKind(turn.kind)) return null
  if (turn.state !== 'written')
    return { adoptable: false, adopted: false, code: 'not_written',
      reason: turn.state === 'stopped' ? '已停止 · 保留片段' : '未写完 · 未替换原稿' }
  if (typeof turn.body !== 'string' || !turn.body.trim())
    return { adoptable: false, adopted: false, code: 'empty', reason: '这集没有新正文。' }
  if (page?.receipt?.operation === turn.operation)
    return { adoptable: false, adopted: true, code: 'adopted', reason: '已保存' }
  if (turn.base?.number !== page?.revision?.number)
    return { adoptable: false, adopted: false, code: 'edited', reason: '稿件已有更新，这版候选仅供回看。' }
  if (turn.body === page?.text)
    return { adoptable: false, adopted: false, code: 'same', reason: '和当前稿相同' }
  return { adoptable: true, adopted: false, code: 'candidate', reason: '' }
}
