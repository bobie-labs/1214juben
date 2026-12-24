import { createHash } from 'node:crypto'

export const KNOWLEDGE_STATES = ['knows', 'misbelieves', 'unknown']
export const KNOWLEDGE_TEXT = { knows: '知道', misbelieves: '误信', unknown: '未知' }
export const FACT_KINDS = ['fact', 'character_claim', 'pending_evidence', 'audience']

const stateAlias = {
  知道: 'knows', 知情: 'knows', 误信: 'misbelieves', 误会: 'misbelieves',
  未知: 'unknown', 不知道: 'unknown', 不知: 'unknown',
}

function text(value, max, message, required = false) {
  if (value === undefined) {
    if (required) throw new RangeError(message)
    return undefined
  }
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max)
    throw new RangeError(message)
  if (!required && !value.trim()) return undefined
  return value
}

function knows(value) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 8) throw new RangeError('角色知情格式不完整。')
  return value.map(entry => {
    if (!entry || typeof entry !== 'object') throw new RangeError('角色知情格式不完整。')
    const who = text(entry.who, 40, '角色知情格式不完整。', true).trim()
    const state = stateAlias[entry.state] ?? entry.state
    if (!KNOWLEDGE_STATES.includes(state)) throw new RangeError('角色知情格式不完整。')
    const via = text(entry.via, 80, '角色知情来源过长。')
    return { who, state, ...(via?.trim() ? { via: via.trim() } : {}) }
  })
}

export function factKey(fact) {
  return createHash('sha256')
    .update(JSON.stringify([fact.about, fact.knowledge, fact.quote]))
    .digest('hex')
}

export function checkFact(entry, page) {
  const { about, knowledge, quote, alias, with: withWho, matter, change, audience, kind, speaker } = entry ?? {}
  if (kind !== undefined && !FACT_KINDS.includes(kind)) throw new RangeError('事实类别不完整。')
  const factKind = kind ?? 'fact'
  if (factKind === 'character_claim' && (typeof speaker !== 'string' || !speaker.trim() || speaker.length > 40))
    throw new RangeError('人物主张须写明谁在说。')
  if (typeof about !== 'string' || !about.trim() || about.length > 60 ||
      typeof knowledge !== 'string' || !knowledge.trim() || knowledge.length > 160 ||
      typeof quote !== 'string' || quote.trim().length < 2 || quote.length > 160 || !page.body.includes(quote))
    throw new RangeError('记忆中有一句无法在原稿找到，保留原文。')
  if (page.body.indexOf(quote) !== page.body.lastIndexOf(quote))
    throw new RangeError('这句在原稿里出现多次，无法定位。')
  const fact = {
    about,
    knowledge,
    quote,
    kind: factKind,
    line: page.body.slice(0, page.body.indexOf(quote)).split('\n').length,
  }
  const checked = {
    with: text(withWho, 60, '事实对象过长。'),
    matter: text(matter, 80, '事实事项过长。'),
    change: text(change, 160, '事实变化过长。'),
    audience: text(audience, 160, '观众知情过长。'),
    alias: text(alias, 40, '检索别称过长。'),
    knows: knows(entry?.knows),
    ...(factKind === 'character_claim' ? { speaker: speaker.trim() } : {}),
  }
  for (const [key, value] of Object.entries(checked))
    if (value !== undefined) fact[key] = value
  return fact
}

export function upTo(page, through) {
  return !through || page.season < through.season ||
    (page.season === through.season && page.episode <= through.episode)
}

export function applyCorrections(pages, corrections = []) {
  const byKey = new Map()
  for (const correction of corrections) {
    byKey.set(`${correction.season}\u0000${correction.episode}\u0000${correction.sourceKey}`, correction)
  }
  return pages.map(page => {
    if (!page.note || !Array.isArray(page.note.facts)) return page
    const facts = page.note.facts.flatMap(raw => {
      if (!raw || typeof raw !== 'object') return []
      const sourceKey = raw.sourceKey ?? factKey(raw)
      const correction = byKey.get(`${page.season}\u0000${page.episode}\u0000${sourceKey}`)
      if (correction?.decision === 'hidden') return []
      if (correction?.decision === 'corrected' && correction.fields) {
        const merged = { ...raw }
        for (const [key, value] of Object.entries(correction.fields)) {
          if (value === null || value === undefined) delete merged[key]
          else merged[key] = value
        }
        const kind = merged.kind ?? 'fact'
        if (kind !== 'character_claim') delete merged.speaker
        return [{ ...merged, kind, sourceKey, status: 'corrected', basis: correction.basis ?? '' }]
      }
      const kind = raw.kind ?? 'fact'
      const defaultStatus = kind === 'fact' ? 'confirmed' : 'unconfirmed'
      return [{
        ...raw, kind, sourceKey,
        status: correction?.decision === 'confirmed' ? 'confirmed' : defaultStatus,
        ...(correction?.decision === 'confirmed' && correction.basis ? { basis: correction.basis } : {}),
      }]
    })
    return { ...page, note: { ...page.note, facts } }
  })
}

export function viewFact(fact, page) {
  const kind = fact.kind ?? 'fact'
  const view = {
    id: fact.sourceKey ?? factKey(fact),
    season: page.season, episode: page.episode, revision: page.revision,
    line: fact.line, quote: fact.quote,
    about: fact.about, knowledge: fact.knowledge,
    kind,
    status: fact.status ?? (kind === 'fact' ? 'confirmed' : 'unconfirmed'),
    basis: fact.basis ?? '',
  }
  for (const key of ['with', 'matter', 'change', 'audience', 'alias', 'knows'])
    if (fact[key] !== undefined && fact[key] !== null) view[key] = fact[key]
  if (kind === 'character_claim' && fact.speaker) view.speaker = fact.speaker
  else delete view.speaker
  return view
}

function normalize(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
}

function matches(fact, terms) {
  if (!terms.length) return true
  const haystack = normalize([
    fact.about, fact.with, fact.matter, fact.change, fact.knowledge,
    fact.audience, fact.alias, fact.quote, fact.speaker,
    ...(fact.knows ?? []).flatMap(k => [k.who, k.state, KNOWLEDGE_TEXT[k.state], k.via]),
  ].filter(Boolean).join('\n'))
  return terms.every(term => haystack.includes(term))
}

export function searchLedger(pages, { query = '', through } = {}) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean)
  const rows = []
  for (const page of pages) {
    if (!upTo(page, through) || !page.note || !Array.isArray(page.note.facts)) continue
    for (const fact of page.note.facts) {
      if (!matches(fact, terms)) continue
      rows.push(viewFact(fact, page))
    }
  }
  rows.sort((a, b) => a.season - b.season || a.episode - b.episode || a.line - b.line)
  return rows.slice(0, 60)
}

export function knowledgeFor(fact, who) {
  const name = normalize(who).trim()
  const rows = (fact.knows ?? []).filter(k => normalize(k.who).trim() === name)
  if (!rows.length) return { who, state: 'unknown', via: '', explicit: false }
  const row = rows.find(k => k.state === 'knows') ?? rows.find(k => k.state === 'misbelieves') ?? rows[0]
  return { ...row, explicit: true }
}

export function statesOf(pages) {
  return pages.map(page => ({
    season: page.season,
    episode: page.episode,
    revision: page.revision,
    state: page.note ? 'confirmed' : 'unorganized',
  }))
}