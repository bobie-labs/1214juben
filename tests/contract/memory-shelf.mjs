import { shelfFailure } from '../../ops/preview/shelf.mjs'

// In-memory implementation of the shelf wire contract used by author-flow tests.
// It mirrors the published page, operation replay, conflict, dependency and restore rules
// that the real studio-local adapter exposes over JSON stdin/stdout.

const sameTarget = (a, b) => Boolean(a && b) && a.project === b.project && a.season === b.season &&
  a.episode === b.episode && a.document === b.document

function targetKey(target) {
  return target.episode !== undefined
    ? `ep:${target.project}:${target.season}:${target.episode}`
    : `doc:${target.project}:${target.season ?? ''}:${target.document}`
}

function targetRevision(target, number) {
  if (target.episode !== undefined)
    return { project:target.project, season:'s' + target.season, entry:'ep' + target.episode, number }
  return { project:target.project, season:target.season !== undefined ? 's' + target.season : 'series',
    entry:target.document, number }
}

function blank(target) {
  return { status:'empty', revision:targetRevision(target, 0), text:'', receipt:null }
}

function fingerprint(request) {
  return JSON.stringify({
    action:request.action,
    target:request.target,
    base:request.base?.number,
    text:request.action === 'save' ? request.text : undefined,
    from:request.action === 'restore' ? request.from : undefined,
    references:request.references ?? [],
  })
}

export function createMemoryShelf() {
  const pages = new Map()
  const operations = new Map()
  const history = new Map()
  const log = []
  let projectVersion = 0
  const clone = value => structuredClone(value)
  const ok = value => ({ ok:true, value:clone(value) })
  const fail = (code, message) => code === 'edited'
    ? { ok:false, value:shelfFailure('save', { code }) }
    : { ok:false, value:{ code, ...(message ? { message } : {}) } }
  const pageOf = target => pages.get(targetKey(target)) ?? blank(target)

  async function commit(request) {
    const { action, target, operation, base } = request
    if (action === 'save' && (typeof request.text !== 'string' || !request.text.trim()))
      return fail('empty', '空白内容未覆盖原稿')
    if (!base || typeof base !== 'object' || !Number.isSafeInteger(base.number) || base.number < 0)
      return fail('format', '版本信息不完整')
    const prior = operations.get(operation)
    if (prior) {
      if (!sameTarget(prior.target, target) || prior.fingerprint !== fingerprint(request))
        return fail('operation_conflict', '同一操作号对应不同写入')
      if (!prior.published) return fail('edited', '原稿已经更新')
      return ok(prior.page)
    }
    const current = pageOf(target)
    if (base.entry !== undefined && base.entry !== current.revision.entry)
      return fail('different_entry', '作品、季或集不匹配')
    if (action === 'save') {
      for (const dep of request.dependencies ?? []) {
        if (!dep?.target || dep.target.project !== target.project)
          return fail('stale_inputs', '写作时用到的前文已有修改')
        const depPage = pageOf(dep.target)
        if (!dep.revision || depPage.revision.number !== dep.revision.number ||
            depPage.revision.project !== dep.revision.project ||
            depPage.revision.entry !== dep.revision.entry ||
            String(depPage.revision.season) !== String(dep.revision.season))
          return fail('stale_inputs', '写作时用到的前文已有修改')
      }
    }
    let text
    let restoredFrom
    let references = request.references ?? []
    if (action === 'restore') {
      const versions = history.get(targetKey(target)) ?? []
      const version = versions.find(item => item.number === request.from)
      if (!version) return fail('unknown', '没有找到这个版本')
      text = version.text
      restoredFrom = request.from
      references = version.references ?? []
    } else {
      text = request.text
    }
    if (base.number !== current.revision.number) {
      const candidate = {
        status:'candidate',
        revision:targetRevision(target, base.number),
        text,
        receipt:{ operation, target:clone(target), base:base.number, project_version:null, references:clone(references),
          ...(restoredFrom !== undefined ? { restored_from:restoredFrom } : {}) },
      }
      operations.set(operation, { target:clone(target), fingerprint:fingerprint(request), page:candidate, published:false })
      return fail('edited', '原稿已经更新')
    }
    projectVersion += 1
    const page = {
      status:'saved',
      revision:targetRevision(target, base.number + 1),
      text,
      receipt:{ operation, target:clone(target), base:base.number, project_version:projectVersion,
        ...(restoredFrom !== undefined ? { restored_from:restoredFrom } : {}),
        ...(references.length ? { references:clone(references) } : {}) },
    }
    pages.set(targetKey(target), page)
    const versions = history.get(targetKey(target)) ?? []
    versions.push({ number:base.number + 1, text, operation, references:clone(references) })
    history.set(targetKey(target), versions)
    operations.set(operation, { target:clone(target), fingerprint:fingerprint(request), page:clone(page), published:true })
    return ok(page)
  }

  async function shelf(request) {
    log.push(clone(request))
    if (request.action === 'read') return ok(pageOf(request.target))
    if (request.action === 'lookup') {
      const entry = operations.get(request.operation)
      if (!entry || !sameTarget(entry.target, request.target))
        return fail('unknown', '没有找到这个版本')
      return ok(entry.page)
    }
    if (request.action === 'save' || request.action === 'restore') return commit(request)
    throw new Error('unexpected shelf action ' + request.action)
  }
  shelf.log = log
  return shelf
}
