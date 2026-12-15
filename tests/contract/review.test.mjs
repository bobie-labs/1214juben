import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { compareReview, inspectScene, pairsFor } from '../../apps/desktop/agent/review.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'

const current = '今天清晨。父亲走到车库，递给妹妹一张旧票。姐姐抬头。'
const source = '父亲三年前已去世。'
const fix = {change:'0-2',proof:'1-1',after:'妹妹从父亲的旧外套里摸出一张票。',
  reason:'现在的父亲不能亲自递票。'}
const context = {current,season:2,part:17,material:[{name:'summary',text:source}],
  memory:{sources:[{season:1,episode:30,text:'妹妹把票夹回书里。',facts:[{quote:'姐姐没有看见。'}]}]}}

test('S4 相邻镜头同时给出上集最后、本集首次和末次出场。交接已解释也只提供原文',()=>{
  const previous='田婶拿回小茶缸。田婶把小茶缸留在车上。'
  const current='小茶缸已经摆在桌上。有人指着小茶缸。'
  assert.deepEqual(pairsFor(current,previous),[{上次:'田婶把小茶缸留在车上。',现在:'小茶缸已经摆在桌上。',本集最后:'有人指着小茶缸。'}])
  const other=Array.from({length:12},(_,i)=>'证物'+i+'号。').join('')
  const [hit]=pairsFor(current+other+'他收起了小茶缸。',previous+other)
  assert.equal(hit.本集最后,'他收起了小茶缸。')
  const result=compareReview(JSON.stringify({场记:[],edits:[fix]}),context)
  assert.equal(result.edits[0].source,source)
})

test('同场两句可以互相作证，同一句不能自证',()=>{
  const text='叶子没接笔。她把那支钢笔也放回合同上。'
  const scene={current:text,season:1,part:1,material:[]}
  const edit={change:'0-2',proof:'0-1',reason:'叶子没接笔，不能由她把笔放回，钢笔由递笔的人放在桌角。',after:'递笔的人把那支钢笔放在桌角。'}
  assert.equal(compareReview(JSON.stringify([edit]),scene).draft,'叶子没接笔。递笔的人把那支钢笔放在桌角。')
  assert.throws(()=>compareReview(JSON.stringify([{...edit,proof:'0-2'}]),scene))
})

test('S4 复核引用可以追到跨季原文，伪造引用、重复、重叠或改掉证据的建议不产生可采用稿',()=>{
  const apply = (...edits)=>compareReview(JSON.stringify(edits),context)
  assert.equal(apply(fix).draft,'今天清晨。妹妹从父亲的旧外套里摸出一张票。姐姐抬头。')
  assert.equal(apply({...fix,proof:'3-1'}).edits[0].season,1)
  assert.equal(apply().draft,current)
  assert.throws(()=>apply({...fix,proof:'1-9'}))
  assert.throws(()=>apply({...fix,change:'1-1'}))
  assert.throws(()=>apply(fix,{...fix,change:'【0-2】'}))
  assert.throws(()=>apply({...fix,change:'0-7'}))
  assert.throws(()=>apply({...fix,after:''}))
  assert.throws(()=>apply({...fix,proof:'0-2'}))
  assert.throws(()=>apply({...fix,after:'【0-1】姐姐离开。'}))
  assert.throws(()=>apply({source,before:'今天清晨。',reason:fix.reason,after:fix.after}))
  assert.throws(()=>apply({...fix,proof:'0-3'},{change:'0-3',proof:'1-1',reason:'删去作证原文。',after:'姐姐低下头。'}))
})

test('S4 同句前后出现两次，按场记编号只定位和修改第二处，保留行首缩进与换行',()=>{
  const line='他举起车票。'
  const lead='🎬 回忆。'+line+'\r\n他刚把唯一的车票交了。\r\n　'
  const after='他摊开空手。'
  const ref={...fix,change:'0-4',proof:'0-3',after}
  const scene={...context,current:lead+line+'  \r\n'}
  const {edits,draft}=compareReview(JSON.stringify([ref]),scene)
  assert.equal(edits[0].at,lead.length)
  assert.equal(edits[0].line,3)
  assert.equal(draft,lead+after+'  \r\n')
  assert.throws(()=>compareReview(JSON.stringify([ref,ref]),scene))
})

