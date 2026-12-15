import { createHash, randomUUID } from 'node:crypto'
import { afterWriting } from './step.mjs'
import { basics, doCall, readGroup, unableToCall } from './section.mjs'
import { applyExcerpts, parseReply } from './editing.mjs'
import { inspect, evidence, adjudicate, sceneNotes } from './scene-check.mjs'
import { closingTail, closingText, uncoveredText } from '../shots.mjs'

export const checking=plan=>['scan','judge','repair'].includes(plan.phase)
const changed='核对时有了新修改。这一段保留最新稿，续写按新稿走。'
const unlocated='上次核对的版本已无法定位，保留原稿。'
const olderLimits={pages:4,chars:600,budget:1800}

const sameTarget=(a,b)=>a?.project===b?.project && a?.season===b?.season &&
  a?.episode===b?.episode && a?.document===b?.document

// A proposed edit makes its episode's fresh notes unconfirmed; other episodes' notes remain independent.
function independentNotes(notes,changes,collect=[]) {
  const rows=Array.isArray(changes) ? changes : []
  const episodes=new Set(rows.map(row=>row?.episode))
  const changed=new Set(rows.map(row=>row?.original).filter(Boolean))
  for (const page of collect ?? [])
    if (episodes.has(page?.target?.episode)) changed.add(page.operation)
  return Array.isArray(notes) ? notes.filter(entry=>!changed.has(entry?.operation)) : []
}

// The frozen commission stands only while every page the plan adopted is still its current revision.
function stillOwned(plan,heads) {
  const current=new Set(heads.filter(h=>h.target.season===plan.season).map(h=>h.operation))
  return (plan.written ?? []).every(op=>current.has(op))
}

