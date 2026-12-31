import { shelfFailure } from '../../ops/preview/shelf.mjs'
import { createHash } from 'node:crypto'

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
  const isManuscript = target => Boolean(target) &&
    !['inspiration','brief','handoff','writing_session','author_handoff','map','facts'].includes(target.document)
  const latestManuscript = project => {
    let latest = null
    for (const page of pages.values()) {
      if (page.status !== 'saved' || !page.receipt?.target || page.receipt.target.project !== project ||
          !isManuscript(page.receipt.target)) continue
      if (!latest || page.receipt.project_version > latest.project_version) latest = page.receipt
    }
    return latest
  }
  const inputsStale = (project, dependencies) => (dependencies ?? []).some(dep => {
    if (!dep?.target || dep.target.project !== project) return true
    const current = pageOf(dep.target).revision
    return !dep.revision || current.number !== dep.revision.number ||
      current.project !== dep.revision.project || current.entry !== dep.revision.entry ||
      String(current.season) !== String(dep.revision.season)
  })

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

  async function revise(request) {
    const { project, edits, basis } = request
    const dependencies = request.dependencies ?? []
    if (!Array.isArray(edits) || edits.length === 0) return fail('empty', '没有改动')
    const replay = operations.has(edits[0]?.operation)
    if (!replay) {
      if (basis !== undefined && latestManuscript(project)?.operation !== basis)
        return fail('stale_inputs', '作品已有更新，整组未覆盖')
      if (inputsStale(project, dependencies)) return fail('stale_inputs', '创作依据已有更新')
    }
    const seenTargets = new Set()
    const seenOps = new Set()
    const prepared = []
    for (const edit of edits) {
      const { target, operation, base, replacement } = edit ?? {}
      if (!target || target.project !== project || !isManuscript(target) ||
          (basis === undefined && target.episode === undefined) ||
          !base || typeof base !== 'object' || !Number.isSafeInteger(base.number) || base.number === 0 ||
          seenTargets.has(targetKey(target)))
        return fail('different_entry', '作品、季或集不匹配')
      seenTargets.add(targetKey(target))
      if (seenOps.has(operation) || operations.has(operation) !== replay)
        return fail('operation_conflict', '同一操作号对应不同写入')
      seenOps.add(operation)
      const key = targetKey(target)
      const current = pageOf(target)
      if (base.entry !== undefined && base.entry !== current.revision.entry)
        return fail('different_entry', '作品、季或集不匹配')
      const versions = history.get(key) ?? []
      let text, restoredFrom
      if (replacement && typeof replacement === 'object' && 'restore' in replacement) {
        const version = versions.find(item => item.number === replacement.restore)
        if (!version) return fail('unknown', '没有找到这个版本')
        text = version.text
        restoredFrom = replacement.restore
      } else if (replacement && typeof replacement === 'object' && typeof replacement.text === 'string') {
        text = replacement.text
      } else return fail('format', '改稿内容不完整')
      if (!text.trim()) return fail('empty', '没有用空白覆盖正文')
      const print = JSON.stringify({ key: targetKey(target), base: base.number, text,
        restored: restoredFrom ?? null })
      if (operations.has(operation)) {
        const prior = operations.get(operation)
        if (!prior.published || prior.revise !== true || prior.fingerprint !== print)
          return fail('operation_conflict', '同一操作号对应不同写入')
        prepared.push({ receipt: prior.receipt })
        continue
      }
      if (current.revision.number !== base.number)
        return fail('stale_inputs', '其中一页已有改动，整组均未覆盖')
      if (current.status === 'saved' && current.text === text)
        return fail('unchanged', '没有变动的页不应重复存版')
      prepared.push({ target: clone(target), operation, base: base.number, text, restoredFrom, print })
    }
    for (const item of prepared) {
      if (item.receipt) continue
      projectVersion += 1
      const page = {
        status: 'saved',
        revision: targetRevision(item.target, item.base + 1),
        text: item.text,
        receipt: { operation: item.operation, target: item.target, base: item.base,
          project_version: projectVersion,
          ...(item.restoredFrom !== undefined ? { restored_from: item.restoredFrom } : {}) },
      }
      pages.set(targetKey(item.target), page)
      const versions = history.get(targetKey(item.target)) ?? []
      versions.push({ number: item.base + 1, text: item.text, operation: item.operation, references: [] })
      history.set(targetKey(item.target), versions)
      operations.set(item.operation, { target: clone(item.target), revise: true, fingerprint: item.print,
        page: clone(page), receipt: clone(page.receipt), published: true })
      item.receipt = page.receipt
    }
    return ok(prepared.map(item => item.receipt))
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
    if (request.action === 'history') {
      return ok((history.get(targetKey(request.target)) ?? []).map(item => ({
        operation:item.operation, base:item.number - 1,
      })))
    }
    if (request.action === 'canonical_sha256') {
      return ok(createHash('sha256').update(JSON.stringify(request.value)).digest('hex'))
    }
    if (request.action === 'episodes')
      return ok([...pages.values()].filter(page => page.status === 'saved' &&
        page.receipt?.target?.project === request.project && page.receipt.target.episode !== undefined)
        .map(page => ({
          base:page.receipt.base,
          operation:page.receipt.operation,
          project_version:page.receipt.project_version,
          restored_from:page.receipt.restored_from ?? null,
          sha256:page.receipt.sha256,
          target:clone(page.receipt.target),
        })))
    if (request.action === 'manuscripts')
      return ok([...pages.values()].filter(page => page.status === 'saved' &&
          page.receipt?.target?.project === request.project && isManuscript(page.receipt.target))
        .sort((a, b) => b.receipt.project_version - a.receipt.project_version)
        .map(page => page.receipt))
    if (request.action === 'sources') {
      const found = []
      for (const operation of request.operations ?? []) {
        const page = [...pages.values()].find(candidate =>
          candidate.receipt?.operation === operation && candidate.receipt.target?.project === request.project)
        if (!page) return fail('stale_inputs', '所选版本已不是当前正式稿')
        found.push(page)
      }
      return ok(found)
    }
    if (request.action === 'revise') return revise(request)
    if (request.action === 'save' || request.action === 'restore') return commit(request)
    throw new Error('unexpected shelf action ' + request.action)
  }
  shelf.log = log
  return shelf
}
