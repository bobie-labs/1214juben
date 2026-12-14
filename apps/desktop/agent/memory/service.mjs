import { recall, search } from './recall.mjs'
import { checkedNote, organize } from './notes.mjs'

const location = p => ({project:p.project,season:p.season,episode:p.episode})
export function storyMemory(index, write) {
  async function context({ project, season, episode, prompt, recent, current }) {
    const pages = await index.pages(project)
    const result = recall(pages,{season,episode,prompt,recent,current})
    if (!result) return
    await index.confirm(project,result.used)
    return {
      memory:result.memory,
      dependencies:result.used.map(p=>({
        target:location(p),
        revision:{project,season:'s'+p.season,entry:'ep'+p.episode,number:p.revision},
      })),
    }
  }

  async function lookup({ project, query = '', operations, operation },signal) {
    if (typeof query!=='string' || query.length>240) throw new RangeError('请缩短检索词。')
    const pages = await index.pages(project)
    const work = pages.filter(p=>!p.note).slice(0,4)
    if (operations !== undefined) {
      if (!write || !work.length || JSON.stringify(operations)!==JSON.stringify(work.map(p=>p.operation)))
        throw new RangeError('稿件有更新，请重新核对整理范围。')
      await index.confirm(project,work)
      const result = await organize({index,project,batch:work,write,signal,operation})
      return {status:result.status, count:result.count, usage:result.usage, message:result.message}
    }
    const hits = search(pages,query)
    const selected = hits.map(h=>pages.find(p=>p.season===h.season && p.episode===h.episode))
    await index.confirm(project,selected)
    return { hits, total:pages.length, organized:pages.filter(p=>p.note).length,
      work:write ? work.map(p=>({...location(p),operation:p.operation})) : [] }
  }
  async function remember(project,entries) {
    const pages=await index.pages(project)
    const notes=[]
    for (const entry of entries) {
      const page=pages.find(p=>p.operation===entry.operation)
      if (!page || page.note) continue
      try { notes.push(checkedNote(entry,page,true)) }
      catch (e) {
        // An ambiguous quote leaves this episode available for manual organization.
        if (!(e instanceof RangeError)) throw e
      }
    }
    if (notes.length) index.store(project,notes)
  }
  return {context,lookup,remember}
}
