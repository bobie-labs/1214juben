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
  return { action: 'save', target, operation, base, text: input.text,
    ...(input.dependencies !== undefined ? { dependencies: input.dependencies } : {}),
    ...(input.references !== undefined ? { references: input.references } : {}) }
}

// One place decides whether a plan can still write or matches a saved operation.
export function beforeSaveCheck({ plan, current, stored = null }) {
  requireThat(plan && typeof plan === 'object')
  const onHead = current?.receipt?.operation === plan.operation
  const prior = onHead ? current
    : stored?.receipt?.operation === plan.operation ? stored : null
  if (prior) {
    const sameContent = plan.action === 'restore'
      ? prior.receipt?.restored_from === plan.from
      : prior.text === plan.text
    const sameBase = !Number.isSafeInteger(prior.receipt?.base) ||
      prior.receipt.base === plan.base?.number
    if (!sameContent || !sameBase)
      return { ok: false, code: 'operation_conflict',
        message: '同一操作号已保存了不同正文或基准，不能冒充本次采用；请重开核对。',
        savedRevision: prior.revision?.number }
    if (onHead) {
      if (prior.status !== 'saved' || !Number.isSafeInteger(prior.revision?.number))
        return { ok: false, code: 'readback_mismatch',
          message: '作品库记录的操作与已保存状态不一致，不能确认这版已保存。',
          savedRevision: prior.revision?.number }
      return { ok: true, state: 'replayed' }
    }
    if (prior.status === 'candidate')
      return { ok: false, code: 'edited',
        message: '原操作只留下未正式入库的冲突副本，当前稿件未被覆盖；请对照最新版本核对。',
        storedStatus: 'candidate' }
    if (prior.status !== 'saved' || !Number.isSafeInteger(prior.revision?.number))
      return { ok: false, code: 'readback_mismatch',
        message: '历史保存记录状态不一致，不能确认这版的保存状态。',
        savedRevision: prior.revision?.number }
    if (current?.status === 'saved' && Number.isSafeInteger(current.revision?.number) &&
        current.revision.number > prior.revision.number)
      return { ok: true, state: 'superseded', currentRevision: current.revision.number }
    return { ok: false, code: 'readback_mismatch',
      message: '当前正式版本与历史保存记录不一致，不能确认这版的保存状态。',
      savedRevision: current?.revision?.number }
  }
  if (!current || current.revision?.number !== plan.base?.number)
    return { ok: false, code: 'edited', message: '这份稿件已有更新，本次内容尚未保存，当前版本未被覆盖。' }
  if (plan.rejectSame && plan.action === 'save' && current.text === plan.text)
    return { ok: false, code: 'same', message: '这版和原稿相同，不重复存版。' }
  return { ok: true, state: 'write' }
}

// One place decides whether a saved receipt and a fresh read identify the same formal page.
export function readbackCheck({ plan, saved, current }) {
  const mismatch = () => ({ ok: false, code: 'readback_mismatch',
    message: '保存后的读回结果与提交内容不一致，不能确认已保存。' })
  const expected = plan?.base?.number + 1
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
