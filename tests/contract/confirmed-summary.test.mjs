import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'
import { correct } from '../../apps/desktop/agent/goals/continuity.mjs'
import { finishStep } from '../../apps/desktop/agent/goals/polish.mjs'

const oldNote='妹妹一早已知道停运。'
const summary='妹妹从未听说停运。'
const conflict='妹妹一早已知道停运，伸在窗口的手僵住了。'
const fixed='妹妹从未听说停运，听见消息时怔住了。'
const fallbackWrong='妹妹头一次听说停运。'
const fallbackFixed='妹妹一早已知道停运，听见消息时并不意外。'
const accepted='{"conflict":true,"keep":true,"reason":"改后与当前设定一致。"}'

const docTarget=(project,season,document)=>season===undefined
  ? {project,document} : {project,season,document}
const epTarget=(project,episode)=>({project,season:1,episode})
function setDoc(b,season,document,text,number=1) {
  const target=docTarget(b.request.project,season,document)
  const page={status:'saved',text,revision:{number},receipt:{operation:randomUUID(),target}}
  b.pages.set(season===undefined ? document : 's'+season+':'+document,page)
  return page
}
function setEpisode(b,episode,text,number=1) {
  const target=epTarget(b.request.project,episode)
  const page={status:'saved',text,revision:{number},receipt:{operation:randomUUID(),target}}
  b.pages.set(episode,page)
  return page
}
function seed(b,{summaryText=summary,noteText=oldNote}={}) {
  if (summaryText!==null) setDoc(b,1,'summary',summaryText)
  if (noteText!==null) setDoc(b,1,'inspiration',noteText)
  setDoc(b,undefined,'characters','妹妹怕黑，姐姐嘴硬。')
  setDoc(b,undefined,'world','末班车只在雨夜停运。')
  setDoc(b,1,'outline','第1集：妹妹听说停运。')
}
const payload=req=>JSON.parse(req.messages[1].content)
const hasText=(req,text)=>req.messages.some(m=>m.content.includes(text))
const revisionOf=(b,key)=>b.pages.get(key)?.revision ?? {number:0}
function legacyDependencies(b) {
  const work=b.request.project
  return [
    ['s1:summary',docTarget(work,1,'summary')],
    ['s1:inspiration',docTarget(work,1,'inspiration')],
    ['characters',docTarget(work,undefined,'characters')],
    ['world',docTarget(work,undefined,'world')],
    ['s1:outline',docTarget(work,1,'outline')],
  ].map(([key,target])=>({target,revision:revisionOf(b,key)}))
}
async function legacyCase(t,run,{summaryText=summary,noteText=oldNote,
  episodeText=conflict,number=1}={}) {
  const b=fixture(t,run)
  seed(b,{summaryText,noteText})
  const work=b.request.project
  const episode=setEpisode(b,1,episodeText,number)
  const dependencies=legacyDependencies(b)
  const basis=(await b.shelf({action:'manuscripts',project:work})).value[0].operation
  return {b,work,episode,dependencies,basis}
}
function snapshotOf(b,episode) {
  return {
    pages:legacyDependencies(b),
    list:[{episode:1,operation:episode.receipt.operation,selected:true}],
    count:1,
  }
}
function sectionOf(b,episode,after,operation,back) {
  return {
    inputs:[{target:epTarget(b.request.project,1),revision:episode.revision}],
    items:[{episode:1,work:'按当前设定改。'}],
    edits:[{episode:1,before:conflict,after}],
    audit:{keep:true,reason:'改后符合当前设定。'},
    changes:[{episode:1,text:after,operation,back}],
  }
}
function repairRecord(work,episode,dependencies,basis,edit) {
  return {dependencies,fixes:[{episode:1,original:episode.receipt.operation,source:summary,
    reason:'总结说妹妹从未听说停运。',edit}],notes:[],basis,commission:true}
}
const newEdit=(work,episode,text=fixed,operation=randomUUID())=>({
  target:epTarget(work,1),operation,base:episode.revision,replacement:{text},
})
function directEnv(b,plan,rows) {
  const store={
    get:(_,key)=>rows.get(key),
    save:(_,patch,extra)=>{
      Object.assign(plan,patch)
      if (extra) rows.set(extra.key,extra.data)
    },
  }
  const read=async cmd=>{
    const result=await b.shelf(cmd)
    if (!result.ok) {
      if (result.value?.code==='stale_inputs')
        throw new RangeError('创作依据已有修改。已暂停，保留原稿。')
      const error=new Error(result.value?.message ?? '作品无法读回')
      error.code=result.value?.code
      throw error
    }
    return result.value
  }
  return {plan,store,read,credits:b.credits,memory:b.memory,signal:new AbortController().signal}
}
const continuityAsk=b=>({...b.request,prompt:'续写一集。',end:1,continuity:true})
const polishAsk=b=>({...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,
  level:'deep',prompt:'按当前设定打磨。'})

