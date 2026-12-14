import { publish } from './sets.mjs'
import { randomUUID } from 'node:crypto'
import { direction, readDecision } from './editing.mjs'
import { manuscript } from '../writing.mjs'

// Save only references to the authoritative revisions. No second copy of the manuscript.
const keyOf = plan=>({project:plan.project,season:plan.season})
const batchSize=8

async function basics(plan,read) {
  const pages=[]
  for (const part of ['summary','inspiration','characters','world','outline']) {
    const target=manuscript(keyOf(plan),part)
    const page=await read({action:'read',target})
    pages.push({target,revision:page.revision})
  }
  return pages
}

async function snapshot(plan,read) {
  const heads=await read({action:'episodes',project:plan.project})
  const current=heads.filter(c=>c.target.season===plan.season).sort((a,b)=>a.target.episode-b.target.episode)
  const owned=new Set(plan.written)
  const list=current.filter(c=>c.target.episode>=plan.start && c.target.episode<=plan.end &&
    (plan.onlyPolish || owned.has(c.operation)))
  if (!plan.onlyPolish && list.length!==owned.size) return null
  const selected=new Set(list.map(c=>c.operation))
  return {
    pages:await basics(plan,read),
    list:current.map(c=>({episode:c.target.episode,operation:c.operation,selected:selected.has(c.operation)})),
    count:list.length,
  }
}

function check(fact) {
  if (!fact) throw new RangeError('作者已有新修改，原计划不会覆盖。')
}

async function context(plan,freeze,read,section) {
  const group=freeze.list.filter(p=>p.selected).slice(section*batchSize,(section+1)*batchSize)
  const start=freeze.list.indexOf(group[0]),end=freeze.list.indexOf(group.at(-1))
  const nearby=[...freeze.list.slice(Math.max(start-2,0),start),...freeze.list.slice(end+1,end+3)]
  const pages=await read({action:'sources',project:plan.project,operations:[...group,...nearby].map(p=>p.operation)})
  const inputs=pages.map(p=>({target:p.receipt.target,revision:p.revision}))
  const material={}
  for (const {target,revision} of freeze.pages) {
    const page=await read({action:'read',target})
    check(page.revision.number===revision.number)
    if (page.text) material[target.document]=page.text
  }
  const all=pages.map(page=>({episode:page.receipt.target.episode,text:page.text}))
  return {inputs,material:{设定:material,本次范围:all.slice(0,group.length),前后参照:all.slice(group.length)}}
}

function changed(section,originals) {
  return section.edits.map(({episode,before,after})=>{
    const page=originals.find(p=>p.episode===episode)
    const at=page.text.indexOf(before)
    check(at>=0 && at===page.text.lastIndexOf(before))
    return {episode,text:page.text.slice(0,at)+after+page.text.slice(at+before.length)}
  })
}

async function doCall(plan,store,credits,messages) {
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

export async function finishStep({plan,store,credits,read,signal}) {
  const {id,phase} = plan
  const pause=message=>store.save(plan,{state:'paused',message})
  if (phase==='prepare') {
    const freeze=await snapshot(plan,read)
    if (signal.aborted) return
    if (!freeze) return pause('委托内已有手改，已保留。请结束本次委托，再按新稿打磨。')
    if (!freeze.count) return pause('所选范围没有可打磨的稿件。已保存的集数需要单独授权打磨。')
    return store.save(plan,{phase:'outline',section:0,groups:Math.ceil(freeze.count/batchSize),
      total:freeze.count,finishedItems:0,written:null},{key:'snapshot',data:freeze})
  }
  if (phase==='publish' || phase==='restoring') return publish(plan,store,read,signal)
  if (plan.pending && !plan.pending.returned) {
    store.save(plan,{pending:null})
    return pause('上次中断的回复尚未保存，已保留此前进度。请先核对最近用量，继续会重新提交未完成的这一步。')
  }
  if (!plan.pending && !credits?.write) return pause('编剧不在线，原稿可直接阅读。')
  const account=credits?.balance?.()
  if (!plan.pending && (account.pending || !account.balance)) return pause(account.pending ?
    '上次用量待核实，已暂停打磨。':'请先兑换积分。已完成的清单会保留。')
  const stageKey='section/'+plan.section
  const section=store.get(id,stageKey) ?? {}
  const freeze=store.get(id,'snapshot')
  const {inputs,material}=await context(plan,freeze,read,plan.section)
  section.inputs=inputs
  if (signal.aborted) return
  const messages=direction(plan,{...section,stage:phase},material)
  const reply=await doCall(plan,store,credits,messages)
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
    section.items=decision
    if (decision.length) return store.save(plan,{pending:null,phase:'edit',work:decision.map(t=>'第 '+t.episode+' 集 · '+t.work)},current)
  }
  if (phase==='edit') {
    section.edits=decision
    if (decision.length) return store.save(plan,{pending:null,phase:'audit'},current)
  }
  if (phase==='audit') {
    section.audit=decision
    if (decision.keep) {
      section.changes=changed(section,material.本次范围).map(c=>({...c,operation:randomUUID(),back:randomUUID()}))
    }
  }
  const next=plan.section+1
  store.save(plan,{pending:null,phase:next<plan.groups?'outline':'publish',section:next,
    finishedItems:plan.finishedItems+material.本次范围.length,work:null},current)
}