// Include the new scenes, their immediate predecessors and relevant older shots.
// Only exact revisions still owned by this assignment are eligible for an edit.
async function frame({plan,read,memory}) {
  const {project,season,written}=plan
  // One read fixes the total head and all episode heads to the same version.
  const manuscripts=await read({action:'manuscripts',project})
  const basis=manuscripts[0]?.operation
  const heads=manuscripts.filter(h=>h.target?.episode!==undefined)
  const current=heads.filter(h=>h.target.season===season && h.target.episode<=plan.last)
    .sort((a,b)=>a.target.episode-b.target.episode)
  const owned=new Set(written)
  const fresh=new Set(written.slice(plan.checked ?? 0))
  const writable=item=>owned.has(item.operation) && item.target.episode>=plan.start && item.target.episode<=plan.end
  const selected=new Set()
  const recent=[]
  for (const [index,page] of current.entries()) {
    if (!fresh.has(page.operation)) continue
    for (const item of current.slice(Math.max(0,index-2),index+1)) selected.add(item)
    recent.push(page.operation)
  }
  if (!recent.length) return
  const ownsOpening=()=>season>1 && current.some(item=>item.target.episode===1 && selected.has(item) && writable(item))
  const readHandoff=async()=>{
    const previous=heads.filter(h=>h.target.season===season-1)
      .sort((a,b)=>a.target.episode-b.target.episode).at(-1)
    if (!previous) return {dependency:{target:{project,season:season-1,episode:1},
      revision:{project,season:'s'+(season-1),entry:'ep1',number:0},season_end:true}}
    const [source]=await read({action:'sources',project,operations:[previous.operation]})
    const text=closingText(closingTail(source.text))
    return {
      closing:text ? {season:source.receipt.target.season,episode:source.receipt.target.episode,text} : undefined,
      dependency:{target:source.receipt.target,revision:source.revision,season_end:true},
    }
  }
  let handoff=ownsOpening() ? await readHandoff() : undefined
  let olderHits=[],recalls
  if (memory && (current.length>selected.size || season>1)) {
    const pages=await read({action:'sources',project,operations:recent})
    const section=pages.map(p=>p.text).join('\n')
    recalls=await memory.context({project,season,episode:plan.last+1,prompt:plan.prompt,
      current:section,recent:section,...(current.length>selected.size ? {} : {quotesOnly:true}),
      ...(season>1 ? {olderChars:olderLimits.chars} : {}),...(handoff?.closing ? {closing:handoff.closing} : {})})
    for (const hit of recalls?.memory?.sources ?? []) {
      if (hit.season!==season) continue
      const row=current.find(h=>h.target.episode===hit.episode)
      if (row) selected.add(row)
    }
    if (season>1) olderHits=(recalls?.memory?.sources ?? [])
      .filter(hit=>Number.isSafeInteger(hit.season) && hit.season>0 && hit.season<season &&
        Number.isSafeInteger(hit.episode) && hit.episode>0 && typeof hit.text==='string' && hit.text.trim())
  }
  const group=[],nearby=[]
  for (const item of current) {
    if (!selected.has(item)) continue
    if (writable(item)) group.push(item)
    else nearby.push(item)
  }
  // Same-season recall can bring the editable opening into this check after the first pass.
  if (!handoff && ownsOpening()) handoff=await readHandoff()
  const settings=await basics(plan,read)
  const {inputs,material}=await readGroup(plan,read,settings,group,nearby)
  const dependencies=[...settings,...inputs]
  // Hand off from the previous season's official ending only when its episode 1 is editable.
  if (handoff) {
    if (handoff.closing) material.前季终场=handoff.closing
    dependencies.push(handoff.dependency)
  }
  if (olderHits.length) {
    const refs=[],seen=new Set()
    let budget=olderLimits.budget
    for (const hit of olderHits) {
      const origin=hit.season+'-'+hit.episode
      if (seen.has(origin)) continue
      const sameFinale=handoff?.closing &&
        origin===handoff.closing.season+'-'+handoff.closing.episode
      const text=sameFinale ? uncoveredText(hit.text,handoff.closing.text) : hit.text
      if (!text || text.length>olderLimits.chars || text.length>budget) continue
      const binding=recalls?.dependencies?.find(dep=>dep.target?.project===project &&
        dep.target.season===hit.season && dep.target.episode===hit.episode &&
        dep.revision?.number===hit.revision)
      if (!binding) continue
      if (refs.length>=olderLimits.pages) break
      seen.add(origin)
      budget-=text.length
      refs.push({season:hit.season,episode:hit.episode,text,
        target:binding.target,revision:binding.revision})
    }
    if (refs.length) {
      material.跨季参照=refs.map(({season,episode,text})=>({season,episode,text}))
      for (const {target,revision} of refs)
        if (!dependencies.some(dep=>sameTarget(dep.target,target))) dependencies.push({target,revision})
    }
  }
  const collect=memory?.remember ? group.filter(item=>fresh.has(item.operation)) : []
  return {group,inputs,material,dependencies,collect,basis,commission:stillOwned(plan,heads)}
}

function submit(frame,edits) {
  const {group,inputs,material,dependencies}=frame
  const changes=applyExcerpts(edits,material.本次范围)
  const fixes=changes.map(({episode,text})=>{
    const index=group.findIndex(h=>h.target.episode===episode)
    const {target,revision:base}=inputs[index]
    const proof=edits.find(e=>e.episode===episode)
    const fix={episode,original:group[index].operation,source:proof.source,reason:proof.reason,
      edit:{target,operation:randomUUID(),base,replacement:{text}}}
    if (proof.sourceFrom) fix.sourceFrom=proof.sourceFrom
    return fix
  })
  return {dependencies,fixes}
}

async function saveChanges(env,record) {
  const {plan,read}=env
  const {dependencies,fixes,basis}=record
  const edits=fixes.map(row=>row.edit)
  const result=await read({action:'revise',project:plan.project,edits,dependencies,basis})
  if (result.length!==edits.length || result.some((r,n)=>r.operation!==edits[n].operation))
    throw new Error('修订尚未读回。')
  const written=[...plan.written]
  const corrections=[...(plan.corrections ?? [])]
  for (const {episode,original,edit,source,reason,sourceFrom} of fixes) {
    written[written.indexOf(original)]=edit.operation
    corrections.push({episode,original,revised:edit.operation,source,reason,
      ...(sourceFrom ? {sourceFrom} : {})})
  }
  await complete(env,{written,corrections},record.notes)
}

