import { recall, search } from './recall.mjs'
import { checkedNote, organize } from './notes.mjs'
import { closingTail, closingText } from '../shots.mjs'
import {
  applyCorrections, checkFact, factKey, searchLedger, statesOf, upTo, viewFact,
} from './ledger.mjs'

const location = p => ({ project: p.project, season: p.season, episode: p.episode })

function throughValue(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || !Number.isInteger(value.season) || value.season < 1 ||
      !Number.isInteger(value.episode) || value.episode < 1)
    throw new RangeError('取证范围不完整。')
  return { season: value.season, episode: value.episode }
}

export function storyMemory(index, write) {
  async function currentPages(project) {
    const pages = await index.pages(project)
    return applyCorrections(pages, index.corrections ? await index.corrections(project) : [])
  }

  async function context({ project, season, episode, prompt, recent, current, quotesOnly = false, olderChars = 0, closing: supplied, completeQuotes = false, upstream = [] }) {
    const pages = await currentPages(project)
    const explicit = upstream.flatMap(source=>{
      const page = pages.find(p=>p.season===source.season && p.episode===source.episode)
      return page?.body.trim() ? [page] : []
    })
    const explicitOperations = new Set(explicit.map(p=>p.operation))
    const opening = season > 1 && episode === 1
    const previous = opening && !quotesOnly ? pages.findLast(p => p.season === season - 1) : undefined
    const last = !quotesOnly && opening ? previous : undefined
    const tail = previous && !completeQuotes ? closingTail(previous.body) : undefined
    const ending = previous ? closingText(previous.body) : ''
    const closing = supplied ?? (ending ? { season: previous.season, episode: previous.episode, text: ending } : undefined)
    const result = recall(pages, { season, episode, prompt, recent, current, quotesOnly, olderChars, completeQuotes, explicitOperations,
      ...(closing?.text ? { closing } : {}) })
    if (!result && !explicit.length && (quotesOnly || !opening)) return
    const used = [...new Set([...explicit, ...(result?.used ?? []), ...(last ? [last] : [])])]
    const memory = result?.memory ?? {}
    if (last) {
      const position = { season:last.season, episode:last.episode, revision:last.revision }
      memory.closing = explicitOperations.has(last.operation) ? { ...position, fromPlan:true }
        : { ...position, ...(completeQuotes ? { text:ending } : tail) }
    }
    const confirmed = await index.confirm(project, used)
    const fromText = explicit.map((page,offset)=>({
      season:page.season, episode:page.episode, revision:page.revision, text:confirmed[offset].text,
    }))
    const dependencies = used.map(p => ({
      target: location(p),
      revision: { project, season: 's' + p.season, entry: 'ep' + p.episode, number: p.revision },
      ...(p === last ? { season_end: true } : {}),
    }))
    if (!quotesOnly && opening && !last) {
      memory.closing = null
      dependencies.push({ target: { project, season: season - 1, episode: 1 },
        revision: { project, season: 's' + (season - 1), entry: 'ep1', number: 0 }, season_end: true })
    }
    return { memory, dependencies, ...(fromText.length ? { fromText } : {}) }
  }

  async function lookup({ project, query = '', operations, operation, through }, signal) {
    if (typeof query !== 'string' || query.length > 240) throw new RangeError('请缩短检索词。')
    const scope = throughValue(through)
    const all = await currentPages(project)
    const pages = scope ? all.filter(p => upTo(p, scope)) : all
    const work = pages.filter(p => !p.note).slice(0, 4)
    if (operations !== undefined) {
      if (!write || !work.length || JSON.stringify(operations) !== JSON.stringify(work.map(p => p.operation)))
        throw new RangeError('稿件有更新，请重新核对整理范围。')
      await index.confirm(project, work)
      const result = await organize({ index, project, batch: work, write, signal, operation })
      return { status: result.status, count: result.count, usage: result.usage, message: result.message }
    }
    const hits = search(pages, query)
    const facts = searchLedger(pages, { query, through: scope })
    const touched = new Map()
    for (const hit of hits) {
      const page = pages.find(p => p.season === hit.season && p.episode === hit.episode)
      if (page) touched.set(page.operation, page)
    }
    for (const fact of facts)
      for (const page of pages)
        if (page.season === fact.season && page.episode === fact.episode) touched.set(page.operation, page)
    await index.confirm(project, [...touched.values()])
    return {
      hits, total: all.length, organized: all.filter(p => p.note).length,
      work: write ? work.map(p => ({ ...location(p), operation: p.operation })) : [],
      facts, states: statesOf(pages), scope: scope ?? null,
    }
  }

  async function remember(project, entries) {
    const pages = await index.pages(project)
    const notes = []
    for (const entry of entries) {
      const page = pages.find(p => p.operation === entry.operation)
      if (!page || page.note) continue
      try { notes.push(checkedNote(entry, page, true)) }
      catch (e) {
        // An ambiguous quote leaves this episode available for manual organization.
        if (!(e instanceof RangeError)) throw e
      }
    }
    if (notes.length) index.store(project, notes)
  }

  async function correct(project, input) {
    const season = input.season
    const episode = input.episode
    if (!Number.isInteger(season) || season < 1 || !Number.isInteger(episode) || episode < 1)
      throw new RangeError('纠正范围不完整。')
    if (typeof input.sourceKey !== 'string' || !/^[a-f0-9]{64}$/.test(input.sourceKey))
      throw new RangeError('这条事实编号不完整。')
    if (!['default', 'confirmed', 'corrected', 'hidden'].includes(input.decision))
      throw new RangeError('纠正方式不完整。')
    const pages = await index.pages(project)
    const page = pages.find(p => p.season === season && p.episode === episode)
    if (!page) throw new RangeError('找不到这一集的当前原文。')
    if (input.revision != null && input.revision !== page.revision)
      throw new RangeError('这一集刚有新修订，请重新查找后再纠正。')
    if (!page.note || !Array.isArray(page.note.facts))
      throw new RangeError('这集事实尚未整理或原稿已更新，请重新整理后再纠正。')
    const raw = page.note.facts.find(f => factKey(f) === input.sourceKey)
    if (!raw) throw new RangeError('这条事实已随原稿或整理结果更新，请重新查找。')
    if (input.decision === 'default') {
      await index.deleteCorrection(project, { season, episode, sourceKey: input.sourceKey })
      return { ok: true, cleared: true }
    }
    const basis = input.basis == null ? '' : String(input.basis).trim()
    if (basis.length > 240) throw new RangeError('作者依据请控制在240字内。')
    let fields
    if (input.decision === 'corrected') {
      const changes = input.fields && typeof input.fields === 'object' ? input.fields : {}
      const checked = checkFact({ ...raw, ...changes, quote: raw.quote }, page)
      fields = {}
      for (const key of ['about', 'with', 'matter', 'change', 'knowledge', 'audience', 'alias', 'knows', 'kind', 'speaker'])
        fields[key] = checked[key] ?? null
    }
    await index.setCorrection(project, {
      season, episode, sourceKey: input.sourceKey, decision: input.decision, fields, basis,
    })
    const decorated = applyCorrections([page], await index.corrections(project))[0]
    const fact = decorated.note.facts.find(f => f.sourceKey === input.sourceKey)
    return { ok: true, fact: fact ? viewFact(fact, decorated) : null, hidden: !fact }
  }

  async function rebuild(project) {
    const pages = await index.rebuild(project)
    const decorated = applyCorrections(pages, index.corrections ? await index.corrections(project) : [])
    return {
      status: 'rebuilt', total: pages.length,
      organized: pages.filter(p => p.note).length,
      states: statesOf(decorated),
    }
  }

  return { context, lookup, remember, correct, rebuild }
}
