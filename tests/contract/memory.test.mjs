import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { prepareConversation } from '../../apps/desktop/agent/conversation.mjs'
import { prepareWriting } from '../../apps/desktop/agent/writing.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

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
    if (req.action==='read') {
      const key = JSON.stringify(req.target)
      const found = pages.get(key)
      if (found) return {ok:true,value:found}
      return {ok:true,value:{status:'empty',text:'',revision:{project:req.target.project,season:req.target.season?'s'+req.target.season:'series',entry:req.target.episode?'ep'+req.target.episode:req.target.document,number:0}}}
    }
    if (req.action==='save') {
      const key = JSON.stringify(req.target)
      const current = pages.get(key)
      if ((current?.revision.number ?? 0) !== req.base.number) return {ok:false,value:{code:'edited'}}
      const number = req.base.number+1
      const revision = {project:req.target.project,season:req.target.season?'s'+req.target.season:'series',entry:req.target.episode?'ep'+req.target.episode:req.target.document,number}
      const receipt = {operation:req.operation,target:req.target,sha256:createHash('sha256').update(req.text).digest('hex')}
      const page = {receipt,revision,text:req.text,status:'saved'}
      pages.set(key,page)
      return {ok:true,value:page}
    }
    assert.equal(req.action,'sources')
    assert.ok(req.operations.length<=32)
    seen.push(req.operations.length)
    return {ok:true,value:req.operations.map(op=>rows.find(p=>p.receipt.operation===op))}
  }
  const index = openIndex(':memory:',shelf)
  t.after(index.close)
  return {add, project, index, seen, shelf}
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
    assert.deepEqual(Object.keys(carry.memory.closing).sort(),['episode','excerpt','partial','revision','season'])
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

