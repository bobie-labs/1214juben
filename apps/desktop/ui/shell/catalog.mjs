export const docs = ['inspiration','brief','summary','outline']

export const seriesDocs = ['world','characters','map']

export function pointer(id, season, part) {
  if (typeof part === 'number') return { project:id, season, episode:part }
  if (docs.includes(part)) return { project:id, season, document:part }
  if (seriesDocs.includes(part)) return { project:id, document:part }
  throw new Error('没有找到要打开的稿件。')
}

export function selectBooks(books, { query = '', region = '', section = 'home' }) {
  const search = query.trim().normalize('NFKC').toLocaleLowerCase()
  return books.filter(book => {
    if (book.damaged) return false
    const {project, entries} = book
    if (region && project.market !== region) return false
    if (!project.title.normalize('NFKC').toLocaleLowerCase().includes(search)) return false
    if (section === 'home' || section === 'all') return true
    return entries.some(item => section === 'episodes' ? item.episode : item.document === section)
  })
}

export function damagedBooks(books) {
  return books.filter(book => book.damaged)
}

export function counts(books) {
  const good = books.filter(book => !book.damaged)
  const result = { works: good.length, cn: 0, na: 0, episodes: 0, plans: 0, ideas: 0 }
  for (const { project, entries } of good) {
    result[project.market === 'CN' ? 'cn' : 'na']++
    for (const entry of entries) {
      if (entry.episode) result.episodes++
      if (entry.document === 'outline') result.plans++
      if (entry.document === 'inspiration') result.ideas++
    }
  }
  return result
}

export function destination(book, section) {
  if (book.damaged) throw new Error('这部作品的清单损坏，暂时无法打开。')
  const match = book.entries.find(t => section === 'episodes' ? t.episode : t.document === section)
  return match ?? book.entries[0] ?? { project: book.project.id, season: 1, document: 'inspiration' }
}

export function progressTitle(plan) {
  const {state,cursor,phase='write',level} = plan
  return state==='done'?'已交稿':state==='ended'?'已结束':state==='paused'?'已暂停':
    state==='interrupted'?'已中断':state==='stopping'?'正在停止…':
    phase==='restoring'?'正在恢复':
    plan.onlyPolish && level && phase!=='write'?'正在打磨':'正在写第 '+cursor+' 集'
}

// Ended plans fall back to the last saved page instead of pretending to run.
function activeRank(plan) {
  if (plan.state==='running'||plan.state==='stopping') return 0
  if (plan.state==='paused'||plan.state==='interrupted') return 1
  return -1
}
const activeTime = plan => plan.began ?? 0
const doneTime = plan => plan.finished ?? 0

export function resumeCards(books, plans = []) {
  const good = books.filter(book => !book.damaged)
  const targets = new Map(good.map((book,index)=>[book.project.id,{book,index}]))
  const active = new Set()
  const done = new Map()
  const cards = []
  for (const plan of plans) {
    if (!plan || !targets.has(plan.project)) continue
    const rank = activeRank(plan)
    if (rank >= 0) {
      active.add(plan.project)
      const {book,index} = targets.get(plan.project)
      cards.push({book, plan, rank, time: activeTime(plan), index})
    } else if (plan.state==='done') {
      const current = done.get(plan.project)
      if (!current || doneTime(plan) > doneTime(current)) done.set(plan.project, plan)
    }
  }
  for (const [id, {book,index}] of targets) {
    if (active.has(id)) continue
    const entry = book.entries?.[0]
    const saved = entry ? {book, entry, rank: 2, time: book.updated_ms ?? 0, index} : null
    const finished = done.get(id)
    const completed = finished ? {book, plan: finished, rank: 2, time: doneTime(finished), index} : null
    if (saved && completed) cards.push(completed.time >= saved.time ? completed : saved)
    else if (saved) cards.push(saved)
    else if (completed) cards.push(completed)
  }
  return cards.sort((a,b) => a.rank-b.rank || b.time-a.time || a.index-b.index ||
    (a.plan?.season ?? 0)-(b.plan?.season ?? 0))
}
