import { localDay } from '../sources/charts.mjs'
import { seasonProfile, detailURL } from '../sources/season.mjs'
import { readPublicPage } from '../sources/public-page.mjs'
import { evidence, refresh } from './observations.mjs'
import { submission, updateNotices } from '../policy/watch.mjs'

const chinaDay = at=>localDay('Asia/Shanghai',at)
const key = id=>'season/'+id
const featured = work=>work.ranks.some(r=>r.rank<=3)

export function briefing(archive,market,at=new Date()) {
  const sample=evidence(archive,market,at)
  if (market!=='CN') return sample
  const day=chinaDay(at)
  for (const work of sample.works) {
    if (!featured(work)) continue
    const board=key(work.id)
    const last=archive.last(board)
    if (!last?.edition || last.edition!==day || last.instant>at.toISOString()) continue
    const [entry]=archive.history(board,day,day)
    const detail=entry?.rows[0]
    if (entry?.digest===last.digest && detail?.title===work.title && detail.url===detailURL(work.id))
      work.detail={...detail,version:entry.digest,checked:entry.instant}
  }
  return sample
}

export async function collect(archive,options={}) {
  const {load=readPublicPage,now=()=>new Date(),force=false,signal}=options
  const result=await refresh(archive,options)
  const {works}=evidence(archive,'CN',now())
  for (const work of works.filter(featured)) {
    signal?.throwIfAborted()
    const id=key(work.id)
    const last=archive.last(id)
    const day=chinaDay(now())
    if (!force && last?.edition===day) continue
    let detail
    try {
      detail=seasonProfile(work,await load(detailURL(work.id),signal))
    } catch (error) {
      signal?.throwIfAborted()
      const cause=error.code ?? (error instanceof SyntaxError ? '分季格式改变' : error.message.slice(0,100))
      archive.record(id,now(),null,cause)
      result.push({id,result:'failed',cause})
      continue
    }
    signal?.throwIfAborted()
    const state=archive.record(id,now(),{day,rows:[detail]})
    result.push({id,result:state})
  }
  return result
}

// One refresh per open workstation. Triggers check the archive before making a request.
export function dailyDesk(archive,{now=()=>new Date(),load}={}) {
  const stop = new AbortController()
  let active, problem
  function update(force=false) {
    if (stop.signal.aborted || active) return active
    problem=undefined
    const options={now,load,force,signal:stop.signal}
    active=collect(archive,options).then(()=>updateNotices(archive,options)).catch(e=>{
      if (!stop.signal.aborted) {
        problem='市场资料暂时无法更新。仍可继续写作。'
        console.warn(problem,e.code ?? e.name)
      }
    }).finally(()=>{ active=undefined })
    return active
  }
  const pulse=setInterval(update,3600000)
  pulse.unref()
  update()
  function sample(market) {
    try { return briefing(archive,market,now()) }
    catch (error) {
      if (!(error instanceof SyntaxError || error.code==='ERR_SQLITE_ERROR')) throw error
      problem='本机市场资料无法读取。可以先从自己的想法开始。'
      console.warn(problem,error.code ?? error.name)
      return undefined
    }
  }
  return {
    update, sample,
    view() {
      const markets=['CN','NA','EN'].map(region=>{
        const market=sample(region)
        if (!market) return
        try { market.guidance=submission(archive,region,now()) }
        catch (error) {
          if (!(error instanceof SyntaxError || error.code==='ERR_SQLITE_ERROR')) throw error
          market.guidance={problem:'本机投稿资料无法读取。请重新检查更新。'}
        }
        return market
      })
      return { updating:Boolean(active),problem,markets:markets.every(Boolean) ? markets : undefined }
    },
    async close() {
      clearInterval(pulse)
      stop.abort()
      await active
    },
  }
}
