import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'

export function fixture(t, run, refuseFirst=false, file=':memory:') {
  const project = randomUUID()
  const request = {project,season:1,id:randomUUID(),action:'start',start:1,end:3,prompt:'从第一集写到第三集。'}
  const journal = openJournal(file)
  const order = new Map()
  const calls = []
  const versions = new Map()
  class Pages extends Map {
    set(key,value) {
      const previous = this.get(key)
      super.set(key,value)
      if (value?.receipt?.operation) versions.set(value.receipt.operation,value)
      if (!previous || previous.receipt?.operation!==value?.receipt?.operation ||
          previous.revision?.number!==value?.revision?.number || previous.text!==value?.text) {
        order.delete(key)
        order.set(key,value?.receipt?.operation)
      }
      return this
    }
  }
  const pages = new Pages()
  const keyOf = target => target.document !== undefined
    ? (target.season === undefined ? target.document : 's'+target.season+':'+target.document)
    : (target.season ?? 1) === 1 ? target.episode : target.season + ':' + target.episode
  const sameTarget = (a,b) => a?.project===b?.project && a?.season===b?.season &&
    a?.episode===b?.episode && a?.document===b?.document
  const isManuscript = page => !page?.receipt?.target ||
    !['inspiration','brief'].includes(page.receipt.target.document)
  const options = {}
  const head = () => {
    for (const key of [...order.keys()].reverse()) {
      const page = pages.get(key)
      if (isManuscript(page)) return page?.receipt?.operation
    }
  }
  const inputsStale = dependencies => (dependencies ?? []).some(dep=>{
    if (!dep?.target || dep.target.project!==project) return true
    if (dep.season_end) {
      const episodes=[...pages.values()].filter(p=>p.receipt?.target?.season===dep.target.season &&
        p.receipt?.target?.episode!==undefined).map(p=>p.receipt.target.episode)
      const last=episodes.length ? Math.max(...episodes) : null
      const expected=dep.revision?.number!==0 ? dep.target.episode : null
      if (last!==expected) return true
    }
    const current=pages.get(keyOf(dep.target))
    return (current?.revision?.number ?? 0)!==dep.revision?.number
  })
  const shelf = async cmd=>{
    const failure = options.shelfFailure?.(cmd)
    if (failure) return failure
    if (cmd.action==='list') return {ok:true,value:[{id:project,title:'末班车',market:'CN'}]}
    if (cmd.action==='episodes') return {ok:true,value:[...pages.values()]
      .filter(p=>!p.receipt.target || p.receipt.target.episode!==undefined).map(p=>({
      ...p.receipt,sha256:createHash('sha256').update(p.text).digest('hex')
    }))}
    if (cmd.action==='manuscripts') return {ok:true,value:[...order.keys()].reverse().flatMap(key=>{
      const p=pages.get(key)
      return p && isManuscript(p) ? [{...p.receipt,sha256:createHash('sha256').update(p.text).digest('hex')}] : []
    })}
    if (cmd.action==='sources') return {ok:true,value:cmd.operations.map(id=>{
      const p=[...pages.values()].find(p=>p.receipt.operation===id)
      return {...p,receipt:{...p.receipt,sha256:createHash('sha256').update(p.text).digest('hex')}}
    })}
    if (cmd.action==='lookup') {
      const page=versions.get(cmd.operation)
      if (!page || !sameTarget(page.receipt?.target,cmd.target))
        return {ok:false,value:{code:'unknown',message:'没有找到本集的操作记录'}}
      return {ok:true,value:page}
    }
    if (cmd.action==='revise') {
      if (options.conflict) return {ok:false,value:{code:'stale_inputs'}}
      options.beforeRevise?.(cmd)
      const replay=cmd.edits.every(e=>versions.has(e.operation))
      if (!replay && cmd.basis!==undefined && cmd.basis!==head())
        return {ok:false,value:{code:'stale_inputs'}}
      if (!replay && inputsStale(cmd.dependencies))
        return {ok:false,value:{code:'stale_inputs'}}
      const result=cmd.edits.map(e=>{
        if (!versions.has(e.operation)) {
          const key=keyOf(e.target),prev=pages.get(key)
          assert.equal(prev.revision.number,e.base.number)
          let text=e.replacement.text,restored_from
          if (e.replacement.restore!==undefined) {
            const old=[...versions.values()].find(p=>sameTarget(p.receipt?.target,e.target) &&
              p.revision?.number===e.replacement.restore)
            assert.ok(old,'没有找到恢复的历史版本')
            text=old.text
            restored_from=e.replacement.restore
          }
          const next={text,status:'saved',revision:{number:e.base.number+1},
            receipt:{operation:e.operation,target:e.target,...(restored_from?{restored_from}:{})}}
          versions.set(e.operation,next)
          pages.set(key,next)
        }
        return versions.get(e.operation).receipt
      })
      if (options.lost) {
        options.lost=false
        return {ok:false,value:{code:'verify',message:'响应丢失'}}
      }
      return {ok:true,value:result}
    }
    const key = keyOf(cmd.target)
    if (cmd.action==='save') {
      if (refuseFirst) { refuseFirst=false; return {ok:false,value:{code:'verify',message:'未能确认保存'}} }
      if (inputsStale(cmd.dependencies)) return {ok:false,value:{code:'stale_inputs'}}
      assert.equal(pages.has(key),false)
      pages.set(key,{text:cmd.text,status:'saved',revision:{number:1},
        receipt:{operation:cmd.operation,target:cmd.target,references:cmd.references ?? []}})
      versions.set(cmd.operation,pages.get(key))
    }
    return {ok:true,value:pages.get(key) ?? {status:'empty',revision:{number:0},text:''}}
  }
  const write = async (request,emit)=>{
    calls.push(request)
    const text = await run?.(request,calls.length)
    emit(text ?? '场景'+calls.length)
    return {status:'written',usage:{input:20,output:10}}
  }
  const ledger = openLedger(':memory:')
  const credential = 'b'.repeat(64)
  const owner = createHash('sha256').update(Buffer.from(credential,'hex')).digest('hex')
  const session = bindDevice(ledger,owner,write)
  const credits = openDeviceClient(session,deviceKeyFromCredential(credential),credential)
  credits.redeem(ledger.issue(1,'test'))
  const memory={context:key=>options.recall?.(key)}
  const create = journal=>{
    const agent = studioAgent({journal,write:credits.write,shelf})
    return openGoals({file,journal,agent,shelf,credits,memory})
  }
  const goals = create(journal)
  t.after(async()=>{await goals.close();try{journal.close()}catch{}ledger.close()})
  const status = () => goals.execute({...request,action:'status'})
  return {goals,journal,request,pages,calls,status,create,credits,ledger,owner,options,memory,shelf}
}
