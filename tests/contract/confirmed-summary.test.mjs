import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'
import { correct } from '../../apps/desktop/agent/goals/continuity.mjs'
import { finishStep } from '../../apps/desktop/agent/goals/polish.mjs'

const oldNote='妹妹一早已知道停运。'
const summary='妹妹从未听说停运。'
const wrong='妹妹头一次听说停运，伸到窗口的手僵住了。'
const fixed='妹妹从未听说停运，听见消息时怔住了。'
const fallbackWrong='妹妹头一次听说停运。'
const fallbackFixed='妹妹早已知道停运，听见消息时并不意外。'
const accepted='{"conflict":true,"keep":true,"reason":"改后与当前设定一致。"}'

function docTarget(project,season,document) {
  return season===undefined ? {project,document} : {project,season,document}
}
function docPage(project,season,document,text,number=1) {
  const target=docTarget(project,season,document)
  return {status:'saved',text,revision:{number},receipt:{operation:randomUUID(),target}}
}
function setDoc(b,season,document,text,number=1) {
  const key=season===undefined ? document : 's'+season+':'+document
  const page=docPage(b.request.project,season,document,text,number)
  b.pages.set(key,page)
  return page
}
function setEpisode(b,episode,text,number=1) {
  const target={project:b.request.project,season:1,episode}
  const page={status:'saved',text,revision:{number},receipt:{operation:randomUUID(),target}}
  b.pages.set(episode,page)
  return page
}
function payload(req) {
  return JSON.parse(req.messages[1].content)
}
const docNames=deps=>deps.filter(d=>d.target.document).map(d=>d.target.document).sort()
const hasText=(req,text)=>req.messages.some(m=>m.content.includes(text))

test('J45-W15 总结生效时编剧、场记和复核只带总结，按总结修稿，重放不增费',async t=>{
  const b=fixture(t,(req,n)=>{
    if(n===1){
      assert.ok(hasText(req,summary))
      assert.equal(hasText(req,oldNote),false)
      return wrong
    }
    if(n===2){
      const data=payload(req)
      assert.deepEqual(Object.keys(data.设定).sort(),['characters','outline','summary','world'])
      assert.equal(hasText(req,oldNote),false)
      assert.match(data.设定.summary,/妹妹从未听说停运。/)
      assert.match(data.设定.characters,/妹妹怕黑，姐姐嘴硬。/)
      assert.match(data.设定.world,/末班车只在雨夜停运。/)
      return JSON.stringify({edits:[{change:'1-1',proof:'summary-1',
        reason:'当前总结说妹妹没听说过停运。',after:fixed}]})
    }
    if(n===3){
      const data=payload(req)
      assert.deepEqual(Object.keys(data.设定).sort(),['characters','outline','summary','world'])
      assert.equal(hasText(req,oldNote),false)
      assert.equal(data.对照[0].原文证据,summary)
      assert.equal(data.拟改[0].text,fixed)
      return accepted
    }
    throw new Error('不应再请求模型 '+n)
  })
  setDoc(b,1,'summary',summary)
  setDoc(b,1,'inspiration',oldNote)
  setDoc(b,undefined,'characters','妹妹怕黑，姐姐嘴硬。')
  setDoc(b,undefined,'world','末班车只在雨夜停运。')
  setDoc(b,1,'outline','第1集：妹妹听说停运。')
  let commit
  b.options.beforeRevise=cmd=>{commit=cmd}
  const ask={...b.request,prompt:'续写一集。',end:1,continuity:true}
  b.goals.execute(ask)
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done',status.message??status.concern)
  assert.deepEqual(status.corrections,[{episode:1}])
  assert.equal(b.pages.get(1).text,fixed)
  assert.equal(b.pages.get(1).revision.number,2)
  assert.equal(b.pages.get('s1:summary').text,summary)
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.deepEqual(docNames(commit.dependencies),['characters','outline','summary','world'])
  assert.equal(commit.edits[0].replacement.text,fixed)
  assert.equal(b.calls.length,3)
  assert.equal(status.usage.paid,90)
  b.goals.execute(ask)
  assert.equal(b.calls.length,3)
  assert.equal(b.status().usage.paid,90)
  assert.equal(b.pages.get(1).revision.number,2)
})

