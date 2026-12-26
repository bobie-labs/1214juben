import { randomUUID } from 'node:crypto'
import { currentSources } from '../writing.mjs'
import { manuscript, sameTarget } from '../../planning/material-plan-core.mjs'
import { authorityContext } from '../handoff-rules.mjs'

const keyOf = plan=>({project:plan.project,season:plan.season})
const absentNote = dep => dep?.target?.document==='inspiration' && dep.revision?.number===0

// Old records also listed an absent note as revision 0; that is not a second source.
export function mixedSources(plan, rows) {
  const own = (rows ?? []).filter(dep=>dep?.target?.project===plan.project &&
    dep.target.season===plan.season && dep.revision?.number>0)
  return own.some(dep=>dep.target.document==='inspiration') &&
    own.some(dep=>dep.target.document==='summary')
}

export function sameDependencies(recorded, current) {
  const compare = rows => JSON.stringify((rows ?? []).filter(dep=>!absentNote(dep)))
  return compare(recorded)===compare(current)
}

// Rust detects replay from the first operation; check every legacy edit first so partial batches keep RangeError.
export async function requireReplay(plan,read,dependencies,edits) {
  const invalid=()=>new RangeError('作者已有新修改，原计划不会覆盖。')
  const rows=Array.isArray(edits) ? edits : []
  if (!rows.length || rows.some(edit=>!edit?.target || typeof edit.operation!=='string' ||
      !edit.operation)) throw invalid()
  if (!mixedSources(plan,dependencies)) return
  for (const edit of rows) {
    const {target,operation}=edit
    let page
    try { page=await read({action:'lookup',target,operation}) }
    catch (error) {
      if (error?.code==='unknown') throw invalid()
      throw error
    }
    if (page?.receipt?.operation!==operation || !sameTarget(page.receipt.target,target) ||
        !Number.isSafeInteger(page.revision?.number) || page.revision.number<=0) throw invalid()
  }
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
export async function doCall(plan,store,credits,messages,authority) {
  const runtimeAuthority = authorityContext(authority?.authority)
  if (!runtimeAuthority) throw new RangeError('改稿调用缺少有效 handoff authority。')
  if (plan.pending?.returned) return store.get(plan.id,'receipt/'+plan.pending.operation).reply
  const operation=randomUUID()
  store.save(plan,{pending:{operation},message:null})
  let reply=''
  const result=await credits.write({operation,task:plan.id,slot:'primary',direct:true,
    authority:runtimeAuthority.authority, inputBoundary:runtimeAuthority.inputBoundary,
    outputBoundary:runtimeAuthority.outputBoundary,
    messages,maxTokens:5000},delta=>{reply+=delta})
  const row={operation,state:result.status,model:result.reported ?? result.requested,usage:result.usage,
    authority:runtimeAuthority,reply}
  const pending=result.status==='written' && reply ? {operation,returned:true} : null
  store.save(plan,{pending},{key:'receipt/'+operation,data:row})
  if (result.status!=='written') return
  return reply
}
