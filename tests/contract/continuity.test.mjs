import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'
import { evidence, inspect, sceneNotes } from '../../apps/desktop/agent/goals/scene-check.mjs'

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

test('后场还要用到的物件可以在前场修正，复核须看到完整结尾和改动旁边的原句',async t=>{
  const action='转身碰倒了搪瓷缸。'
  const ending='临上车，他把红伞交给老人。'
  const b=fixture(t,(req,n)=>{
    if (n===5) {
      const data=JSON.parse(req.messages[1].content)
      assert.equal(data.本次范围,undefined)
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
  assert.ok(diff.work.includes(later))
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