test('J45-W15 总结生效时编剧、场记和复核只采用总结，冲突稿按总结落第2版，重放不增费',async t=>{
  const b=fixture(t,(req,n)=>{
    if (n===1) {
      assert.ok(hasText(req,summary))
      assert.equal(hasText(req,oldNote),false)
      return conflict
    }
    const data=payload(req)
    assert.equal(hasText(req,oldNote),false)
    assert.match(data.设定.summary,/妹妹从未听说停运/)
    assert.equal(Object.hasOwn(data.设定,'inspiration'),false)
    assert.match(data.设定.characters,/妹妹怕黑，姐姐嘴硬/)
    assert.match(data.设定.world,/末班车只在雨夜停运/)
    assert.match(data.设定.outline,/第1集：妹妹听说停运/)
    if (n===2) return JSON.stringify({edits:[{change:'1-1',proof:'summary-1',
      reason:'总结说妹妹从未听说停运。',after:fixed}]})
    if (n===3) return accepted
    throw new Error('不应再请求模型 '+n)
  })
  seed(b)
  let commit
  b.options.beforeRevise=cmd=>{commit=cmd}
  const ask=continuityAsk(b)
  b.goals.execute(ask)
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done',status.message??status.concern)
  assert.deepEqual(status.corrections,[{episode:1}])
  assert.equal(b.pages.get(1).text,fixed)
  assert.equal(b.pages.get(1).revision.number,2)
  assert.equal(b.pages.get('s1:summary').text,summary)
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(commit.dependencies.some(d=>d.target.document==='inspiration'),false)
  assert.ok(commit.dependencies.some(d=>d.target.document==='summary'&&d.revision.number===1))
  assert.equal(b.calls.length,3)
  assert.equal(status.usage.paid,90)
  b.goals.execute(ask)
  assert.equal(b.calls.length,3)
  assert.equal(b.status().usage.paid,90)
  assert.equal(b.pages.get(1).revision.number,2)
})

test('J45-W15 总结生效时旧手记引用被拒，本来符合总结的原稿保留且不调用复核',async t=>{
  const b=fixture(t,(req,n)=>{
    if (n===1) {
      assert.ok(hasText(req,summary))
      assert.equal(hasText(req,oldNote),false)
      return fixed
    }
    if (n===2) {
      const data=payload(req)
      assert.equal(hasText(req,oldNote),false)
      assert.match(data.设定.summary,/妹妹从未听说停运/)
      return JSON.stringify({edits:[{change:'1-1',proof:'inspiration-1',
        reason:'旧手记说妹妹早已知情。',after:'妹妹一早已知道停运，听见消息时并不意外。'}]})
    }
    throw new Error('不应再请求模型 '+n)
  })
  seed(b)
  b.goals.execute(continuityAsk(b))
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done')
  assert.equal(status.corrections,undefined)
  assert.equal(b.pages.get(1).text,fixed)
  assert.equal(b.pages.get(1).revision.number,1)
  assert.equal(b.calls.length,2)
  assert.equal(status.usage.paid,60)
})

test('J45-W15 总结生效时复核期间改手记不拦按总结修正',async t=>{
  const b=fixture(t,(_req,n)=>{
    if (n===1) return conflict
    if (n===2) return JSON.stringify({edits:[{change:'1-1',proof:'summary-1',
      reason:'总结说妹妹从未听说停运。',after:fixed}]})
    if (n===3) {
      setDoc(b,1,'inspiration','妹妹其实知道内情。',2)
      return accepted
    }
    throw new Error('不应再请求模型 '+n)
  })
  seed(b)
  b.goals.execute(continuityAsk(b))
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done',status.message??status.concern)
  assert.deepEqual(status.corrections,[{episode:1}])
  assert.equal(b.pages.get(1).text,fixed)
  assert.equal(b.pages.get(1).revision.number,2)
  assert.equal(b.pages.get('s1:inspiration').text,'妹妹其实知道内情。')
  assert.equal(b.pages.get('s1:inspiration').revision.number,2)
  assert.equal(b.calls.length,3)
  assert.equal(status.usage.paid,90)
})

