import { manuscript } from '../writing.mjs'
import { mixedSources, operationSaved } from './section.mjs'

const target=(plan,part)=>manuscript({project:plan.project,season:plan.season},part)
function rows(plan,store) {
  const freeze=store.get(plan.id,'snapshot')
  const map=new Map(freeze.list.map(item=>[item.episode,item]))
  const selected=[]
  const retained=[]
  const inputs=new Map()
  for (let n=0;n<plan.groups;n++) {
    const section=store.get(plan.id,'section/'+n)
    if (section.audit?.keep===false) retained.push(section.audit.reason)
    for (const input of section.inputs) inputs.set(input.target.episode,input)
    for (const proposal of section.changes ?? []) {
      const old=map.get(proposal.episode)
      if (!old?.selected) throw new RangeError('改稿范围超出委托。')
      const label=section.items.find(i=>i.episode===old.episode)?.work
      selected.push({proposal,old,label})
    }
  }
  return {pages:freeze.pages,inputs,selected,retained}
}

export async function publish(plan,store,read,signal) {
  const {pages,inputs,selected,retained}=rows(plan,store)
  const restoring=plan.phase==='restoring'
  if (selected.length) {
    if (!restoring && mixedSources(plan,pages)) {
      let written=true
      for (const {proposal,old} of selected) {
        if (!await operationSaved(read,target(plan,old.episode),proposal.operation)) {
          written=false
          break
        }
      }
      if (!written) throw new RangeError('作者已有新修改，原计划不会覆盖。')
    }
    const edits=selected.map(({proposal,old})=>{
      const {target,revision}=inputs.get(old.episode)
      const base=restoring ? {...revision,number:revision.number+1} : revision
      return restoring ? {target,base,operation:proposal.back,replacement:{restore:revision.number}} :
        {target,base,operation:proposal.operation,replacement:{text:proposal.text}}
    })
    const dependencies=restoring ? [] : [...pages,...inputs.values()]
    if (signal.aborted) return
    const receipts=await read({action:'revise',project:plan.project,edits,dependencies})
    if (receipts.length!==edits.length || receipts.some((r,n)=>r.operation!==edits[n].operation))
      throw new Error('改稿保存结果待核实。')
  }
  const message=restoring?'已恢复到本次打磨前。打磨稿仍在历史版本中。':
    retained.length ? (selected.length?'已保存通过复核的改稿。其他段落仍用原稿。':'这次改法没有通过复核，已保留原稿。') :
    selected.length?'已按清单打磨一遍。原稿和新版都能打开。':'已完成这次检查，保留原稿，没有另存重复版本。'
  store.save(plan,{state:'done',phase:restoring?'restored':'complete',finished:Date.now(),message,retained:restoring?undefined:retained[0],
    modified:selected.map(r=>r.old.episode),last:selected.at(-1)?.old.episode ?? plan.last})
}

export async function compareVersion(plan,store,read,episode) {
  const item=rows(plan,store).selected.find(r=>r.old.episode===episode)
  if (!item) throw new RangeError('没有找到这一集的改动。')
  const lookup=operation=>read({action:'lookup',target:target(plan,episode),operation})
  const before=await lookup(item.old.operation)
  const after=await lookup(item.proposal.operation)
  return {before:before.text,after:after.text,work:item.label}
}
