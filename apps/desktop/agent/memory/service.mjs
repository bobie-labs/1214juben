import { recall, search } from './recall.mjs'
import { checkedNote, organize } from './notes.mjs'
import { closingTail, closingText } from '../shots.mjs'

const location = p => ({project:p.project,season:p.season,episode:p.episode})
export function storyMemory(index, write) {
  async function context({ project, season, episode, prompt, recent, current, quotesOnly = false, olderChars = 0, closing: supplied, completeQuotes = false }) {
    const pages = await index.pages(project)
    const opening=season>1 && episode===1
    const previous=opening && !quotesOnly ? pages.findLast(p=>p.season===season-1) : undefined
    const last=!quotesOnly && opening ? previous : undefined
    const tail=previous && !completeQuotes ? closingTail(previous.body) : undefined
    const ending=previous ? closingText(previous.body) : ''
    const closing=supplied ?? (ending ? {season:previous.season,episode:previous.episode,text:ending} : undefined)
    const result = recall(pages,{season,episode,prompt,recent,current,quotesOnly,olderChars,completeQuotes,
      ...(closing?.text ? {closing} : {})})
    if (!result && (quotesOnly || !opening)) return
    const used=result?.used ?? []
    const memory=result?.memory ?? {}
    if (last) {
      if (!used.includes(last)) used.push(last)
      memory.closing=completeQuotes
        ? {season:last.season,episode:last.episode,revision:last.revision,text:ending}
        : {season:last.season,episode:last.episode,revision:last.revision,...tail}
    }
    await index.confirm(project,used)
    const dependencies=used.map(p=>({
      target:location(p),
      revision:{project,season:'s'+p.season,entry:'ep'+p.episode,number:p.revision},
      ...(p===last?{season_end:true}:{}),
    }))
    if (!quotesOnly && opening && !last) {
      memory.closing=null
      dependencies.push({target:{project,season:season-1,episode:1},
        revision:{project,season:'s'+(season-1),entry:'ep1',number:0},season_end:true})
    }
    return {memory,dependencies}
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
