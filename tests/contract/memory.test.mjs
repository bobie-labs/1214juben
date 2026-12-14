import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { prepareConversation } from '../../apps/desktop/agent/conversation.mjs'
import { prepareWriting } from '../../apps/desktop/agent/writing.mjs'

function book(t) {
  const pages = new Map()
  const project = randomUUID()
  const seen = []
  function add(episode,text,season=1,id=project) {
    const target = { project:id, season, episode }
    const name = JSON.stringify(target)
    const operation = randomUUID()
    const number = (pages.get(name)?.revision.number ?? 0)+1
    const receipt = { operation, target, sha256:createHash('sha256').update(text).digest('hex') }
    const revision = {project:id,season:'s'+season,entry:'ep'+episode,number}
    pages.set(name,{receipt,revision,text,status:'saved'})
    return operation
  }
  const shelf = async req=>{
    const rows = [...pages.values()].filter(p=>p.receipt.target.project===req.project)
    if (req.action==='episodes') return {ok:true,value:rows.map(p=>p.receipt)}
    assert.equal(req.action,'sources')
    assert.ok(req.operations.length<=32)
    seen.push(req.operations.length)
    return {ok:true,value:req.operations.map(op=>rows.find(p=>p.receipt.operation===op))}
  }
  const index = openIndex(':memory:',shelf)
  t.after(index.close)
  return {add, project, index, seen}
}

test('P05 千集跨季按原文回查，改一集只补一集，写第 150 集不偷看未发生的事', async t=>{
  const {add,project,index,seen} = book(t)
  for (let n=1;n<=1000;n++) add(n,'故事里的旅客提着行李经过车站。'.repeat(24)+n)
  add(30,'已经过了午夜。\n妹妹拿着蓝漆纸票，票号 17。只有妹妹知道。')
  add(30,'下一季的蓝漆纸票不再使用。',2)
  add(30,'另一本作品的蓝漆纸票。',1,randomUUID())
  const memory = storyMemory(index)
  const input = { project, season:1,episode:150,prompt:'找回蓝漆纸票的票号。',recent:'' }
  const found = await memory.context(input)
  assert.equal(found.memory.sources[0].episode,30)
  assert.equal(found.memory.sources[0].line,2)
  assert.match(found.memory.sources[0].text,/17/)
  assert.ok(found.dependencies.every(d=>d.target.season===1 && d.target.episode<147))
  assert.ok(found.dependencies.length<=31)
  assert.ok(!JSON.stringify(found).includes('另一本'))
  seen.length=0
  add(30,'已经过了午夜。\n妹妹拿着蓝漆纸票，票号 71。只有妹妹知道。')
  const fresh = await memory.context(input)
  assert.equal(seen[0],1)
  assert.match(fresh.memory.sources[0].text,/71/)
  assert.doesNotMatch(fresh.memory.sources[0].text,/17/)
  const review = await memory.context({...input,prompt:'请检查前后是否连贯',current:'她掏出蓝漆纸票。'})
  assert.equal(review.memory.sources[0].episode,30)
  const season = await memory.context({...input,season:2,episode:1})
  assert.ok(season.dependencies.every(d=>d.target.season===1))
  assert.ok(season.memory.overview.length<=12)
  assert.ok(season.memory.omitted>0)
  assert.ok(JSON.stringify(season.memory).length<6000)
  const {hits,total} = await memory.lookup({project,query:'蓝漆纸票'})
  assert.equal(total,1001)
  assert.deepEqual(hits.map(h=>h.season),[2,1])
  console.log('S4 1001 / chapters / quoted pages / context characters',season.memory.overview.length,
    season.dependencies.length,JSON.stringify(season.memory).length)
})

