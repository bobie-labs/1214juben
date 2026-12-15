export const docs = ['inspiration','brief','summary','outline']

export function pointer(id, season, part) {
  if (typeof part === 'number') return { project:id, season, episode:part }
  if (docs.includes(part)) return { project:id, season, document:part }
  if (part === 'world' || part === 'characters') return { project:id, document:part }
  throw new Error('没有找到要打开的稿件。')
}

export function selectBooks(books, { query = '', region = '', section = 'home' }) {
  const search = query.trim().normalize('NFKC').toLocaleLowerCase()
  return books.filter(({project, entries}) => {
    if (region && project.market !== region) return false
    if (!project.title.normalize('NFKC').toLocaleLowerCase().includes(search)) return false
    if (section === 'home' || section === 'all') return true
    return entries.some(item => section === 'episodes' ? item.episode : item.document === section)
  })
}

export function counts(books) {
  const result = { works: books.length, cn: 0, na: 0, episodes: 0, plans: 0, ideas: 0 }
  for (const { project, entries } of books) {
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
  const match = book.entries.find(t => section === 'episodes' ? t.episode : t.document === section)
  return match ?? book.entries[0] ?? { project: book.project.id, season: 1, document: 'inspiration' }
}

export function progressTitle(plan) {
  const {state,cursor,phase='write',level} = plan
  return state==='done'?'已交稿':state==='ended'?'已结束':state==='paused'?'已暂停':
    state==='interrupted'?'已中断':state==='stopping'?'正在停止…':
    phase==='sketch'?'正在构思铺垫和落点':
    phase==='scan'?'正在核对前文':phase==='judge'?'正在复核改法':phase==='repair'?'正在保存纠偏稿':
    phase==='restoring'?'正在恢复':
    level && phase!=='write'?'正在打磨':'正在写第 '+cursor+' 集'
}

// Ended plans fall back to the last saved page instead of pretending to run.
function resumeRank(plan) {
  if (plan.state==='running'||plan.state==='stopping') return 0
  if (plan.state==='paused'||plan.state==='interrupted') return 1
  if (plan.state==='done') return 2
  return -1
}
const resumeTime = plan => plan.state==='done'
  ? (plan.finished ?? plan.began ?? 0)
  : (plan.began ?? 0)

export function resumeCards(books, plans = []) {
  const byProject = new Map()
  for (const plan of plans) {
    if (!plan) continue
    const rank = resumeRank(plan)
    if (rank < 0) continue
    const list = byProject.get(plan.project)
    if (list) list.push(plan)
    else byProject.set(plan.project, [plan])
  }
  const cards = []
  books.forEach((book, index) => {
    const candidates = byProject.get(book.project.id)
    if (candidates) {
      const plan = [...candidates].sort((a,b) =>
        resumeRank(a)-resumeRank(b) || resumeTime(b)-resumeTime(a) || a.season-b.season)[0]
      cards.push({ book, plan, rank: resumeRank(plan), time: resumeTime(plan), index })
    } else if (book.entries.length) {
      cards.push({ book, entry: book.entries[0], rank: 3, time: 0, index })
    }
  })
  return cards.sort((a,b) => a.rank-b.rank || b.time-a.time || a.index-b.index)
}