test('J45-W15 总结生效时旧手记引用被拒，保留原稿且不调用复核',async t=>{
  const b=fixture(t,(req,n)=>{
    if(n===1)return wrong
    if(n===2){
      const data=payload(req)
      assert.equal(Object.hasOwn(data.设定,'inspiration'),false)
      assert.equal(hasText(req,oldNote),false)
      return JSON.stringify({edits:[{change:'1-1',proof:'inspiration-1',
        reason:'旧手记里妹妹早知道停运。',after:'妹妹早就知道停运，并不意外。'}]})
    }
    if(n===3)return accepted
    throw new Error('不应再请求模型 '+n)
  })
  setDoc(b,1,'summary',summary)
  setDoc(b,1,'inspiration',oldNote)
  b.goals.execute({...b.request,prompt:'续写一集。',end:1,continuity:true})
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done')
  assert.match(status.concern ?? '',/保留原稿/)
  assert.equal(b.pages.get(1).text,wrong)
  assert.equal(b.pages.get(1).revision.number,1)
  assert.equal(status.corrections,undefined)
  assert.equal(b.calls.length,2)
  assert.equal(status.usage.paid,60)
})

test('J45-W15 无总结时手记回退可独立修稿，缺席总结仍受版本保护',async t=>{
  const b=fixture(t,(req,n)=>{
    if(n===1){
      assert.ok(hasText(req,oldNote))
      return fallbackWrong
    }
    if(n===2){
      const data=payload(req)
      assert.match(data.设定.inspiration,/妹妹一早已知道停运。/)
      assert.equal(Object.hasOwn(data.设定,'summary'),false)
      assert.ok(hasText(req,oldNote))
      return JSON.stringify({edits:[{change:'1-1',proof:'inspiration-1',
        reason:'手记里妹妹早已知道。',after:fallbackFixed}]})
    }
    if(n===3){
      const data=payload(req)
      assert.equal(data.设定.inspiration,oldNote)
      assert.equal(Object.hasOwn(data.设定,'summary'),false)
      assert.equal(data.对照[0].原文证据,oldNote)
      return accepted
    }
    throw new Error('不应再请求模型 '+n)
  })
  setDoc(b,1,'inspiration',oldNote)
  setDoc(b,undefined,'characters','妹妹怕黑，姐姐嘴硬。')
  let commit
  b.options.beforeRevise=cmd=>{commit=cmd}
  b.goals.execute({...b.request,prompt:'续写一集。',end:1,continuity:true})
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
  assert.ok(absent)
  assert.equal(absent.revision.number,0)
  assert.ok(note)
  assert.equal(note.revision.number,1)
  assert.equal(b.calls.length,3)
  assert.equal(status.usage.paid,90)
})

test('J45-W15 复审途中新增或手改总结，旧提议不落稿也不追加请求',async t=>{
  await t.test('无总结时中途出现总结',async t=>{
    const b=fixture(t,(req,n)=>{
      if(n===1)return fallbackWrong
      if(n===2){
        const data=payload(req)
        assert.match(data.设定.inspiration,/妹妹一早已知道停运。/)
        return JSON.stringify({edits:[{change:'1-1',proof:'inspiration-1',
          reason:'手记里妹妹早已知道。',after:fallbackFixed}]})
      }
      if(n===3){
        assert.ok(hasText(req,oldNote))
        setDoc(b,1,'summary',summary,1)
        return accepted
      }
      throw new Error('不应再请求模型 '+n)
    })
    setDoc(b,1,'inspiration',oldNote)
    b.goals.execute({...b.request,prompt:'续写一集。',end:1,continuity:true})
    await b.goals.wait()
    assert.equal(b.status().state,'done')
    assert.match(b.status().concern ?? '',/新修改/)
    assert.equal(b.status().corrections,undefined)
    assert.equal(b.pages.get(1).text,fallbackWrong)
    assert.equal(b.pages.get(1).revision.number,1)
    assert.equal(b.pages.get('s1:summary').text,summary)
    assert.equal(b.pages.get('s1:summary').revision.number,1)
    assert.equal(b.calls.length,3)
    assert.equal(b.status().usage.paid,90)
  })
  await t.test('已有总结复审途中被手改',async t=>{
    const edited='妹妹其实早已听说过停运。'
    const b=fixture(t,(req,n)=>{
      if(n===1)return fallbackWrong
      if(n===2){
        const data=payload(req)
        assert.deepEqual(Object.keys(data.设定),['summary'])
        return JSON.stringify({edits:[{change:'1-1',proof:'summary-1',
          reason:'总结说妹妹没听说过停运。',after:fixed}]})
      }
      if(n===3){
        assert.deepEqual(Object.keys(payload(req).设定),['summary'])
        setDoc(b,1,'summary',edited,2)
        return accepted
      }
      throw new Error('不应再请求模型 '+n)
    })
    setDoc(b,1,'summary',summary,1)
    setDoc(b,1,'inspiration',oldNote,1)
    b.goals.execute({...b.request,prompt:'续写一集。',end:1,continuity:true})
    await b.goals.wait()
    assert.equal(b.status().state,'done')
    assert.match(b.status().concern ?? '',/新修改/)
    assert.equal(b.status().corrections,undefined)
    assert.equal(b.pages.get(1).text,fallbackWrong)
    assert.equal(b.pages.get(1).revision.number,1)
    assert.equal(b.pages.get('s1:summary').text,edited)
    assert.equal(b.pages.get('s1:summary').revision.number,2)
    assert.equal(b.calls.length,3)
    assert.equal(b.status().usage.paid,90)
  })
})