test('J45-W15 无总结回退手记可独立修稿，缺席总结进入依据',async t=>{
  const b=fixture(t,(req,n)=>{
    assert.ok(hasText(req,oldNote))
    if (n===1) return fallbackWrong
    const data=payload(req)
    assert.match(data.设定.inspiration,/妹妹一早已知道停运/)
    assert.equal(Object.hasOwn(data.设定,'summary'),false)
    if (n===2) return JSON.stringify({edits:[{change:'1-1',proof:'inspiration-1',
      reason:'手记说妹妹一早已知道停运。',after:fallbackFixed}]})
    if (n===3) return accepted
    throw new Error('不应再请求模型 '+n)
  })
  seed(b,{summaryText:null})
  let commit
  b.options.beforeRevise=cmd=>{commit=cmd}
  const ask=continuityAsk(b)
  b.goals.execute(ask)
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done',status.message??status.concern)
  assert.deepEqual(status.corrections,[{episode:1}])
  assert.equal(b.pages.get(1).text,fallbackFixed)
  assert.equal(b.pages.get(1).revision.number,2)
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(b.pages.has('s1:summary'),false)
  const absent=commit.dependencies.find(d=>d.target.season===1&&d.target.document==='summary')
  const note=commit.dependencies.find(d=>d.target.season===1&&d.target.document==='inspiration')
  assert.equal(absent?.revision.number,0)
  assert.equal(note?.revision.number,1)
  assert.equal(b.calls.length,3)
  assert.equal(status.usage.paid,90)
})

test('J45-W15 复审途中新增或手改总结，旧提议不覆盖原稿也不追加请求',async t=>{
  for (const mode of ['无总结时出现总结','已有总结被手改']) await t.test(mode,async t=>{
    const edited='妹妹其实早已听说过停运。'
    const original=mode==='无总结时出现总结' ? fallbackWrong : conflict
    const after=mode==='无总结时出现总结' ? fallbackFixed : fixed
    const proof=mode==='无总结时出现总结' ? 'inspiration-1' : 'summary-1'
    const b=fixture(t,(_req,n)=>{
      if (n===1) return original
      if (n===2) return JSON.stringify({edits:[{change:'1-1',proof,reason:'按当前设定改。',after}]})
      if (n===3) {
        setDoc(b,1,'summary',mode==='无总结时出现总结'?summary:edited,
          mode==='无总结时出现总结'?1:2)
        return accepted
      }
      throw new Error('不应再请求模型 '+n)
    })
    seed(b,mode==='无总结时出现总结'?{summaryText:null}:{})
    b.goals.execute(continuityAsk(b))
    await b.goals.wait()
    const status=b.status()
    assert.equal(status.state,'done')
    assert.equal(status.corrections,undefined)
    assert.equal(b.pages.get(1).text,original)
    assert.equal(b.pages.get(1).revision.number,1)
    assert.equal(b.pages.get('s1:summary').text,mode==='无总结时出现总结'?summary:edited)
    assert.equal(b.pages.get('s1:summary').revision.number,mode==='无总结时出现总结'?1:2)
    assert.equal(b.calls.length,3)
    assert.equal(status.usage.paid,90)
  })
})