test('人物的感知限制可以作证。对白留完整，引用和替换都从原稿取',async()=>{
  const fact='守灯人听不到海湾对岸的说话声。'
  const issue='他说：“我听见了！她让我们回去。”'
  const line='哥哥看见返航信号，转过了舵。'
  const scene={...context,current:'他握住舵。'+issue+'浪大了。',material:[{name:'characters',text:fact}]}
  let received
  const result=await inspectScene(async(input,out)=>{
    const refs=JSON.parse(input.messages[1].content).本集及参考原文
    assert.equal(refs[0].text,'【0-1】他握住舵。【0-2】'+issue+'【0-3】浪大了。')
    assert.equal(refs[1].text,'【1-1】'+fact)
    out(JSON.stringify({edits:[{change:'【0-2】',proof:'1-1',reason:'隔海听不清',after:line}]}))
    return {status:'written'}
  },{},scene,'查穿帮',text=>{received=text})
  assert.equal(result.edits[0].part,'characters')
  assert.equal(result.edits[0].source,fact)
  assert.equal(result.edits[0].before,issue)
  assert.equal(received,'他握住舵。'+line+'浪大了。')
})

test('S4 回忆场景无建议不退稿。截断、JSON 损坏或缺证据不伪装成无问题',async()=>{
  const sample = {...context,current:'四年前的清晨。父亲走到车库，递给妹妹一张旧票。'}
  const results=[]
  async function attempt(text,status='written') {
    return inspectScene(async (input,send)=>{
      assert.equal(input.slot,'backup')
      assert.match(input.messages[1].content,/四年前的清晨/)
      send(text)
      return {status,usage:{input:15,output:10}}
    },{slot:'backup'},sample,'检查父亲的出场',v=>results.push(v))
  }
  assert.deepEqual((await attempt('[]')).edits,[])
  assert.equal((await attempt('[{')).status,'unverified')
  assert.equal((await attempt('[]','truncated')).status,'truncated')
  assert.equal((await attempt('[{}]')).status,'unverified')
  assert.deepEqual(results,[])
})

test('S4 独立请求看当前稿和出处，不把讨论当证据，不自动采用，旧基准建议不能改稿',async t=>{
  const journal = openJournal(':memory:')
  t.after(journal.close)
  const key={project:randomUUID(),season:2,part:17,revision:1}
  const query = { ...key,kind:'review',reviewRoute:'backup',operation:randomUUID(),prompt:'请看现在这场。' }
  const log=[]
  const saves=[]
  const agent = studioAgent({journal,write:async (r,send)=>{
    log.push(r)
    if (r.slot==='backup') send(JSON.stringify([fix]))
    else send('去码头？')
    return {status:'written',reported:'judge',usage:{input:25,output:30}}
  },shelf:async cmd=>{
    if (cmd.action==='list') return {ok:true,value:[{id:key.project,market:'CN',title:'末班车'}]}
    if (cmd.action==='save') {saves.push(cmd);return {ok:false,value:{code:'stale_inputs'}}}
    const text = cmd.target.document==='summary' ? source : cmd.target.episode===17 ? current : ''
    return {ok:true,value:{text,revision:{number:text ? 1 : 0}}}
  }})
  query.after=randomUUID()
  await agent.run({...key,kind:'discuss',operation:query.after,prompt:'要不去码头？'},()=>{})
  const events=[]
  await agent.run(query,e=>events.push(e))
  await agent.run(query,()=>{})
  assert.equal(log.length,2)
  assert.equal(log[1].slot,'backup')
  assert.doesNotMatch(JSON.stringify(log[1].messages),/码头/)
  assert.equal(saves.length,0)
  const turn = agent.room(key).turns.at(-1)
  assert.equal(turn.meta.edits[0].reason,fix.reason)
  assert.equal(turn.meta.model,'judge')
  assert.match(turn.body,/旧外套/)
  assert.doesNotMatch(JSON.stringify(events),/before|reason/)
  await assert.rejects(agent.accept({...query,text:'换成另一份稿'}))
  assert.equal((await agent.accept({...query,text:turn.body})).value.code,'stale_inputs')
  assert.equal(saves[0].base.number,1)
})