test('J45-W15 打磨列清单、改稿和审读都只带当前总结，并按总结落稿',async t=>{
  const b=fixture(t,(req,n)=>{
    const data=payload(req)
    assert.deepEqual(Object.keys(data.设定).sort(),['characters','outline','summary','world'])
    assert.equal(hasText(req,oldNote),false)
    if(n===1){
      assert.equal(data.清单,undefined)
      return JSON.stringify({items:[{episode:1,work:'按当前总结改知情。'}]})
    }
    if(n===2){
      assert.equal(data.清单[0].episode,1)
      return JSON.stringify({edits:[{episode:1,before:wrong,after:fixed}]})
    }
    if(n===3){
      assert.equal(data.清单,undefined)
      assert.equal(data.拟改[0].text,fixed)
      assert.equal(data.本次范围[0].text,wrong)
      return JSON.stringify({keep:true,reason:'改稿符合当前总结。'})
    }
    throw new Error('不应再请求模型 '+n)
  })
  setDoc(b,1,'summary',summary)
  setDoc(b,1,'inspiration',oldNote)
  setDoc(b,undefined,'characters','妹妹怕黑，姐姐嘴硬。')
  setDoc(b,undefined,'world','末班车只在雨夜停运。')
  setDoc(b,1,'outline','第1集：妹妹听说停运。')
  const episode=setEpisode(b,1,wrong)
  let commit
  b.options.beforeRevise=cmd=>{commit=cmd}
  const ask={...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,level:'deep',prompt:'按已确认的总结打磨。'}
  b.goals.execute(ask)
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done')
  assert.equal(status.phase,'complete')
  assert.deepEqual(status.modified,[1])
  assert.equal(b.pages.get(1).text,fixed)
  assert.equal(b.pages.get(1).revision.number,2)
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(b.pages.get('s1:summary').text,summary)
  assert.equal(episode.text,wrong)
  assert.deepEqual(docNames(commit.dependencies),['characters','outline','summary','world'])
  assert.equal(commit.edits[0].replacement.text,fixed)
  assert.equal(b.calls.length,3)
  assert.equal(status.usage.paid,90)
})

test('J45-W15 无总结打磨回退手记，三步材料一致且缺席总结版本进入依据',async t=>{
  const b=fixture(t,(req,n)=>{
    const data=payload(req)
    assert.deepEqual(Object.keys(data.设定).sort(),['characters','inspiration'])
    assert.equal(hasText(req,oldNote),true)
    if(n===1)return JSON.stringify({items:[{episode:1,work:'按手记把知情改对。'}]})
    if(n===2)return JSON.stringify({edits:[{episode:1,before:fallbackWrong,after:fallbackFixed}]})
    if(n===3){
      assert.equal(data.拟改[0].text,fallbackFixed)
      return JSON.stringify({keep:true,reason:'改稿符合手记。'})
    }
    throw new Error('不应再请求模型 '+n)
  })
  setDoc(b,1,'inspiration',oldNote)
  setDoc(b,undefined,'characters','妹妹怕黑，姐姐嘴硬。')
  setEpisode(b,1,fallbackWrong)
  let commit
  b.options.beforeRevise=cmd=>{commit=cmd}
  const ask={...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,level:'deep',prompt:'按手记打磨。'}
  b.goals.execute(ask)
  await b.goals.wait()
  const status=b.status()
  assert.equal(status.state,'done')
  assert.deepEqual(status.modified,[1])
  assert.equal(b.pages.get(1).text,fallbackFixed)
  assert.equal(b.pages.get(1).revision.number,2)
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(b.pages.has('s1:summary'),false)
  const docs=commit.dependencies.filter(d=>d.target.document)
  assert.deepEqual(docs.map(d=>d.target.document).sort(),['characters','inspiration','outline','summary','world'])
  assert.equal(docs.find(d=>d.target.document==='summary').revision.number,0)
  assert.equal(docs.find(d=>d.target.document==='inspiration').revision.number,1)
  assert.equal(b.calls.length,3)
  assert.equal(status.usage.paid,90)
})

