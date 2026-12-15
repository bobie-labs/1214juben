import { age, localDay, parseChart, sources } from '../sources/charts.mjs'
import { readPublicPage } from '../sources/public-page.mjs'

export async function refresh(archive, { load = readPublicPage, now = () => new Date(), force = false, signal } = {}) {
  const results = []
  for (const source of sources) {
    signal?.throwIfAborted()
    const { id, zone } = source
    const last = archive.last(id)
    const current = now()
    if (!force && last && !last.error && localDay(zone, new Date(last.instant)) === localDay(zone, current)
        && (!last.edition || age(localDay(zone, current), last.edition) < source.days)) {
      results.push({ id, result: 'already_checked' })
      continue
    }
    let page
    try {
      const html = await load(source.url,signal)
      signal?.throwIfAborted()
      page = parseChart(source, html, now())
    } catch (error) {
      signal?.throwIfAborted()
      const cause = error instanceof SyntaxError ? '榜单格式改变' : error.message.slice(0, 100)
      archive.record(id, now(), null, cause)
      results.push({ id, result: 'failed', cause })
      continue
    }
    const result = archive.record(id, now(), page)
    results.push({ id, result: page.rows.length ? result : 'no_chart', day: page.day, rows: page.rows.length })
  }
  return results
}

// 仅在同榜同一日期取最后一次观测。采集次数、播放量和上榜天数是三个不同概念。
export function observe(archive, market, at = new Date()) {
  return sources.filter(s => s.market === market).map(({ id, name, url, zone, days, scope }) => {
    const today = localDay(zone, at)
    const last = archive.last(id)
    const base = { id, name, scope, url, checked: last?.instant ?? null }
    if (!last) return { ...base, status: 'unchecked' }
    if (last.instant > at.toISOString()) return { ...base, status: 'clock_mismatch' }
    if (last.error) return { ...base, status: 'failed', cause: last.error }
    if (!last.edition) return { ...base, status: 'no_chart' }
    const day = last.edition
    if (age(today, day) >= days) return { ...base, day, status: 'stale' }
    const start = new Date(Date.parse(today) - 29 * 86400000).toISOString().slice(0, 10)
    const pages = archive.history(id, start, today)
    if (pages[0]?.digest !== last.digest) return { ...base, day, status: 'edition_reversed' }
    const recent = pages.filter(p => age(today, p.edition) < 7)
    const rows = pages[0].rows.map(row => {
      const seen7 = recent.filter(p => p.rows.some(r => r.id === row.id))
      const seen30 = pages.filter(p => p.rows.some(r => r.id === row.id))
      const comparisons = []
      for (const [days, seen] of [[7, seen7], [30, seen30]]) {
        const first = seen.at(-1)
        if (!first || first.edition === day) continue
        const from = { day: first.edition, rank: first.rows.find(r => r.id === row.id).rank }
        const same = comparisons.find(c => c.from.day === from.day && c.from.rank === from.rank)
        if (same) same.windows.push(days)
        else comparisons.push({ windows: [days], from, to: { day, rank: row.rank } })
      }
      return { ...row, seen7: seen7.length, seen30: seen30.length, comparisons }
    })
    return { ...base, status: 'current', day, version: last.digest, editions7: recent.length,
      editions30: pages.length, rows }
  })
}

export function evidence(archive, market, at) {
  const boards = observe(archive, market, at)
  const works = new Map()
  for (const board of boards) {
    for (const row of board.rows ?? []) {
      if (!works.has(row.id)) works.set(row.id, { id: row.id, title: row.title, tags: row.tags, ranks: [] })
      works.get(row.id).ranks.push({ board: board.id, rank: row.rank, seen7: row.seen7, seen30: row.seen30, comparisons: row.comparisons })
    }
  }
  return { boards: boards.map(({ rows, ...info }) => info), works: [...works.values()] }
}