function manualStudio(t, write, memory, season=1) {
  const project=randomUUID()
  const journal=openJournal(':memory:')
  t.after(journal.close)
  const pages=new Map(), calls=[], saves=[]
  const shelf=async ({action,target,operation,base,text})=>{
    if (action==='list') return {ok:true,value:[{id:project,title:'末班车',market:'CN'}]}
    if (action==='read') {
      if (target.episode!==undefined) return {ok:true,value:pages.get(target.episode) ??
        {status:'empty',revision:{number:0},text:'',receipt:null}}
      return {ok:true,value:target.document==='summary'
        ? {status:'saved',revision:{number:1},text:source,receipt:null}
        : {status:'empty',revision:{number:0},text:'',receipt:null}}
    }
    if (action==='save') {
      saves.push({target,operation,base,text})
      const current=pages.get(target.episode)
      if (current && current.revision.number!==base.number) return {ok:false,value:{code:'stale_inputs'}}
      const record={status:'saved',revision:{number:base.number+1},text,
        receipt:{operation,target,base:base.number,restored_from:null,sha256:'a'.repeat(64),project_version:base.number+1}}
      pages.set(target.episode,record)
      return {ok:true,value:record}
    }
    throw new Error('unexpected shelf action '+action)
  }
  const agent=studioAgent({journal,shelf,memory,write:async (settings,send)=>{
    calls.push(settings)
    send(await write(settings))
    return {status:'written',usage:{input:9,output:8}}
  }})
  const key={project,season}
  return {project,key,journal,pages,calls,saves,agent,
    setPage(episode,text,receipt,revision,restored_from=null) {
      const record={status:'saved',revision:{number:revision},text,
        receipt:{operation:receipt,target:{...key,episode},base:revision-1,restored_from,
          sha256:'b'.repeat(64),project_version:revision}}
      pages.set(episode,record)
      return record
    },
  }
}

test('J45 手动输入正式单集写稿采用后，审稿只读带上写这版时的明确要求与中文出处，建议仍须主动采用',async t=>{
  const P1='必须在本集里拿17号车票换回伞。'
  const body='她攥着17号车票，站在检票口。'
  const fixed='她拿17号车票换回了那把伞。'
  const book=manualStudio(t,async r=>{
    if (!r.slot) return body
    const refs=JSON.parse(r.messages[1].content).本集及参考原文
    const page=refs.find(p=>p.part==='写这版时的作者要求')
    return page ? JSON.stringify([{change:'0-1',proof:page.text.match(/^【([^】]+)】/)[1],
      reason:'作者要求本集拿17号车票换回伞，原稿只写攥票。',after:fixed}]) : '[]'
  })
  const compose={...book.key,part:1,revision:0,kind:'compose',operation:randomUUID(),prompt:P1,after:null,typed:true}
  await book.agent.run(compose,()=>{})
  assert.equal((await book.agent.accept({...compose,text:body})).ok,true)
  const written=book.journal.find(compose.operation)
  assert.equal(written.turn.meta.typed,true)
  assert.equal(Object.hasOwn(written.turn.meta,'origin'),false)
  assert.ok(!written.input.includes('"typed"'))
  await book.agent.run({...compose,typed:true},()=>{})
  assert.equal(book.calls.length,1)
  const review={...book.key,part:1,revision:1,kind:'review',reviewRoute:'backup',operation:randomUUID(),
    prompt:'对照前文，检查本集有无穿帮。',after:compose.operation}
  await book.agent.run(review,()=>{})
  assert.equal(book.calls.length,2)
  const sent=JSON.parse(book.calls[1].messages[1].content)
  assert.equal(sent.本集及参考原文[0].text,'【0-1】'+body)
  assert.equal(sent.本集及参考原文[1].text,'【1-1】'+source)
  assert.deepEqual(sent.本集及参考原文[2],{season:1,part:'写这版时的作者要求',text:'【2-1】'+P1})
  assert.match(sent.复核,/^以 focus 为准。.*逐对查道具交接/)
  const turn=book.agent.room({...book.key,part:1}).turns.at(-1)
  assert.deepEqual(book.calls.at(-1).slot,'backup')
  assert.equal(book.saves.length,1)
  assert.equal(turn.meta.edits[0].source,P1)
  assert.equal(turn.meta.edits[0].part,'写这版时的作者要求')
  assert.equal(turn.meta.edits[0].season,1)
  assert.equal(turn.body,fixed)
  await book.agent.run(review,()=>{})
  assert.equal(book.calls.length,2)
  assert.equal((await book.agent.accept({...review,text:turn.body})).ok,true)
  assert.equal(book.saves.at(-1).text,fixed)
  assert.equal(book.saves.at(-1).base.number,1)
  assert.equal(book.saves.at(-1).operation,review.operation)
})