test('J45-W15 打磨途中新增或手改总结，旧依据不能越步或覆盖',async t=>{
  for (const mode of ['中途新增总结','中途手改总结','写入前手改总结']) await t.test(mode,async t=>{
    const edited='妹妹其实早已听说过停运。'
    let commit
    const b=fixture(t,(req,n)=>{
      if(n===1){
        if(mode==='中途新增总结') setDoc(b,1,'summary',summary,1)
        if(mode==='中途手改总结') setDoc(b,1,'summary',edited,2)
        return JSON.stringify({items:[{episode:1,work:'按设定打磨。'}]})
      }
      if(n===2)return JSON.stringify({edits:[{episode:1,before:fallbackWrong,after:fixed}]})
      if(n===3){
        if(mode==='写入前手改总结') setDoc(b,1,'summary',edited,2)
        return JSON.stringify({keep:true,reason:'改稿符合当前设定。'})
      }
      throw new Error('不应再请求模型 '+n)
    })
    if(mode!=='中途新增总结') setDoc(b,1,'summary',summary,1)
    setDoc(b,1,'inspiration',oldNote,1)
    setEpisode(b,1,fallbackWrong)
    b.options.beforeRevise=cmd=>{commit=cmd}
    const ask={...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,level:'deep',prompt:'按设定打磨。'}
    b.goals.execute(ask)
    await b.goals.wait()
    const status=b.status()
    assert.equal(status.state,'paused')
    assert.match(status.message ?? '',/创作依据已有变化/)
    assert.equal(b.calls.length,mode==='写入前手改总结'?3:1)
    assert.equal(b.pages.get(1).text,fallbackWrong)
    assert.equal(b.pages.get(1).revision.number,1)
    assert.equal(b.pages.get('s1:summary').text,mode==='中途手改总结'||mode==='写入前手改总结'?edited:summary)
    assert.equal(b.pages.get('s1:summary').revision.number,mode==='中途新增总结'?1:2)
    if(mode==='写入前手改总结'){
      assert.ok(commit)
      assert.equal(commit.dependencies.find(d=>d.target.season===1&&d.target.document==='summary').revision.number,1)
    }
  })
})

test('J45-W15 旧在途场记记录不能凭双来源越过新来源，保留原稿且不重发',async t=>{
  for (const phase of ['judge','repair']) await t.test(phase,async t=>{
    const b=fixture(t,()=>{throw new Error('不应请求模型')})
    const {project:work}=b.request
    const summaryPage=setDoc(b,1,'summary',summary,1)
    const notePage=setDoc(b,1,'inspiration',oldNote,1)
    const episode=setEpisode(b,1,wrong,1)
    const dependencies=[
      {target:docTarget(work,1,'summary'),revision:summaryPage.revision},
      {target:docTarget(work,1,'inspiration'),revision:notePage.revision},
      {target:docTarget(work,undefined,'characters'),revision:{number:0}},
      {target:docTarget(work,undefined,'world'),revision:{number:0}},
      {target:docTarget(work,1,'outline'),revision:{number:0}},
    ]
    const manuscripts=(await b.shelf({action:'manuscripts',project:work})).value
    const basis=manuscripts[0].operation
    const record=phase==='judge'
      ? {dependencies,edits:[{episode:1,before:wrong,after:fixed,source:summary,
          reason:'总结说妹妹没听说过停运。'}],notes:[],basis,commission:true}
      : {dependencies,fixes:[{episode:1,original:episode.receipt.operation,source:summary,
          reason:'总结说妹妹没听说过停运。',edit:{target:{project:work,season:1,episode:1},
          operation:randomUUID(),base:{number:1},replacement:{text:fixed}}}],notes:[],basis,commission:true}
    const plan={...b.request,prompt:'按当前总结核对。',written:[episode.receipt.operation],saved:1,
      phase,end:1,cursor:2,last:1,state:'running'}
    const rows=new Map([['continuity/1',record]])
    const store={get:(_,key)=>rows.get(key),save:(_,patch,extra)=>{
      Object.assign(plan,patch)
      if(extra)rows.set(extra.key,extra.data)
    }}
    const read=async cmd=>{
      const result=await b.shelf(cmd)
      if(!result.ok) throw new RangeError(result.value.message ?? 'stale')
      return result.value
    }
    await correct({plan,store,credits:b.credits,memory:b.memory,read,signal:new AbortController().signal})
    assert.equal(plan.state,'done')
    assert.match(plan.concern ?? '',/新修改/)
    assert.equal(plan.corrections,undefined)
    assert.equal(b.pages.get(1).text,wrong)
    assert.equal(b.pages.get(1).revision.number,1)
    assert.equal(b.calls.length,0)
  })
})

