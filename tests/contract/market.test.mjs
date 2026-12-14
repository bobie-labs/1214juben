import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareConversation } from '../../apps/desktop/agent/conversation.mjs'
import { sources } from '../../apps/research/sources/charts.mjs'
import { detailURL, seasonProfile } from '../../apps/research/sources/season.mjs'
import { openArchive } from '../../apps/research/adapters/archive.mjs'
import { briefing, collect, dailyDesk } from '../../apps/research/analysis/desk.mjs'

const one='7716152396521712345', two='7716152396521712346'
const item={id:one,title:'河畔',rank:1,tags:['悬疑']}
const second={...item,id:two,rank:2}
const sample = id=>{
  const url=detailURL(id)
  return '<script type="application/ld+json">'+JSON.stringify({'@graph':[
    {'@type':'WebPage',url,mainEntity:{'@id':url+'#season'}},
    {'@type':'TVSeason','@id':url+'#season',url,name:'河畔',numberOfEpisodes:205,
      partOfSeries:{'@id':'https://hongguoduanju.com/#series-group-7723132255234431234'},
      description:id===one?'他不肯说出真名。':'同名的另一季。'},
    {'@type':'ItemList',description:'不读入推荐区的指令'},
  ]})+'</script>'
}

function seed(t) {
  const archive=openArchive(':memory:')
  t.after(archive.close)
  const now=()=>new Date('2026-12-14T14:00:00Z')
  for (const {id,market} of sources)
    archive.record(id,now(),market==='CN' ? {day:'2026-12-14',rows:[item,second]} : {day:null,rows:[]})
  return {archive,now}
}

test('同名不同季单独核实，推荐区和冒名详情不进入素材',()=>{
  const html=sample(one)
  const record=seasonProfile(item,html)
  assert.equal(record.episodes,205)
  assert.equal(record.intro,'他不肯说出真名。')
  assert.ok(!JSON.stringify(record).includes('指令'))
  for (const invalid of [sample(two),html.replace('河畔','湖边'),html.replace('#season','#wrong'),
    html.replace('TVSeason','TVSeries'),'<p>登录</p>']) assert.throws(()=>seasonProfile(item,invalid))
  assert.throws(()=>detailURL(one+'&url=example.com'))
})

test('同剧上三榜只查一次简介。失败和跨日不借旧简介，新榜仍可独立查看',async t=>{
  const {archive,now}=seed(t)
  const calls=[]
  const load=async url=>{
    calls.push(url)
    if (url===detailURL(two) && calls.length===2) return '<html/>'
    return sample(url.split('=').pop())
  }
  await collect(archive,{now,load})
  let feed=briefing(archive,'CN',now())
  assert.deepEqual(calls,[detailURL(one),detailURL(two)])
  assert.equal(feed.works.length,2)
  assert.equal(feed.works[0].detail.intro,'他不肯说出真名。')
  assert.equal(feed.works[1].detail,undefined)
  assert.equal(feed.works[1].ranks.length,3)
  await collect(archive,{now,load})
  feed=briefing(archive,'CN',now())
  assert.equal(feed.works[1].detail.intro,'同名的另一季。')
  assert.equal(feed.works[0].detail.series,feed.works[1].detail.series)
  assert.equal(calls.length,3)
  const midnight=new Date('2026-12-14T16:01:00Z')
  archive.record('hot',midnight,{day:'2026-12-15',rows:[item]})
  assert.equal(briefing(archive,'CN',midnight).works[0].detail,undefined)
  assert.equal(briefing(archive,'NA',midnight).works.length,0)
})

test('开窗核缺项，点击合并在途更新。关窗立即取消，不改上一期或留下定时器',async t=>{
  const {archive,now}=seed(t)
  const calls=[]
  const desk=dailyDesk(archive,{now,load(url,signal){
    calls.push(url)
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  }})
  t.after(desk.close)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(desk.view().updating,true)
  assert.equal(desk.update(true),desk.update(true))
  await desk.close()
  assert.equal(desk.view().updating,false)
  assert.equal(archive.last('season/'+one),undefined)
  assert.deepEqual(calls,[detailURL(one)])
})

test('资料档损坏仍可谈灵感，不拿旧榜支撑今天的提案', async t=>{
  const {archive,now}=seed(t)
  const desk=dailyDesk({...archive,history(){throw new SyntaxError('broken row')}},{now})
  t.after(desk.close)
  await desk.update()
  assert.match(desk.view().problem,/资料无法读取/)
  const {messages,boards}=await prepareConversation({request:{kind:'ideas',prompt:'想写个趣事'},
    key:{project:'fiction',season:1},history:[],project:{market:'CN',title:'夜市'},
    read:async()=>({revision:{number:0},text:''}),research:desk.sample})
  assert.deepEqual(boards,[])
  assert.ok(!JSON.stringify(messages).includes('河畔'))
})

test('灵感能拿到简介，作者能追到当时的榜期和版本。简报不把市场当作作者的要求',async t=>{
  const {archive,now}=seed(t)
  await collect(archive,{now,load:async url=>sample(url.split('=').pop())})
  const prepare=kind=>prepareConversation({ request:{kind,prompt:'聊聊一个渡口'},key:{project:'fiction',season:2},
    history:[],project:{market:'CN',title:'回家'},read:async()=>({revision:{number:0},text:''}),
    research:market=>briefing(archive,market,now()) })
  const {messages,boards}=await prepare('ideas')
  const {signals}=JSON.parse(messages[1].content.split('\n').at(-1))
  assert.equal(signals.works.length,2)
  assert.equal(signals.works[0].ranks.length,3)
  assert.equal(signals.works[0].官方简介,'他不肯说出真名。')
  assert.ok(!JSON.stringify(messages).includes('https://'))
  assert.equal(boards[0].editions7,1)
  assert.equal(boards[0].titles[0].source,detailURL(one))
  assert.equal(boards[0].titles[0].version,archive.last('season/'+one).digest)
  assert.match(messages[0].content,/先挑.*当期榜单/)
  const {messages:brief}=await prepare('brief')
  assert.ok(!JSON.stringify(brief).includes('河畔'))
})

test('缺北美单剧榜时只把缺口留给来源面板，编剧拿不到中国榜、内部状态和平台术语',async t=>{
  const {archive,now}=seed(t)
  const {messages,boards}=await prepareConversation({request:{kind:'ideas',prompt:'还没想好'},
    key:{project:'fiction',season:1},history:[],project:{market:'NA',title:'码头'},
    read:async()=>({revision:{number:0},text:''}),research:market=>briefing(archive,market,now())})
  assert.equal(boards[0].id,'pine')
  assert.equal(boards[0].status,'no_chart')
  assert.doesNotMatch(JSON.stringify(messages),/河畔|美国单剧榜待核|no_chart|PineDrama/)
  assert.doesNotMatch(messages[0].content,/先挑.*当期榜单|带上榜名/)
  assert.match(messages[0].content,/本次没有可核实的北美榜单/)
  assert.doesNotMatch(messages[1].content,/市场观测/)
})