test('J45-W15 打磨三步只采用当前总结，落稿后可恢复历史，重放不增费',async t=>{
  const b=fixture(t,(req,n)=>{
    const data=payload(req)
    assert.equal(hasText(req,oldNote),false)
    assert.match(data.设定.summary,/妹妹从未听说停运/)
    assert.equal(Object.hasOwn(data.设定,'inspiration'),false)
    assert.match(data.设定.characters,/妹妹怕黑，姐姐嘴硬/)
    if (n===1) return JSON.stringify({items:[{episode:1,work:'按当前总结改知情。'}]})
    if (n===2) return JSON.stringify({edits:[{episode:1,before:conflict,after:fixed}]})
    if (n===3) {
      assert.equal(data.拟改[0].text,fixed)
      assert.equal(data.本次范围[0].text,conflict)
      return JSON.stringify({keep:true,reason:'改稿符合当前总结。'})
    }
    throw new Error('不应再请求模型 '+n)
  })
  seed(b)
  const episode=setEpisode(b,1,conflict)
  let commit
  b.options.beforeRevise=cmd=>{if (!commit) commit=cmd}
  const ask=polishAsk(b)
  b.goals.execute(ask)
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done',status.message??status.concern)
  assert.equal(status.phase,'complete')
  assert.deepEqual(status.modified,[1])
  assert.equal(b.pages.get(1).text,fixed)
  assert.equal(b.pages.get(1).revision.number,2)
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(b.pages.get('s1:summary').text,summary)
  assert.equal(episode.text,conflict)
  assert.equal(commit.dependencies.some(d=>d.target.document==='inspiration'),false)
  assert.ok(commit.dependencies.some(d=>d.target.document==='summary'&&d.revision.number===1))
  assert.equal(b.calls.length,3)
  assert.equal(status.usage.paid,90)
  b.goals.execute(ask)
  assert.equal(b.calls.length,3)
  assert.equal(b.status().usage.paid,90)
  b.goals.execute({...b.status(),action:'restore'})
  await b.goals.wait()
  const restored=b.status()
  assert.equal(restored.state,'done')
  assert.equal(restored.phase,'restored')
  assert.equal(b.pages.get(1).text,conflict)
  assert.equal(b.pages.get(1).revision.number,3)
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(b.calls.length,3)
  assert.equal(restored.usage.paid,90)
})

test('J45-W15 无总结打磨回退手记，三步材料一致且缺席总结进入依据',async t=>{
  const b=fixture(t,(req,n)=>{
    const data=payload(req)
    assert.ok(hasText(req,oldNote))
    assert.match(data.设定.inspiration,/妹妹一早已知道停运/)
    assert.equal(Object.hasOwn(data.设定,'summary'),false)
    if (n===1) return JSON.stringify({items:[{episode:1,work:'按手记把知情改对。'}]})
    if (n===2) return JSON.stringify({edits:[{episode:1,before:fallbackWrong,after:fallbackFixed}]})
    if (n===3) {
      assert.equal(data.拟改[0].text,fallbackFixed)
      assert.equal(data.本次范围[0].text,fallbackWrong)
      return JSON.stringify({keep:true,reason:'改稿符合手记。'})
    }
    throw new Error('不应再请求模型 '+n)
  })
  seed(b,{summaryText:null})
  setEpisode(b,1,fallbackWrong)
  let commit
  b.options.beforeRevise=cmd=>{commit=cmd}
  b.goals.execute(polishAsk(b))
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done',status.message??status.concern)
  assert.deepEqual(status.modified,[1])
  assert.equal(b.pages.get(1).text,fallbackFixed)
  assert.equal(b.pages.get(1).revision.number,2)
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(b.pages.has('s1:summary'),false)
  const docs=commit.dependencies.filter(d=>d.target.document)
  assert.equal(docs.find(d=>d.target.document==='summary')?.revision.number,0)
  assert.equal(docs.find(d=>d.target.document==='inspiration')?.revision.number,1)
  assert.equal(b.calls.length,3)
  assert.equal(status.usage.paid,90)
})

test('J45-W15 打磨途中新增或手改总结，旧依据不能越步或覆盖',async t=>{
  for (const mode of ['中途新增总结','中途手改总结','写入前手改总结']) await t.test(mode,async t=>{
    const edited='妹妹其实早已听说过停运。'
    const original=mode==='中途新增总结' ? fallbackWrong : conflict
    const after=mode==='中途新增总结' ? fallbackFixed : fixed
    const b=fixture(t,(_req,n)=>{
      if (n===1) {
        if (mode==='中途新增总结') setDoc(b,1,'summary',summary,1)
        if (mode==='中途手改总结') setDoc(b,1,'summary',edited,2)
        return JSON.stringify({items:[{episode:1,work:'按当前设定打磨。'}]})
      }
      if (n===2) return JSON.stringify({edits:[{episode:1,before:original,after}]})
      if (n===3) {
        if (mode==='写入前手改总结') setDoc(b,1,'summary',edited,2)
        return JSON.stringify({keep:true,reason:'改稿符合当前设定。'})
      }
      throw new Error('不应再请求模型 '+n)
    })
    seed(b,mode==='中途新增总结'?{summaryText:null}:{})
    setEpisode(b,1,original)
    b.goals.execute(polishAsk(b))
    await b.goals.wait()
    const status=b.status()
    assert.equal(status.state,'paused')
    assert.ok(status.message)
    assert.equal(b.calls.length,mode==='写入前手改总结'?3:1)
    assert.equal(b.pages.get(1).text,original)
    assert.equal(b.pages.get(1).revision.number,1)
    assert.equal(b.pages.get('s1:summary').text,
      mode==='中途手改总结'||mode==='写入前手改总结'?edited:summary)
    assert.equal(b.pages.get('s1:summary').revision.number,mode==='中途新增总结'?1:2)
  })
})