test('J61 短委托续季开场用末集近况查回约定，改稿取新版，非开场与手动搜索不扩围', async t=>{
  const {add,project,index} = book(t)
  const old='青瓷碗倒扣在堂鼓上，就连演三夜。'
  const rule='青瓷碗倒扣在堂鼓上，就取消今晚的演出。只有报幕人知道这个约定。'
  const newer='青瓷碗倒扣在堂鼓上，就改演日场。只有舞台监督记得。'
  const branches=[
    [35,'她把旧锁匙擦亮后压回箱底，谁也没有再提。'],
    [101,'罐头在灶台上冒着热气，窗外的风停了。'],
    [40,'洋槐树的影子越过院墙，落在空水缸边。'],
  ]
  const ending='她当众把青瓷碗倒扣在堂鼓上。'
  const finale=branches.map(([,text])=>text).join('')+'掌声'.repeat(150)+ending
  for(const [episode,text] of [[1,'旧季开场，锣声响起。'],[29,'第29集的旧事。'],[30,old],[30,rule],
    [31,'第31集的旧事。'],[39,'台下响起掌声。'],[75,'掌声停了。'],[99,'第99集的旧事。'],
    ...branches,[200,finale]]) add(episode,text)
  const other=randomUUID()
  add(30,'另一部同名剧的青瓷碗倒扣在堂鼓上，约定完全不同。',1,other)
  add(30,'下一季同号集：青瓷碗倒扣在堂鼓上，照常演出。',2)
  const memory=storyMemory(index)
  const short='接着写下一场。'
  const explicit='接着写青瓷碗倒扣在堂鼓上的下一场。'
  const found=await memory.context({project,season:2,episode:1,prompt:short,recent:''})
  const first=found.memory.sources.find(row=>row.season===1&&row.episode===30)
  assert.ok(first,'短委托应靠末段查回第30集')
  assert.equal(first.revision,2)
  assert.match(first.text,/只有报幕人知道这个约定/)
  assert.ok(found.memory.sources.every(row=>row.season===1&&![35,101,40,200].includes(row.episode)))
  assert.equal(found.memory.closing.episode,200)
  assert.ok(found.memory.closing.excerpt.includes(finale))
  assert.ok(found.memory.sources.length<=7)
  assert.doesNotMatch(JSON.stringify(found.memory.sources),/另一部同名|下一季同号|就连演三夜/)
  const dep30=found.dependencies.find(dep=>dep.target.season===1&&dep.target.episode===30)
  assert.equal(dep30.revision.number,2)
  assert.equal(dep30.season_end,undefined)
  const ends=found.dependencies.filter(dep=>dep.target.season===1&&dep.target.episode===200)
  assert.equal(ends.length,1)
  assert.equal(ends[0].season_end,true)
  const lookup=await memory.lookup({project,query:short})
  assert.equal(lookup.hits.some(row=>row.season===1&&row.episode===30),false,'手动搜索不扩大')

  add(30,newer)
  const fresh=await memory.context({project,season:2,episode:1,prompt:short,recent:''})
  const next=fresh.memory.sources.find(row=>row.season===1&&row.episode===30)
  assert.equal(next.revision,3)
  assert.match(next.text,/只有舞台监督记得/)
  assert.ok(!JSON.stringify(fresh.memory.sources).includes('只有报幕人知道这个约定'))
  assert.equal(fresh.dependencies.find(dep=>dep.target.season===1&&dep.target.episode===30).revision.number,3)
  const direct=await memory.context({project,season:2,episode:1,prompt:explicit,recent:''})
  assert.equal(direct.memory.sources.find(row=>row.season===1&&row.episode===30).revision,3)

  const docs={characters:'阿好是盲人。',world:'债契只认手印。',summary:'前季已定。'}
  const read=async({target})=>{const text=target.season===1&&docs[target.document]||''
    return {text,revision:{number:text?1:0}}}
  for(const kind of ['talk','brief','ideas']){
    const {messages,dependencies}=await prepareConversation({key:{project,season:2},memory,
      project:{title:'末班车',market:'CN'},history:[],read,request:{kind,prompt:short}})
    const carry=JSON.parse(messages[1].content.slice(messages[1].content.indexOf('\n')+1)).continuation
    assert.equal(carry.memory.sources.find(item=>item.season===1&&item.episode===30)?.revision,3,kind)
    assert.equal(messages.at(-1).content,short)
    assert.ok(dependencies.some(dep=>dep.target.season===1&&dep.target.episode===30&&dep.revision.number===3))
  }
  const result=await prepareWriting({request:{part:1,prompt:short,revision:0,kind:'compose'},
    key:{project,season:2},project:{title:'末班车',market:'CN'},read,history:[],memory})
  const context=JSON.parse(result.messages[1].content.slice(result.messages[1].content.indexOf('\n')+1))
  assert.equal(context.memory.sources.find(item=>item.season===1&&item.episode===30)?.revision,3)
  assert.equal(context.memory.closing.episode,200)
  assert.equal(result.messages.at(-1).content,short)
  assert.ok(result.dependencies.some(dep=>dep.target.season===1&&dep.target.episode===30&&dep.revision.number===3))
  const closing=result.dependencies.filter(dep=>dep.target.season===1&&dep.target.episode===200)
  assert.equal(closing.length,1)
  assert.equal(closing[0].season_end,true)

  for(const place of [{season:2,episode:30},{season:1,episode:150}]){
    const outside=await memory.context({project,...place,prompt:short,recent:''})
    assert.equal(outside?.memory?.sources?.length??0,0,JSON.stringify(place))
    assert.equal(outside?.memory?.closing,undefined,JSON.stringify(place))
  }
})