test('J45 采用前改字、手改、同文恢复、Goal 排程、预览、选段、空输入、旧记录与错季都不把旧要求当本版要求',async t=>{
  const P1='必须在本集里拿17号车票换回伞。'
  const body='她攥着17号车票，站在检票口。'
  for (const mode of ['edited-before-adopt','hand-edit','same-text-restore','goal','preview','retake','empty-default','legacy','wrong-season']) {
    const book=manualStudio(t,async r=>r.slot?'[]':body)
    let op, forbidden=P1
    if (mode==='legacy') {
      op=randomUUID()
      const req={...book.key,part:1,kind:'compose',operation:op,prompt:P1,after:null,revision:0}
      const target={...book.key,episode:1}
      assert.equal(book.journal.begin({...req,target,base:{number:0},dependencies:[],input:JSON.stringify(req)}),null)
      book.journal.record(op,'written',body,{origin:'manual',usage:{input:1,output:1}})
      book.setPage(1,body,op,1)
    } else if (mode==='goal') {
      op=randomUUID()
      await book.agent.run({...book.key,part:1,revision:0,kind:'compose',operation:op,
        prompt:'这是内部排程，不是手动写作。'+P1,after:null},()=>{},undefined,
        {id:randomUUID(),title:'连续写作 · 第 1 集\n'+P1,intent:P1})
      assert.equal((await book.agent.accept({...book.key,part:1,operation:op,text:body})).ok,true)
      const meta=book.journal.find(op).turn.meta
      assert.ok(!Object.hasOwn(meta,'typed') && !Object.hasOwn(meta,'origin'))
    } else if (mode==='preview') {
      op=randomUUID()
      await book.agent.run({...book.key,part:1,revision:0,kind:'preview',operation:op,prompt:P1,typed:true,after:null},()=>{})
      assert.equal((await book.agent.accept({...book.key,part:1,operation:op,text:body})).ok,true)
      const meta=book.journal.find(op).turn.meta
      assert.ok(!Object.hasOwn(meta,'typed') && !Object.hasOwn(meta,'origin'))
    } else if (mode==='retake') {
      const first=randomUUID()
      await book.agent.run({...book.key,part:1,revision:0,kind:'compose',operation:first,
        prompt:'依据已定内容，写出第1集。',after:null},()=>{})
      assert.equal((await book.agent.accept({...book.key,part:1,operation:first,text:body})).ok,true)
      op=randomUUID()
      await book.agent.run({...book.key,part:1,revision:1,kind:'retake',operation:op,prompt:P1,
        cut:{start:0,end:body.length},typed:true,after:first},()=>{})
      assert.equal((await book.agent.accept({...book.key,part:1,operation:op,text:body})).ok,true)
      const meta=book.journal.find(op).turn.meta
      assert.ok(!Object.hasOwn(meta,'typed') && !Object.hasOwn(meta,'origin'))
    } else if (mode==='empty-default') {
      const fallback='依据已定内容，写出第1集。'
      forbidden=fallback
      op=randomUUID()
      await book.agent.run({...book.key,part:1,revision:0,kind:'compose',operation:op,prompt:fallback,after:null},()=>{})
      assert.equal((await book.agent.accept({...book.key,part:1,operation:op,text:body})).ok,true)
      const meta=book.journal.find(op).turn.meta
      assert.ok(!Object.hasOwn(meta,'typed') && !Object.hasOwn(meta,'origin'))
    } else if (mode==='wrong-season') {
      op=randomUUID()
      await book.agent.run({...book.key,part:1,revision:0,kind:'compose',operation:op,prompt:P1,typed:true,after:null},()=>{})
      assert.equal((await book.agent.accept({...book.key,part:1,operation:op,text:body})).ok,true)
      const season2={project:book.project,season:2}
      book.pages.set(1,{status:'saved',revision:{number:1},text:body,
        receipt:{...book.pages.get(1).receipt,target:{...book.key,episode:1}}})
      await book.agent.run({...season2,part:1,revision:1,kind:'review',operation:randomUUID(),
        prompt:'查看第二季。',after:null},()=>{})
      const sent=JSON.stringify(book.calls.at(-1).messages)
      assert.ok(!sent.includes(forbidden),mode)
      assert.ok(!sent.includes('写这版时的作者要求'),mode)
      assert.ok(!sent.includes('查本集欠下的结果'),mode)
      continue
    } else {
      op=randomUUID()
      await book.agent.run({...book.key,part:1,revision:0,kind:'compose',operation:op,prompt:P1,typed:true,after:null},()=>{})
      if (mode==='edited-before-adopt')
        assert.equal((await book.agent.accept({...book.key,part:1,operation:op,text:body+'她回头看了一眼。'})).ok,true)
      else {
        assert.equal((await book.agent.accept({...book.key,part:1,operation:op,text:body})).ok,true)
        if (mode==='hand-edit') book.setPage(1,'作者手改后的这一版。',randomUUID(),2)
        else {
          book.setPage(1,'作者手改后的这一版。',randomUUID(),2)
          book.setPage(1,body,randomUUID(),3,1)
        }
      }
    }
    const current=book.pages.get(1)
    const review={...book.key,part:1,revision:current.revision.number,kind:'review',operation:randomUUID(),
      prompt:'对照前文，检查本集有无穿帮。',after:op}
    await book.agent.run(review,()=>{})
    const sent=JSON.stringify(book.calls.at(-1).messages)
    assert.ok(!sent.includes(forbidden),mode)
    assert.ok(!sent.includes('写这版时的作者要求'),mode)
    assert.ok(!sent.includes('查本集欠下的结果'),mode)
  }
})