test('J45-W15 旧打磨快照的旧手记依据不能继续发送或落稿，旧付费回复也不复用',async t=>{
  const snapshotOf=(b,episode,summaryPage,notePage)=>({
    pages:[
      {target:docTarget(b.request.project,1,'summary'),revision:summaryPage.revision},
      {target:docTarget(b.request.project,1,'inspiration'),revision:notePage.revision},
      {target:docTarget(b.request.project,undefined,'characters'),revision:{number:0}},
      {target:docTarget(b.request.project,undefined,'world'),revision:{number:0}},
      {target:docTarget(b.request.project,1,'outline'),revision:{number:0}},
    ],
    list:[{episode:1,operation:episode.receipt.operation,selected:true}],
    count:1,
  })
  const envFor=(b,plan,rows)=>{
    const store={get:(_,key)=>rows.get(key),save:(_,patch,extra)=>{
      Object.assign(plan,patch)
      if(extra)rows.set(extra.key,extra.data)
    }}
    const read=async cmd=>{
      const result=await b.shelf(cmd)
      if(!result.ok) throw new RangeError(result.value.message ?? 'stale')
      return result.value
    }
    return {plan,store,credits:b.credits,read,signal:new AbortController().signal}
  }
  await t.test('旧快照待列清单',async t=>{
    const b=fixture(t,()=>{throw new Error('不应请求模型')})
    const summaryPage=setDoc(b,1,'summary',summary,1)
    const notePage=setDoc(b,1,'inspiration',oldNote,1)
    const episode=setEpisode(b,1,wrong,1)
    const plan={...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,level:'deep',
      phase:'outline',section:0,groups:1,total:1,finishedItems:0,written:null,state:'running',
      pending:{operation:'old-paid',returned:true},prompt:'按设定打磨。'}
    const rows=new Map([
      ['snapshot',snapshotOf(b,episode,summaryPage,notePage)],
      ['receipt/old-paid',{reply:JSON.stringify({items:[{episode:1,work:'按旧手记改。'}]})}],
    ])
    await assert.rejects(()=>finishStep(envFor(b,plan,rows)),RangeError)
    assert.equal(plan.phase,'outline')
    assert.deepEqual(plan.pending,{operation:'old-paid',returned:true})
    assert.equal(b.pages.get(1).text,wrong)
    assert.equal(b.pages.get(1).revision.number,1)
    assert.equal(b.calls.length,0)
  })
  await t.test('旧快照待落稿',async t=>{
    const oldFix='妹妹早就知道停运。'
    const b=fixture(t,()=>{throw new Error('不应请求模型')})
    const summaryPage=setDoc(b,1,'summary',summary,1)
    const notePage=setDoc(b,1,'inspiration',oldNote,1)
    const episode=setEpisode(b,1,wrong,1)
    const proposal=randomUUID(),back=randomUUID()
    const section={
      inputs:[{target:{project:b.request.project,season:1,episode:1},revision:{number:1}}],
      items:[{episode:1,work:'按旧手记改。'}],
      edits:[{episode:1,before:wrong,after:oldFix}],
      audit:{keep:true,reason:'旧手记同意。'},
      changes:[{episode:1,text:oldFix,operation:proposal,back}],
    }
    const plan={...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,level:'deep',
      phase:'publish',section:0,groups:1,total:1,finishedItems:1,written:null,state:'running',
      pending:null,prompt:'按设定打磨。'}
    const rows=new Map([
      ['snapshot',snapshotOf(b,episode,summaryPage,notePage)],
      ['section/0',section],
    ])
    await assert.rejects(()=>finishStep(envFor(b,plan,rows)),RangeError)
    assert.equal(plan.phase,'publish')
    assert.equal(b.pages.get(1).text,wrong)
    assert.equal(b.pages.get(1).revision.number,1)
    assert.equal(b.calls.length,0)
  })
})