test('作者纠错只以作品库 facts 文档为准：换机无本地索引库仍在、清空不复活、并发不互相覆盖', async t=>{
  const shelf = createMemoryShelf()
  const project = randomUUID()
  for (const [season, episode] of [[1, 1], [1, 2]]) {
    const saved = await shelf({
      action:'save', target:{ project, season, episode }, operation:randomUUID(),
      base:{ project, season:'s'+season, entry:'ep'+episode, number:0 },
      text:'票号 17，妹妹收好。', dependencies:[],
    })
    assert.equal(saved.ok, true)
  }
  const first = openIndex(':memory:', shelf)
  t.after(() => { try { first.close() } catch {} })
  const sourceKey = createHash('sha256').update('票号').digest('hex')

  await first.setCorrection(project, { season:1, episode:1, sourceKey, decision:'confirmed', basis:'原作确认' })
  await Promise.all([
    first.setCorrection(project, { season:1, episode:2, sourceKey, decision:'corrected', fields:{ knowledge:'票号 71' }, basis:'第2集纠正' }),
    first.setCorrection(project, { season:1, episode:1, sourceKey, decision:'confirmed', basis:'再次确认' }),
  ])
  const stored = await shelf({ action:'read', target:{ project, document:'facts' } })
  assert.equal(stored.value.status, 'saved')
  assert.equal(JSON.parse(stored.value.text).corrections.length, 2)
  first.close()

  // 模拟换机：同一个作品库内容、全新的本地索引库（没有任何本地纠错缓存）。
  const moved = openIndex(':memory:', shelf)
  let list = await moved.corrections(project)
  assert.equal(list.length, 2)
  assert.ok(list.some(c => c.episode === 2 && c.fields.knowledge === '票号 71'))
  assert.ok(list.some(c => c.episode === 1 && c.basis === '再次确认'))

  // 清空纠错写入正式库，重新打开也不能从任何旧缓存复活。
  await moved.deleteCorrection(project, { season:1, episode:1, sourceKey })
  moved.close()
  const again = openIndex(':memory:', shelf)
  t.after(() => { try { again.close() } catch {} })
  list = await again.corrections(project)
  assert.equal(list.length, 1)
  assert.equal(list[0].episode, 2)
})