test('J45-W15 旧双来源在途记录未写入时保留原稿且不重发',async t=>{
  await t.test('场记 judge 与 repair',async t=>{
    for (const phase of ['judge','repair']) await t.test(phase,async t=>{
      const {b,work,episode,dependencies,basis}=await legacyCase(t,()=>{
        throw new Error('不应请求模型')
      })
      const record=phase==='judge'
        ? {dependencies,edits:[{episode:1,before:conflict,after:fixed,source:summary,
            reason:'总结说妹妹从未听说停运。'}],notes:[],basis,commission:true}
        : repairRecord(work,episode,dependencies,basis,newEdit(work,episode))
      const plan={...b.request,prompt:'按总结核对。',written:[episode.receipt.operation],saved:1,
        phase,end:1,cursor:2,last:1,state:'running'}
      await correct(directEnv(b,plan,new Map([['continuity/1',record]])))
      assert.equal(plan.state,'done')
      assert.equal(plan.corrections,undefined)
      assert.equal(b.pages.get(1).text,conflict)
      assert.equal(b.pages.get(1).revision.number,1)
      assert.equal(b.calls.length,0)
    })
  })
  await t.test('打磨待列清单与待落稿',async t=>{
    for (const phase of ['outline','publish']) await t.test(phase,async t=>{
      const {b,episode}=await legacyCase(t,()=>{throw new Error('不应请求模型')})
      const snapshot=snapshotOf(b,episode)
      const rows=new Map([['snapshot',snapshot]])
      const plan={...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,level:'deep',
        phase,section:0,groups:1,total:1,finishedItems:phase==='publish'?1:0,written:null,
        state:'running',pending:phase==='outline'?{operation:'old-paid',returned:true}:null,
        prompt:'按当前设定打磨。'}
      if (phase==='outline')
        rows.set('receipt/old-paid',{reply:JSON.stringify({items:[{episode:1,work:'按旧手记改。'}]})})
      else rows.set('section/0',sectionOf(b,episode,fixed,randomUUID(),randomUUID()))
      await assert.rejects(()=>finishStep(directEnv(b,plan,rows)),RangeError)
      assert.equal(plan.phase,phase)
      assert.equal(b.pages.get(1).text,conflict)
      assert.equal(b.pages.get(1).revision.number,1)
      assert.equal(b.calls.length,0)
    })
  })
})