async function complete({plan,store,memory},patch={},notes) {
  // Finish the decision first. A correction invalidates any notes for the replaced revision.
  if (notes?.length) await memory.remember(plan.project,notes)
  store.save(plan,{pending:null,message:null,checked:plan.saved,...afterWriting(plan),...patch})
}

export async function correct(env) {
  const {plan,store,credits,signal}=env
  const key='continuity/'+plan.saved
  const record=store.get(plan.id,key)
  let collected=[]
  const note=concern=>complete(env,{concern},
    independentNotes(record?.notes,record?.fixes ?? record?.edits,collected))
  if (plan.phase==='repair') {
    if (signal.aborted) return
    if (typeof record?.basis!=='string' || !record.basis || typeof record.commission!=='boolean') return note(unlocated)
    try {return await saveChanges(env,record)}
    catch (error) {
      if (error instanceof RangeError) return note(changed)
      throw error
    }
  }
  const block=await unableToCall(plan,credits,signal)
  if (signal.aborted) return
  if (block) return store.save(plan,{state:'paused',pending:null,message:block})
  const group=await frame(env)
  if (signal.aborted) return
  collected=group?.collect ?? []
  if (!group) return note(changed)
  if (record && (typeof record.basis!=='string' || !record.basis || typeof record.commission!=='boolean')) return note(unlocated)
  if (record && (record.basis!==group.basis || record.commission!==group.commission ||
      JSON.stringify(record.dependencies)!==JSON.stringify(group.dependencies))) return note(changed)
  const {material,dependencies,collect,basis,commission}=group
  const scanning=plan.phase==='scan'
  const prompt=commission ? plan.prompt : ''
  const messages=scanning ? inspect(plan,material,collect.map(h=>h.target.episode),prompt) : adjudicate(plan,material,record.edits,prompt)
  if (scanning) {
    // A paid reply from an earlier build may refer to different sentence boundaries.
    const numbered=createHash('sha256').update(messages[1].content).digest('hex')
    if (plan.pending?.returned && record?.numbered!==numbered)
      return note('上次核对的原文编号与现在不同，保留原稿，不再扣费。')
    if (!plan.pending) store.save(plan,{}, {key,data:{dependencies,numbered,basis,commission}})
  }
  const reply=await doCall(plan,store,credits,messages)
  if (!reply) return store.save(plan,{state:'paused',pending:null,message:'核对没有收到完整结果。已写的集已保存，继续会再核这一步。'})
  let next
  try {
    if (scanning) {
      const edits=evidence(reply,material,prompt)
      const notes=sceneNotes(reply,material,collect,prompt)
      if (!edits.length) return complete(env,{},notes)
      next={dependencies,edits,notes,basis,commission}
    } else {
      const verdict=parseReply(reply)
      if (typeof verdict?.conflict!=='boolean' || typeof verdict.keep!=='boolean' ||
          typeof verdict.reason!=='string' || !verdict.reason.trim()) throw new RangeError('复核缺少判断依据。')
      if (!verdict.conflict || !verdict.keep) {
        const {episode,before,after}=record.edits[0]
        return note([
          verdict.conflict?'复核认为改法还有问题，已保留原稿。':'复核没有认定原稿有错，已保留原稿。',
          '第 '+episode+' 集原句　'+before,
          '未采用的提议　'+after,
          '复核对这次提议的意见　'+verdict.reason.slice(0,1200),
        ].join('\n'))
      }
      next={...submit(group,record.edits),notes:record.notes,basis:record.basis,commission:record.commission}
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
  const verified=(page,operation)=>page?.receipt?.operation===operation &&
    page.receipt.target?.project===target.project && page.receipt.target?.season===target.season &&
    page.receipt.target?.episode===target.episode && typeof page.text==='string' &&
    Number.isSafeInteger(page.revision?.number) && page.revision.number>0
  if (!verified(before,change.original) || !verified(after,change.revised))
    throw new RangeError('这次修正的版本对不上原稿记录，原稿没有改动，请重新打开核对。')
  return {before:before.text,after:after.text,work:'依据'+(change.sourceFrom ?? '')+'「'+change.source+'」。'+change.reason,
    target,beforeRevision:before.revision.number,afterRevision:after.revision.number,beforeOperation:change.original}
}
