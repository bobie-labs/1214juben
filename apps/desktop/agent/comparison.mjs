import { randomInt, randomUUID } from 'node:crypto'
import { prepareWriting } from './writing.mjs'
import { eventsFor } from './events.mjs'
import { observe } from './audience.mjs'

function assert(value,message='请重开本集，核对这次试写。') {
  if (!value) throw new RangeError(message)
}
const group=part=>'compare/'+part
const same=(a,b)=>a.project===b.project && a.season===b.season && a.episode===b.episode

// Both versions start from the very same manuscript, agreed facts and discussion.
// Generation order is randomized before any model is called. Neither draft reads the other.
export function comparisons({journal,read,shelf,write,methods,memory,credits}) {
  const running=new Set()
  async function draft(key,request,send,signal) {
    const {part,operation,prompt,revision,method}=request
    assert(Number.isSafeInteger(part) && typeof method?.id==='string' && Number.isSafeInteger(method.version))
    const events=eventsFor(request,send)
    const input=JSON.stringify(request)
    const prior=journal.find(operation)
    if (prior) {
      assert(prior.input===input)
      assert(['written','decided'].includes(prior.turn.state),'已有这次试写记录，请打开看进度。')
      events.start()
      events.append(prior.turn.meta.versions[0].text)
      events.second()
      events.append(prior.turn.meta.versions[1].text)
      events.end('written')
      return
    }
    const project=(await read({action:'list'})).find(p=>p.id===key.project)
    assert(project && write && methods)
    const history=journal.page(key,part)
    assert((history.at(-1)?.operation ?? null)===request.after)
    const prepared=await prepareWriting({key,project,request:{...request,kind:'preview'},read,history:history.filter(t=>!t.meta?.notSent),methods,memory})
    const {target,base,dependencies,references}=prepared
    assert(target.episode===part && references.length===1 && base.number===revision)
    const versionWithMethod=randomInt(2)
    const versions=[]
    const meta={versionWithMethod,references,versions}
    const exists=journal.begin({...key,part:group(part),kind:'compare',operation,prompt,target,base,dependencies,input})
    assert(!exists)
    running.add(operation)
    let state='interrupted'
    try {
      events.start()
      for (let n=0;n<2;n++) {
        if (signal?.aborted) {state='stopped';break}
        const messages=n===versionWithMethod?prepared.messages:prepared.withoutMethod()
        if (n) events.second()
        const started=Date.now()
        const entry={text:'',call:randomUUID()}
        versions.push(entry)
        journal.record(operation,'running','',meta)
        let saved=0
        const result=await write({operation:entry.call,task:operation,messages,direct:true,maxTokens:4500},delta=>{
          if (signal?.aborted) return
          entry.text+=delta
          if (entry.text.length-saved>=120) {
            journal.record(operation,'running','',meta)
            saved=entry.text.length
          }
          events.append(delta)
        })
        Object.assign(entry,{elapsed:Date.now()-started,usage:result.usage,model:result.reported,status:result.status,notSent:result.notSent})
        if (signal?.aborted) {state='stopped';break}
        if (result.status!=='written' || !entry.text.trim()) {state='unfinished';break}
        if (n===1) state='written'
      }
    } finally {
      running.delete(operation)
      journal.record(operation,state,'',meta)
    }
    events.end(state)
  }

  async function chargeOf(operation,sent) {
    if (!sent || typeof credits?.taskUsage!=='function') return null
    let usage
    try { usage=await credits.taskUsage(operation) } catch { return null }
    if (!usage || !['tokens','paid','pending'].every(key=>Number.isSafeInteger(usage[key]) && usage[key]>=0)) return null
    if (usage.pending || usage.tokens<=0 || usage.paid<=0) return null
    return {tokens:usage.tokens,paid:usage.paid,pending:0}
  }

  async function control(key,input) {
    const {part,action,operation}=input
    assert(Number.isSafeInteger(part) && part>0)
    const entries=journal.sequence(key,group(part))
    const recent=operation===undefined && action==='status'
    if (!entries.length && recent) return null
    const index=recent?0:entries.findIndex(e=>e.operation===operation)
    assert(index>=0)
    const record=entries[index]
    const selected=()=>journal.find(record.operation)?.turn
    let turn=selected()
    assert(turn?.kind==='compare' && same(turn.target,{...key,episode:part}))
    if (action==='observe') {
      observe(journal,turn,input)
      turn=selected()
    } else if (action==='decide') {
      const {choice,note=''}=input
      assert([0,1,'tie','skip'].includes(choice) && typeof note==='string' && note.length<=600)
      const decision={choice,note:note.trim()}
      if (turn.state==='written') journal.decide(turn.operation,decision)
      turn=selected()
      assert(turn?.operation===operation && turn.state==='decided' &&
        turn.meta.decision.choice===choice && turn.meta.decision.note===decision.note,
        '已保留第一次选择，请重新查看。')
    } else if(action==='adopt') {
      const choice=turn.meta?.decision?.choice
      assert(!index && turn.state==='decided' && (choice===0 || choice===1))
      const {target,base,dependencies}=turn
      const text=turn.meta.versions[choice].text
      const before=await read({action:'read',target})
      if (before.receipt?.operation===operation && before.text===text) return before
      assert(before.revision.number===base.number,'试写后原稿已有更新，保留两份试写，原文未覆盖。')
      assert(before.text!==text,'这版和原稿相同，不重复存版。')
      const result=await shelf({action:'save',target,operation,text,base,dependencies})
      assert(result.ok,result.value?.message ?? '当前稿已经更新，未采用试写稿。')
      const saved=await read({action:'read',target})
      assert(saved.receipt?.operation===operation && saved.text===text,'请重开本集，核对已保存的版本。')
      return saved
    } else assert(action==='status')
    const {state,meta,prompt,base,target}=turn
    const current=await read({action:'read',target})
    const applied=current.receipt?.operation===turn.operation
    const reveal=state==='decided'
    const status=state==='running' && !running.has(turn.operation)?'interrupted':state
    const shown=reveal || ['stopped','unfinished','interrupted'].includes(status)
    const sent=Boolean(meta?.versions?.some(v=>!v.notSent))
    return {operation:turn.operation,prompt,applied,base:base.number,
      created:record.created,older:entries[index+1]?.operation,newer:entries[index-1]?.operation,
      stale:!applied && current.revision.number!==base.number,
      state:status,
      versions:meta?.versions?.map(({text,usage,elapsed,notSent})=>({
        text,...(shown?{usage,elapsed,notSent}:{}),
      })) ?? [],
      ...(reveal?{method:meta.references[0],versionWithMethod:meta.versionWithMethod,
        decision:meta.decision,audience:meta.audience ?? []}:{}),
      ...(shown?{charge:await chargeOf(turn.operation,sent)}:{}),
    }
  }
  return {draft,control,has:(key,part)=>!!journal.last(key,group(part))}
}