test('J45 新改口采用后取代旧要求，未采用候选不按聊天顺序或关键字混入审稿',async t=>{
  const P1='必须在本集里拿17号车票换回伞。'
  const P2='现在改成把伞还给检票员，不再拿车票换。'
  const body='她攥着17号车票，站在检票口。'
  const updated='她把那把伞还给了检票员。'
  {
    const bodies=[body,updated]
    const book=manualStudio(t,async r=>r.slot?'[]':bodies.shift())
    const first={...book.key,part:1,revision:0,kind:'compose',operation:randomUUID(),prompt:P1,typed:true,after:null}
    await book.agent.run(first,()=>{})
    assert.equal((await book.agent.accept({...first,text:body})).ok,true)
    const second={...book.key,part:1,revision:1,kind:'compose',operation:randomUUID(),prompt:P2,typed:true,after:first.operation}
    await book.agent.run(second,()=>{})
    assert.equal((await book.agent.accept({...second,text:updated})).ok,true)
    await book.agent.run({...book.key,part:1,revision:2,kind:'review',operation:randomUUID(),
      prompt:'检查新版。',after:second.operation},()=>{})
    const page=JSON.parse(book.calls.at(-1).messages[1].content).本集及参考原文.find(p=>p.part==='写这版时的作者要求')
    assert.equal(page.text,'【2-1】'+P2)
    const sent=JSON.stringify(book.calls.at(-1).messages)
    assert.ok(sent.includes(P2) && !sent.includes(P1))
  }
  {
    const book=manualStudio(t,async r=>r.slot?'[]':body)
    const adopted={...book.key,part:1,revision:0,kind:'compose',operation:randomUUID(),prompt:P1,typed:true,after:null}
    await book.agent.run(adopted,()=>{})
    assert.equal((await book.agent.accept({...adopted,text:body})).ok,true)
    const candidate={...book.key,part:1,revision:1,kind:'compose',operation:randomUUID(),prompt:P2,typed:true,after:adopted.operation}
    await book.agent.run(candidate,()=>{})
    await book.agent.run({...book.key,part:1,revision:1,kind:'review',operation:randomUUID(),
      prompt:'检查已采用的版本。',after:candidate.operation},()=>{})
    const page=JSON.parse(book.calls.at(-1).messages[1].content).本集及参考原文.find(p=>p.part==='写这版时的作者要求')
    assert.equal(page.text,'【2-1】'+P1)
    const sent=JSON.stringify(book.calls.at(-1).messages)
    assert.ok(sent.includes(P1) && !sent.includes(P2))
  }
})

