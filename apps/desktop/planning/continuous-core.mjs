import { entryLabel, referenceLabel, referenceState } from './impact-core.mjs'
import { episodeEntries, episodeEntryAt, parseEpisodeBody } from './episode-plan-core.mjs'

const positive = value => Number.isSafeInteger(value) && value > 0

export function seasonPlanEntries(doc, season) {
  if (!doc?.entries?.length || !positive(season)) return []
  return episodeEntries(doc, season).sort((a, b) => a.position.episode - b.position.episode)
}

// A season uses its adopted map for continuous writing once it contains any episode arrangement.
// Old works without episode outlines keep the author's prompt-driven continuous path.
export function seasonUsesPlan(doc, season) {
  return seasonPlanEntries(doc, season).length > 0
}

export function episodePlanGap(doc, season, episode) {
  if (!positive(season) || !positive(episode)) return { gap:true, reason:'invalid' }
  const entry = episodeEntryAt(doc, season, episode)
  if (!entry) return { gap:true, reason:'missing' }
  if (!parseEpisodeBody(entry.body)) return { gap:true, reason:'invalid' }
  return { gap:false, entry }
}

function numbersText(numbers) {
  const parts = []
  for (let i = 0; i < numbers.length; i++) {
    let end = i
    while (end + 1 < numbers.length && numbers[end + 1] === numbers[end] + 1) end++
    parts.push(end - i >= 2 ? `${numbers[i]}–${numbers[end]}` : numbers.slice(i, end + 1).join('、'))
    i = end
  }
  return parts.join('、')
}

export function mapRangeHint(doc, season) {
  const episodes = [...new Set(seasonPlanEntries(doc, season).map(entry => entry.position.episode))]
  if (!episodes.length) return '本季故事地图还没有已采用集纲；单集手写、单写仍可进行，连写按你的要求逐集落笔。'
  const gaps = []
  for (let i = 0; i + 1 < episodes.length; i++) {
    const from = episodes[i] + 1, to = episodes[i + 1] - 1
    if (from > to) continue
    gaps.push(from === to ? `${from}` : `${from}–${to}`)
  }
  const gapText = gaps.length
    ? `中间缺第 ${gaps.join('、')} 集安排，连写会在缺集处停下，补纲或手写后可继续。`
    : '可按已采用集纲逐集连写，已写稿会保留。'
  return `故事地图本季已采用集纲：第 ${numbersText(episodes)} 集；${gapText}`
}

function pushUnique(list, value) {
  if (value && !list.includes(value)) list.push(value)
}

// Which adopted arrangements or written episodes cite a story-map entry whose meaning changed.
export function reviewRequired(doc, season, heads = [], { start, end } = {}) {
  if (!doc?.entries?.length || !positive(season)) return []
  const from = positive(start) ? start : 1
  const to = positive(end) ? end : Number.MAX_SAFE_INTEGER
  const inRange = episode => episode >= from && episode <= to
  const byId = new Map(doc.entries.map(entry => [entry.id, entry]))
  const items = []
  for (const entry of seasonPlanEntries(doc, season)) {
    if (!inRange(entry.position.episode)) continue
    const stale = []
    for (const dep of entry.dependencies) {
      const target = dep?.target
      if (!target?.entry || target.project !== doc.project) continue
      const cited = byId.get(target.entry) ?? null
      if (!referenceState({ revision:dep.revision }, cited).stale) continue
      pushUnique(stale, cited ? entryLabel(cited) : referenceLabel(dep, doc))
    }
    if (stale.length) items.push({ kind:'plan', episode:entry.position.episode, label:entryLabel(entry), entries:stale })
  }
  const seen = new Set()
  for (const head of heads) {
    const target = head?.target
    if (!target || target.project !== doc.project || target.season !== season ||
        !positive(target.episode) || !inRange(target.episode) || seen.has(target.episode)) continue
    const stale = []
    for (const reference of Array.isArray(head.references) ? head.references : []) {
      const cite = reference?.target
      if (!cite?.entry || cite.project !== doc.project) continue
      const cited = byId.get(cite.entry) ?? null
      if (!referenceState(reference, cited).stale) continue
      pushUnique(stale, cited ? entryLabel(cited) : referenceLabel(reference, doc))
    }
    if (stale.length) {
      seen.add(target.episode)
      items.push({ kind:'manuscript', episode:target.episode, label:`第 ${season} 季第 ${target.episode} 集正式稿`, entries:stale })
    }
  }
  return items.sort((a, b) => a.episode - b.episode || (a.kind === 'plan' ? -1 : 1))
}