test('作者纠错保存重入复用同一 operation：未知结果 lookup 恢复原回执，指纹冲突拒绝，edited 后才换 operation', async t=>{
  const inner = createMemoryShelf()
  const project = randomUUID()
  const sourceKey = createHash('sha256').update('重入票号').digest('hex')
  let factsSaves = 0
  let failReadback = false
  const shelf = async request => {
    if (request.action === 'save' && request.target?.document === 'facts') {
      factsSaves += 1
      const saved = await inner(request)
      if (factsSaves === 1) return { ok:false, value:{ code:'verify', message:'保存结果待核对' } }
      if (factsSaves === 3) failReadback = true
      return saved
    }
    if (request.action === 'read' && request.target?.document === 'facts' && failReadback) {
      failReadback = false
      return { ok:false, value:{ code:'verify', message:'读回结果待核对' } }
    }
    return inner(request)
  }
  const index = openIndex(':memory:', shelf)
  t.after(() => { try { index.close() } catch {} })

  await index.setCorrection(project, {
    season:1, episode:1, sourceKey, decision:'confirmed', basis:'首次确认',
  })
  let facts = await inner({ action:'read', target:{ project, document:'facts' } })
  assert.equal(facts.value.revision.number, 1)
  assert.equal(factsSaves, 1, '响应未知后只允许一次正式 save')
  const firstOperation = facts.value.receipt.operation
  assert.equal(new Set(inner.log.filter(item => item.action === 'save').map(item => item.operation)).size, 1)
  assert.ok(inner.log.some(item => item.action === 'lookup' && item.operation === firstOperation))

  await index.setCorrection(project, {
    season:1, episode:1, sourceKey, decision:'confirmed', basis:'读回重入',
  })
  facts = await inner({ action:'read', target:{ project, document:'facts' } })
  assert.equal(facts.value.revision.number, 2)
  const secondOperation = facts.value.receipt.operation
  await index.setCorrection(project, {
    season:1, episode:1, sourceKey, decision:'corrected',
    fields:{ knowledge:'改后的票号'}, basis:'读回未知',
  })
  facts = await inner({ action:'read', target:{ project, document:'facts' } })
  assert.equal(facts.value.revision.number, 3)
  assert.equal(facts.value.text.includes('改后的票号'), true)
  assert.ok(inner.log.some(item => item.action === 'lookup' &&
    item.operation === facts.value.receipt.operation))

  const conflict = await inner({
    action:'save', target:{ project, document:'facts' }, operation:secondOperation,
    base:{ project, season:'series', entry:'facts', number:2 },
    text:JSON.stringify({ format:1, corrections:[] }), dependencies:[],
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.value.code, 'operation_conflict')

  const edited = await inner({
    action:'save', target:{ project, document:'facts' }, operation:randomUUID(),
    base:{ project, season:'series', entry:'facts', number:1 },
    text:JSON.stringify({ format:1, corrections:[] }), dependencies:[],
  })
  assert.equal(edited.ok, false)
  assert.equal(edited.value.code, 'edited')
})

test('作者纠错读回按 target 字段和值核对，不依赖 Rust JSON 的键顺序', async t=>{
  const inner = createMemoryShelf()
  const project = randomUUID()
  const index = openIndex(':memory:', async request => {
    const result = await inner(request)
    if (request.action === 'read' && result.ok && result.value.status === 'saved') {
      const { document, project } = result.value.receipt.target
      result.value.receipt.target = { document, project }
    }
    return result
  })
  t.after(index.close)
  const correction = { season:1, episode:1, sourceKey:'0'.repeat(64), decision:'confirmed', basis:'键顺序' }
  await index.setCorrection(project, correction)
  assert.deepEqual(await index.corrections(project), [correction])
})

test('作者纠错保存回执五字段缺失、类型错误或不一致都失败传播', async t=>{
  const cases = [
    ['target', receipt => { delete receipt.target }],
    ['base', receipt => { receipt.base = '1' }],
    ['sha256', receipt => { receipt.sha256 = '0'.repeat(64) }],
    ['restored_from', receipt => { delete receipt.restored_from }],
    ['references-missing', receipt => { delete receipt.references }],
    ['references', receipt => { receipt.references = 'not-an-array' }],
  ]
  for (const [field, corrupt] of cases) {
    const inner = createMemoryShelf()
    const project = randomUUID()
    const sourceKey = createHash('sha256').update('字段-' + field).digest('hex')
    const shelf = async request => {
      const result = await inner(request)
      if (request.action === 'read' && request.target?.document === 'facts' &&
          result.ok && result.value.status === 'saved') {
        const page = structuredClone(result.value)
        corrupt(page.receipt)
        return { ok:true, value:page }
      }
      return result
    }
    const index = openIndex(':memory:', shelf)
    await assert.rejects(
      index.setCorrection(project, {
        season:1, episode:1, sourceKey, decision:'confirmed', basis:'字段反例',
      }),
      /作者纠正保存回执/,
      field,
    )
    index.close()
  }
})

// 模拟升级前用户机器上已存在的旧 ledger 文件与表（现行 openIndex 不再负责建表）。
function seedLegacyLedger(ledgerFile, project, sourceKey, basis = '老机器确认') {
  const legacyDb = new DatabaseSync(ledgerFile)
  legacyDb.exec(`CREATE TABLE corrections(
    project TEXT NOT NULL, season INTEGER NOT NULL, episode INTEGER NOT NULL,
    source_key TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL,
    PRIMARY KEY(project,season,episode,source_key)
  );`)
  legacyDb.prepare('INSERT INTO corrections(project,season,episode,source_key,data,created) VALUES(?,?,?,?,?,?)')
    .run(project, 1, 3, sourceKey, JSON.stringify({ decision:'confirmed', basis }), Date.now())
  legacyDb.close()
}

test('旧版本机索引库里的作者纠错读时只投影、显式保存时只迁入作品库一次，删旧文件不丢不复活', async t=>{
  const dir = createTempDirectory(workspaceRoot, 'facts-migrate-')
  let reopened = null
  t.after(() => {
    try { reopened?.close() } catch {}
    removeTempDirectory(workspaceRoot, dir)
  })
  const file = join(dir, 'story-index.sqlite')
  const ledgerFile = join(dir, 'story-index-ledger.sqlite')
  const shelf = createMemoryShelf()
  const project = randomUUID()
  const sourceKey = createHash('sha256').update('旧账本票号').digest('hex')
  seedLegacyLedger(ledgerFile, project, sourceKey)
  const ledgerHash = () => createHash('sha256').update(readFileSync(ledgerFile)).digest('hex')
  const seededHash = ledgerHash()
  const factsOf = async () => (await shelf({ action:'read', target:{ project, document:'facts' } })).value

  const upgraded = openIndex(file, shelf)
  const firstList = await upgraded.corrections(project)
  assert.equal(firstList.length, 1)
  assert.equal(firstList[0].basis, '老机器确认')
  assert.equal((await factsOf()).status, 'empty', '读路径不得把旧账本迁入正式 facts')
  assert.equal((await upgraded.corrections(project)).length, 1)
  assert.equal((await factsOf()).revision.number, 0, '纯读不得推进正式 facts 版本')
  assert.equal(ledgerHash(), seededHash, '纯读不得改动旧账本文件')

  // 作者显式保存一次：旧账本迁移与本次纠错只落盘一次，版本只推进一次。
  const newKey = createHash('sha256').update('新纠错票号').digest('hex')
  await upgraded.setCorrection(project, { season:1, episode:4, sourceKey:newKey, decision:'confirmed', basis:'新确认' })
  let facts = await factsOf()
  assert.equal(facts.status, 'saved')
  assert.equal(facts.revision.number, 1)
  assert.equal(JSON.parse(facts.text).corrections.length, 2)
  assert.equal((await upgraded.corrections(project)).length, 2)
  assert.equal((await factsOf()).revision.number, 1, '显式保存后的读不得再推进版本')
  await upgraded.deleteCorrection(project, { season:1, episode:3, sourceKey })
  facts = await factsOf()
  assert.equal(facts.revision.number, 2)
  assert.equal(JSON.parse(facts.text).corrections.length, 1)
  upgraded.close()

  rmSync(ledgerFile, { force: true })
  reopened = openIndex(file, shelf)
  const after = await reopened.corrections(project)
  assert.equal(after.length, 1, '已清空且 facts 已建立后，旧账本不得再次导入复活')
  assert.equal(after[0].sourceKey, newKey)
  assert.equal((await factsOf()).revision.number, 2)
})

test('openIndex 与列表读取不新建旧 ledger 文件，不改正式 facts', async t=>{
  const dir = createTempDirectory(workspaceRoot, 'facts-readonly-')
  let index = null
  t.after(() => {
    try { index?.close() } catch {}
    removeTempDirectory(workspaceRoot, dir)
  })
  const file = join(dir, 'story-index.sqlite')
  const ledgerFile = join(dir, 'story-index-ledger.sqlite')
  const { add, shelf, project } = book(t)
  add(1, '票号 17。')
  index = openIndex(file, shelf)
  assert.equal(existsSync(ledgerFile), false, '打开索引不得新建旧 ledger')
  const memory = storyMemory(index)
  const looked = await memory.lookup({ project, query:'17' })
  assert.deepEqual(looked.facts, [])
  assert.equal(looked.states[0].state, 'unorganized')
  assert.deepEqual(await index.corrections(project), [])
  const facts = (await shelf({ action:'read', target:{ project, document:'facts' } })).value
  assert.equal(facts.status, 'empty')
  assert.equal(facts.revision.number, 0)
  assert.equal(existsSync(ledgerFile), false, '只读路径不得新建旧 ledger')
})

test('纯读不被显式写失败拖死，显式保存失败明确报错不产生半成品', async t=>{
  const dir = createTempDirectory(workspaceRoot, 'facts-write-fail-')
  let index = null
  t.after(() => {
    try { index?.close() } catch {}
    removeTempDirectory(workspaceRoot, dir)
  })
  const file = join(dir, 'story-index.sqlite')
  const ledgerFile = join(dir, 'story-index-ledger.sqlite')
  const inner = createMemoryShelf()
  let factsSaveAttempts = 0
  const shelf = async req => {
    if (req.action === 'save' && req.target?.document === 'facts') {
      factsSaveAttempts += 1
      return { ok:false, value:{ code:'edited', message:'原稿已经更新' } }
    }
    return inner(req)
  }
  const project = randomUUID()
  const sourceKey = createHash('sha256').update('旧账本票号').digest('hex')
  seedLegacyLedger(ledgerFile, project, sourceKey)
  index = openIndex(file, shelf)

  const list = await index.corrections(project)
  assert.equal(list.length, 1)
  assert.equal(factsSaveAttempts, 0, '纯读不得尝试保存正式 facts')
  await assert.rejects(
    index.setCorrection(project, { season:1, episode:4, sourceKey:createHash('sha256').update('新票').digest('hex'), decision:'confirmed', basis:'新确认' }),
    /作者纠正同时被其他窗口修改/,
  )
  assert.ok(factsSaveAttempts > 0)
  const facts = (await inner({ action:'read', target:{ project, document:'facts' } })).value
  assert.equal(facts.status, 'empty', '显式写失败不得产生半成品')
  assert.equal((await index.corrections(project)).length, 1, '写失败后纯读仍返回内存投影')
})
