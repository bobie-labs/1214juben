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

export function adoptionTarget(key, turn, input = {}) {
  requireThat(turn?.operation === input.operation)
  const operation = turn.operation
  if (input.asBrief === true) {
    requireThat(turn.kind === 'talk' && turn.state === 'written' && turn.meta?.briefBase)
    return { asBrief: true, kind: 'talk', operation,
      target: { project: key.project, season: key.season, document: 'brief' }, base: turn.meta.briefBase }
  }
  if (turn.kind === 'compare') {
    const choice = turn.meta?.decision?.choice
    requireThat(turn.state === 'decided' && (choice === 0 || choice === 1) &&
      turn.target?.project === key.project)
    return { asBrief: false, kind: 'compare', operation, target: turn.target, base: turn.base }
  }
  requireThat(turn.state === 'written' && isAuthorWritingKind(turn.kind) && turn.target?.project === key.project)
  return { asBrief: false, kind: turn.kind, operation, target: turn.target, base: turn.base }
}

export function adoptionPlan({ key, turn, asBrief, kind, operation, target, base, text }) {
  requireThat(asBrief ? turn.kind === 'talk' && turn.meta?.briefBase && kind === 'talk'
    : kind === 'compare'
      ? turn.kind === 'compare' && turn.state === 'decided' &&
        (turn.meta?.decision?.choice === 0 || turn.meta?.decision?.choice === 1)
      : isAuthorWritingKind(kind) && turn.kind === kind)
  requireThat(typeof text === 'string' && text.trim() && text.length <= 48_000)
  if (kind === 'compare')
    requireThat(text === turn.meta?.versions?.[turn.meta?.decision?.choice]?.text)
  if (kind === 'review') requireThat(!!turn.meta?.edits?.length && text === turn.body)
  if (kind === 'retake') requireThat(text === turn.body)
  const dependencies = recordedDependencies(key, turn.dependencies) ?? []
  const references = Array.isArray(turn.planReferences) ? turn.planReferences : []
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
  return { action: 'save', target, operation, base, text: input.text,
    ...(input.dependencies !== undefined ? { dependencies: input.dependencies } : {}) }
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
