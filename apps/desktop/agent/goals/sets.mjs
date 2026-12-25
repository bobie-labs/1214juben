import { applyBatch } from '../author-flow.mjs'
import { manuscript } from '../../planning/material-plan-core.mjs'
import { requireReplay } from './section.mjs'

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

export async function publish(plan,store,read,shelf,signal) {
  const {pages,inputs,selected,retained}=rows(plan,store)
  const restoring=plan.phase==='restoring'
  const one=restoring && plan.restoringEpisode!=null ? plan.restoringEpisode : null
  const restored=new Set(plan.restored ?? [])
  const targets=restoring
    ? selected.filter(({old})=>one!=null ? old.episode===one : !restored.has(old.episode))
    : selected
  if (one!=null && targets.length!==1) throw new RangeError('没有找到这一集的本次改动。')
  if (targets.length) {
    const edits=targets.map(({proposal,old})=>{
      const {target,revision}=inputs.get(old.episode)
      const base=restoring ? {...revision,number:revision.number+1} : revision
      return restoring ? {target,base,operation:proposal.back,replacement:{restore:revision.number}} :
        {target,base,operation:proposal.operation,replacement:{text:proposal.text}}
    })
    const dependencies=restoring ? [] : [...pages,...inputs.values()]
    if (signal.aborted) return
    await requireReplay(plan,read,dependencies,edits)
    const result=await applyBatch({project:plan.project,edits,dependencies},shelf)
    if (!result.ok) {
      if (result.value?.code==='stale_inputs') throw new RangeError('创作依据已有修改。已暂停，保留原稿。')
      if (result.value?.code==='verify' || result.value?.code==='readback_mismatch')
        throw new Error('改稿保存结果待核实。')
      const error=new RangeError(result.value?.message ?? '改稿未保存，请核对作品版本。')
      error.code=result.value?.code
      throw error
    }
  }
  const all=selected.map(({old})=>old.episode)
  let restoredList=plan.restored ?? []
  let phase='complete'
  if (restoring) {
    restoredList=[...new Set([...restoredList,...targets.map(({old})=>old.episode)])]
    if (all.every(episode=>restoredList.includes(episode))) phase='restored'
  }
  const message=restoring
    ? one!=null ? `已恢复第 ${one} 集；打磨版仍在历史版本中。` : '已恢复到本次打磨前。打磨稿仍在历史版本中。'
    : retained.length ? (targets.length?'已保存通过复核的改稿。其他段落仍用原稿。':'这次改法没有通过复核，已保留原稿。') :
    targets.length?'已按清单打磨一遍。原稿和新版都能打开。':'已完成这次检查，保留原稿，没有另存重复版本。'
  store.save(plan,{state:'done',phase:restoring?phase:'complete',finished:Date.now(),message,
    retained:restoring?undefined:retained[0],
    modified:restoring?all:targets.map(({old})=>old.episode),last:targets.at(-1)?.old.episode ?? plan.last,
    ...(restoring?{restored:restoredList,restoringEpisode:null}:{})})
}

export async function compareVersion(plan,store,read,episode) {
  const item=rows(plan,store).selected.find(r=>r.old.episode===episode)
  if (!item) throw new RangeError('没有找到这一集的改动。')
  const lookup=operation=>read({action:'lookup',target:target(plan,episode),operation})
  const before=await lookup(item.old.operation)
  const after=await lookup(item.proposal.operation)
  return {before:before.text,after:after.text,work:item.label}
}