test('P06 场记带角色知情与原句，幻造引文、过期回复和未确认的范围都不能入账', async t=>{
  const {add,project,index} = book(t)
  add(1,'广播响了。\n妹妹把票藏进袖子，姐姐背对她。')
  let edit = false
  let quote = '姐姐看着票号。'
  const memory = storyMemory(index,async (_,emit)=>{
    if (edit) add(1,'改过了。妹妹把票扔进湖里。')
    emit(JSON.stringify([{season:1,episode:1,recap:'妹妹藏票',
      facts:[{about:'姐姐', knowledge:'姐姐背对妹妹，没有看见她藏票。',quote}]}]))
    return {status:'written',usage:{input:100,output:20}}
  })
  const query = {project,query:'妹妹'}
  const original = await memory.lookup(query)
  const work = {...query,operations:original.work.map(p=>p.operation),operation:randomUUID()}
  assert.equal((await memory.lookup(work)).status,'unverified')
  assert.equal((await memory.lookup(query)).organized,0)
  quote = '姐姐背对她。'
  assert.equal((await memory.lookup({...work,operation:randomUUID()})).status,'written')
  const used = await memory.context({project,season:1,episode:16,prompt:'姐姐',recent:''})
  assert.equal(used.memory.sources[0].facts[0].quote,quote)
  assert.equal(used.memory.sources[0].facts[0].line,2)
  add(1,'妹妹藏起车票。姐姐背对她。')
  assert.equal((await memory.lookup(query)).organized,0)
  await assert.rejects(memory.lookup(work),/更新/)
  edit = true
  const next = (await memory.lookup(query)).work
  assert.equal((await memory.lookup({...work,operations:next.map(p=>p.operation)})).status,'changed')
  const now = await memory.lookup(query)
  assert.equal(now.hits[0].note,null)
  assert.match(now.hits[0].text,/湖里/)
})

test('第 2 季的聊天和简报从第 200 集结尾接，不取最近编辑的 30 集，也不偷看新季或其他作品', async t=>{
  const {add,project,index}=book(t)
  add(200,'外景。清晨。'+'清'.repeat(2400)+'她撕碎了欠条，走上没有招牌的新铺子。')
  add(30,'当年欠了六块钱。')
  add(200,'另一部同名剧的结尾。',1,randomUUID())
  add(1,'第二季之后的意外。',2)
  const memory=storyMemory(index)
  const key={project,season:2}
  const docs={characters:'阿好是盲人。',world:'债契只认手印。',summary:'她打算永远保留欠条。'}
  const read=async({target})=>{
    const text=target.season!==2 && docs[target.document] || ''
    return {text,revision:{number:text?1:0}}
  }
  const prepare=kind=>prepareConversation({key,memory,project:{title:'戏班',market:'CN'},history:[],read,
    request:{kind,prompt:'先聊聊开头。'}})
  for(const kind of ['talk','brief','ideas']) {
    const {messages,dependencies}=await prepare(kind)
    const carry=JSON.parse(messages[1].content.split('\n').at(-1)).continuation
    assert.equal(carry.memory.closing.episode,200)
    assert.equal([...carry.memory.closing.excerpt].length,1800)
    assert(carry.memory.closing.partial)
    for(const text of [...Object.values(docs),'撕碎了欠条']) assert.ok(JSON.stringify(carry).includes(text))
    assert.doesNotMatch(JSON.stringify(carry),/另一部|第二季之后/)
    assert.deepEqual(dependencies.filter(d=>d.season_end).map(d=>d.target),[{project,season:1,episode:200}])
  }
  add(200,'她把欠条还给阿公，阿公收起它。')
  const {messages}=await prepare('talk')
  assert.match(messages[1].content,/欠条还给阿公/)
  assert.doesNotMatch(messages[1].content,/撕碎/)
  add(201,'终场。一张借条从天而降。')
  assert.equal((await prepare('talk')).dependencies.find(d=>d.season_end).target.episode,201)
})

test('上一季还没有正式分集时明确留空，第一季不借用别季',async t=>{
  const {project,index,add}=book(t)
  add(301,'未来的戏。',3)
  const memory=storyMemory(index)
  const input={project,season:2,episode:1,prompt:'往下写',recent:''}
  const {memory:m,dependencies}=await memory.context(input)
  assert.equal(m.closing,null)
  assert.equal(dependencies.at(-1).revision.number,0)
  assert.equal(dependencies.at(-1).season_end,true)
  assert.equal(await memory.context({...input,season:1}),undefined)
})

test('P05 第二季第一场同时读取上一季总结、远处线索与当前人物', async t=>{
  const {add,project,index} = book(t)
  add(7,'半张车票，妹妹用蓝漆在上面点了个圆。')
  const request = {part:1,prompt:'追溯半张车票的来历。',revision:0,kind:'compose'}
  const read = async ({target})=>({text:target.document==='summary'&&target.season===1?'前季已定':
    target.document==='characters'?'姐妹二人':'',revision:{number:0}})
  const result = await prepareWriting({request,key:{project,season:2},project:{title:'末班车',market:'CN'},
    read, history:[], memory:storyMemory(index)})
  assert.ok(result.dependencies.some(r=>r.target.episode===7 && r.target.season===1))
  for (const expected of ['前季已定','姐妹二人','蓝漆']) assert.ok(result.messages[1].content.includes(expected))
})
