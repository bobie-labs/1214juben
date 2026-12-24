import { randomUUID } from 'node:crypto'
import { applyBatch } from '../author-flow.mjs'
import { splitPages, linkRequest, readLinks, pagePlace } from './linked-pages.mjs'
import { balanceOf } from './section.mjs'

function check(condition,message='请重新打开联动改稿，核对这次决定。') {
  if (!condition) throw new RangeError(message)
}

function fail(message,code) {
  const error=new RangeError(message)
  error.code=code
  throw error
}

function readSource(source) {
  if (source===undefined || source===null) return null
  check(source && typeof source==='object','请重新在已保存的稿纸上划出依据原句。')
  const {operation,start,end}=source
  check(typeof operation==='string' && /^[a-f0-9-]{36}$/.test(operation),'请重新在已保存的稿纸上划出依据原句。')
  check(Number.isInteger(start) && Number.isInteger(end) && start>=0 && start<end,'请重新在已保存的稿纸上划出依据原句。')
  return {operation,start,end}
}

function requestInput(basis,prompt,query,source) {
  return JSON.stringify(source ? [basis,prompt,query,source] : [basis,prompt,query])
}

// The journal owns proposals. Only Shelf publishes a group or restores an old version.
export function linkDesk({shelf,journal,credits}) {
  const running=new Set()
  async function read(action,fields) {
    const result=await shelf({action,...fields})
    check(result.ok,'读取原稿失败，请核对作品版本。')
    return result.value
  }
  async function collect(project,query,source) {
    const heads=await read('manuscripts',{project})
    const pages=[]
    let citation=null
    for (let i=0;i<heads.length;i+=24) {
      const operations=heads.slice(i,i+24).map(h=>h.operation)
      const batch=await read('sources',{project,operations})
      check(batch.length===operations.length)
      for (const [j,p] of batch.entries()) {
        check(p.status==='saved' && p.receipt.operation===operations[j] && p.receipt.target.project===project)
        if (source && p.receipt.operation===source.operation) {
          check(source.end<=p.text.length,'选中的依据已变化，请重新在稿纸上划出原句。')
          const 原文=p.text.slice(source.start,source.end)
          check(原文.trim(),'请重新在已保存的稿纸上划出依据原句。')
          citation={季:p.receipt.target.season ?? null,位置:pagePlace(p.receipt.target),原文}
          continue
        }
        if (!query || p.text.includes(query)) pages.push(p)
      }
    }
    check(!source || citation,'选中的依据已不是这一版稿件，请重新在稿纸上划出原句。')
    const groups=splitPages(pages.reverse())
    const scope={basis:heads[0]?.operation,selected:pages.length,total:heads.length,requests:groups.length,query}
    if (citation) scope.citation=citation
    return {groups,scope}
  }

  async function show(project,turn) {
    if (!turn) return {state:'idle'}
    const {operation,prompt,state,meta}=turn
    const view={operation,prompt,state,usage:await credits?.taskUsage?.(operation),scope:meta?.scope,message:meta?.message}
    if (state==='running') return {...view,state:running.has(project)?'running':'interrupted'}
    if (state!=='proposed') return view
    const changes=meta.changes
    const latest=(await read('manuscripts',{project}))[0]?.operation
    view.changes=changes.map(({target,excerpts})=>({target,excerpts}))
    if (latest===changes.at(-1).undo) view.state='restored'
    else if (latest===changes.at(-1).operation) view.state='applied'
    else if (latest!==meta.scope.basis) view.state='stale'
    return view
  }

  async function propose(project,input,source,serialized,signal) {
    const {operation,basis,prompt,query=''}=input
    check(typeof prompt==='string' && prompt.trim() && prompt.length<=8000)
    check(!running.has(project),'这部剧正在准备修改建议。')
    check(credits?.write,'请先连接编剧。')
    running.add(project)
    try {
      const first=await balanceOf(credits,signal)
      if (signal?.aborted) return {state:'stopped'}
      check(first?.activated,'请先连接编剧。')
      const {scope,groups}=await collect(project,query,source)
      check(scope.requests && basis===scope.basis,'稿件已变化，请重新查看范围。')
      if (signal?.aborted) return {state:'stopped'}
      const request={project,season:1,part:'linked',kind:'linked',operation,prompt,input:serialized}
      const prior=journal.begin(request)
      if (prior) return show(project,prior)
      const changes=[]
      let state='failed',message
      try {
        for (const group of groups) {
          check(!signal?.aborted,'已停止，原稿不变。')
          const balance=await balanceOf(credits,signal)
          check(!signal?.aborted,'已停止，原稿不变。')
          check(balance.activated && balance.balance>0 && !balance.pending,'请核对积分和最近用量，原稿不变。')
          let reply=''
          const result=await credits.write({operation:randomUUID(),task:operation,slot:'primary',direct:true,
            messages:linkRequest(group,prompt,scope.citation),maxTokens:5000},chunk=>{reply+=chunk})
          check(!signal?.aborted,'已停止，原稿不变。')
          check(result.status==='written','这次没有收到完整提议。请查看积分和最近用量。')
          for (const change of readLinks(group,reply)) changes.push({...change,operation:randomUUID(),undo:randomUUID()})
        }
        state=changes.length?'proposed':'unchanged'
      } catch (e) {
        message=signal?.aborted?'已停止，原稿不变。':'提议没能完整核对，原稿没有改动。请查看最近用量。'
        if (!(e instanceof SyntaxError || e instanceof RangeError)) throw e
        if (e instanceof RangeError) message=e.message
      } finally {
        journal.record(operation,state,'',{scope,message,changes:state==='proposed'?changes:[]})
      }
      return show(project,journal.find(operation).turn)
    } finally { running.delete(project) }
  }

  return async (input,signal)=>{
    check(input && typeof input==='object')
    const {project,action,operation,query=''}=input
    check(typeof project==='string' && /^[a-f0-9-]{36}$/.test(project))
    check(typeof query==='string' && query.length<=120)
    if (action==='status') return show(project,journal.last({project,season:1},'linked'))
    const source=readSource(input.source)
    if (action==='scope') return (await collect(project,query,source)).scope
    check(typeof operation==='string' && /^[a-f0-9-]{36}$/.test(operation))
    const existing=journal.find(operation)
    if (existing) check(existing.turn.kind==='linked' && journal.last({project,season:1},'linked')?.operation===operation)
    if (action==='propose') {
      const serialized=requestInput(input.basis,input.prompt,query,source)
      if (!existing) return propose(project,input,source,serialized,signal)
      check(existing.input===serialized)
      return show(project,existing.turn)
    }
    const turn=existing?.turn
    check(turn?.state==='proposed' && !running.has(project) && ['apply','undo'].includes(action))
    const {changes,scope}=turn.meta
    const undo=action==='undo'
    const edits=changes.map(({target,base,operation,text,undo:id})=>undo?
      {target,base:{...base,number:base.number+1},operation:id,replacement:{restore:base.number}}:
      {target,base,operation,replacement:{text}})
    const basis=undo?changes.at(-1).operation:scope.basis
    const result=await applyBatch({project,basis,edits},shelf)
    if (!result.ok) {
      if (result.value?.code==='stale_inputs') fail('手稿已有更新，整组未覆盖。',result.value.code)
      if (result.value?.code==='verify' || result.value?.code==='readback_mismatch')
        fail('保存待核对，请重开联动改稿查看结果。',result.value.code)
      fail(result.value?.message ?? '联动改稿未保存，请重开核对。',result.value?.code)
    }
    return show(project,turn)
  }
}
