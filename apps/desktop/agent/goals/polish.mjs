import { publish } from './sets.mjs'
import { randomUUID } from 'node:crypto'
import { applyExcerpts, direction, editingAuthority, readDecision } from './editing.mjs'
import { basics, doCall, readGroup, unableToCall } from './section.mjs'

// Save only references to the authoritative revisions. No second copy of the manuscript.
const batchSize=8

async function snapshot(plan,read) {
  const heads=await read({action:'episodes',project:plan.project})
  const current=heads.filter(c=>c.target.season===plan.season).sort((a,b)=>a.target.episode-b.target.episode)
  const list=current.filter(c=>c.target.episode>=plan.start && c.target.episode<=plan.end)
  const selected=new Set(list.map(c=>c.operation))
  return {
    pages:await basics(plan,read),
    list:current.map(c=>({episode:c.target.episode,operation:c.operation,sha256:c.sha256,
      selected:selected.has(c.operation)})),
    count:list.length,
  }
}

async function context(plan,freeze,read,section) {
  const group=freeze.list.filter(p=>p.selected).slice(section*batchSize,(section+1)*batchSize)
  const start=freeze.list.indexOf(group[0]),end=freeze.list.indexOf(group.at(-1))
  const nearby=[...freeze.list.slice(Math.max(start-2,0),start),...freeze.list.slice(end+1,end+3)]
  return readGroup(plan,read,freeze.pages,group,nearby)
}

export async function finishStep({plan,store,credits,read,shelf,signal,agent}) {
  const {id,phase} = plan
  const pause=message=>store.save(plan,{state:'paused',message})
  if (phase==='prepare') {
    const freeze=await snapshot(plan,read)
    if (signal.aborted) return
    if (!freeze.count) return pause('所选范围没有可打磨的稿件。已保存的集数需要单独授权打磨。')
    if (plan.confirmed) {
      const current=freeze.list.filter(row=>row.selected)
        .map(({episode,operation,sha256})=>({episode,operation,sha256}))
      const same=plan.confirmed.length===current.length && plan.confirmed.every((row,index)=>
        row?.episode===current[index].episode && row?.operation===current[index].operation &&
        row?.sha256===current[index].sha256)
      if (!same) return pause('确认后原稿已有变化，请重新确认当前范围和版本，再开始这样一次打磨。')
    }
    return store.save(plan,{phase:'outline',section:0,groups:Math.ceil(freeze.count/batchSize),
      total:freeze.count,finishedItems:0},{key:'snapshot',data:freeze})
  }
  if (phase==='publish' || phase==='restoring') return publish(plan,store,read,shelf,signal)
  const block=await unableToCall(plan,credits,signal)
  if (signal.aborted) return
  if (block) return store.save(plan,{pending:null,state:'paused',message:block})
  const stageKey='section/'+plan.section
  const section=store.get(id,stageKey) ?? {}
  const freeze=store.get(id,'snapshot')
  const {inputs,material}=await context(plan,freeze,read,plan.section)
  section.inputs=inputs
  if (signal.aborted) return
  const messages=direction(plan,{...section,stage:phase},material)
  const handoffRef=plan.handoffRefs?.[phase]
  let handoff=null
  if (handoffRef) {
    if (typeof agent?.readHandoff !== 'function') return pause('改稿交接入口未连接。')
    const found=await agent.readHandoff({ project:plan.project, season:plan.season,
      handoffId:handoffRef.handoffId, handoffRevision:handoffRef.handoffRevision })
    if (!found?.ok) return pause('改稿交接已失效，请重新登记当前版本。')
    handoff=found.value
  }
  const scope=material.本次范围
  const range=scope.length ? { start:scope[0].episode, end:scope.at(-1).episode } : undefined
  const reply=await doCall(plan,store,credits,messages,editingAuthority(handoff,range))
  if (!reply) return pause('这一步没有完整返回。继续时只会重做这一步。')
  let decision
  try {
    decision=readDecision(phase,reply,material.本次范围,section.items)
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error
    store.save(plan,{pending:null})
    return pause('编剧返回的清单或改法未能对上原稿。保留此前进度，继续会重新请求这一步。')
  }
  const current={key:stageKey,data:section}
  if (phase==='outline') {
    section.items=decision.tasks
    section.notes=decision.notes
    if (decision.tasks.length) return store.save(plan,{pending:null,phase:'edit',work:decision.tasks.map(t=>'第 '+t.episode+' 集 · '+t.work)},current)
  }
  if (phase==='edit') {
    section.edits=decision
    if (decision.length) return store.save(plan,{pending:null,phase:'audit'},current)
  }
  if (phase==='audit') {
    section.audit=decision
    if (decision.keep) {
      section.changes=applyExcerpts(section.edits,material.本次范围).map(c=>({...c,operation:randomUUID(),back:randomUUID()}))
    }
  }
  const next=plan.section+1
  store.save(plan,{pending:null,phase:next<plan.groups?'outline':'publish',section:next,
    finishedItems:plan.finishedItems+material.本次范围.length,work:null},current)
}
