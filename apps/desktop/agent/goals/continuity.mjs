import { randomUUID } from 'node:crypto'
import { afterWriting } from './step.mjs'
import { basics, doCall, readGroup, unableToCall } from './section.mjs'
import { applyExcerpts, parseReply } from './editing.mjs'
import { inspect, evidence, adjudicate } from './scene-check.mjs'

export const checking=plan=>['scan','judge','repair'].includes(plan.phase)
const changed='核对时有了新修改。这一段保留最新稿，续写按新稿走。'

// Include the new scenes, their immediate predecessors and relevant older shots.
// Only exact revisions still owned by this assignment are eligible for an edit.
async function frame({plan,read,memory}) {
  const {project,season,written}=plan
  const heads=await read({action:'episodes',project})
  const current=heads.filter(h=>h.target.season===season && h.target.episode<=plan.last)
    .sort((a,b)=>a.target.episode-b.target.episode)
  const owned=new Set(written)
  const fresh=new Set(written.slice(plan.checked ?? 0))
  const selected=new Set()
  const recent=[]
  for (const [index,page] of current.entries()) {
    if (!fresh.has(page.operation)) continue
    for (const item of current.slice(Math.max(0,index-2),index+1)) selected.add(item)
    recent.push(page.operation)
  }
  if (!recent.length) return
  if (memory && current.length>selected.size) {
    const pages=await read({action:'sources',project,operations:recent})
    const section=pages.map(p=>p.text).join('\n')
    const recalls=await memory.context({project,season,episode:plan.last+1,prompt:plan.prompt,
      current:section,recent:section})
    for (const hit of recalls?.memory?.sources ?? []) {
      if (hit.season!==season) continue
      const row=current.find(h=>h.target.episode===hit.episode)
      if (row) selected.add(row)
    }
  }
  const group=[],nearby=[]
  for (const item of current) {
    if (!selected.has(item)) continue
    const writable=owned.has(item.operation) && item.target.episode>=plan.start && item.target.episode<=plan.end
    if (writable) group.push(item)
    else nearby.push(item)
  }
  const settings=await basics(plan,read)
  const {inputs,material}=await readGroup(plan,read,settings,group,nearby)
  const dependencies=[...settings,...inputs]
  return {group,inputs,material,dependencies}
}

function submit(frame,edits) {
  const {group,inputs,material,dependencies}=frame
  const changes=applyExcerpts(edits,material.本次范围)
  const fixes=changes.map(({episode,text})=>{
    const index=group.findIndex(h=>h.target.episode===episode)
    const {target,revision:base}=inputs[index]
    const proof=edits.find(e=>e.episode===episode)
    return {episode,original:group[index].operation,source:proof.source,reason:proof.reason,
      edit:{target,operation:randomUUID(),base,replacement:{text}}}
  })
  return {dependencies,fixes}
}

async function saveChanges({plan,read,store},record) {
  const {dependencies,fixes}=record
  const edits=fixes.map(row=>row.edit)
  const result=await read({action:'revise',project:plan.project,edits,dependencies})
  if (result.length!==edits.length || result.some((r,n)=>r.operation!==edits[n].operation))
    throw new Error('修订尚未读回。')
  const written=[...plan.written]
  const corrections=[...(plan.corrections ?? [])]
  for (const {episode,original,edit,source,reason} of fixes) {
    written[written.indexOf(original)]=edit.operation
    corrections.push({episode,original,revised:edit.operation,source,reason})
  }
  complete(plan,store,{written,corrections})
}

function complete(plan,store,patch={}) {
  store.save(plan,{pending:null,message:null,checked:plan.saved,...afterWriting(plan),...patch})
}

export async function correct(env) {
  const {plan,store,credits,signal}=env
  const key='continuity/'+plan.saved
  const record=store.get(plan.id,key)
  const note=concern=>complete(plan,store,{concern})
  if (plan.phase==='repair') {
    if (signal.aborted) return
    try {return await saveChanges(env,record)}
    catch (error) {
      if (error instanceof RangeError) return note(changed)
      throw error
    }
  }
  const block=unableToCall(plan,credits)
  if (block) return store.save(plan,{state:'paused',pending:null,message:block})
  const group=await frame(env)
  if (signal.aborted) return
  if (!group || record && JSON.stringify(record.dependencies)!==JSON.stringify(group.dependencies)) return note(changed)
  const {material,dependencies}=group
  const scanning=plan.phase==='scan'
  const messages=scanning ? inspect(plan,material) : adjudicate(plan,material,record.edits)
  if (!record) store.save(plan,{}, {key,data:{dependencies}})
  const reply=await doCall(plan,store,credits,messages)
  if (!reply) return store.save(plan,{state:'paused',pending:null,message:'核对没有收到完整结果。已写的集已保存，继续会再核这一步。'})
  let next
  try {
    if (scanning) {
      const edits=evidence(reply,material)
      if (!edits.length) return complete(plan,store)
      next={dependencies,edits}
    } else {
      const verdict=parseReply(reply)
      if (typeof verdict?.conflict!=='boolean' || typeof verdict.keep!=='boolean' ||
          typeof verdict.reason!=='string' || !verdict.reason.trim()) throw new RangeError('复核缺少判断依据。')
      if (!verdict.conflict || !verdict.keep) return note('有一处改法未采用。'+verdict.reason.slice(0,1200))
      next=submit(group,record.edits)
    }
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof SyntaxError)) throw error
    return note('第 '+plan.last+' 集附近的改法没能核实，已保留原稿。')
  }
  store.save(plan,{pending:null,phase:scanning?'judge':'repair'},{key,data:next})
}

export async function correctionDiff(plan,read,index) {
  const change=Number.isSafeInteger(index) && plan.corrections?.[index]
  if (!change) throw new RangeError('请重新查看本次改动。')
  const target={project:plan.project,season:plan.season,episode:change.episode}
  const lookup=operation=>read({action:'lookup',target,operation})
  const before=await lookup(change.original),after=await lookup(change.revised)
  return {before:before.text,after:after.text,work:'依据「'+change.source+'」。'+change.reason}
}
