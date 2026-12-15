import { randomUUID } from 'node:crypto'
import { manuscript, currentSources } from '../writing.mjs'

const keyOf = plan=>({project:plan.project,season:plan.season})
const docKey = page => [page.project??'',page.season??'',page.document].join('\0')
const docRows = rows => (Array.isArray(rows) ? rows : [])
  .filter(dep=>dep?.target?.document)
  .map(({target,revision})=>({project:target.project,season:target.season??null,
    document:target.document,number:revision?.number}))
  .sort((a,b)=>docKey(a).localeCompare(docKey(b)))

export function mixedSources(plan, rows) {
  const own = (rows ?? []).filter(dep=>dep?.target?.project===plan.project &&
    dep.target.season===plan.season)
  return own.some(dep=>dep.target.document==='inspiration') &&
    own.some(dep=>dep.target.document==='summary' && dep.revision?.number>0)
}

export function sameBasics(dependencies, pages) {
  return JSON.stringify(docRows(dependencies))===JSON.stringify(docRows(pages))
}

export async function basics(plan,read) {
  const pages=[]
  for (const {target,revision} of await currentSources(keyOf(plan),read)) pages.push({target,revision})
  for (const part of ['characters','world','outline']) {
    const target=manuscript(keyOf(plan),part)
    const page=await read({action:'read',target})
    pages.push({target,revision:page.revision})
  }
  return pages
}

export async function readGroup(plan,read,baselines,group,nearby) {
  if (mixedSources(plan,baselines)) throw new RangeError('作者已有新修改，原计划不会覆盖。')
  const pages=await read({action:'sources',project:plan.project,operations:[...group,...nearby].map(p=>p.operation)})
  const inputs=pages.map(p=>({target:p.receipt.target,revision:p.revision}))
  const material={}
  for (const {target,revision} of baselines) {
    const page=await read({action:'read',target})
    if (page.revision.number!==revision.number) throw new RangeError('作者已有新修改，原计划不会覆盖。')
    if (page.text) material[target.document]=page.text
  }
  const all=pages.map(page=>({episode:page.receipt.target.episode,text:page.text}))
  return {inputs,material:{设定:material,本次范围:all.slice(0,group.length),前后参照:all.slice(group.length)}}
}

export async function balanceOf(credits, signal) {
  if (signal?.aborted) return
  const value = credits?.balance?.()
  if (!value || typeof value.then !== 'function') return value
  if (!signal) return value
  let stop
  const aborted = new Promise(resolve => signal.addEventListener('abort', stop = () => resolve(), {once:true}))
  try { return await Promise.race([value, aborted]) }
  finally { signal.removeEventListener('abort', stop) }
}

export async function unableToCall(plan,credits,signal) {
  if (plan.pending?.returned) return
  if (plan.pending) return '上次中断的回复尚未保存，已保留此前进度。请先核对最近用量，继续会重新提交未完成的这一步。'
  if (!credits?.write) return '编剧不在线，原稿可直接阅读。'
  const account=await balanceOf(credits,signal)
  if (signal?.aborted) return
  if (account.pending) return '上次用量待核实，已保留进度。'
  if (!account.balance) return '请先兑换积分。已完成的清单会保留。'
}

// Store the billed response before evaluating it. Reopening must never resubmit a completed call.
export async function doCall(plan,store,credits,messages) {
  if (plan.pending?.returned) return store.get(plan.id,'receipt/'+plan.pending.operation).reply
  const operation=randomUUID()
  store.save(plan,{pending:{operation},message:null})
  let reply=''
  const result=await credits.write({operation,task:plan.id,slot:'primary',direct:true,
    messages,maxTokens:5000},delta=>{reply+=delta})
  const row={operation,state:result.status,model:result.reported ?? result.requested,usage:result.usage,reply}
  const pending=result.status==='written' && reply ? {operation,returned:true} : null
  store.save(plan,{pending},{key:'receipt/'+operation,data:row})
  if (result.status!=='written') return
  return reply
}
