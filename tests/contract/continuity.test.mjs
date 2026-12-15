import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { correct, correctionDiff } from '../../apps/desktop/agent/goals/continuity.mjs'
import { evidence, inspect, adjudicate, sceneNotes } from '../../apps/desktop/agent/goals/scene-check.mjs'

const pause = () => new Promise(resolve => setTimeout(resolve, 5))

function withMemory(t,run) {
  const b=fixture(t,run)
  const index=openIndex(':memory:',b.shelf)
  t.after(index.close)
  Object.assign(b.memory,storyMemory(index,b.credits.write))
  b.request.continuity=true
  return b
}

function saved(b,season,episode,text,{revision=1,operation=randomUUID(),restored_from}={}) {
  b.pages.set(season===1?episode:season+':'+episode,{text,status:'saved',revision:{number:revision},
    receipt:{operation,target:{project:b.request.project,season,episode},...(restored_from?{restored_from}:{})}})
  return operation
}

test('场记能从相邻镜头直接定位物件的三个出处，即使中间出现了另一份资料',()=>{
  const [,task]=inspect({season:1},{设定:{},前后参照:[],本次范围:[
    {episode:2,text:'她还回了登记簿。'},
    {episode:3,text:'她攥着登记簿。他把名单给她。她将登记簿放进背包。'},
  ]})
  const [row]=JSON.parse(task.content).相邻镜头
  assert.equal(row.后续,'【3-3】她将登记簿放进背包。')
})

const earlier='门童把红伞放进柜子。'
const later='门童撑着红伞出门。'
const fix='门童把红伞抱在胸口。'
const proposed=(change='2-1',proof='3-1',after=fix)=>JSON.stringify({
  edits:[{change,proof,reason:'柜里的伞不能凭空回来。',after}],
})
const accepted='{"conflict":true,"keep":true,"reason":"红伞一直在他手里。"}'
const scenes=['雨声。',earlier,later,proposed(),accepted]
const launch=b=>b.goals.execute({...b.request,continuity:true})

test('作者原句能证明本次新稿写错金额，只改稿不改题，确认过的改法能看到依据',async t=>{
  const prompt='父亲摔了一跤。儿子卖碗只得了五十块。'
  const first='小田把卖碗得来的六十五块全给了父亲。'
  const after='小田把卖碗得来的五十块全给了父亲。'
  const b=fixture(t,(req,n)=>{
    if (n===1) return first
    const data=JSON.parse(req.messages[1].content)
    if (n===2) {
      assert.match(data.作者要求,/【委托-2】儿子卖碗只得了五十块。/)
      return JSON.stringify({edits:[{change:'1-1',proof:'委托-2',reason:'钱数写错。',after}]})
    }
    assert.equal(data.作者要求,prompt)
    assert.equal(data.对照[0].原文证据,'儿子卖碗只得了五十块。')
    assert.equal(data.拟改[0].text,after)
    return JSON.stringify({conflict:true,keep:true,reason:'成交金额已经照作者要求恢复。'})
  })
  const request={...b.request,prompt,end:1,continuity:true}
  b.goals.execute(request)
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.status().prompt,prompt)
  assert.equal(b.pages.get(1).text,after)
  const change=await b.goals.execute({...request,action:'correction',index:0})
  assert.equal(change.before,first)
  assert.equal(change.after,after)
  assert.match(change.work,/儿子卖碗只得了五十块/)
  assert.equal(b.calls.length,3)
})

test('委托编号没有写权限，也不能冒充分集现场或不存在的证据',()=>{
  const prompt='总价确实是五十元。'
  const material={设定:{},前后参照:[],本次范围:[{episode:2,text:earlier}]}
  assert.throws(()=>evidence(proposed('委托-1','2-1'),material,prompt))
  assert.throws(()=>evidence(proposed('2-1','委托-2'),material,prompt))
  const note={episode:2,recap:'收到钱。',facts:[{about:'总价',knowledge:'五十元。',proof:'委托-1'}]}
  assert.deepEqual(sceneNotes(JSON.stringify({notes:[note]}),material,[{target:{episode:2},operation:randomUUID()}],prompt),[])
})

test('旧录像中的人物没有复活，复核必须看到未删去时间交代的原稿',async t=>{
  const prompt='父亲去年病故。'
  const old='屏幕里放着两年前的录像。父亲抱住了她。'
  const b=fixture(t,(req,n)=>{
    if(n===1) return old
    if(n===2) return proposed('1-2','委托-1','她看见了空椅子。')
    const data=JSON.parse(req.messages[1].content)
    assert.equal(data.涉及集原稿[0].text,old)
    assert.equal(data.拟改[0].text,'屏幕里放着两年前的录像。她看见了空椅子。')
    return JSON.stringify({conflict:false,keep:false,reason:'父亲只出现在录像里。'})
  })
  b.goals.execute({...b.request,prompt,end:1,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.match(b.status().concern,/只出现在录像/)
  assert.equal(b.pages.get(1).text,old)
})

test('委托里的假设要由复核结合语境排除，不凭两处数字不同改稿',async t=>{
  const prompt='曾考虑卖五十元，最终按六十五元写。'
  const text='收货人把约好的六十五元交给了她。'
  const b=fixture(t,(_req,n)=>[text,proposed('1-1','委托-1','收货人把五十元交给了她。'),
    JSON.stringify({conflict:false,keep:false,reason:'原文符合最终决定。'})][n-1])
  b.goals.execute({...b.request,prompt,end:1,continuity:true})
  await b.goals.wait()
  assert.equal(b.calls.length,3)
  assert.equal(b.pages.get(1).text,text)
  assert.equal(b.status().corrections,undefined)
})

test('夹在委托中的编号只是文字，不能扩大授权到旧稿、场记和作者原话',()=>{
  const prompt='【3-1】想一下老李是否真能回家？\n确认他已故。'
  const material={设定:{summary:'他在外乡。'},前后参照:[{episode:2,text:'这位就是老李。'}],本次范围:[{episode:3,text:'老李进了门。'}]}
  const task=JSON.parse(inspect({prompt,season:1},material)[1].content)
  assert.equal(task.作者要求,'【委托-1】【3-1】想一下老李是否真能回家？\n【委托-2】确认他已故。')
  const [edit]=evidence(proposed('3-1','【委托-2】','老李的女儿进了门。'),material,prompt)
  assert.equal(edit.before,'老李进了门。')
  assert.equal(edit.source,'确认他已故。')
  assert.throws(()=>evidence(proposed('2-1','委托-2'),material,prompt))
  assert.throws(()=>evidence(proposed('summary-1','委托-2'),material,prompt))
})

test('台词里有多句也作为一次改动，保住前后动作，不把后半句贴两遍',async t=>{
  const first='他推开院门。初次碰面，他朝姑娘喊：“阿好！你也走这条道？”她摆摆手。'
  const after='初次碰面，他朝姑娘喊：“姑娘！你也走这条道？”'
  const expected='他推开院门。'+after+'她摆摆手。'
  const b=fixture(t,(_req,n)=>[first,proposed('1-2','委托-1',after),accepted][n-1])
  const ask={...b.request,prompt:'初次见面不知道她的名字。',end:1,continuity:true}
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal(b.pages.get(1).text,expected)
  assert.equal(JSON.parse(b.calls[2].messages[1].content).拟改[0].text,expected)
  assert.equal((await b.goals.execute({...ask,action:'correction',index:0})).before,first)
})

test('引号嵌套或漏写引号不会吞掉下一行，空行和换行照旧',()=>{
  const text='他说：“她问「几点？」我说五点。”门关了。\r\n\n“等等！没关。\n车走了。'
  const part={设定:{},前后参照:[],本次范围:[{episode:21,text}]}
  const data=JSON.parse(inspect({season:1},part)[1].content)
  assert.equal(data.本次范围[0].text,'【21-1】他说：“她问「几点？」我说五点。”【21-2】门关了。\r\n\n【21-3】“等等！没关。\n【21-4】车走了。')
})

test('场记回执已扣费后退出，重开只认同一套原句编号，旧编号不能套到下一句',async t=>{
  for (const old of [true,false]) {
    const b=fixture(t,()=>proposed('1-1','委托-1','她带着蓝伞走了。'))
    const work={project:b.request.project,season:1,episode:1}
    const operation=randomUUID()
    b.pages.set(1,{text:'她带着红伞走了。',revision:{number:1},receipt:{operation,target:work}})
    const plan={...b.request,prompt:'她拿的是蓝伞。',written:[operation],saved:1,phase:'scan',end:1,cursor:2,last:1}
    const rows=new Map()
    const store={get:(_,key)=>rows.get(key),save:(_p,patch,extra)=>{
      Object.assign(plan,patch)
      if (extra) rows.set(extra.key,extra.data)
      if (patch.pending?.returned) throw new Error('关窗')
    }}
    const env={plan,store,credits:b.credits,read:async cmd=>(await b.shelf(cmd)).value,signal:new AbortController().signal}
    await assert.rejects(correct(env),/关窗/)
    if (old) delete rows.get('continuity/1').numbered
    await correct(env)
    assert.equal(b.calls.length,1)
    assert.equal(b.pages.get(1).revision.number,1)
    if (old) {
      assert.match(plan.concern,/编号/)
      assert.equal(plan.state,'done')
    } else assert.equal(plan.phase,'judge')
  }
})

test('后场还要用到的物件可以在前场修正，复核须看到完整结尾和改动旁边的原句',async t=>{
  const action='转身碰倒了搪瓷缸。'
  const ending='临上车，他把红伞交给老人。'
  const b=fixture(t,(req,n)=>{
    if (n===5) {
      const data=JSON.parse(req.messages[1].content)
      assert.equal(data.本次范围,undefined)
      assert.deepEqual(data.涉及集原稿,[{episode:2,text:earlier+action}])
      assert.deepEqual(data.拟改.map(p=>p.text),['雨声。',fix+action,later+ending])
      return accepted
    }
    return ['雨声。',earlier+action,later+ending,proposed()][n-1]
  })
  launch(b)
  await b.goals.wait()
  assert.equal(b.pages.get(2).text,fix+action)
  assert.equal(b.pages.get(3).text,later+ending)
  assert.equal(b.calls.length,5)
})

test('S4 从第 150 集回查第 30 集，修第 148 集后再写完。模拟两百集，收尾两集也有核对',async t=>{
  const dead='父亲已安葬在北山。',wrong='今天，父亲亲手把信递给她。',right='今天，她找到父亲寄存的旧信。'
  let checks=0,judges=0,writes=0,revised=false
  const b=fixture(t,req=>{
    const data=JSON.parse(req.messages[1].content.replace(/^.*\n/,''))
    if (data.拟改) {
      judges++
      assert.equal(data.拟改.find(p=>p.episode===148).text,right)
      assert.equal(data.拟改.find(p=>p.episode===30).text,dead)
      assert.deepEqual(data.对照,[{原文证据:dead,原句:wrong,拟改:right}])
      assert.ok(!JSON.stringify(data).includes('柜里的伞不能凭空回来'))
      return accepted
    }
    if (data.本次范围) {
      checks++
      if (writes===150) {
        assert.ok(data.本次范围.some(e=>e.episode===30 && e.text==='【30-1】'+dead))
        assert.equal(data.本次范围.some(e=>e.episode===14),false)
        return proposed('148-1','30-1',right)
      }
      return '{"edits":[]}'
    }
    writes++
    if (writes===151) revised=data.material.some(s=>s.name===148 && s.text===right)
    return writes===30?dead:writes===148?wrong:'院墙换新。第 '+writes+' 天。'
  })
  b.options.recall=({episode})=>({memory:{sources:episode===151?[{season:1,episode:30},{season:2,episode:14}]:[]}})
  b.request.end=200
  launch(b)
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.deepEqual([writes,checks,judges],[200,67,1])
  assert.equal(revised,true)
  assert.equal(b.pages.get(30).revision.number,1)
  assert.equal(b.pages.get(148).text,right)
  assert.deepEqual(b.status().corrections,[{episode:148}])
  assert.equal(b.status().usage.paid,268*30)
  const change=await b.goals.execute({...b.request,action:'correction',index:0})
  assert.deepEqual(change.target,{project:b.request.project,season:1,episode:148})
  assert.deepEqual([change.beforeRevision,change.afterRevision],[1,2])
  assert.equal(change.before,wrong)
  assert.equal(change.after,right)
})

test('暂停时收好建议，继续只复核。整个修改已写但响应丢失，按操作号恢复且能对照',async t=>{
  const b=fixture(t,(_req,n)=>{
    if(n===4) b.goals.execute({...b.request,action:'stop'})
    return scenes[n-1]
  })
  launch(b)
  await b.goals.wait()
  assert.equal(b.status().state,'paused')
  assert.equal(b.status().phase,'judge')
  b.options.lost=true
  b.goals.execute({...b.status(),action:'resume'})
  await b.goals.wait()
  assert.equal(b.status().phase,'repair')
  assert.equal(b.pages.get(2).text,fix)
  b.goals.execute({...b.status(),action:'resume'})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(2).revision.number,2)
  assert.equal(b.calls.length,5)
  const diff=await b.goals.execute({...b.status(),action:'correction',index:0})
  assert.equal(diff.before,earlier)
  assert.equal(diff.after,fix)
  assert.equal(diff.work,'依据「'+later+'」。柜里的伞不能凭空回来。')
})

test('回忆与同名误判被否决、写入撞手改，原稿仍在且交卷不追加审读',async t=>{
  for (const conflict of [true,false]) {
    const b=fixture(t,(_req,n)=>!conflict && n===5 ? '{"conflict":false,"keep":true,"reason":"是回忆，同名不同人。"}':scenes[n-1])
    b.options.conflict=conflict
    launch(b)
    await b.goals.wait()
    assert.equal(b.status().state,'done')
    assert.match(b.status().concern,conflict?/新修改/:/回忆/)
    if (!conflict) {
      assert.ok(b.status().concern.includes('没有认定原稿有错'))
      assert.ok(b.status().concern.includes('原句　'+earlier))
      assert.ok(b.status().concern.includes('未采用的提议　'+fix))
    }
    assert.equal(b.pages.get(2).text,earlier)
    assert.equal(b.calls.length,5)
  }
})

test('作者在场记读完后手改，旧建议不再发给审稿，仍能往后写',async t=>{
  const b=fixture(t,(_req,n)=>{
    if (n===4) {
      const p=b.pages.get(2)
      b.pages.set(2,{...p,text:'作者另写',revision:{number:2},receipt:{...p.receipt,operation:randomUUID()}})
    }
    if(n===5)return '新一天。'
    return scenes[n-1] ?? '{"edits":[]}'
  })
  b.request.end=4
  launch(b)
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(2).text,'作者另写')
  assert.equal(b.pages.get(4).text,'新一天。')
  assert.equal(b.calls.length,6)
})