test('J101 手动审第二季首集带上上季正式结尾，同片段不重复，外集同句仍保留，仍须作者采用',async t=>{
  const finale='周荷从柜边重新拿起蓝色折叠伞。男孩抬头看着她。弟弟把右掌贴上玻璃。周荷握紧蓝色折叠伞，没有松手。'
  const current='周荷从柜边重新拿起蓝色折叠伞。弟弟并没动。'
  const queries=[]
  const memory={async context(query){
    queries.push(query)
    return {dependencies:[],memory:{
      closing:{season:1,episode:200,revision:{number:1},excerpt:finale,partial:false},
      sources:[
        {season:1,episode:200,text:'…周荷从柜边重新拿起蓝色折叠伞。男孩抬头看着她。…'},
        {season:1,episode:40,text:'上季中段她曾把伞留在柜台。'},
        {season:1,episode:30,text:'周荷握紧蓝色折叠伞，没有松手。'},
      ],
    }}
  }}
  const book=manualStudio(t,async r=>{
    const request=JSON.parse(r.messages[1].content)
    const refs=request.本集及参考原文
    const finals=refs.filter(p=>p.season===1&&p.part===200)
    assert.equal(finals.length,1)
    const ref=finals[0]
    assert.equal((ref.text.match(/周荷从柜边重新拿起蓝色折叠伞。/gu)??[]).length,1)
    assert.match(ref.text,/【[^】]+】周荷握紧蓝色折叠伞，没有松手。/u)
    const early=refs.filter(p=>p.season===1&&p.part===30)
    assert.equal(early.length,1)
    assert.match(early[0].text,/【[^】]+】周荷握紧蓝色折叠伞，没有松手。/u)
    assert.ok(request.相邻镜头参考.some(p=>p.上次==='周荷握紧蓝色折叠伞，没有松手。'))
    const proof=ref.text.match(/【([^】]+)】周荷握紧蓝色折叠伞，没有松手。/u)[1]
    const earlyProof=early[0].text.match(/【([^】]+)】周荷握紧蓝色折叠伞，没有松手。/u)[1]
    return JSON.stringify([
      {change:'0-1',proof:'【'+proof+'】',reason:'上季终场她没有松手。',after:'周荷站在原地，没有松手。'},
      {change:'0-2',proof:'【'+earlyProof+'】',reason:'外集同句仍可独立作证。',after:'弟弟退后一步。'},
    ])
  },memory,2)
  book.setPage(1,current,randomUUID(),1)
  const review={...book.key,part:1,revision:1,kind:'review',operation:randomUUID(),prompt:'查本集穿帮',after:null}
  await book.agent.run(review,()=>{})
  assert.equal(queries.length,1)
  assert.equal(queries[0].season,2)
  assert.equal(queries[0].episode,1)
  const turn=book.agent.room({...book.key,part:1}).turns.at(-1)
  assert.equal(turn.state,'written')
  assert.equal(turn.meta.edits[0].season,1)
  assert.equal(turn.meta.edits[0].part,200)
  assert.equal(turn.meta.edits[0].source,'周荷握紧蓝色折叠伞，没有松手。')
  assert.equal(turn.meta.edits[0].before,'周荷从柜边重新拿起蓝色折叠伞。')
  assert.equal(turn.meta.edits[1].season,1)
  assert.equal(turn.meta.edits[1].part,30)
  assert.equal(turn.meta.edits[1].source,'周荷握紧蓝色折叠伞，没有松手。')
  assert.equal(turn.meta.edits[1].before,'弟弟并没动。')
  assert.equal(turn.body,'周荷站在原地，没有松手。弟弟退后一步。')
  assert.equal(book.saves.length,0)
  const accepted=await book.agent.accept({...review,text:turn.body})
  assert.equal(accepted.ok,true)
  assert.equal(book.saves.at(-1).text,turn.body)
  assert.equal(book.saves.at(-1).base.number,1)
})