test('J45-W15 旧单来源记录不被误拦，可继续按总结修稿和落稿',async t=>{
  for (const phase of ['judge','repair','publish']) await t.test(phase,async t=>{
    const {b,work,episode,dependencies,basis}=await legacyCase(t,
      phase==='judge'?()=>accepted:()=>{throw new Error('不应请求模型')},
      {noteText:null})
    let plan,rows,receipt
    if (phase==='publish') {
      receipt=randomUUID()
      plan={...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,level:'deep',
        phase:'publish',section:0,groups:1,total:1,finishedItems:1,written:null,state:'running',
        pending:null,prompt:'按当前设定打磨。'}
      rows=new Map([['snapshot',snapshotOf(b,episode)],
        ['section/0',sectionOf(b,episode,fixed,receipt,randomUUID())]])
      await finishStep(directEnv(b,plan,rows))
    } else if (phase==='repair') {
      const edit=newEdit(work,episode)
      receipt=edit.operation
      plan={...b.request,prompt:'按总结核对。',written:[episode.receipt.operation],saved:1,
        phase:'repair',end:1,cursor:2,last:1,state:'running'}
      rows=new Map([['continuity/1',repairRecord(work,episode,dependencies,basis,edit)]])
      await correct(directEnv(b,plan,rows))
    } else {
      plan={...b.request,prompt:'按总结核对。',written:[episode.receipt.operation],saved:1,
        phase:'judge',end:1,cursor:2,last:1,state:'running'}
      rows=new Map([['continuity/1',{
        dependencies:[...dependencies,{target:epTarget(work,1),revision:episode.revision}],
        edits:[{episode:1,before:conflict,after:fixed,source:summary,
          reason:'总结说妹妹从未听说停运。'}],notes:[],basis,commission:true}]])
      const env=directEnv(b,plan,rows)
      await correct(env)
      assert.equal(plan.phase,'repair')
      assert.equal(plan.state,'running')
      assert.equal(b.pages.get(1).text,conflict)
      assert.equal(b.calls.length,1)
      await correct(env)
    }
    assert.equal(plan.state,'done')
    assert.equal(plan.corrections?.length ?? plan.modified?.length,1)
    assert.equal(b.pages.get(1).text,fixed)
    assert.equal(b.pages.get(1).revision.number,2)
    assert.equal(b.pages.has('s1:inspiration'),false)
    assert.equal(b.calls.length,phase==='judge'?1:0)
  })
})

test('J45-W15 旧双来源已实际保存仅丢回执时按操作号收尾，恢复历史仍可用',async t=>{
  await t.test('场记 repair 补齐纠偏记录',async t=>{
    const {b,work,episode,dependencies,basis}=await legacyCase(t,()=>{
      throw new Error('不应请求模型')
    })
    const edit=newEdit(work,episode)
    b.options.lost=true
    const saved=await b.shelf({action:'revise',project:work,edits:[edit],dependencies,basis})
    assert.equal(saved.ok,false)
    assert.equal(b.pages.get(1).revision.number,2)
    const plan={...b.request,prompt:'按总结核对。',written:[episode.receipt.operation],saved:1,
      phase:'repair',end:1,cursor:2,last:1,state:'running'}
    await correct(directEnv(b,plan,new Map([['continuity/1',
      repairRecord(work,episode,dependencies,basis,edit)]])))
    assert.equal(plan.state,'done')
    assert.equal(plan.corrections.length,1)
    assert.equal(plan.corrections[0].revised,edit.operation)
    assert.equal(b.pages.get(1).text,fixed)
    assert.equal(b.pages.get(1).revision.number,2)
    assert.equal(b.calls.length,0)
  })
  await t.test('打磨 publish 按原操作收尾，恢复历史仍可用',async t=>{
    const {b,work,episode}=await legacyCase(t,()=>{throw new Error('不应请求模型')})
    const proposal=randomUUID(),back=randomUUID()
    const snapshot=snapshotOf(b,episode)
    const section=sectionOf(b,episode,fixed,proposal,back)
    const edit=newEdit(work,episode,fixed,proposal)
    b.options.lost=true
    const saved=await b.shelf({action:'revise',project:work,edits:[edit],
      dependencies:[...snapshot.pages,...section.inputs]})
    assert.equal(saved.ok,false)
    assert.equal(b.pages.get(1).revision.number,2)
    const plan={...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,level:'deep',
      phase:'publish',section:0,groups:1,total:1,finishedItems:1,written:null,state:'running',
      pending:null,prompt:'按当前设定打磨。'}
    const rows=new Map([['snapshot',snapshot],['section/0',section]])
    await finishStep(directEnv(b,plan,rows))
    assert.equal(plan.state,'done')
    assert.equal(plan.phase,'complete')
    assert.deepEqual(plan.modified,[1])
    assert.equal(b.pages.get(1).text,fixed)
    assert.equal(b.pages.get(1).revision.number,2)
    assert.equal(b.calls.length,0)
    plan.state='running'
    plan.phase='restoring'
    await finishStep(directEnv(b,plan,rows))
    assert.equal(plan.state,'done')
    assert.equal(plan.phase,'restored')
    assert.equal(b.pages.get(1).text,conflict)
    assert.equal(b.pages.get(1).revision.number,3)
    assert.equal(b.calls.length,0)
  })
})
