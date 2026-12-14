import { age, localDay, parseChart, sources } from '../sources/charts.mjs'

async function readPublicPage(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) })
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
    await response.body?.cancel()
    throw new Error('HTTP ' + response.status)
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 2_000_000) throw new Error('页面过大')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function refresh(archive, { load = readPublicPage, now = () => new Date(), force = false } = {}) {
  const results = []
  for (const source of sources) {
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
      const html = await load(source.url)
      page = parseChart(source, html, now())
    } catch (error) {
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
      const appearances = group => group.filter(p => p.rows.some(r => r.id === row.id)).length
      return { ...row, seen7: appearances(recent), seen30: appearances(pages) }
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
      works.get(row.id).ranks.push({ board: board.id, rank: row.rank, seen7: row.seen7, seen30: row.seen30 })
    }
  }
  return { boards: boards.map(({ rows, ...info }) => info), works: [...works.values()] }
}
