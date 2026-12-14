import { methods } from './methods.mjs'

// 先取最新决定，再核状态。不能过滤掉撤回记录后让旧版复活。
export function selectMethods({ market, task, query = '', experiment = false, blocked = [] }, items = methods) {
  const newest = new Map()
  for (const item of items) {
    const previous = newest.get(item.id)
    if (!previous || previous.version < item.version ||
        (previous.version === item.version && item.status === 'withdrawn')) newest.set(item.id, item)
  }
  const candidates = [...newest.values()].filter(item =>
    !blocked.includes(item.id) && item.markets.includes(market) && item.tasks.includes(task))
  const eligible = candidates.filter(item => item.status === 'published' ||
    (experiment && item.status === 'candidate'))
  const phrase = query.trim().toLowerCase()
  const score = item => {
    if (!phrase) return 1
    if ([item.title, item.technique, item.check, item.avoid].some(s => s.toLowerCase().includes(phrase))) return 10
    return item.topics.filter(topic => phrase.includes(topic)).length
  }
  return eligible.filter(score).sort((a, b) => score(b) - score(a)).slice(0, 3)
}
