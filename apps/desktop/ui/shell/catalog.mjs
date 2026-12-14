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