test('J101 截断的前季终场不经检索重引残句，同集独立原句仍保留',async()=>{
  const project='p'
  const body='弟弟声称姐姐拿走了车票，监控却证明她根本没'+('拿走车票。'+'雪'.repeat(34)+'。VIP7832。男孩开了口。'+'雨。'.repeat(900)).slice(0,1800)
  const current='姐姐没有拿走车票。'
  const memory=storyMemory({pages:async()=>[
    {project,season:1,episode:200,operation:'ep-200',revision:1,body},
  ],confirm:async()=>{}})
  const distant=await memory.context({project,season:2,episode:1,prompt:'VIP7832',recent:'',current})
  assert.equal(distant.memory.closing.partial,true)
  assert.equal(distant.memory.closing.episode,200)
  assert.match(distant.memory.sources[0].text,/^…拿走车票。/u)
  const independent='弟弟后来把车票夹回旧书。'
  const fact='她没有松手…'
  const otherSeason='她把蓝伞放回柜边。'
  const requirement='必须在本集查清车票去向。'
  const scene={current,season:2,part:1,material:[{name:'前季灵感总结',text:'上一季的设想。'}],requirement,
    memory:{...distant.memory,sources:[
      ...distant.memory.sources,
      {season:1,episode:200,text:independent,facts:[{quote:fact}]},
      {season:1,episode:30,text:otherSeason},
    ]},
  }
  let sent
  await inspectScene(async(input,out)=>{
    sent=JSON.parse(input.messages[1].content)
    out('[]')
    return {status:'written'}
  },{},scene,'VIP7832',()=>{})
  const refs=sent.本集及参考原文
  const idFor=quote=>{
    for (const page of refs) {
      const at=page.text.indexOf('】'+quote)
      if (at>=0) return {id:page.text.slice(page.text.lastIndexOf('【',at)+1,at),page}
    }
    assert.fail('没有找到原句：'+quote)
  }
  assert.ok(!refs.some(p=>p.text.includes('】拿走车票。')))
  assert.equal(distant.memory.closing.excerpt.startsWith('拿走车票。'),true)
  const closing=refs.find(p=>p.season===1&&p.part===200&&p.text.includes('VIP7832'))
  assert.match(closing.text,/【[^】]+】雪{34}。/u)
  const keep=idFor(independent)
  assert.equal(keep.page.season,1)
  assert.equal(keep.page.part,200)
  assert.equal(keep.page.text,'【'+keep.id+'】'+independent)
  const factShot=idFor(fact)
  assert.equal(factShot.page.part,200)
  assert.equal(factShot.page.text,'【'+factShot.id+'】'+fact)
  assert.equal(idFor(otherSeason).page.part,30)
  const apply=proof=>compareReview(JSON.stringify([{change:idFor(current).id,proof,reason:'核对。',after:'姐姐站在原地。'}]),scene)
  assert.equal(apply(keep.id).edits[0].source,independent)
  assert.equal(apply(keep.id).edits[0].part,200)
  assert.equal(apply(factShot.id).edits[0].source,fact)
  assert.equal(apply(idFor(otherSeason).id).edits[0].source,otherSeason)
  const asked=apply(idFor(requirement).id)
  assert.equal(asked.edits[0].source,requirement)
  assert.equal(asked.edits[0].part,'写这版时的作者要求')
})