test('同集另一句能证明冲突，同一句不能自证，复核看到完整原稿和改后上下文',async t=>{
  const original='叶子没接笔。她把那支钢笔也放回合同上。院里起风了。'
  const after='递笔的人把那支钢笔放在桌角。'
  const reason='叶子没接笔，不能由她把笔放回，钢笔由递笔的人放在桌角。'
  const reply=JSON.stringify({edits:[{change:'1-2',proof:'1-1',reason,after}]})
  const material={设定:{},前后参照:[],本次范围:[{episode:1,text:original}]}
  const [edit]=evidence(reply,material,'')
  assert.equal(edit.episode,1)
  assert.equal(edit.before,'她把那支钢笔也放回合同上。')
  assert.equal(edit.source,'叶子没接笔。')
  assert.equal(edit.after,after)
  assert.throws(()=>evidence(JSON.stringify({edits:[{change:'1-2',proof:'1-2',reason,after}]}),material,''),RangeError)
  const b=fixture(t,(req,n)=>{
    if(n===1) return original
    if(n===2) return reply
    if(n===3) {
      const data=JSON.parse(req.messages[1].content)
      assert.deepEqual(data.涉及集原稿,[{episode:1,text:original}])
      assert.deepEqual(data.拟改.map(p=>p.text),['叶子没接笔。'+after+'院里起风了。'])
      assert.deepEqual(data.对照,[{原文证据:'叶子没接笔。',原句:'她把那支钢笔也放回合同上。',拟改:after}])
      return JSON.stringify({conflict:true,keep:true,reason:'叶子没接笔，钢笔一直在递笔的人手里，由他放在桌角，不再放回合同上。'})
    }
  })
  b.goals.execute({...b.request,prompt:'叶子没接到笔。',end:1,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(1).text,'叶子没接笔。'+after+'院里起风了。')
  assert.equal(b.calls.length,3)
})

test('同批多项修改不能改动另一条用来作证的原文，证据未动的多项改法可以同时生效',()=>{
  const first='叶子没接笔。她把那支钢笔也放回合同上。'
  const second='桌上压着收据。'
  const cross={设定:{},前后参照:[],本次范围:[{episode:1,text:first},{episode:2,text:second}]}
  assert.throws(()=>evidence(JSON.stringify({edits:[
    {change:'1-2',proof:'2-1',reason:'她没接笔，不能把笔放回。',after:'她把那支钢笔放在桌角。'},
    {change:'2-1',proof:'1-1',reason:'收据不该出现。',after:'桌角空着。'},
  ]}),cross,''),RangeError)
  const same={设定:{},前后参照:[],本次范围:[{episode:1,text:first+second}]}
  assert.throws(()=>evidence(JSON.stringify({edits:[
    {change:'1-2',proof:'1-3',reason:'她没接笔，不能把笔放回。',after:'她把那支钢笔放在桌角。'},
    {change:'1-3',proof:'1-1',reason:'收据不该出现。',after:'桌角空着。'},
  ]}),same,''),RangeError)
  const batch=evidence(JSON.stringify({edits:[
    {change:'1-2',proof:'1-1',reason:'她没接笔，不能把笔放回。',after:'她把那支钢笔放在桌角。'},
    {change:'1-3',proof:'1-1',reason:'收据不该出现。',after:'桌角空着。'},
  ]}),same,'')
  assert.deepEqual(batch.map(e=>e.after),['她把那支钢笔放在桌角。','桌角空着。'])
})

test('用另一页的原句作证。不能引用自己、编造证据或修改别人的集',()=>{
  const data={本次范围:[{episode:2,text:earlier}],前后参照:[{episode:3,text:later}],设定:{}}
  assert.equal(evidence(proposed(),data)[0].source,later)
  assert.equal(evidence(proposed('【2-1】','3-1','【2-1】'+fix),data)[0].after,fix)
  assert.throws(()=>evidence(proposed('2-1','3-1','【1-1】'+fix),data))
  assert.throws(()=>evidence(proposed('2-1','2-1'),data))
  assert.throws(()=>evidence(proposed('2-1','94-1'),data))
  assert.throws(()=>evidence(proposed('3-1','2-1'),data))
  assert.throws(()=>evidence('{"edits":[null]}',data))
})

test('纠偏和打磨是同一份委托。打磨必须接续修正后的正文和版本',async t=>{
  let input
  const b=fixture(t,(r,n)=>{
    if (n<=5) return scenes[n-1]
    input=JSON.parse(r.messages[1].content)
    return '{"items":[]}'
  })
  b.request.level='light'
  launch(b)
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(input.本次范围[1].text,fix)
  assert.equal(b.status().usage.paid,6*30)
  assert.equal(b.pages.get(2).revision.number,2)
  assert.throws(()=>b.goals.execute({...b.request,continuity:false}))
})

test('场记核对复用异步账本，等回余额与任务用量',async t=>{
  const b=fixture(t,(_req,n)=>n===1?'她把伞带走了。':'{"edits":[]}')
  const sync={balance:b.credits.balance,taskUsage:b.credits.taskUsage}
  b.credits.balance=async()=>{await pause();return sync.balance()}
  b.credits.taskUsage=async task=>{await pause();return sync.taskUsage(task)}
  const request={...b.request,prompt:'核对道具。',end:1,continuity:true}
  await b.goals.execute(request)
  await b.goals.wait()
  const view=await b.status()
  assert.equal(view.state,'done')
  assert.deepEqual({...view.usage},{tokens:60,paid:60,pending:0})
  assert.equal(b.calls.length,2)
  assert.equal(b.pages.get(1).text,'她把伞带走了。')
})

const ticket='这趟车票号定为17号。'
const ticket17='她把写着17号的车票递过去。'
const ticket71='她把写着71号的车票递过去。'
const check71='检票员看了一眼71号车票。'
const check17='检票员看了一眼17号车票。'
const ticketOk='{"conflict":true,"keep":true,"reason":"票号按作者要求写。"}'
const handEdit=b=>{
  const p=b.pages.get(1)
  b.pages.set(1,{...p,text:ticket71,revision:{number:2},receipt:{...p.receipt,operation:randomUUID()}})
}

test('手改票号后旧委托不再作证，扫描不会把相邻集改回旧号',async t=>{
  let scanned
  const b=fixture(t,(req,n)=>{
    if(n===1)return ticket17
    if(n===2){handEdit(b);return check71}
    if(n===3){
      scanned=JSON.parse(req.messages[1].content)
      return JSON.stringify(scanned).includes('车票号定为17号') ? proposed('2-1','委托-1',check17) : '{"edits":[]}'
    }
    return ticketOk
  })
  b.goals.execute({...b.request,prompt:ticket,end:2,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(1).text,ticket71)
  assert.equal(b.pages.get(2).text,check71)
  assert.equal(b.status().corrections,undefined)
  assert.ok(!JSON.stringify(scanned).includes('车票号定为17号'))
  assert.equal(b.calls.length,3)
  assert.equal(b.status().usage.paid,90)
})

test('旧委托失效后，扫描仍吐出的委托证据不能进入复核',async t=>{
  const b=fixture(t,(req,n)=>{
    if(n===1)return ticket17
    if(n===2){handEdit(b);return check71}
    if(n===3)return proposed('2-1','委托-1',check17)
    return ticketOk
  })
  b.goals.execute({...b.request,prompt:ticket,end:2,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(2).text,check71)
  assert.match(b.status().concern,/保留原稿/)
  assert.equal(b.status().corrections,undefined)
  assert.equal(b.calls.length,3)
})

test('同文恢复也产生新操作号，旧委托不能独自作证，当前原稿仍可由原文作证',async t=>{
  let scanned
  const b=fixture(t,(req,n)=>{
    if(n===1)return ticket17
    if(n===2){
      const p=b.pages.get(1)
      b.pages.set(1,{...p,revision:{number:2},receipt:{...p.receipt,operation:randomUUID(),restored_from:1}})
      return check71
    }
    if(n===3){
      scanned=JSON.parse(req.messages[1].content)
      return JSON.stringify(scanned).includes('车票号定为17号') ? proposed('2-1','委托-1',check17) : '{"edits":[]}'
    }
    return ticketOk
  })
  b.goals.execute({...b.request,prompt:ticket,end:2,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(1).text,ticket17)
  assert.equal(b.pages.get(2).text,check71)
  assert.equal(b.status().corrections,undefined)
  assert.ok(!JSON.stringify(scanned).includes('车票号定为17号'))
  const material={设定:{},前后参照:[{episode:1,text:ticket17}],本次范围:[{episode:2,text:check71}]}
  assert.equal(evidence(proposed('2-1','1-1',check17),material,'')[0].source,ticket17)
  const newer={...material,前后参照:[{episode:1,text:ticket71}]}
  assert.equal(evidence(proposed('2-1','1-1','检票员核对了71号车票。'),newer,'')[0].source,ticket71)
})

test('手改后委托失效，不挡当前原文独立作证的真实纠偏',async t=>{
  const hand='门童把红伞放进柜子。'
  const wrong='门童撑着红伞出门。'
  const fixed='门童把红伞抱在胸口。'
  let scanned, reviewed
  const b=fixture(t,(req,n)=>{
    if(n===1)return '雨声。'
    if(n===2){
      const p=b.pages.get(1)
      b.pages.set(1,{...p,text:hand,revision:{number:2},receipt:{...p.receipt,operation:randomUUID()}})
      return wrong
    }
    if(n===3){
      scanned=JSON.parse(req.messages[1].content)
      return proposed('2-1','1-1',fixed)
    }
    if(n===4){
      reviewed=JSON.parse(req.messages[1].content)
      return accepted
    }
    throw new Error('不应再请求模型 '+n)
  })
  b.goals.execute({...b.request,prompt:ticket,end:2,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(1).text,hand)
  assert.equal(b.pages.get(2).text,fixed)
  assert.deepEqual(b.status().corrections,[{episode:2}])
  assert.ok(!JSON.stringify(scanned).includes('车票号定为17号'))
  assert.ok(JSON.stringify(scanned).includes(hand))
  assert.equal(reviewed.作者要求,'')
  assert.equal(reviewed.对照[0].原文证据,hand)
  assert.equal(b.calls.length,4)
  assert.equal(b.status().usage.paid,120)
})

test('跨批后手改旧集，第二批仍不让旧委托改回新号',async t=>{
  const ep2='检票员看了一眼17号车票。'
  const ep3='她把17号车票收好。'
  const ep4='她又举起71号车票。'
  let second
  const b=fixture(t,(req,n)=>{
    if(n===1)return ticket17
    if(n===2)return ep2
    if(n===3)return ep3
    if(n===4){
      assert.ok(JSON.stringify(JSON.parse(req.messages[1].content)).includes('车票号定为17号'))
      return '{"edits":[]}'
    }
    if(n===5){handEdit(b);return ep4}
    if(n===6){
      second=JSON.parse(req.messages[1].content)
      return JSON.stringify(second).includes('车票号定为17号') ? proposed('4-1','委托-1','她又举起17号车票。') : '{"edits":[]}'
    }
    return ticketOk
  })
  b.goals.execute({...b.request,prompt:ticket,end:4,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(1).text,ticket71)
  assert.equal(b.pages.get(4).text,ep4)
  assert.equal(b.status().corrections,undefined)
  assert.ok(!JSON.stringify(second).includes('车票号定为17号'))
  assert.equal(b.calls.length,6)
  assert.equal(b.status().usage.paid,180)
})

test('复核后写入前作者手改，依据旧委托的改法不再保存',async t=>{
  const b=fixture(t,(req,n)=>{
    if(n===1)return '雨点敲着车窗。'
    if(n===2)return check71
    if(n===3)return '她把车票收进口袋。'
    if(n===4){
      assert.ok(JSON.stringify(JSON.parse(req.messages[1].content)).includes('车票号定为17号'))
      return proposed('2-1','委托-1',check17)
    }
    if(n===5){
      const p=b.pages.get(1)
      b.pages.set(1,{...p,text:'她亮出71号车票。',revision:{number:2},receipt:{...p.receipt,operation:randomUUID()}})
      return ticketOk
    }
    throw new Error('不应再请求模型 '+n)
  })
  b.goals.execute({...b.request,prompt:ticket,end:3,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(1).text,'她亮出71号车票。')
  assert.equal(b.pages.get(2).text,check71)
  assert.match(b.status().concern,/新修改/)
  assert.equal(b.status().corrections,undefined)
  assert.equal(b.calls.length,5)
  assert.equal(b.status().usage.paid,150)
})

test('依据委托的合法改法写入后响应丢失，按操作号重放仍能收尾且不重复扣费',async t=>{
  const prompt='她拿的是蓝伞。'
  const first='她带着红伞走了。'
  const after='她带着蓝伞走了。'
  const accepted='{"conflict":true,"keep":true,"reason":"作者指定蓝伞。"}'
  const b=fixture(t,(_req,n)=>[first,proposed('1-1','委托-1',after),accepted][n-1])
  b.options.lost=true
  b.goals.execute({...b.request,prompt,end:1,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'paused')
  assert.equal(b.status().phase,'repair')
  assert.equal(b.pages.get(1).text,after)
  assert.equal(b.calls.length,3)
  b.goals.execute({...b.status(),action:'resume'})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(1).text,after)
  assert.equal(b.pages.get(1).revision.number,2)
  assert.deepEqual(b.status().corrections,[{episode:1}])
  assert.equal(b.calls.length,3)
  assert.equal(b.status().usage.paid,90)
  const diff=await b.goals.execute({...b.status(),action:'correction',index:0})
  assert.equal(diff.before,first)
  assert.equal(diff.after,after)
  assert.ok(diff.work.includes('蓝伞'))
})

test('本计划合法纠正后新修订仍归本计划，未改变的委托可继续纠正后批',async t=>{
  let second
  const b=fixture(t,(req,n)=>{
    if(n===1)return ticket17
    if(n===2)return '检票员看了17号车票。'
    if(n===3)return '她把71号车票放回口袋。'
    if(n===4){
      assert.ok(JSON.stringify(JSON.parse(req.messages[1].content)).includes('车票号定为17号'))
      return proposed('3-1','委托-1','她把17号车票放回口袋。')
    }
    if(n===5)return ticketOk
    if(n===6)return '她举起71号车票挥手。'
    if(n===7){
      second=JSON.parse(req.messages[1].content)
      assert.ok(JSON.stringify(second).includes('车票号定为17号'))
      assert.ok(JSON.stringify(second).includes('她把17号车票放回口袋。'))
      return proposed('4-1','委托-1','她举起17号车票挥手。')
    }
    return ticketOk
  })
  b.request.prompt=ticket
  b.request.end=4
  launch(b)
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(3).text,'她把17号车票放回口袋。')
  assert.equal(b.pages.get(4).text,'她举起17号车票挥手。')
  assert.deepEqual(b.status().corrections,[{episode:3},{episode:4}])
  assert.equal(b.calls.length,8)
  assert.equal(b.status().usage.paid,240)
})

test('组外旧集在第二次扫描落盘前手改，basis 原子拦住旧委托改写第六集',async t=>{
  const prompt='这家人都姓夏。'
  const ep=n=>n===6?'她写下冬字。':`她写下夏字，第${n}封。`
  let commit,scanned
  const b=fixture(t,(req,n)=>{
    if(n<=3)return ep(n)
    if(n===4)return '{"edits":[]}'
    if(n<=7)return ep(n-1)
    if(n===8){
      scanned=JSON.parse(req.messages[1].content)
      return proposed('6-1','委托-1','她写下夏字。')
    }
    if(n===9)return ticketOk
    throw new Error('不应再请求模型 '+n)
  })
  b.options.beforeRevise=cmd=>{
    if(!cmd.edits.some(e=>e.target.episode===6))return
    commit=cmd
    const p=b.pages.get(1)
    b.pages.set(1,{...p,text:'她写下冬字，第1封。',revision:{number:2},receipt:{...p.receipt,operation:randomUUID()}})
  }
  b.goals.execute({...b.request,prompt,end:6,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(1).text,'她写下冬字，第1封。')
  assert.equal(b.pages.get(6).text,'她写下冬字。')
  assert.equal(b.status().corrections,undefined)
  assert.ok(scanned.作者要求.includes('这家人都姓夏。'))
  assert.equal(commit.dependencies.some(d=>d.target.episode===1),false)
  assert.equal(typeof commit.basis,'string')
  assert.match(b.status().concern,/新修改/)
  assert.equal(b.calls.length,9)
  assert.equal(b.status().usage.paid,270)
})

test('当前原文与旧委托句子相同，仍按原文来源独立作证',async t=>{
  const prompt='窗外下着雨。'
  let scanned
  const b=fixture(t,(req,n)=>{
    if(n===1)return '她推开窗。'
    if(n===2){
      const p=b.pages.get(1)
      b.pages.set(1,{...p,text:'她关上窗。',revision:{number:2},receipt:{...p.receipt,operation:randomUUID()}})
      return '窗外下着雨。她收好伞。'
    }
    if(n===3)return '她把伞撑开。'
    if(n===4){scanned=JSON.parse(req.messages[1].content);return proposed('3-1','2-1','她把伞收进包里。')}
    if(n===5)return ticketOk
    throw new Error('不应再请求模型 '+n)
  })
  b.goals.execute({...b.request,prompt,end:3,continuity:true})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.pages.get(1).text,'她关上窗。')
  assert.equal(b.pages.get(2).text,'窗外下着雨。她收好伞。')
  assert.equal(b.pages.get(3).text,'她把伞收进包里。')
  assert.equal(scanned.作者要求,'')
  assert.deepEqual(b.status().corrections,[{episode:3}])
  assert.equal(b.calls.length,5)
  assert.equal(b.status().usage.paid,150)
})

test('旧在途修订没有冻结依据版本时保留原稿并安全退出',async t=>{
  const b=fixture(t,()=>{throw new Error('不应请求模型')})
  const work={project:b.request.project,season:1,episode:1}
  const original=randomUUID(),revised=randomUUID()
  b.pages.set(1,{text:'她带着红伞走了。',status:'saved',revision:{number:1},receipt:{operation:original,target:work}})
  const plan={...b.request,prompt:'她拿的是蓝伞。',written:[original],saved:1,phase:'repair',end:1,cursor:2,last:1}
  const rows=new Map([['continuity/1',{dependencies:[],fixes:[{episode:1,original,source:'她拿的是蓝伞。',
    reason:'颜色不对。',edit:{target:work,operation:revised,base:{number:1},replacement:{text:'她带着蓝伞走了。'}}}]}]])
  const store={get:(_,key)=>rows.get(key),save:(_p,patch,extra)=>{
    Object.assign(plan,patch)
    if(extra)rows.set(extra.key,extra.data)
  }}
  const env={plan,store,credits:b.credits,read:async cmd=>(await b.shelf(cmd)).value,signal:new AbortController().signal}
  await correct(env)
  assert.equal(plan.state,'done')
  assert.match(plan.concern,/保留原稿/)
  assert.equal(b.pages.get(1).text,'她带着红伞走了。')
  assert.equal(b.pages.get(1).receipt.operation,original)
  assert.equal(b.calls.length,0)
})

test('J103 第二季首集连续写作对照上一季正式终场自行纠偏，复核看到前季依据，只改本季原稿',async t=>{
  const finale='弟弟把右掌贴上玻璃。周荷握紧蓝色折叠伞，没有松手。'
  const wrong='周荷从柜边重新拿起蓝色折叠伞。弟弟并没动。'
  const fixed='周荷仍握着蓝色折叠伞，没有松手。'
  const after=fixed+'弟弟并没动。'
  const prompt='续写一集，紧接上一季最后一秒。'
  let scan,review
  const b=fixture(t,async (req,n)=>{
    const raw=req.messages[1].content
    if(n===1) return wrong
    if(n===2){
      scan=JSON.parse(raw)
      const proof=scan.前季终场?.text.match(/【([^】]+)】周荷握紧蓝色折叠伞，没有松手。/u)?.[1]
      if(!proof) return '{"edits":[]}'
      return JSON.stringify({edits:[{change:'1-1',proof:'【'+proof+'】',
        reason:'上一季终场周荷没有松手，不能无依据重新拿起。',after:fixed}]})
    }
    if(n===3){
      review=JSON.parse(raw)
      return JSON.stringify({conflict:true,keep:true,reason:'上一季终场已写明周荷没有松手，改后接得上。'})
    }
    throw new Error('不应再请求模型 '+n)
  })
  const target=(episode)=>({project:b.request.project,season:1,episode})
  for(const [episode,text] of [[1,'第一季开场。'],[30,'第一季中段。'],[200,finale]])
    b.pages.set(episode,{text,status:'saved',revision:{number:1},
      receipt:{operation:randomUUID(),target:target(episode)}})
  const ask={...b.request,season:2,start:1,end:1,prompt,continuity:true}
  const status=()=>b.goals.execute({...ask,action:'status'})
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal(status().state,'done',status().message ?? status().concern)
  assert.ok(scan && review,'应经过场记扫描与独立复核')
  assert.equal(scan.本季,2)
  assert.deepEqual(scan.前后参照,[],'上一季终场不混入本季前后参照')
  assert.match(scan.本次范围[0].text,/^【1-1】周荷从柜边重新拿起蓝色折叠伞。/u)
  assert.deepEqual({season:scan.前季终场?.season,episode:scan.前季终场?.episode},{season:1,episode:200})
  assert.match(scan.前季终场.text,/【1-200-1】弟弟把右掌贴上玻璃。【1-200-2】周荷握紧蓝色折叠伞，没有松手。/u)
  const row=scan.相邻镜头.find(item=>item.前季===1&&item.前场===200)
  assert.ok(row,'相邻镜头应连上上一季终场与本季首集')
  assert.match(row.上场,/【1-200-2】周荷握紧蓝色折叠伞，没有松手。/u)
  assert.match(row.下场,/【1-1】周荷从柜边重新拿起蓝色折叠伞。/u)
  assert.equal(review.第几季,2)
  assert.deepEqual(review.涉及集原稿,[{episode:1,text:wrong}])
  assert.deepEqual(review.对照,[{原文证据:'周荷握紧蓝色折叠伞，没有松手。',原句:'周荷从柜边重新拿起蓝色折叠伞。',拟改:fixed}])
  assert.deepEqual(review.前季终场,{season:1,episode:200,text:finale})
  assert.deepEqual(review.拟改,[{episode:1,text:after}],'前季末集号不进入本季拟改时间线')
  assert.deepEqual(status().corrections,[{episode:1}])
  assert.equal(b.pages.get('2:1').text,after)
  assert.equal(b.pages.get('2:1').revision.number,2)
  assert.equal(b.pages.get(200).text,finale)
  assert.equal(b.pages.get(200).revision.number,1)
  assert.equal(b.calls.length,3)
  assert.equal(status().usage.paid,90)
  const change=await b.goals.execute({...ask,action:'correction',index:0})
  assert.equal(change.before,wrong)
  assert.equal(change.after,after)
  assert.equal(change.work,'依据第 1 季第 200 集「周荷握紧蓝色折叠伞，没有松手。」。上一季终场周荷没有松手，不能无依据重新拿起。')
  assert.deepEqual(change.target,{project:b.request.project,season:2,episode:1})
  assert.deepEqual([change.beforeRevision,change.afterRevision],[1,2])
  assert.notEqual(change.beforeOperation,b.pages.get(200).receipt.operation)
  assert.equal(Object.hasOwn(change,'afterOperation'),false)
})

test('J103 前季末集与本季首集集号相同时按真实季集分开编号，只读作证并只改本季',async t=>{
  const finale='弟弟把右掌贴上玻璃。周荷握紧蓝色折叠伞，没有松手。'
  const wrong='周荷从柜边重新拿起蓝色折叠伞。弟弟并没动。'
  const fixed='周荷仍握着蓝色折叠伞，没有松手。'
  const after=fixed+'弟弟并没动。'
  const reason='上一季终场周荷没有松手，不能无依据重新拿起。'
  let scan,review
  const b=fixture(t,async (req,n)=>{
    const raw=req.messages[1].content
    if(n===1) return wrong
    if(n===2){
      scan=JSON.parse(raw)
      const proof=scan.前季终场?.text.match(/【([^】]+)】周荷握紧蓝色折叠伞，没有松手。/u)?.[1]
      if(!proof) return '{"edits":[]}'
      return JSON.stringify({edits:[{change:'1-1',proof:'【'+proof+'】',reason,after:fixed}]})
    }
    if(n===3){review=JSON.parse(raw);return JSON.stringify({conflict:true,keep:true,reason:'上一季终场没有松手，改后接得上。'})}
    throw new Error('不应再请求模型 '+n)
  })
  b.pages.set(1,{text:finale,status:'saved',revision:{number:1},
    receipt:{operation:randomUUID(),target:{project:b.request.project,season:1,episode:1}}})
  const ask={...b.request,season:2,start:1,end:1,prompt:'续写一集，紧接上一季最后一秒。',continuity:true}
  const status=()=>b.goals.execute({...ask,action:'status'})
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal(status().state,'done',status().message ?? status().concern)
  assert.match(scan.本次范围[0].text,/^【1-1】周荷从柜边重新拿起蓝色折叠伞。/u)
  assert.deepEqual({season:scan.前季终场?.season,episode:scan.前季终场?.episode},{season:1,episode:1})
  assert.match(scan.前季终场.text,/【1-1-2】周荷握紧蓝色折叠伞，没有松手。/u)
  const row=scan.相邻镜头.find(item=>item.前季===1&&item.前场===1)
  assert.ok(row)
  assert.match(row.上场,/【1-1-2】/u)
  assert.match(row.下场,/【1-1】周荷从柜边重新拿起蓝色折叠伞。/u)
  assert.deepEqual(review.涉及集原稿,[{episode:1,text:wrong}])
  assert.deepEqual(review.前季终场,{season:1,episode:1,text:finale})
  assert.deepEqual(review.拟改,[{episode:1,text:after}])
  assert.deepEqual(status().corrections,[{episode:1}])
  assert.equal(b.pages.get(1).text,finale)
  assert.equal(b.pages.get(1).revision.number,1)
  assert.equal(b.pages.get('2:1').text,after)
  assert.equal(b.pages.get('2:1').revision.number,2)
  assert.equal(b.calls.length,3)
  assert.equal(status().usage.paid,90)
  const change=await b.goals.execute({...ask,action:'correction',index:0})
  assert.equal(change.work,'依据第 1 季第 1 集「周荷握紧蓝色折叠伞，没有松手。」。'+reason)
  assert.deepEqual(change.target,{project:b.request.project,season:2,episode:1})
  assert.deepEqual([change.beforeRevision,change.afterRevision],[1,2])
  assert.equal(Object.hasOwn(change,'afterOperation'),false)
  const material={设定:{},前后参照:[],本次范围:[{episode:1,text:wrong}],
    前季终场:{season:1,episode:1,text:finale}}
  const [edit]=evidence(JSON.stringify({edits:[{change:'1-1',proof:'1-1-2',reason,after:fixed}]}),material,'')
  assert.equal(edit.sourceFrom,'第 1 季第 1 集')
  assert.throws(()=>evidence(JSON.stringify({edits:[{change:'1-1-2',proof:'1-1',reason,after:fixed}]}),material,''),RangeError)
  assert.deepEqual(sceneNotes(JSON.stringify({notes:[{episode:1,recap:'伞还在手里。',
    facts:[{about:'折叠伞',knowledge:'周荷仍握着。',proof:'1-1-2'}]}]}),material,
    [{target:{season:2,episode:1},operation:randomUUID()}],''),[])
})

test('J103 截头终场丢弃含否定词的残句，只留完整句作证',async t=>{
  const fragment='没有松手。',kept='弟弟把右掌贴上玻璃。'
  const body='周荷握紧蓝色折叠伞，'+fragment+kept+'雨'.repeat(1800-fragment.length-kept.length-1)+'。'
  assert.ok(Array.from(body).length>1800)
  let scan
  const b=fixture(t,async (req,n)=>{
    if(n===1) return '周荷从柜边重新拿起蓝色折叠伞。'
    if(n===2){scan=JSON.parse(req.messages[1].content);return '{"edits":[]}'}
    throw new Error('不应再请求模型 '+n)
  })
  b.pages.set(200,{text:body,status:'saved',revision:{number:1},
    receipt:{operation:randomUUID(),target:{project:b.request.project,season:1,episode:200}}})
  const ask={...b.request,season:2,start:1,end:1,prompt:'续写一集，紧接上一季最后一秒。',continuity:true}
  const status=()=>b.goals.execute({...ask,action:'status'})
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal(status().state,'done',status().message ?? status().concern)
  const ref=scan.前季终场
  assert.ok(ref,'完整句仍应来自上一季正式末集')
  assert.equal(ref.episode,200)
  assert.deepEqual(scan.前后参照,[])
  assert.equal(ref.text.includes('没有松手'),false,'截头否定残句不能作为证据')
  assert.equal(ref.text.includes('周荷握紧蓝色折叠伞'),false)
  assert.match(ref.text,/^【1-200-1】弟弟把右掌贴上玻璃。/u)
  assert.equal(b.pages.get('2:1').text,'周荷从柜边重新拿起蓝色折叠伞。')
  assert.equal(b.calls.length,2)
  assert.equal(status().usage.paid,60)
})

test('J103 无前季来源时场记和独立复核消息保持原单季格式',()=>{
  const material={设定:{summary:'她在北城。'},前后参照:[{episode:2,text:earlier}],本次范围:[{episode:3,text:later}]}
  const scan=inspect({season:2,prompt:'检查道具。'},material)
  assert.deepEqual(Object.keys(JSON.parse(scan[1].content)),
    ['本季','作者要求','本次范围','前后参照','设定','相邻镜头','新写集号','复核'])
  assert.equal(scan[0].content.includes('前季'),false)
  assert.equal(scan[0].content.includes('跳时'),false)
  const reviewed=adjudicate({season:2,prompt:'检查道具。'},material,
    [{episode:3,before:later,after:fix,source:earlier,reason:'伞不能凭空出现。'}])
  assert.deepEqual(Object.keys(JSON.parse(reviewed[1].content)),
    ['作者要求','第几季','设定','涉及集原稿','对照','拟改'])
  assert.equal(reviewed[0].content.includes('前季'),false)
  assert.equal(reviewed[0].content.includes('跳时'),false)
})

test('J103 缺前季或本季非首集时不带别季终场',async t=>{
  await t.test('缺前季',async t=>{
    let scan
    const b=fixture(t,async (req,n)=>{
      if(n===1) return '第二季开篇。'
      if(n===2){scan=JSON.parse(req.messages[1].content);return '{"edits":[]}'}
      throw new Error('不应再请求模型 '+n)
    })
    const ask={...b.request,season:2,start:1,end:1,prompt:'续写一集。',continuity:true}
    const status=()=>b.goals.execute({...ask,action:'status'})
    b.goals.execute(ask)
    await b.goals.wait()
    assert.equal(status().state,'done',status().message ?? status().concern)
    assert.equal(scan.本季,2)
    assert.equal(scan.前季终场,undefined)
    assert.deepEqual(scan.前后参照,[])
    assert.deepEqual(scan.相邻镜头,[])
    assert.equal(b.pages.get('2:1').text,'第二季开篇。')
    assert.equal(b.calls.length,2)
    assert.equal(status().usage.paid,60)
  })
  await t.test('本季非首集',async t=>{
    const finale='弟弟把右掌贴上玻璃。周荷握紧蓝色折叠伞，没有松手。'
    let scan
    const b=fixture(t,async (req,n)=>{
      if(n===1) return '她拿起红色折叠伞走出门。'
      if(n===2){scan=JSON.parse(req.messages[1].content);return '{"edits":[]}'}
      throw new Error('不应再请求模型 '+n)
    })
    const project=b.request.project
    b.pages.set(200,{text:finale,status:'saved',revision:{number:1},
      receipt:{operation:randomUUID(),target:{project,season:1,episode:200}}})
    b.pages.set('2:1',{text:'她把红色折叠伞留在门口。',status:'saved',revision:{number:1},
      receipt:{operation:randomUUID(),target:{project,season:2,episode:1}}})
    const ask={...b.request,season:2,start:2,end:2,prompt:'续写一集。',continuity:true}
    const status=()=>b.goals.execute({...ask,action:'status'})
    b.goals.execute(ask)
    await b.goals.wait()
    assert.equal(status().state,'done',status().message ?? status().concern)
    assert.equal(scan.前季终场,undefined)
    assert.equal(JSON.stringify(scan).includes('没有松手'),false)
    assert.equal(scan.本次范围[0].episode,2)
    assert.deepEqual(scan.前后参照.map(p=>p.episode),[1])
    const row=scan.相邻镜头.find(item=>item.前场===1&&item.后场===2)
    assert.ok(row)
    assert.match(row.上场,/【1-1】她把红色折叠伞留在门口。/u)
    assert.equal(b.pages.get('2:1').text,'她把红色折叠伞留在门口。')
    assert.equal(b.pages.get('2:2').text,'她拿起红色折叠伞走出门。')
    assert.equal(b.calls.length,2)
    assert.equal(status().usage.paid,60)
  })
})

test('J103 上季终场改稿或新增末集后旧建议不写回，整组保留原稿且不重复扣用量',async t=>{
  for (const mode of ['改上季稿','新增末集','写入前新增末集']) {
    const finale='弟弟把右掌贴上玻璃。周荷握紧蓝色折叠伞，没有松手。'
    const wrong='周荷从柜边重新拿起蓝色折叠伞。弟弟并没动。'
    const b=fixture(t,async (req,n)=>{
      const raw=req.messages[1].content
      const project=b.request.project
      if(n===1) return wrong
      if(n===2){
        const scan=JSON.parse(raw)
        const proof=scan.前季终场?.text.match(/【([^】]+)】周荷握紧蓝色折叠伞，没有松手。/u)?.[1]
        if(mode==='改上季稿')
          b.pages.set(200,{text:'上一季改成别的收尾。',status:'saved',revision:{number:2},
            receipt:{operation:randomUUID(),target:{project,season:1,episode:200}}})
        if(mode==='新增末集')
          b.pages.set(201,{text:'上一季新增末集的收尾。',status:'saved',revision:{number:1},
            receipt:{operation:randomUUID(),target:{project,season:1,episode:201}}})
        if(!proof) return '{"edits":[]}'
        return JSON.stringify({edits:[{change:'1-1',proof:'【'+proof+'】',
          reason:'上一季终场周荷没有松手。',after:'周荷仍握着蓝色折叠伞，没有松手。'}]})
      }
      if(n===3) return JSON.stringify({conflict:true,keep:true,reason:'上一季终场已写明。'})
      throw new Error('不应再请求模型 '+n)
    })
    b.pages.set(200,{text:finale,status:'saved',revision:{number:1},
      receipt:{operation:randomUUID(),target:{project:b.request.project,season:1,episode:200}}})
    if(mode==='写入前新增末集')
      b.options.beforeRevise=cmd=>{
        if(!cmd.edits.some(edit=>edit.target.season===2&&edit.target.episode===1)) return
        b.pages.set(201,{text:'上一季新增末集的收尾。',status:'saved',revision:{number:1},
          receipt:{operation:randomUUID(),target:{project:b.request.project,season:1,episode:201}}})
      }
    const ask={...b.request,season:2,start:1,end:1,prompt:'续写一集，紧接上一季最后一秒。',continuity:true}
    const status=()=>b.goals.execute({...ask,action:'status'})
    b.goals.execute(ask)
    await b.goals.wait()
    assert.equal(status().state,'done',`${mode}: ${status().message ?? status().concern}`)
    assert.match(status().concern ?? '',/新修改/)
    const beforeWrite=mode==='写入前新增末集'
    assert.equal(b.calls.length,beforeWrite?3:2)
    assert.equal(status().usage.paid,beforeWrite?90:60)
    assert.equal(b.pages.get('2:1').text,wrong)
    assert.equal(b.pages.get('2:1').revision.number,1)
    assert.equal(status().corrections,undefined)
  }
})

test('J103 作者允许跳时时要求仍交给场记和复核，复核反对保留原稿',async t=>{
  const finale='弟弟把右掌贴上玻璃。周荷握紧蓝色折叠伞，没有松手。'
  const wrong='几个月后，周荷从柜边重新拿起蓝色折叠伞。弟弟并没动。'
  const fixed='周荷仍握着蓝色折叠伞，没有松手。'
  const prompt='可以跳到几个月后，不用紧接上一季最后一秒。'
  const reason='上一季终场周荷没有松手。'
  let scan,review
  const b=fixture(t,async (req,n)=>{
    const raw=req.messages[1].content
    if(n===1) return wrong
    if(n===2){
      scan=JSON.parse(raw)
      const proof=scan.前季终场?.text.match(/【([^】]+)】周荷握紧蓝色折叠伞，没有松手。/u)?.[1]
      if(!proof) return '{"edits":[]}'
      return JSON.stringify({edits:[{change:'1-1',proof:'【'+proof+'】',reason,after:fixed}]})
    }
    if(n===3){
      review=JSON.parse(raw)
      return JSON.stringify({conflict:false,keep:false,reason:'作者允许跳到几个月后，原稿不必承接上一季动作。'})
    }
    throw new Error('不应再请求模型 '+n)
  })
  b.pages.set(200,{text:finale,status:'saved',revision:{number:1},
    receipt:{operation:randomUUID(),target:{project:b.request.project,season:1,episode:200}}})
  const ask={...b.request,season:2,start:1,end:1,prompt,continuity:true}
  const status=()=>b.goals.execute({...ask,action:'status'})
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal(status().state,'done',status().message ?? status().concern)
  assert.ok(scan.作者要求.includes(prompt))
  assert.equal(review.作者要求,prompt)
  assert.deepEqual(review.前季终场,{season:1,episode:200,text:finale})
  assert.match(status().concern,/没有认定原稿有错/)
  assert.ok(status().concern.includes(wrong.split('。')[0]+'。'))
  assert.ok(status().concern.includes(fixed))
  assert.ok(status().concern.includes('作者允许跳到几个月后'))
  assert.equal(b.pages.get('2:1').text,wrong)
  assert.equal(b.pages.get('2:1').revision.number,1)
  assert.equal(status().corrections,undefined)
  assert.equal(b.calls.length,3)
  assert.equal(status().usage.paid,90)
})

test('总头是设定或另一季集头时，只读一次 manuscripts 仍按本季集头核对并提交',async t=>{
  const heads=[
    ['summary',project=>({project,season:1,document:'summary'})],
    ['older',project=>({project,season:2,episode:9})],
  ]
  for(const [key,target] of heads){
    const b=fixture(t,(_req,n)=>n===1?proposed('1-1','委托-1','她带着蓝伞走了。'):
      '{"conflict":true,"keep":true,"reason":"作者指定蓝伞。"}')
    const work={project:b.request.project,season:1,episode:1}
    const operation=randomUUID(),headOperation=randomUUID()
    b.pages.set(1,{text:'她带着红伞走了。',status:'saved',revision:{number:1},receipt:{operation,target:work}})
    b.pages.set(key,{text:'另一份文稿。',status:'saved',revision:{number:1},
      receipt:{operation:headOperation,target:target(b.request.project)}})
    const plan={...b.request,prompt:'她拿的是蓝伞。',written:[operation],saved:1,phase:'scan',end:1,cursor:2,last:1,state:'running'}
    const rows=new Map(),reads=[]
    let commit
    const store={get:(_,name)=>rows.get(name),save:(_p,patch,extra)=>{
      Object.assign(plan,patch)
      if(extra)rows.set(extra.key,extra.data)
    }}
    b.options.beforeRevise=cmd=>{commit=cmd}
    const env={plan,store,credits:b.credits,signal:new AbortController().signal,read:async cmd=>{
      reads.push(cmd.action)
      const result=await b.shelf(cmd)
      assert.equal(result.ok,true)
      return result.value
    }}
    await correct(env)
    await correct(env)
    await correct(env)
    assert.equal(plan.state,'done')
    assert.equal(b.pages.get(1).text,'她带着蓝伞走了。')
    assert.equal(b.pages.get(1).revision.number,2)
    assert.deepEqual(plan.corrections.map(({episode})=>episode),[1])
    assert.equal(commit.basis,headOperation)
    assert.equal(reads.includes('episodes'),false)
    assert.equal(b.calls.length,2)
  }
})

test('J107 需要场记索引时，扫描提示用同一个完整 JSON 示例展示改法和索引',()=>{
  const material={设定:{},前后参照:[{episode:2,text:earlier}],本次范围:[{episode:3,text:later}]}
  const scan=inspect({season:1,prompt:'检查道具。'},material,[3])
  const system=scan[0].content
  const complete=JSON.parse(system.slice(system.indexOf('{'),system.lastIndexOf('}')+1))
  assert.deepEqual(Object.keys(complete),['核对','场记','edits','notes'])
  assert.ok(Array.isArray(complete.edits)&&complete.edits.length>0)
  assert.ok(Array.isArray(complete.notes)&&complete.notes.length>0)
  const [note]=complete.notes
  assert.ok(Number.isSafeInteger(note.episode),'notes.episode 应是数字集号')
  assert.equal(note.episode,3)
  assert.ok(Array.isArray(note.facts)&&note.facts.length>0)
  assert.equal(note.facts[0].proof,'3-1')
  const legacy=inspect({season:1,prompt:'检查道具。'},material)
  const oldSystem=legacy[0].content
  const old=JSON.parse(oldSystem.slice(oldSystem.indexOf('{'),oldSystem.lastIndexOf('}')+1))
  assert.deepEqual(Object.keys(old),['核对','场记','edits'])
})

test('J110 同集两次修正各自指向改前原版，之后手改也不改变已记录的版本',async t=>{
  const ep1='院里起风了。',ep2='门童把红伞放进柜子。',ep4='门童两手空空。'
  const first3='雨敲着窗。门童把红伞举在手里。'
  const second3='雨敲着窗。门童把红伞放进柜子。'
  const third3='雨敲着窗。门童把红伞夹在腋下。'
  const accepted='{"conflict":true,"keep":true,"reason":"红伞的位置接得上。"}'
  const b=fixture(t,(req,n)=>{
    if(n===1)return ep1
    if(n===2)return ep2
    if(n===3)return first3
    if(n===4)return JSON.stringify({edits:[{change:'3-2',proof:'2-1',
      reason:'伞已经放进柜子，手里不能又拿着。',after:'门童把红伞放进柜子。'}]})
    if(n===5){
      const review=JSON.parse(req.messages[1].content)
      assert.equal(review.对照[0].原文证据,ep2)
      assert.equal(review.对照[0].原句,'门童把红伞举在手里。')
      return accepted
    }
    if(n===6)return ep4
    if(n===7)return '第五集。'
    if(n===8)return '第六集。'
    if(n===9){
      const scan=JSON.parse(req.messages[1].content)
      assert.ok(scan.本次范围.some(page=>page.episode===3&&page.text.includes('【3-2】门童把红伞放进柜子。')))
      return JSON.stringify({edits:[{change:'3-2',proof:'4-1',
        reason:'门童手里空着，红伞不能又回到手里。',after:'门童把红伞夹在腋下。'}]})
    }
    if(n===10){
      const review=JSON.parse(req.messages[1].content)
      assert.equal(review.对照[0].原句,'门童把红伞放进柜子。')
      assert.equal(review.对照[0].拟改,'门童把红伞夹在腋下。')
      return accepted
    }
    throw new Error('不应再请求模型 '+n)
  })
  b.request.end=6
  launch(b)
  await b.goals.wait()
  assert.equal(b.status().state,'done',b.status().message ?? b.status().concern)
  assert.deepEqual(b.status().corrections,[{episode:3},{episode:3}])
  assert.equal(b.pages.get(3).text,third3)
  assert.equal(b.pages.get(3).revision.number,3)
  assert.equal(b.pages.get(4).text,ep4)
  assert.equal(b.calls.length,10)
  const first=await b.goals.execute({...b.request,action:'correction',index:0})
  const second=await b.goals.execute({...b.request,action:'correction',index:1})
  assert.equal(first.before,first3)
  assert.equal(first.after,second3)
  assert.equal(second.before,second3)
  assert.equal(second.after,third3)
  assert.deepEqual(first.target,{project:b.request.project,season:1,episode:3})
  assert.deepEqual(second.target,first.target)
  assert.deepEqual([first.beforeRevision,first.afterRevision],[1,2])
  assert.deepEqual([second.beforeRevision,second.afterRevision],[2,3])
  assert.deepEqual(Object.keys(first).sort(),
    ['after','afterRevision','before','beforeOperation','beforeRevision','target','work'])
  assert.deepEqual(Object.keys(second),Object.keys(first))
  assert.notEqual(first.beforeOperation,second.beforeOperation)
  const originalLookup=await b.shelf({action:'lookup',target:first.target,operation:first.beforeOperation})
  assert.equal(originalLookup.value.text,first3)
  assert.equal(originalLookup.value.revision.number,1)
  const secondLookup=await b.shelf({action:'lookup',target:second.target,operation:second.beforeOperation})
  assert.equal(secondLookup.value.text,second3)
  assert.equal(secondLookup.value.revision.number,2)
  const revised=await b.shelf({action:'revise',project:b.request.project,edits:[{
    target:first.target,operation:randomUUID(),base:{number:3},replacement:{text:'作者后来手改的。'}}]})
  assert.equal(revised.ok,true)
  assert.equal(b.pages.get(3).text,'作者后来手改的。')
  assert.equal(b.pages.get(3).revision.number,4)
  const later=await b.shelf({action:'read',target:first.target})
  assert.equal(later.value.revision.number,4)
  assert.deepEqual(await b.goals.execute({...b.request,action:'correction',index:0}),first)
  assert.deepEqual(await b.goals.execute({...b.request,action:'correction',index:1}),second)
})

test('J110 回执与改动记录或目标对不上时不返回可恢复版本',async()=>{
  const project=randomUUID(),original=randomUUID(),revised=randomUUID()
  const plan={project,season:2,corrections:[{episode:1,original,revised,source:'上一季终场。',reason:'接不上。'}]}
  const target={project,season:2,episode:1}
  const page=(operation,{number=1,receipt={}}={})=>({status:'saved',text:'原文。',
    revision:{number},receipt:{operation,target,...receipt}})
  const readFrom=pages=>async cmd=>{
    assert.equal(cmd.action,'lookup')
    return cmd.operation===original?pages.before:pages.after
  }
  await assert.rejects(()=>correctionDiff(plan,readFrom({
    before:page(original),after:page(revised,{number:2,receipt:{operation:original}}),
  }),0),RangeError)
  await assert.rejects(()=>correctionDiff(plan,readFrom({
    before:page(original,{receipt:{target:{project,season:1,episode:200}}}),
    after:page(revised,{number:2}),
  }),0),RangeError)
  await assert.rejects(()=>correctionDiff(plan,readFrom({
    before:undefined,after:page(revised,{number:2}),
  }),0),RangeError)
})

test('J61 同季旧稿仍沿用本季前后参照，无跨季命中的续季不新增跨季参照',async t=>{
  await t.test('同季',async t=>{
    let scan
    const b=withMemory(t,(req,n)=>{
      if(n===1) return '女儿打开信封。'
      if(n===2){scan=JSON.parse(req.messages[1].content);return '{"edits":[]}'}
      throw new Error('不应再请求模型 '+n)
    })
    saved(b,1,1,'父亲的遗嘱写明房子归女儿。')
    for(const episode of [2,3,4,5]) saved(b,1,episode,'第'+episode+'集的旧事。')
    const ask={...b.request,season:1,start:6,end:6,prompt:'核对遗嘱约定。',continuity:true}
    const status=()=>b.goals.execute({...ask,action:'status'})
    b.goals.execute(ask)
    await b.goals.wait()
    assert.equal(status().state,'done',status().message??status().concern)
    assert.equal(Object.hasOwn(scan,'跨季参照'),false)
    assert.equal(Object.hasOwn(scan,'前季终场'),false)
    const earlier=scan.前后参照.find(page=>page.episode===1)
    assert.ok(earlier)
    assert.match(earlier.text,/^【1-1】父亲的遗嘱写明房子归女儿。$/u)
    assert.equal(b.calls.length,2)
    assert.equal(status().usage.paid,60)
  })
  await t.test('无跨季命中',async t=>{
    let scan
    const b=withMemory(t,(req,n)=>{
      if(n===1) return '露比把车停下。'
      if(n===2){scan=JSON.parse(req.messages[1].content);return '{"edits":[]}'}
      throw new Error('不应再请求模型 '+n)
    })
    saved(b,1,30,'甲乙丙丁。'); saved(b,1,200,'女儿放下空椅。')
    const ask={...b.request,season:2,start:1,end:1,prompt:'续写一集，紧接上一季最后一秒。',continuity:true}
    const status=()=>b.goals.execute({...ask,action:'status'})
    b.goals.execute(ask)
    await b.goals.wait()
    assert.equal(status().state,'done',status().message??status().concern)
    assert.equal(Object.hasOwn(scan,'跨季参照'),false)
    assert.equal(Object.hasOwn(scan,'前季终场'),true)
    assert.deepEqual(Object.keys(scan),
      ['本季','作者要求','本次范围','前后参照','设定','前季终场','相邻镜头','新写集号','复核'])
    assert.equal(b.calls.length,2)
    assert.equal(status().usage.paid,60)
  })
})

async function verifyMarketSample(t, sample) {
  const { label, closing, rule, wrong, fixed, normal, conflictPrompt, normalPrompt, reason, reviewReason } = sample
  for (const conflict of [true, false]) {
    await t.test(label+(conflict ? '冲突稿' : '正常稿'),async t=>{
      const prompt=conflict ? conflictPrompt : normalPrompt
      let scan,review,dependency
      const b=withMemory(t,(req,n)=>{
        if(n===1) return conflict ? wrong : normal
        const data=JSON.parse(req.messages[1].content)
        if(n===2){
          scan=data
          if(!conflict) return '{"edits":[]}'
          const line=scan.跨季参照?.[0]?.text
          const id=line?.match(/^【([^】]+)】/u)?.[1]
          if(!id || !line.includes('】'+rule)) return '{"edits":[]}'
          return JSON.stringify({edits:[{change:'1-1',proof:'【'+id+'】',reason,after:fixed}]})
        }
        if(n===3 && conflict){
          review=data
          return JSON.stringify({conflict:true,keep:true,reason:reviewReason})
        }
        throw new Error('不应再请求模型 '+n)
      })
      if(conflict) b.options.beforeRevise=cmd=>{
        dependency=cmd.dependencies.find(d=>d.target.season===1&&d.target.episode===30)
      }
      saved(b,1,30,rule); saved(b,1,200,closing.finale)
      const ask={...b.request,season:2,start:1,end:1,prompt,continuity:true}
      const status=()=>b.goals.execute({...ask,action:'status'})
      b.goals.execute(ask)
      await b.goals.wait()
      assert.equal(status().state,'done',status().message??status().concern)
      assert.ok(scan,'应经过场记扫描')
      assert.equal(scan.本季,2)
      assert.ok(scan.作者要求.includes('【委托-1】'+prompt))
      assert.deepEqual(scan.跨季参照,[{season:1,episode:30,text:'【1-30-1】'+rule}])
      assert.equal(scan.前季终场.season,1)
      assert.equal(scan.前季终场.episode,200)
      assert.equal(scan.前季终场.text,closing.numbered)
      assert.equal(scan.相邻镜头.some(item=>item.前场===30),false,'早期参照不能冒充上一镜')
      if(conflict && sample.conflictAdjacent)
        assert.equal(scan.相邻镜头.some(item=>item.前季===1&&item.前场===200&&item.后场===1),true)
      if(conflict){
        assert.ok(review,'应经过独立复核')
        assert.deepEqual(review.跨季参照,[{season:1,episode:30,text:rule}])
        assert.deepEqual({season:review.前季终场.season,episode:review.前季终场.episode},{season:1,episode:200})
        assert.equal(review.作者要求,prompt)
        assert.deepEqual(review.对照,[{原文证据:rule,原句:wrong,拟改:fixed}])
        assert.deepEqual(review.拟改,[{episode:1,text:fixed}])
        assert.deepEqual(status().corrections,[{episode:1}])
        assert.equal(b.pages.get('2:1').text,fixed)
        assert.equal(b.pages.get('2:1').revision.number,2)
        assert.equal(b.pages.get(30).text,rule)
        assert.equal(b.pages.get(30).revision.number,1)
        assert.equal(b.pages.get(200).text,closing.finale)
        assert.equal(b.pages.get(200).revision.number,1)
        assert.equal(b.calls.length,3)
        assert.equal(status().usage.paid,90)
        assert.ok(dependency)
        assert.deepEqual(dependency.target,{project:b.request.project,season:1,episode:30})
        assert.equal(dependency.revision.number,1)
        assert.equal(dependency.season_end,undefined)
        const change=await b.goals.execute({...ask,action:'correction',index:0})
        assert.deepEqual(change.target,{project:b.request.project,season:2,episode:1})
        assert.equal(change.before,wrong)
        assert.equal(change.after,fixed)
        assert.equal(change.work,'依据第 1 季第 30 集「'+rule+'」。'+reason)
      } else {
        assert.equal(review,undefined)
        assert.equal(b.pages.get('2:1').text,normal)
        assert.equal(b.pages.get('2:1').revision.number,1)
        assert.equal(b.pages.get(30).text,rule)
        assert.equal(b.pages.get(30).revision.number,1)
        assert.equal(b.pages.get(200).text,closing.finale)
        assert.equal(b.pages.get(200).revision.number,1)
        assert.equal(status().corrections,undefined)
        assert.equal(b.calls.length,2)
        assert.equal(status().usage.paid,60)
      }
    })
  }
}

test('J61 F15 中国剧场与北美赛场正常稿和冲突稿共用核验，早期原句可作证且只改本季',async t=>{
  await verifyMarketSample(t,{
    label:'中国剧场',
    closing:{finale:'女儿把空椅摆到台前。前排观众朝台上喊话。',
      numbered:'【1-200-1】女儿把空椅摆到台前。【1-200-2】前排观众朝台上喊话。'},
    rule:'父亲听不见。',
    wrong:'父亲听清前排观众那人的喊话，照话走了。',
    fixed:'父亲看着女儿的手势，照话走了。',
    normal:'父亲看见女儿在台边打手势，点了点头。',
    conflictPrompt:'续写一集，紧接上一季最后一秒。',
    normalPrompt:'续写一集，紧接上一季最后一秒。',
    reason:'第一季第 30 集已写明父亲听不见。',
    reviewReason:'第一季第 30 集父亲听不见，改后只凭手势。',
    conflictAdjacent:true,
  })
  await verifyMarketSample(t,{
    label:'北美赛场',
    closing:{finale:'露比最后把车按向左侧。',numbered:'【1-200-1】露比最后把车按向左侧。'},
    rule:'赛车碰到左侧护栏就退赛。',
    wrong:'母亲把按左侧认作继续，示意露比继续开。',
    fixed:'母亲见露比把车按向左侧，立刻示意她退赛。',
    normal:'母亲举牌，裁判交叉两臂，车停下。',
    conflictPrompt:'续写一集，紧接上一季最后一秒。',
    normalPrompt:'续写北美赛场：碰到左侧退赛。',
    reason:'第一季第 30 集写明碰到左侧就退赛。',
    reviewReason:'第一季第 30 集规则是碰左侧退赛，改后按规则处理。',
  })
})

test('J61 续季同号分集分开编号，往季原句只作 proof 且不能作 change，仍只改本季同号集',async t=>{
  const rule='父亲听不见。',wrong='父亲听清喊声。',fixed='父亲看着手势起身。'
  let scan,review
  const b=withMemory(t,(req,n)=>{
    if(n===1) return wrong
    const data=JSON.parse(req.messages[1].content)
    if(n===2){
      scan=data
      const proof=scan.跨季参照?.[0]?.text.match(/【([^】]+)】父亲听不见。/u)?.[1]
      if(!proof) return '{"edits":[]}'
      return JSON.stringify({edits:[{change:'30-1',proof:'【'+proof+'】',
        reason:'第一季同号集已写明父亲听不见。',after:fixed}]})
    }
    if(n===3){
      review=data
      return JSON.stringify({conflict:true,keep:true,reason:'第一季第 30 集父亲听不见，改后不依赖听觉。'})
    }
    throw new Error('不应再请求模型 '+n)
  })
  saved(b,1,30,rule); saved(b,1,200,'女儿放下空椅。')
  const ask={...b.request,season:2,start:30,end:30,prompt:'续写一集，紧接上一季最后一秒。',continuity:true}
  const status=()=>b.goals.execute({...ask,action:'status'})
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal(status().state,'done',status().message??status().concern)
  assert.equal(scan.本次范围[0].text,'【30-1】'+wrong)
  assert.deepEqual(scan.跨季参照,[{season:1,episode:30,text:'【1-30-1】父亲听不见。'}])
  assert.equal(Object.hasOwn(scan,'前季终场'),false)
  assert.deepEqual(scan.相邻镜头,[])
  assert.deepEqual(review.跨季参照,[{season:1,episode:30,text:rule}])
  assert.deepEqual(review.拟改,[{episode:30,text:fixed}])
  assert.equal(b.pages.get(30).text,rule)
  assert.equal(b.pages.get(30).revision.number,1)
  assert.equal(b.pages.get('2:30').text,fixed)
  assert.equal(b.pages.get('2:30').revision.number,2)
  assert.deepEqual(status().corrections,[{episode:30}])
  assert.equal(b.calls.length,3)
  const change=await b.goals.execute({...ask,action:'correction',index:0})
  assert.deepEqual(change.target,{project:b.request.project,season:2,episode:30})
  assert.ok(change.work.startsWith('依据第 1 季第 30 集「父亲听不见。」。'))
  const material={设定:{},前后参照:[],本次范围:[{episode:30,text:wrong}],
    跨季参照:[{season:1,episode:30,text:rule}]}
  assert.throws(()=>evidence(JSON.stringify({edits:[{change:'1-30-1',proof:'30-1',
    reason:'想改旧季。',after:'父亲后来能听见。'}]}),material,''),RangeError)
})

test('J61 跨季取证页改稿或同文恢复成新版后旧建议不再写回',async t=>{
  const rule='父亲听不见。',wrong='父亲听清前排喊声。',fixed='父亲看着手势起身。',prompt='续写一集，紧接上一季最后一秒。'
  for (const mode of ['扫描后改稿','扫描后同文恢复','写入前改稿','写入前同文恢复']) {
    await t.test(mode,async t=>{
      const edited=mode.endsWith('改稿')
      const restore=()=>saved(b,1,30,edited?'父亲后来能听见了。':rule,{revision:2,...(edited?{}:{restored_from:1})})
      let commit
      const b=withMemory(t,(req,n)=>{
        if(n===1) return wrong
        const data=JSON.parse(req.messages[1].content)
        if(n===2){
          const proof=data.跨季参照?.[0]?.text.match(/【([^】]+)】父亲听不见。/u)?.[1]
          if(!proof) return '{"edits":[]}'
          if(mode.startsWith('扫描后')) restore()
          return JSON.stringify({edits:[{change:'1-1',proof:'【'+proof+'】',
            reason:'第一季第 30 集父亲听不见。',after:fixed}]})
        }
        if(n===3) return '{"conflict":true,"keep":true,"reason":"原稿与第一季第 30 集不符。"}'
        throw new Error('不应再请求模型 '+n)
      })
      saved(b,1,30,rule); saved(b,1,200,'女儿放下空椅。')
      if(mode.startsWith('写入前'))
        b.options.beforeRevise=cmd=>{
          if(!cmd.edits.some(edit=>edit.target.season===2&&edit.target.episode===1)) return
          commit=cmd
          restore()
        }
      const ask={...b.request,season:2,start:1,end:1,prompt,continuity:true}
      const status=()=>b.goals.execute({...ask,action:'status'})
      b.goals.execute(ask)
      await b.goals.wait()
      assert.equal(status().state,'done',status().message??status().concern)
      assert.match(status().concern??'',/新修改/)
      assert.equal(b.pages.get('2:1').text,wrong)
      assert.equal(b.pages.get('2:1').revision.number,1)
      assert.equal(b.pages.get(30).revision.number,2)
      assert.equal(b.pages.get(30).text,edited?'父亲后来能听见了。':rule)
      assert.equal(status().corrections,undefined)
      assert.equal(b.calls.length,mode.startsWith('扫描后')?2:3)
      assert.equal(status().usage.paid,mode.startsWith('扫描后')?60:90)
      if(mode.startsWith('写入前')){
        assert.ok(commit)
        const frozen=commit.dependencies.find(d=>d.target.season===1&&d.target.episode===30)
        assert.deepEqual(frozen.target,{project:b.request.project,season:1,episode:30})
        assert.equal(frozen.revision.number,1)
        assert.equal(frozen.season_end,undefined)
      }
    })
  }
})

test('J61 跨季旧句仍交场记和复核判断，作者改口、允许跳时或复核否决时保留原稿',async t=>{
  const wrong='父亲听清前排那人的喊声，照话走了。',fixed='父亲看着女儿的手势，照话走了。'
  const cases=[
    ['作者改口','这一季父亲已经治好耳朵，能听见喊声。','作者已经改口说父亲治好耳朵，不能按旧季设定改。'],
    ['允许跳时','作者允许跳到多年后，父亲已经能听见。','作者允许跳到多年后，原稿不必再接旧季限制。'],
  ]
  for (const [label,prompt,reason] of cases) {
    await t.test(label,async t=>{
      let scan,review
      const b=withMemory(t,(req,n)=>{
        if(n===1) return wrong
        const data=JSON.parse(req.messages[1].content)
        if(n===2){
          scan=data
          const proof=scan.跨季参照?.[0]?.text.match(/【([^】]+)】父亲听不见。/u)?.[1]
          if(!proof) return '{"edits":[]}'
          return JSON.stringify({edits:[{change:'1-1',proof:'【'+proof+'】',
            reason:'第一季第 30 集父亲听不见。',after:fixed}]})
        }
        if(n===3){review=data;return JSON.stringify({conflict:false,keep:false,reason})}
        throw new Error('不应再请求模型 '+n)
      })
      saved(b,1,30,'父亲听不见。'); saved(b,1,200,'女儿把空椅摆到台前。前排观众喊话。')
      const ask={...b.request,season:2,start:1,end:1,prompt,continuity:true}
      const status=()=>b.goals.execute({...ask,action:'status'})
      b.goals.execute(ask)
      await b.goals.wait()
      assert.equal(status().state,'done',status().message??status().concern)
      assert.ok(scan&&review)
      assert.equal(scan.作者要求.includes(prompt),true)
      assert.equal(review.作者要求,prompt)
      assert.deepEqual(review.跨季参照,[{season:1,episode:30,text:'父亲听不见。'}])
      assert.match(status().concern,/没有认定原稿有错/)
      assert.ok(status().concern.includes(wrong))
      assert.ok(status().concern.includes(fixed))
      assert.ok(status().concern.includes(reason))
      assert.equal(b.pages.get('2:1').text,wrong)
      assert.equal(b.pages.get('2:1').revision.number,1)
      assert.equal(status().corrections,undefined)
      assert.equal(b.calls.length,3)
      assert.equal(status().usage.paid,90)
    })
  }
})

test('J61 跨季依据改稿响应丢失后重放沿用原修订与依赖，不追加模型调用或扣费',async t=>{
  const rule='父亲听不见。',wrong='父亲听清前排喊声。',fixed='父亲看着手势起身。'
  const b=withMemory(t,(req,n)=>{
    if(n===1) return wrong
    const data=JSON.parse(req.messages[1].content)
    if(n===2){
      const proof=data.跨季参照?.[0]?.text.match(/【([^】]+)】父亲听不见。/u)?.[1]
      if(!proof) return '{"edits":[]}'
      return JSON.stringify({edits:[{change:'1-1',proof:'【'+proof+'】',
        reason:'第一季第 30 集父亲听不见。',after:fixed}]})
    }
    if(n===3) return '{"conflict":true,"keep":true,"reason":"第一季第 30 集父亲听不见。"}'
    throw new Error('不应再请求模型 '+n)
  })
  b.options.lost=true
  saved(b,1,30,rule); saved(b,1,200,'女儿放下空椅。')
  const ask={...b.request,season:2,start:1,end:1,prompt:'续写一集，紧接上一季最后一秒。',continuity:true}
  const status=()=>b.goals.execute({...ask,action:'status'})
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal(status().state,'paused')
  assert.equal(status().phase,'repair')
  assert.equal(b.pages.get('2:1').text,fixed)
  assert.equal(b.pages.get('2:1').revision.number,2)
  assert.equal(b.calls.length,3)
  assert.equal(status().usage.paid,90)
  b.goals.execute({...status(),action:'resume'})
  await b.goals.wait()
  assert.equal(status().state,'done',status().message??status().concern)
  assert.equal(b.pages.get('2:1').text,fixed)
  assert.equal(b.pages.get('2:1').revision.number,2)
  assert.deepEqual(status().corrections,[{episode:1}])
  assert.equal(b.calls.length,3)
  assert.equal(status().usage.paid,90)
  const change=await b.goals.execute({...ask,action:'correction',index:0})
  assert.equal(change.before,wrong)
  assert.equal(change.after,fixed)
  assert.ok(change.work.startsWith('依据第 1 季第 30 集「父亲听不见。」。'))
})

test('J61 门禁编号长旧集检索只截到残句，连写核对仍取完整原句且不把丢否定词的残句编号',async t=>{
  const second='值班员在值班室反复核对登记本上的旧记录，当晚又逐项认真复核了旧登记簿上'+
    '门禁编号7832。'
  const rule='陈思根本没拿走箱子。'
  const source=rule+second+'楼下的人随后把登记簿送回档案室，谁也没有再动过那只箱子。'.repeat(4)+'第二十段旧闻。'
  const wrong='陈思拿走箱子后把门禁编号7832的登记改到自己名下。'
  const fixed='陈思没有拿走箱子，只核对了门禁编号7832的登记。'
  let scan,review
  const b=withMemory(t,(req,n)=>{
    if(n===1) return wrong
    const data=JSON.parse(req.messages[1].content)
    if(n===2){
      scan=data
      const proof=scan.跨季参照?.[0]?.text.match(/【([^】]+)】陈思根本没拿走箱子。/u)?.[1]
      if(!proof) return '{"edits":[]}'
      return JSON.stringify({edits:[{change:'1-1',proof:'【'+proof+'】',
        reason:'第一季第 30 集原句写明陈思根本没拿走箱子。',after:fixed}]})
    }
    if(n===3){review=data;return JSON.stringify({conflict:true,keep:true,reason:'第一季第 30 集原句写明没拿。'})}
    throw new Error('不应再请求模型 '+n)
  })
  saved(b,1,30,source); saved(b,1,200,'第一季终场：众人散场。')
  const lookup=await b.memory.lookup({project:b.request.project,query:'门禁编号7832'})
  const hit=lookup.hits.find(row=>row.season===1&&row.episode===30)
  assert.ok(hit)
  assert.equal(hit.text.startsWith('…拿走箱子。'),true,hit.text)
  assert.equal(hit.text.includes('陈思根本没'),false)
  const ask={...b.request,season:2,start:1,end:1,prompt:'门禁编号7832',continuity:true}
  const status=()=>b.goals.execute({...ask,action:'status'})
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal(status().state,'done',status().message??status().concern)
  assert.equal(scan.跨季参照.length,1)
  const ref=scan.跨季参照[0]
  assert.equal(ref.season,1); assert.equal(ref.episode,30)
  assert.match(ref.text,/^【1-30-1】陈思根本没拿走箱子。/u)
  assert.equal(/】拿走箱子。/u.test(ref.text),false,'丢了否定词的残句不能独立编号')
  assert.equal(ref.text.includes('第二十段旧闻'),false,'不带整集长文')
  assert.ok(ref.text.length<=600)
  assert.equal(review.跨季参照[0].text,source.slice(0,ref.text.replace(/【[^】]+】/gu,'').length))
  assert.ok(review.跨季参照[0].text.startsWith(rule))
  assert.equal(b.pages.get('2:1').text,fixed)
  assert.equal(b.pages.get(30).text,source)
  assert.equal(b.pages.get(30).revision.number,1)
  const change=await b.goals.execute({...ask,action:'correction',index:0})
  assert.equal(change.before,wrong)
  assert.equal(change.after,fixed)
  assert.ok(change.work.startsWith('依据第 1 季第 30 集「'+rule+'」。'))
  await t.test('长邻居不挤掉完整命中句',async t=>{
    const rule='VIP8117 是剧院的门禁编号。'
    const source=rule+'观众走远了。'+'雨'.repeat(620)
    let scan
    const b=withMemory(t,(_req,n)=>{
      if(n===1) return '门卫把VIP8117写进了入场名单。'
      if(n===2){scan=JSON.parse(_req.messages[1].content);return '{"edits":[]}'}
      throw new Error('不应再请求模型 '+n)
    })
    saved(b,1,30,source); saved(b,1,200,'第一季终场：众人散场。')
    const lookup=await b.memory.lookup({project:b.request.project,query:'VIP8117'})
    assert.equal(lookup.hits.some(row=>row.season===1&&row.episode===30),true,'检索应命中门禁编号')
    const ask={...b.request,season:2,start:1,end:1,prompt:'VIP8117',continuity:true}
    const status=()=>b.goals.execute({...ask,action:'status'})
    b.goals.execute(ask)
    await b.goals.wait()
    assert.equal(status().state,'done',status().message??status().concern)
    assert.equal(scan.跨季参照?.length,1)
    assert.deepEqual(scan.跨季参照[0],{season:1,episode:30,text:'【1-30-1】'+rule})
    assert.equal(JSON.stringify(scan).split(rule).length-1,1)
    assert.equal(b.calls.length,2)
    assert.equal(status().usage.paid,60)
  })
})

test('J61 同一末集长终场带入开头独立原句、短终场已覆盖句不重传、末集依赖只记一份',async t=>{
  const rule='陈思根本没拿走箱子。'
  const second='值班员在值班室反复核对登记本上的旧记录，当晚又逐项认真复核了旧登记簿上的门禁编号7832。'
  const filler='楼下的人随后把登记簿送回档案室，谁也没有再动过那只箱子。'
  const finale='谢幕：台下灯光熄灭，陈思空着手走出剧场。'
  const episode=rule+second+filler.repeat(70)+finale
  const wrong='陈思拿走箱子后把门禁编号7832的登记改到自己名下，还把登记簿送回档案室。'
  const fixed='陈思没有拿走箱子，只核对了门禁编号7832的登记，还把登记簿送回档案室。'
  const askOf=b=>({...b.request,season:2,start:1,end:1,prompt:'门禁编号7832',continuity:true})

  await t.test('开头编号进入扫描且重放不增',async t=>{
    let scan
    const b=withMemory(t,(req,n)=>{
      if(n===1) return wrong
      if(n===2){scan=JSON.parse(req.messages[1].content);return '{"edits":[]}'}
      throw new Error('不应再请求模型 '+n)
    })
    saved(b,1,200,episode)
    const ask=askOf(b)
    const status=()=>b.goals.execute({...ask,action:'status'})
    b.goals.execute(ask)
    await b.goals.wait()
    assert.equal(status().state,'done',status().message??status().concern)
    assert.ok(scan)
    const closing=scan.前季终场
    assert.equal(closing.season,1)
    assert.equal(closing.episode,200)
    assert.equal(closing.text.includes('门禁编号7832'),false,'扫描末场只含最后一段')
    assert.equal(closing.text.includes(rule),false)
    assert.match(closing.text,/【1-200-\d+】谢幕：台下灯光熄灭，陈思空着手走出剧场。$/u)
    assert.equal(scan.跨季参照.length,1)
    const ref=scan.跨季参照[0]
    assert.equal(ref.season,1)
    assert.equal(ref.episode,200)
    const lines=ref.text.split('\n')
    assert.equal(lines.length,2)
    assert.equal(lines[0].replace(/^【[^】]+】/u,''),rule)
    assert.equal(lines[1].replace(/^【[^】]+】/u,''),second)
    assert.equal(ref.text.includes('楼下的人随后'),false,'与末场重叠的句子不重传')
    const closingIds=[...closing.text.matchAll(/【([^】]+)】/gu)].map(match=>match[1])
    const earlyIds=lines.map(line=>line.match(/^【([^】]+)】/u)[1])
    const ids=[...closingIds,...earlyIds]
    assert.equal(new Set(ids).size,ids.length,'同一末集的末场与开头独立句分别编号')
    assert.ok(ids.every(id=>/^1-200-\d+$/u.test(id)))
    assert.equal(earlyIds.some(id=>closingIds.includes(id)),false)
    assert.equal(JSON.stringify(scan).split(second).length-1,1,'完整编号句进入本次扫描')
    assert.equal(scan.相邻镜头.length,1)
    const adjacent=scan.相邻镜头[0]
    assert.equal(adjacent.前季,1)
    assert.equal(adjacent.前场,200)
    assert.equal(adjacent.后场,1)
    assert.ok(adjacent.上场.startsWith('【'+closingIds[0]+'】'+filler))
    assert.equal(adjacent.上场.includes(rule),false,'开头独立命中不能冒充上一镜')
    assert.equal(scan.前后参照.length,0)
    const calls=b.calls.length,paid=status().usage.paid
    const replay=b.goals.execute(ask)
    assert.equal(replay.state,'done')
    assert.equal(b.calls.length,calls,'重放不追加模型调用')
    assert.equal(status().usage.paid,paid,'重放不增用量')
    assert.equal(calls,2)
    assert.equal(paid,60)
  })

  await t.test('开头原句可作证且同一末集只登记一份依赖',async t=>{
    let scan,review,commit
    const b=withMemory(t,(req,n)=>{
      if(n===1) return wrong
      const data=JSON.parse(req.messages[1].content)
      if(n===2){
        scan=data
        const line=scan.跨季参照?.[0]?.text
        const id=line?.match(/^【([^】]+)】/u)?.[1]
        if(!id || !line.includes('】'+rule)) return '{"edits":[]}'
        return JSON.stringify({edits:[{change:'1-1',proof:'【'+id+'】',
          reason:'第一季第 200 集开头已写明陈思根本没拿走箱子。',after:fixed}]})
      }
      if(n===3){
        review=data
        return JSON.stringify({conflict:true,keep:true,reason:'第一季第 200 集开头写明没拿走箱子。'})
      }
      throw new Error('不应再请求模型 '+n)
    })
    b.options.beforeRevise=cmd=>{commit=cmd}
    saved(b,1,200,episode)
    const ask=askOf(b)
    const status=()=>b.goals.execute({...ask,action:'status'})
    b.goals.execute(ask)
    await b.goals.wait()
    assert.equal(status().state,'done',status().message??status().concern)
    assert.ok(scan&&review&&commit)
    assert.deepEqual(review.跨季参照,[{season:1,episode:200,text:rule+'\n'+second}])
    assert.deepEqual(review.对照,[{原文证据:rule,原句:wrong,拟改:fixed}])
    assert.deepEqual(review.拟改,[{episode:1,text:fixed}])
    assert.equal(b.pages.get('2:1').text,fixed)
    assert.equal(b.pages.get('2:1').revision.number,2)
    assert.equal(b.pages.get(200).text,episode)
    assert.equal(b.pages.get(200).revision.number,1)
    assert.equal(b.calls.length,3)
    assert.equal(status().usage.paid,90)
    const ends=commit.dependencies.filter(d=>d.target.season===1&&d.target.episode===200)
    assert.equal(ends.length,1,'同一末集只登记一份依赖')
    assert.deepEqual(ends[0].target,{project:b.request.project,season:1,episode:200})
    assert.equal(ends[0].revision.number,1)
    assert.equal(ends[0].season_end,true)
    const change=await b.goals.execute({...ask,action:'correction',index:0})
    assert.deepEqual(change.target,{project:b.request.project,season:2,episode:1})
    assert.equal(change.before,wrong)
    assert.equal(change.after,fixed)
    assert.equal(change.work,'依据第 1 季第 200 集「'+rule+'」。第一季第 200 集开头已写明陈思根本没拿走箱子。')
  })

  await t.test('短末集已被终场覆盖的命中不另作跨季参照',async t=>{
    const short='女儿把空椅摆到台前。前排观众朝台上喊话。'
    let scan
    const b=withMemory(t,(req,n)=>{
      if(n===1) return '女儿把空椅搬回后台。'
      if(n===2){scan=JSON.parse(req.messages[1].content);return '{"edits":[]}'}
      throw new Error('不应再请求模型 '+n)
    })
    saved(b,1,200,short)
    const lookup=await b.memory.lookup({project:b.request.project,query:'空椅观众'})
    assert.equal(lookup.hits.some(row=>row.season===1&&row.episode===200),true,'短末集本身有命中')
    const ask={...b.request,season:2,start:1,end:1,prompt:'空椅观众',continuity:true}
    const status=()=>b.goals.execute({...ask,action:'status'})
    b.goals.execute(ask)
    await b.goals.wait()
    assert.equal(status().state,'done',status().message??status().concern)
    assert.equal(Object.hasOwn(scan,'跨季参照'),false)
    assert.equal(scan.前季终场.text,'【1-200-1】女儿把空椅摆到台前。【1-200-2】前排观众朝台上喊话。')
    assert.equal(scan.前季终场.text.split('女儿把空椅摆到台前。').length-1,1)
    assert.equal(b.calls.length,2)
    assert.equal(status().usage.paid,60)
  })
})
