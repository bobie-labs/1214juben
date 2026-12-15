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

test('相反的历史在简报和灵感实际请求里可分辨，只带同一榜单前三参考的实际端点', async t => {
  const at = new Date('2026-12-15T14:00:00Z')
  const blue = { id:'season-blue', title:'匿名作品', tags:['都市'] }
  const others = Array.from({ length:19 }, (_, i) => ({ id:'season-'+i, title:'匿名作品'+(i+1), tags:['都市'] }))
  const rowsFor = (blueRank, day) => {
    const order = day % 2 ? others : others.toReversed()
    let i = 0
    return Array.from({ length:20 }, (_, index) => {
      const rank = index + 1
      return rank === blueRank ? { ...blue, rank } : { ...order[i++], rank }
    })
  }
  const build = ranks => {
    const archive = openArchive(':memory:')
    t.after(archive.close)
    ranks.forEach((rank, i) => {
      const day = '2026-12-' + String(9 + i).padStart(2, '0')
      archive.record('hot', new Date(day + 'T00:00:00Z'), { day, rows:rowsFor(rank, i) })
    })
    return archive
  }
  const talk = archive => prepareConversation({
    request:{ kind:'ideas', prompt:'帮我看看选题' }, key:{ project:'fiction', season:1 }, history:[],
    project:{ market:'CN', title:'匿名作品' }, read:async () => ({ revision:{ number:0 }, text:'' }),
    research:market => briefing(archive, market, at),
  })
  const one = build([19,16,9,6,5,4,3]), two = build([1,1,1,2,2,2,3])
  const first = briefing(one, 'CN', at), second = briefing(two, 'CN', at)
  assert.notDeepEqual(first, second)
  assert.deepEqual(first.works.find(w => w.id === blue.id).ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-09', rank:19 }, to:{ day:'2026-12-15', rank:3 } }])
  assert.deepEqual(second.works.find(w => w.id === blue.id).ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-09', rank:1 }, to:{ day:'2026-12-15', rank:3 } }])
  const m1 = await talk(one), m2 = await talk(two)
  assert.notEqual(m1.messages[1].content, m2.messages[1].content)
  const signals1 = JSON.parse(m1.messages[1].content.split('\n').at(-1)).signals
  const signals2 = JSON.parse(m2.messages[1].content.split('\n').at(-1)).signals
  assert.equal(signals1.works.length, 3)
  assert.deepEqual(signals1.works.find(w => w.title === blue.title).ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-09', rank:19 }, to:{ day:'2026-12-15', rank:3 } }])
  assert.deepEqual(signals2.works.find(w => w.title === blue.title).ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-09', rank:1 }, to:{ day:'2026-12-15', rank:3 } }])
  assert.match(m1.messages[0].content, /comparisons/)
  assert.match(m1.messages[0].content, /数字越小越靠前/)
  assert.match(m1.messages[0].content, /连续/)
  assert.match(m1.messages[0].content, /新上榜/)
  assert.match(m1.messages[0].content, /因果/)
})

test('灵感只带当期前三的实际对照，少样本、同排名和同名不同季都不合并，不带热度或补造', async t => {
  const at = new Date('2026-12-15T14:00:00Z')
  const archive = openArchive(':memory:')
  t.after(archive.close)
  const row = (id, title, rank, metrics = ['3万热度']) => ({ id, title, rank, tags:['都市'], metrics })
  archive.record('hot', new Date('2026-12-13T00:00:00Z'), { day:'2026-12-13', rows:[
    row('season-a', '同名剧', 4), row('season-b', '同名剧', 2), row('season-d', '第四部', 8),
  ] })
  archive.record('hot', new Date('2026-12-15T00:00:00Z'), { day:'2026-12-15', rows:[
    row('season-a', '同名剧', 1), row('season-b', '同名剧', 2), row('season-c', '第三部', 3), row('season-d', '第四部', 4),
  ] })
  const feed = briefing(archive, 'CN', at)
  const work = id => feed.works.find(w => w.id === id)
  assert.equal(feed.boards[0].editions7, 2)
  assert.equal(feed.boards[0].editions30, 2)
  assert.deepEqual(work('season-a').ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-13', rank:4 }, to:{ day:'2026-12-15', rank:1 } }])
  assert.deepEqual(work('season-b').ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-13', rank:2 }, to:{ day:'2026-12-15', rank:2 } }])
  assert.deepEqual(work('season-c').ranks[0].comparisons, [])
  const { messages } = await prepareConversation({
    request:{ kind:'ideas', prompt:'帮我看看选题' }, key:{ project:'fiction', season:1 }, history:[],
    project:{ market:'CN', title:'匿名作品' }, read:async () => ({ revision:{ number:0 }, text:'' }),
    research:market => briefing(archive, market, at),
  })
  const signals = JSON.parse(messages[1].content.split('\n').at(-1)).signals
  assert.deepEqual(signals.works.map(w => w.title), ['同名剧', '同名剧', '第三部'])
  const [a, b, c] = signals.works
  assert.deepEqual(a.ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-13', rank:4 }, to:{ day:'2026-12-15', rank:1 } }])
  assert.deepEqual(b.ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-13', rank:2 }, to:{ day:'2026-12-15', rank:2 } }])
  assert.deepEqual(c.ranks[0].comparisons, [])
  assert.equal(a.ranks[0].seen7, 2)
  assert.equal(a.ranks[0].seen30, 2)
  assert.equal(signals.charts[0].editions7, 2)
  assert.equal(signals.charts[0].editions30, 2)
  assert.doesNotMatch(messages[1].content, /[%％]|3万热度|新上榜|连续/)
})

test('跨榜按各自历史进入同一部剧的参考，英语参考和过期榜不进北美对话', async t => {
  const at = new Date('2026-12-15T14:00:00Z')
  const archive = openArchive(':memory:')
  t.after(archive.close)
  const row = (id, title, rank) => ({ id, title, rank, tags:['都市'] })
  const put = (board, day, rows) => archive.record(board, new Date(day + 'T00:00:00Z'), { day, rows })
  put('hot', '2026-12-13', [row('season-a', '匿名作品', 3)])
  put('hot', '2026-12-15', [row('season-a', '匿名作品', 1)])
  put('new', '2026-12-13', [row('season-a', '匿名作品', 5)])
  put('new', '2026-12-15', [row('season-a', '匿名作品', 2)])
  archive.record('pine', new Date('2026-12-15T00:00:00Z'), { day:null, rows:[] })
  put('vertical', '2026-12-10', [row('season-en', '英语参考剧', 3)])
  put('vertical', '2026-12-14', [row('season-en', '英语参考剧', 1)])
  const cn = briefing(archive, 'CN', at)
  const ranks = cn.works.find(w => w.id === 'season-a').ranks
  assert.deepEqual(ranks.map(r => r.board), ['hot', 'new'])
  assert.deepEqual(ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-13', rank:3 }, to:{ day:'2026-12-15', rank:1 } }])
  assert.deepEqual(ranks[1].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-13', rank:5 }, to:{ day:'2026-12-15', rank:2 } }])
  assert.equal(briefing(archive, 'NA', at).works.length, 0)
  assert.equal(briefing(archive, 'NA', at).boards[0].status, 'no_chart')
  assert.deepEqual(briefing(archive, 'EN', at).works[0].ranks[0].comparisons,
    [{ windows:[7,30], from:{ day:'2026-12-10', rank:3 }, to:{ day:'2026-12-14', rank:1 } }])
  const prepare = (market, moment) => prepareConversation({
    request:{ kind:'ideas', prompt:'帮我看看选题' }, key:{ project:'fiction', season:1 }, history:[],
    project:{ market, title:'新戏' }, read:async () => ({ revision:{ number:0 }, text:'' }),
    research:target => briefing(archive, target, moment),
  })
  const { messages } = await prepare('CN', at)
  const signals = JSON.parse(messages[1].content.split('\n').at(-1)).signals
  const work = signals.works.find(w => w.title === '匿名作品')
  assert.deepEqual(work.ranks.map(r => r.comparisons), ranks.map(r => r.comparisons))
  const na = await prepare('NA', at)
  assert.doesNotMatch(JSON.stringify(na.messages), /匿名作品|英语参考剧|comparisons/)
  assert.match(na.messages[0].content, /本次没有可核实的北美榜单/)
  const staleAt = new Date('2026-12-17T14:00:00Z')
  const stale = await prepare('CN', staleAt)
  assert.equal(briefing(archive, 'CN', staleAt).boards[0].status, 'stale')
  assert.doesNotMatch(JSON.stringify(stale.messages), /匿名作品|comparisons|市场观测/)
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
