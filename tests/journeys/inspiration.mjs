import assert from 'node:assert/strict'
import { sampleDesk, exploreMarket } from './market.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { selectMethods } from '../../apps/research/knowledge/select.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { linkDesk } from '../../apps/desktop/agent/goals/linked.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { deviceIdentity } from '../../apps/desktop/local/windows-device.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { parseMap } from '../../apps/desktop/planning/story-map-core.mjs'

// No provider credentials on CI. Pause after the first delta to prove it appears before completion.
export async function inspirationJourney(page, shelf, shot, deviceDir) {
  let resume
  const paused = new Promise(resolve => { resume = resolve })
  const journal = openJournal(':memory:')
  const sample = '车票是 71 号。票面有一滴蓝漆。'
  const linkedBasis = '姐姐留下的寄存票是 71 号。'
  const linkedEp1 = linkedBasis + '站台只剩一盏灯。'
  const linkedEp2 = '妹妹坐上 17 路公交。她把姐姐留下的 17 号寄存票夹进书里。'
  const linkedAfter = '妹妹坐上 17 路公交。她把姐姐留下的 71 号寄存票夹进书里。'
  const linkedPrompt = '按选定的原句改同一张寄存票，17 路公交不变。'
  const linkedNoBasisPrompt = '再核对一次票号，车次不变。'
  const calls = []
  let planCalls = 0
  const planPrompt = '安排前三集和关键场次。'
  const firstAction = '第1集交欠条：妹妹把欠条压在票箱下。'
  const firstScene = '妹妹把欠条压在票箱下。'
  const oldArcGoal = '旧篇章目标：先守住票箱里的欠条。'
  const newArcGoal = '新版篇章目标：把欠条交给站长，换回父亲留下的车票线索。'
  const stageGoal = '阶段目标：在末班车上查清蓝漆票的来历。'
  const oldEp1Action = '第1集旧纲：妹妹藏起蓝漆票。'
  const oldEp2Action = '第2集烧掉车票并揭晓父亲还活着。'
  const newSecondAction = '改用新候选：妹妹把欠条交给站长。'
  const candidate3Action = '未选候选：第3集妹妹追上站长。'
  const candidate3Scene = '妹妹在站台拦住站长。'
  const handScene = '第2集手写场：妹妹把票箱塞到座位底下。'
  const planUsage = { input:20, output:6 }
  const planCost = planUsage.input + planUsage.output
const expectedBalance = writingCalls => 100_000_000 - writingCalls * 26 - planCost
  const chatTitle = '雨夜末班车'
  const chatSummary = '本季约定：妹妹知道票号 71，姐姐不知道。'
  const chatFirst = '窗玻璃一晃。林夏手里的票，是 71 号。'
  const chatPreview = '窗玻璃一晃。林夏把票翻到背面，看见父亲的签名。'
  const chatPartial = '第二集写到一半，'
  const chatAuthor = '听你的，按刚才定的写第一集。'
  const chatProposalReply = '我让稿纸来写第一集。'
  const chatOptions = '第一种是让姐姐把影院大门落锁。第二种是先让妹妹把车窗上的雾擦掉。'
  const chatChoiceReply = '好，按第二种。顺带说，让父亲来接班。'
  const chatChoice = '妹妹先擦掉车窗上的雾。'
  const chatSample = '第一集先起个稿，我先看看。'
  const chatStop = '那就现在写第 2 集。'
  const chatEdit = '我手改了但还没保存。'
  const chatNext = '现在接着写下一集，直接保存，让妹妹报出票号。'
  const chatNextBody = '雨还在下。妹妹攥着那张 71 号票，朝售票员报出了票号。'
  let draftPhase = null
  const holdScene = Promise.withResolvers()
  const releaseEpisode4 = Promise.withResolvers()
  let holdEpisode4 = false
  const ledger = openLedger(':memory:')
  const owner = deviceIdentity(deviceDir)
  assert.equal(owner === deviceIdentity(deviceDir), true)
  const credits = openDeviceClient(bindDevice(ledger,owner,async (input,output) => {
    const planMessage = input.messages?.[1]?.content
    if (planMessage?.startsWith('故事资料（JSON）\n')) {
      const material = JSON.parse(planMessage.slice(planMessage.indexOf('\n') + 1))
      if (Object.hasOwn(material, '选中集')) {
        assert.equal(planCalls,0)
        assert.equal(material['作者补充'],planPrompt)
        assert.deepEqual(material['选中集'],[1,2,3])
        const mapEntries = material['故事地图'].entries
        const arcEntry = mapEntries.find(entry=>entry.kind==='arc')
        assert.ok(arcEntry)
        assert.equal(arcEntry.name,'蓝漆票篇')
        assert.equal(arcEntry.goal,newArcGoal)
        assert.equal(arcEntry.revision,2)
        assert.equal(JSON.stringify(material).includes(oldArcGoal),false)
        assert.equal(mapEntries.find(entry=>entry.kind==='stage')?.goal,stageGoal)
        const episodeTwo = mapEntries.find(entry=>entry.layer==='episode' && entry.episode===2)
        assert.equal(episodeTwo.action,oldEp2Action)
        assert.equal(mapEntries.find(entry=>entry.layer==='beat' && entry.episode===2)?.content,handScene)
        planCalls += 1
        output(JSON.stringify({episodes:[
          {episode:3, from:'第2集妹妹交出欠条。', action:candidate3Action,
            result:'站长收起欠条。', defer:'父亲下落先不说。', constraint:'第4集再交代站长知道的事。',
            dependsOn:[2], scenes:[{content:candidate3Scene, audience:'观众看见站长收起欠条。',
              known:'妹妹不知道站长认得父亲。', choice:'妹妹决定跟上去。'}]},
          {episode:2, from:'第1集妹妹把欠条压在票箱下。', action:newSecondAction,
            result:'站长认出了欠条上的字。', defer:'父亲下落先不说。', constraint:'下一集再交代站长认得父亲。',
            dependsOn:[1], scenes:[]},
          {episode:1, from:'妹妹在票箱里发现蓝漆票。', action:firstAction,
            result:'姐姐看见欠条一角。', defer:'父亲下落先不说。', constraint:'第2集再揭开欠条另一半。',
            scenes:[{content:firstScene, audience:'观众看见欠条上的日期。',
              known:'姐姐不知道欠条内容。', choice:'妹妹决定留下欠条。'}]},
        ]}))
        return { status:'written', usage:planUsage, reported:'fixture' }
      }
    }
    calls.push(input.messages)
    const last = input.messages?.at(-1)?.content
    if (draftPhase) {
      const phase = draftPhase
      if (phase === 'chatPaper') {
        if (input.episodeDraft === true) {
          assert.equal(last, chatAuthor)
          assert.ok(JSON.stringify(input.messages).includes(chatSummary))
          output(chatProposalReply)
          return { status:'proposed', proposal:{ episode:1, destination:'paper' },
            usage:{ input:37, output:5 }, reported:'fixture' }
        }
        assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
        assert.equal(last, chatAuthor)
        const payload = JSON.stringify(input.messages)
        assert.ok(payload.includes(chatSummary))
        assert.equal(payload.includes(chatProposalReply), false)
        output(chatFirst)
        return { status:'written', usage:{ input:20, output:6 }, reported:'fixture' }
      }
      if (phase === 'choice') {
        if (input.episodeDraft === true) {
          if (last === '给两个开场办法。') {
            assert.ok(JSON.stringify(input.messages).includes(chatSummary))
            output(chatOptions)
            return { status:'written', usage:{ input:10, output:4 }, reported:'fixture' }
          }
          assert.equal(last, '照第二种写第 3 集。')
          assert.ok(JSON.stringify(input.messages).includes(chatOptions))
          output(chatChoiceReply)
          return { status:'proposed', proposal:{ episode:3, destination:'paper' },
            usage:{ input:30, output:5 }, reported:'fixture' }
        }
        assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
        assert.equal(last, '照第二种写第 3 集。')
        const payload = JSON.stringify(input.messages)
        assert.ok(payload.includes(chatSummary))
        assert.ok(payload.includes('先让妹妹把车窗上的雾擦掉'))
        assert.equal(payload.includes('让父亲来接班'), false)
        assert.equal(payload.includes(chatChoiceReply), false)
        output(chatChoice)
        return { status:'written', usage:{ input:20, output:6 }, reported:'fixture' }
      }
      if (phase === 'sample') {
        if (input.episodeDraft === true) {
          assert.equal(last, chatSample)
          output('交给稿纸。')
          return { status:'proposed', proposal:{ episode:1, destination:'sample' },
            usage:{ input:31, output:4 }, reported:'fixture' }
        }
        assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
        assert.equal(last, chatSample)
        assert.ok(JSON.stringify(input.messages).includes(chatSummary))
        output(chatPreview)
        return { status:'written', usage:{ input:22, output:8 }, reported:'fixture' }
      }
      if (phase === 'stop') {
        if (input.episodeDraft === true) {
          assert.equal(last, chatStop)
          output('交给稿纸。')
          return { status:'proposed', proposal:{ episode:2, destination:'paper' },
            usage:{ input:19, output:4 }, reported:'fixture' }
        }
        assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
        assert.equal(last, chatStop)
        output(chatPartial)
        return await new Promise(resolve => {
          let settled = false
          const finish = () => {
            if (settled) return
            settled = true
            resolve({ status:'written', usage:{ input:9, output:3 }, reported:'fixture' })
          }
          if (input.signal?.aborted) return finish()
          input.signal?.addEventListener('abort', finish, { once:true })
        })
      }
      if (phase === 'next') {
        if (input.episodeDraft === true) {
          assert.equal(last, chatNext)
          output('交给稿纸。')
          return { status:'proposed', proposal:{ episode:'next', destination:'paper' },
            usage:{ input:29, output:6 }, reported:'fixture' }
        }
        assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
        assert.equal(last, chatNext)
        const { material } = JSON.parse(input.messages[1].content.split('\n').at(-1))
        assert.deepEqual(material.find(item => item.name === 1), { name:1, text:chatFirst })
        output(chatNextBody)
        return { status:'written', usage:{ input:24, output:8 }, reported:'fixture' }
      }
      if (phase === 'button') {
        assert.equal(Object.hasOwn(input, 'episodeDraft'), false)
        assert.equal(last, '依据已定内容，写出第 1 集。')
        assert.ok(JSON.stringify(input.messages).includes(chatSummary))
        output(chatFirst)
        return { status:'written', usage:{ input:20, output:6 }, reported:'fixture' }
      }
      throw new Error('未预期的单集替身请求：' + phase)
    }
    if (calls.length === 1) {
      output('妹妹捏紧车票，')
      await paused
      output('她是怕姐姐看见谁的名字？')
    } else if (calls.length === 2) output('你定下的\n车票是 71 号。\n\n还没聊到\n妹妹为什么藏起车票。')
    else if (calls.length === 3) output('你定下的\n'+sample+'\n\n创作补充\n姐妹俩坐在末班车最后一排。')
    else if (calls.length === 4) output('窗玻璃一晃。她手里的票，是 17 号。')
    else if (calls.length === 5) output('窗玻璃一晃。她手里的票，是 18 号。')
    else if (calls.length === 6) output('会更紧张，但姐姐还不知道。')
    else if (calls.length === 8) output(JSON.stringify([
      {season:1,episode:1,recap:'妹妹保留着蓝漆票。',facts:[
        {about:'票号',knowledge:'妹妹知道票号，未交代姐姐是否看见。',quote:'蓝漆的票是 71 号。'}]},
      {season:1,episode:2,recap:'妹妹藏起车票。',facts:[]},
    ]))
    else if (calls.length === 11) {
      assert.equal(input.slot,'backup')
      const ref=JSON.parse(input.messages[1].content).本集及参考原文
      const proof=ref.find(row=>row.part===1).text.match(/【(\d+-\d+)】她手里印着蓝漆的票是 71 号。/u)[1]
      assert.ok(ref[0].text.includes('【0-4】这张蓝漆票是 17 号。'))
      output(JSON.stringify({edits:[{proof,change:'0-4',reason:'这张蓝漆票的号码刚才是 71。',
        after:'这张蓝漆票是 71 号。'}]}))
    } else if (calls.length === 12) output(JSON.stringify({场记:[],edits:[]}))
    else if (calls.length === 13) output(JSON.stringify({items:[{episode:3,work:'让声音留下悬念。'},{episode:4,work:'用画面表现风。'}]}))
    else if (calls.length === 14) output(JSON.stringify({edits:[
      {episode:3,before:'报站声突然停住。',after:'报站声卡在半个字上。'},
      {episode:4,before:'车站那根杆上系着父亲的领带。',after:'父亲的领带缠在站杆上，迎风拧了两圈。'},
    ]}))
    else if (calls.length === 16) output('天开始下雨。门童把红伞锁进柜子。')
    else if (calls.length === 17) output('门童撑着红伞出门。')
    else if (calls.length === 18) output('门童把红伞往身后一藏，说没有见过客人。')
    else if (calls.length === 19) {
      output('创作')
      output('简报\n\n你定下的\n妹妹经营一家照相馆。\n\n还可以这样补\n停电那一晚，暗房里有人在等照片。')
    }
    else if (calls.length === 20) output('每周一休息，她依旧能在店里听到快门声。')
    else if (calls.length === 21) output('暗房里最后一盏红灯灭了。')
    else if (calls.length === 22) output('她把照片从水里捞起来，照片上的人举着红灯。')
    else if (calls.length === 23) {
      const {稿件}=JSON.parse(input.messages[1].content)
      assert.equal(稿件.length,2)
      output(JSON.stringify({edits:稿件.map(({page,原稿})=>({
        page,before:原稿,after:原稿.replace('红灯','蓝灯'),reason:'照片里的人和暗房里举的是同一盏灯。'
      }))}))
    }
    else if (calls.length === 24) {
      const {continuation}=JSON.parse(input.messages[1].content.split('\n').at(-1))
      assert.equal(continuation.season,1)
      assert.match(continuation.summary,/每周一休息/)
      assert.equal(continuation.memory.closing.episode,2)
      assert.match(continuation.memory.closing.excerpt,/举着红灯/)
      assert.doesNotMatch(JSON.stringify(continuation),/举着蓝灯|门童|车票/)
      output('照片里那盏红灯还亮着。让谁先认出举灯的人？')
    }
    else if (calls.length === 25) output('妹妹说她分不清底片，把其中一张反扣在桌上。')
    else if (calls.length === 26) output('妹妹把每张底片都举向红灯，唯独把父亲那张藏进掌心。')
    else if (calls.length === 27) output('背到身后')
    else if (calls.length === 28) output('妹妹把底片留在了水里。')
    else if (calls.length === 29) output('妹妹先用手遮住了哥哥的眼睛。')
    else if (calls.length === 30) {
      const payload=JSON.parse(input.messages[1].content)
      assert.equal(input.slot,'primary')
      assert.deepEqual(payload.作者选定的只读依据,{季:1,位置:'第1集',原文:linkedBasis})
      assert.equal(payload.本次决定,linkedPrompt)
      assert.deepEqual(payload.稿件.map(p=>[p.page,p.季,p.位置]),[[1,1,'第2集']])
      assert.equal(payload.稿件[0].原稿,linkedEp2)
      assert.equal(input.messages[0].content.includes(linkedBasis),false)
      output(JSON.stringify({edits:payload.稿件.map(({page})=>({
        page,before:'17 号寄存票',after:'71 号寄存票',reason:'按第 1 集选定的只读依据改同一张寄存票。',
      }))}))
    }
    else if (calls.length === 31) {
      const payload=JSON.parse(input.messages[1].content)
      assert.equal('作者选定的只读依据' in payload,false)
      assert.equal(payload.本次决定,linkedNoBasisPrompt)
      assert.deepEqual(payload.稿件.map(p=>[p.季,p.位置,p.原稿]),[[1,'第1集',linkedEp1],[1,'第2集',linkedEp2]])
      output(JSON.stringify({edits:[]}))
    }
    else if (calls.length === 15) output(JSON.stringify({keep:true,reason:'动作承接不变。'}))
    else if (calls.length === 9) {
      output('报站声突然停住。')
      await holdScene.promise
      output('窗外的车站只剩一根杆。')
    } else if (calls.length === 10) output('车站那根杆上系着父亲的领带。')
    else output('妹妹把 71 号票夹回本子。')
    return { status:'written', usage:{input:20,output:6}, reported:'fixture' }
  }), deviceKeyFromCredential(owner), owner)
  const index = openIndex(':memory:',shelf)
  const memory=storyMemory(index,credits.write)
  const agent = studioAgent({ shelf, journal, write:credits.write, memory, methods:selectMethods, taskUsage:credits.taskUsage })
  agent.goals = openGoals({file:':memory:',journal,agent,shelf,credits,memory})
  agent.desk=sampleDesk
  agent.linked=linkDesk({shelf,journal,credits})
  const host = await startPreview({ shelf: async request => {
    const result = await shelf(request)
    if (holdEpisode4 && request.action === 'read' && request.target?.episode === 4) {
      holdEpisode4 = false
      await releaseEpisode4.promise
    }
    return result
  }, agent, credits })
  const click = name => page.getByRole('button',{name,exact:true}).click()
  const readShelf=async request=>{
    const { ok, value }=await shelf(request)
    assert.ok(ok,JSON.stringify(value))
    return value
  }
  try {
    await page.goto(host.origin)
    await click('市场情报')
    await page.locator('.market-view .chart-list button').first().waitFor()
    assert.equal(await page.locator('.market-view [data-topic]').count(),0)
    await click('关闭')
    await click('新建作品')
    await page.getByLabel('作品名称').fill('车票上的海')
    await page.getByLabel('中国',{exact:true}).check()
    await click('开始创作')
    const input = page.getByLabel('说说你的想法')
    await input.waitFor()
    await shot(page,'conversation')
    await exploreMarket(page,shot,click)
    assert.equal(calls.length,0)
    console.log('Journey verified: chart provenance, empty US chart, reviewed submission guidance, editable question and zero model calls')
    await input.fill('姐妹俩坐末班车，妹妹手里拿着 71 号票。')
    await click('发送')
    await page.getByText(/请先绑定这台电脑/).waitFor()
    assert.equal(calls.length,0)
    await click('积分与兑换')
    const code = ledger.issue()
    const voucher = page.getByLabel('兑换码',{exact:true})
    await voucher.fill(code)
    await click('兑换 2,000 积分')
    await page.getByText('已增加 2,000 积分',{exact:true}).waitFor()
    await voucher.fill(code)
    await click('兑换 2,000 积分')
    await page.getByText(/本机已兑换过此码/).waitFor()
    await click('关闭')
    assert.match(await input.inputValue(),/71 号票/)
    await click('发送')
    await page.getByText('妹妹捏紧车票，',{exact:true}).waitFor()
    await page.getByRole('button',{name:'停一下'}).waitFor()
    resume()
    await page.getByText(/谁的名字/).waitFor()
    await click('用这段做简报')
    assert.match(await page.getByLabel('编辑简报').inputValue(),/谁的名字/)
    await click('继续聊')
    assert.equal(await page.getByLabel('编辑简报').isVisible(),false)
    assert.equal(calls[0].filter(m=>m.content.includes('71 号票')).length,1)
    await click('聊完了，整理简报')
    await click('再聊聊')
    assert.equal(calls.length,1)
    await click('聊完了，整理简报')
    await click('整理简报')
    await page.getByLabel('编辑简报').fill(sample)
    await shot(page,'brief')
    await click('确认简报，写总结')
    await page.getByLabel('编辑总结').waitFor()
    assert.ok(calls.at(-1).some(turn=>turn.content.includes(sample)))
    await shot(page,'summary')
    const source=page.locator('.brief-origin')
    await source.locator('summary').click()
    await source.getByText(sample,{exact:true}).waitFor()
    await shot(page,'summary-origin')
    await click('采用这份总结')
    await page.getByRole('heading',{name:'第 1 季 · 灵感总结'}).waitFor()
    assert.ok((await page.locator('#text').inputValue()).includes(sample))
    await page.reload()
    await page.getByText('车票上的海',{exact:true}).first().click()
    await page.getByRole('heading',{name:'第 1 季 · 灵感总结'}).waitFor()
    await click('创作简报')
    await page.getByRole('heading',{name:'第 1 季 · 创作简报'}).waitFor()
    await page.locator('#text').fill('后来又想到，可以给票边打个孔。')
    await page.locator('#save').click()
    await page.getByText('已保存 · 第 2 版',{exact:true}).waitFor()
    await click('历史版本')
    await page.locator('dialog form .muted').filter({hasText:'恢复后会多存一个版本，原稿仍可找回。'}).waitFor()
    assert.doesNotMatch(await page.locator('dialog form').innerText(),/整集/)
    await page.locator('dialog .version-text').filter({hasText:'后来又想到，可以给票边打个孔。'}).waitFor()
    await click('关闭')
    await click('灵感')
    await source.locator('summary').click()
    await source.getByText(sample,{exact:true}).waitFor()
    assert.doesNotMatch(await source.innerText(),/打个孔/)
    console.log('Journey verified: confirmed brief read by original revision after reopening and editing it, no new call')
    await click('打开灵感总结')
    await page.getByRole('heading',{name:'第 1 季 · 灵感总结'}).waitFor()
    assert.equal(calls.length,3)
    console.log('Journey verified: visible delta, pause, brief edit, summary, saved reopen and no replay')
    const project=(await readShelf({action:'list'})).find(entry=>entry.title==='车票上的海')
    const mapTarget={project:project.id,document:'map'}
    const baseMap=(await readShelf({action:'read',target:mapTarget})).revision
    const mapDoc={format:1,project:project.id,entries:[
      {id:'stage-1',project:project.id,layer:'structure',kind:'stage',
        body:JSON.stringify({name:'船上寻父',goal:stageGoal}),
        parent:null,range:{start:{season:1,episode:1},end:{season:1,episode:10}},
        position:null,status:'adopted',source:{kind:'author'},revision:1,dependencies:[]},
      {id:'arc-1',project:project.id,layer:'arc',kind:'arc',
        body:JSON.stringify({name:'蓝漆票篇',goal:oldArcGoal}),
        parent:'stage-1',range:{start:{season:1,episode:1},end:{season:1,episode:10}},
        position:null,status:'adopted',source:{kind:'author'},revision:1,dependencies:[]},
      {id:'ep-1',project:project.id,layer:'episode',kind:'episode',
        body:JSON.stringify({from:'',action:oldEp1Action,result:'',defer:'',constraint:''}),
        parent:'arc-1',position:{season:1,episode:1},status:'adopted',source:{kind:'author'},revision:1,dependencies:[]},
      {id:'ep-2',project:project.id,layer:'episode',kind:'episode',
        body:JSON.stringify({from:'第1集旧纲：妹妹藏起蓝漆票。',action:oldEp2Action,
          result:'妹妹烧掉车票。',defer:'',constraint:''}),
        parent:'arc-1',position:{season:1,episode:2},status:'adopted',source:{kind:'author'},revision:1,
        dependencies:[{target:{project:project.id,season:1,episode:1,document:'map',entry:'ep-1'},
          revision:{project:project.id,season:'s1',entry:'ep-1',number:1}}]},
      {id:'beat-2-hand',project:project.id,layer:'beat',kind:'beat',
        body:JSON.stringify({content:handScene}),
        parent:'ep-2',position:{season:1,episode:2},status:'adopted',source:{kind:'author'},revision:1,dependencies:[]},
      {id:'ep-3',project:project.id,layer:'episode',kind:'episode',
        body:JSON.stringify({from:'第2集烧掉车票。',action:'第3集在末班车上寻找父亲留下的线索。',
          result:'听见报站声突然停住。',defer:'',constraint:''}),
        parent:null,position:{season:1,episode:3},status:'adopted',source:{kind:'author'},revision:1,dependencies:[]},
      {id:'ep-4',project:project.id,layer:'episode',kind:'episode',
        body:JSON.stringify({from:'第3集听见报站声。',action:'第4集在车站看见父亲的领带。',
          result:'确认父亲曾到过车站。',defer:'',constraint:''}),
        parent:null,position:{season:1,episode:4},status:'adopted',source:{kind:'author'},revision:1,dependencies:[]},
      {id:'ep-5',project:project.id,layer:'episode',kind:'episode',
        body:JSON.stringify({from:'第4集看见父亲的领带。',action:'第5集门童把红伞锁进柜子。',
          result:'红伞留在柜里。',defer:'',constraint:''}),
        parent:null,position:{season:1,episode:5},status:'adopted',source:{kind:'author'},revision:1,dependencies:[]},
      {id:'ep-6',project:project.id,layer:'episode',kind:'episode',
        body:JSON.stringify({from:'第5集红伞锁进柜子。',action:'第6集门童把红伞拿出门。',
          result:'门童承认见过借伞的客人。',defer:'',constraint:''}),
        parent:null,position:{season:1,episode:6},status:'adopted',source:{kind:'author'},revision:1,dependencies:[]},
    ]}
    const savedMap=await readShelf({action:'save',target:mapTarget,operation:crypto.randomUUID(),base:baseMap,
      text:JSON.stringify(mapDoc),dependencies:[]})
    assert.equal(savedMap.status,'saved')
    const seededMap = await readShelf({action:'read',target:mapTarget})

    await page.locator('#directory [data-doc="map"]').click()
    await page.locator('[data-map-tab="arc"]').click()
    const arcCard = page.locator('[data-arc-card="arc-1"]')
    await arcCard.waitFor()
    await arcCard.locator('[data-arc-field="goal"]').fill(newArcGoal)
    await page.locator('#save').click()
    await page.getByText('已保存 · 第 '+(seededMap.revision.number+1)+' 版', { exact:true }).waitFor()
    const arcEditedMap = await readShelf({action:'read',target:mapTarget})
    assert.equal(arcEditedMap.revision.number,seededMap.revision.number+1)
    const beforePlanEntries = parseMap(arcEditedMap.text,project.id).entries
    const editedArc = beforePlanEntries.find(entry=>entry.id==='arc-1')
    assert.equal(JSON.parse(editedArc.body).goal,newArcGoal)
    assert.equal(editedArc.revision,2)
    assert.equal(editedArc.body.includes(oldArcGoal),false)
    const oldEp1Before = beforePlanEntries.find(entry=>entry.id==='ep-1')
    const oldEp2Before = beforePlanEntries.find(entry=>entry.id==='ep-2')
    const handBeatBefore = beforePlanEntries.find(entry=>entry.id==='beat-2-hand')
    const ep3Before = beforePlanEntries.find(entry=>entry.id==='ep-3')
    assert.equal(JSON.parse(oldEp1Before.body).action,oldEp1Action)
    assert.equal(JSON.parse(oldEp2Before.body).action,oldEp2Action)
    assert.equal(oldEp2Before.dependencies[0].revision.number,oldEp1Before.revision)
    assert.equal(JSON.parse(handBeatBefore.body).content,handScene)

    await page.locator('[data-map-tab="plan"]').click()
    await page.locator('#plan-start').fill('1')
    await page.locator('#plan-end').fill('3')
    await page.locator('#plan-show').click()
    await page.locator('#plan-prompt').fill(planPrompt)
    const planStarted = performance.now()
    await page.locator('#plan-generate').click()
    const planCandidate = page.locator('[data-plan-candidate]').filter({hasText:planPrompt})
    const adopt = planCandidate.locator('[data-plan-adopt-turn]')
    await adopt.waitFor()
    const candidateVisible = performance.now()
    assert.equal(planCalls,1)
    assert.equal(calls.length,3)
    assert.deepEqual((await readShelf({action:'read',target:mapTarget})).revision,arcEditedMap.revision)
    const pickOrder = await planCandidate.locator('[data-plan-pick-ep]').evaluateAll(inputs=>inputs.map(input=>Number(input.value)))
    assert.deepEqual(pickOrder,[3,2,1])
    assert.equal(await planCandidate.locator('[data-plan-pick-ep="1"]').isChecked(),true)
    assert.equal(await planCandidate.locator('[data-plan-pick-ep="2"]').isChecked(),true)
    assert.equal(await planCandidate.locator('[data-plan-pick-ep="3"]').isChecked(),true)
    const cardOf = episode => planCandidate.locator('.plan-candidate-episode').filter({hasText:'采用第 '+episode+' 集这一版'})
    assert.match(await cardOf(2).innerText(),/明确承接：第 1 集/)
    assert.equal(await cardOf(1).locator('.plan-candidate-scenes').count(),1)
    assert.equal(await cardOf(2).locator('.plan-candidate-scenes').count(),0)
    await planCandidate.locator('[data-plan-pick-ep="3"]').uncheck()
    const adoptStarted = performance.now()
    const [response] = await Promise.all([page.waitForResponse('**/api/accept'),adopt.click()])
    assert.equal(response.ok(),true)
    const intent = response.request().postDataJSON()
    assert.deepEqual(Object.keys(intent).sort(),['operation','part','project','season','selected'])
    assert.deepEqual(intent.selected,[2,1])
    await page.getByText('已保存 · 第 '+(arcEditedMap.revision.number+1)+' 版', { exact:true }).waitFor()
    const adoptedMap = await readShelf({action:'read',target:mapTarget})
    assert.equal(adoptedMap.revision.number,arcEditedMap.revision.number+1)
    assert.equal(adoptedMap.receipt.operation,intent.operation)
    const entries = parseMap(adoptedMap.text,project.id).entries
    const first = entries.find(entry=>entry.id==='ep-1')
    const second = entries.find(entry=>entry.id==='ep-2')
    assert.ok(first && second)
    assert.equal(first.revision,oldEp1Before.revision+1)
    assert.equal(JSON.parse(first.body).action,firstAction)
    assert.deepEqual(first.source,{kind:'ai',operation:intent.operation})
    const scenes = entries.filter(entry=>entry.kind==='beat' && entry.parent===first.id)
    assert.deepEqual(scenes.map(entry=>JSON.parse(entry.body).content),[firstScene])
    assert.equal(scenes[0].source.operation,intent.operation)
    assert.equal(second.revision,oldEp2Before.revision+1)
    assert.equal(JSON.parse(second.body).action,newSecondAction)
    assert.deepEqual(second.source,{kind:'ai',operation:intent.operation})
    assert.equal(second.dependencies.length,1)
    const dependency = second.dependencies[0]
    assert.equal(dependency.target.project,project.id)
    assert.equal(dependency.target.season,1)
    assert.equal(dependency.target.episode,1)
    assert.equal(dependency.target.document,'map')
    assert.equal(dependency.target.entry,first.id)
    assert.equal(dependency.revision.entry,first.id)
    assert.equal(dependency.revision.number,first.revision)
    const secondBeats = entries.filter(entry=>entry.kind==='beat' && entry.parent===second.id)
    assert.equal(secondBeats.length,1)
    assert.deepEqual(secondBeats[0],handBeatBefore)
    assert.deepEqual(entries.find(entry=>entry.id==='ep-3'),ep3Before)
    const untouchedBefore = beforePlanEntries.filter(entry=>!['ep-1','ep-2'].includes(entry.id))
    const touchedAfter = new Set([first.id,second.id,...scenes.map(entry=>entry.id)])
    assert.deepEqual(entries.filter(entry=>!touchedAfter.has(entry.id)),untouchedBefore)
    assert.equal(JSON.stringify(entries).includes(candidate3Action),false)
    assert.equal(JSON.stringify(entries).includes(candidate3Scene),false)
    assert.equal(planCalls,1)
    assert.equal(calls.length,3)
    assert.equal(credits.balance().balance,expectedBalance(3))

    await page.reload()
    await page.locator('.cover').filter({hasText:'车票上的海'}).click()
    await page.locator('button[data-move="map"], #directory [data-doc="map"], [data-jump="map"]').first().click()
    await page.locator('#story-map-root').waitFor()
    await page.getByText('已保存 · 第 '+adoptedMap.revision.number+' 版', { exact:true }).waitFor()
    await page.locator('[data-map-tab="plan"]').click()
    await page.locator('[data-plan-candidate]').filter({hasText:planPrompt}).getByText('已采用').waitFor()
    const room = await page.evaluate(async ({project,season})=>{
      const reply = await fetch('/api/room',{method:'POST',
        headers:{'Content-Type':'application/json','X-Studio-Request':'desktop'},
        body:JSON.stringify({project,season,part:'map'})})
      return await reply.json()
    },{project:project.id,season:1})
    const planTurn = room.turns.filter(turn=>turn.kind==='episode-plan').at(-1)
    assert.equal(planTurn.operation,intent.operation)
    assert.equal(planTurn.state,'written')
    const historyBeforeReplay = await readShelf({action:'history',target:mapTarget})
    assert.equal(historyBeforeReplay.length,3)
    assert.equal(historyBeforeReplay.at(-1).operation,intent.operation)
    assert.equal(historyBeforeReplay.at(-1).base+1,adoptedMap.revision.number)
    const balanceBeforeReplay = credits.balance().balance
    const replay = await page.evaluate(async intent=>{
      const reply = await fetch('/api/accept',{method:'POST',
        headers:{'Content-Type':'application/json','X-Studio-Request':'desktop'},
        body:JSON.stringify(intent)})
      return { status:reply.status, body:await reply.json() }
    },intent)
    assert.equal(replay.status,200)
    assert.equal(replay.body.adoption.state,'replayed')
    assert.equal(replay.body.receipt.operation,intent.operation)
    assert.equal(replay.body.revision.number,adoptedMap.revision.number)
    assert.equal(replay.body.text,adoptedMap.text)
    const afterReplay = await readShelf({action:'read',target:mapTarget})
    const historyAfterReplay = await readShelf({action:'history',target:mapTarget})
    assert.equal(afterReplay.text,adoptedMap.text)
    assert.equal(afterReplay.revision.number,adoptedMap.revision.number)
    assert.equal(afterReplay.receipt.operation,intent.operation)
    assert.deepEqual(historyAfterReplay,historyBeforeReplay)
    assert.equal(credits.balance().balance,balanceBeforeReplay)
    assert.equal(planCalls,1)
    console.log('Journey verified: one planning call, arc edit and adoption revisions; reverse partial adopt keeps final dependency, handwriting, unselected entries and replay billing. ' +
      'Candidate visible in '+Math.round(candidateVisible-planStarted)+' ms; adopt and readback in '+Math.round(performance.now()-adoptStarted)+' ms')
    await page.locator('#directory [data-ep="1"]').click()
    await page.locator('.episode-basis').filter({hasText:'第1集交欠条'}).waitFor()
    assert.match(await page.locator('.episode-basis').innerText(),/本集关键场次/)
    assert.doesNotMatch(await page.locator('.episode-basis').innerText(),/烧掉车票/)
    await click('写第 1 集')
    await page.getByText('已保存 · 第 1 版',{exact:true}).waitFor()
    const savedTurn=async episode=>{
      const saved=await readShelf({action:'read',target:{project:project.id,season:1,episode}})
      const found=journal.find(saved.receipt.operation)
      assert.ok(found,`第 ${episode} 集已保存修订 ${saved.receipt.operation} 应有会话记录`)
      return found.turn
    }
    const firstTurn=await savedTurn(1)
    assert.ok(!Object.hasOwn(firstTurn.meta,'typed'))
    assert.ok(calls[3].some(m=>m.content.includes('票面有一滴蓝漆')))
    const firstPayload=JSON.parse(calls[3][1].content.split('\n').slice(1).join('\n'))
    assert.equal(firstPayload.plan.episode.action,firstAction)
    assert.equal(firstPayload.plan.scenes[0].content,firstScene)
    assert.equal(JSON.stringify(firstPayload.plan).includes('烧掉车票'),false)
    const field = page.locator('#text')
    assert.match(await field.inputValue(),/17 号/)
    const prompt = page.getByLabel('告诉编剧')
    await prompt.fill('换成 18 号，先别动原稿。')
    await click('先看一版')
    await page.locator('.preview ins').waitFor()
    assert.equal(await page.locator('.preview del').textContent(),'17')
    assert.equal(await page.locator('.preview ins').textContent(),'18')
    const previewPayload=JSON.parse(calls[4][1].content.split('\n').slice(1).join('\n'))
    assert.equal(previewPayload.plan.episode.action,firstAction)
    assert.equal(previewPayload.plan.scenes[0].content,firstScene)
    await shot(page,'compare')
    await click('回到原稿')
    assert.match(await field.inputValue(),/17 号/)
    await prompt.fill('如果姐姐看见了呢？')
    await click('只聊想法')
    await page.getByText('会更紧张，但姐姐还不知道。').waitFor()
    assert.match(await field.inputValue(),/17 号/)
    const mine = '她手里印着蓝漆的票是 71 号。'
    await prompt.fill('下一场再写')
    await field.fill(mine)
    await page.locator('#save').click()
    await page.getByText('已保存 · 第 2 版',{exact:true}).waitFor()
    assert.equal(await prompt.inputValue(),'下一场再写')
    await prompt.fill('')
    await page.reload()
    await page.locator('.cover').filter({hasText:'车票上的海'}).click()
    await click('写下一集')
    const direction = '紧接第一集写第二集，不让姐姐知道票号。'
    await prompt.fill(direction)
    await click('写第 2 集')
    await page.getByText('已保存 · 第 1 版',{exact:true}).waitFor()
    const secondTurn=await savedTurn(2)
    assert.equal(secondTurn.meta.typed,true)
    assert.equal(secondTurn.prompt,direction)
    const secondPayload=JSON.parse(calls[6][1].content.split('\n').slice(1).join('\n'))
    assert.equal(secondPayload.plan.entryRevision,second.revision)
    assert.equal(secondPayload.plan.episode.action,newSecondAction)
    assert.equal(secondPayload.plan.arc.goal,newArcGoal)
    assert.equal(JSON.stringify(secondPayload.plan).includes(oldArcGoal),false)
    assert.deepEqual(secondPayload.plan.scenes.map(scene=>scene.content),[handScene])
    assert.ok(secondPayload.material.find(row=>row.name===1).text.includes('71 号'))
    assert.equal(JSON.stringify(secondPayload.plan).includes('第3集'),false)
    console.log('Journey verified: saved episode 1 compose records no typed flag, saved episode 2 records typed:true with prompt equal to the author direction')
    assert.match(await field.inputValue(),/71 号/)
    assert.ok(calls.at(-1).some(m=>m.content.includes(mine)))
    assert.equal(calls.at(-1).at(-1).content,direction)
    assert.ok(calls.at(-1).every(m=>!m.content.includes('18 号')))
    await page.locator('.exchange').waitFor()
    await shot(page,'writer')
    await click('第 1 集')
    await page.getByText('已保存 · 第 2 版',{exact:true}).waitFor()
    assert.equal(await field.inputValue(),mine)
    assert.equal(calls.length,7)
    assert.equal(credits.balance().balance,expectedBalance(calls.length))
    await click('作品首页')
    await click('积分与兑换')
    await page.getByText('1,999.99792',{exact:true}).waitFor()
    await shot(page,'wallet')
    await click('关闭')
    await page.locator('.cover').filter({hasText:'车票上的海'}).click()
    await click('查前文')
    await page.getByLabel('在全剧正文和场记中搜索').fill('蓝漆')
    await click('查找')
    await page.locator('.matches .source').filter({hasText:'蓝漆'}).waitFor()
    assert.equal(calls.length,7)
    await page.locator('.ledger-unknown').filter({hasText:'尚未整理'}).waitFor()
    await click('整理这 2 集 · 消耗积分')
    await page.locator('.ledger-fact').filter({hasText:'蓝漆的票是 71 号'}).waitFor()
    const ledgerFact = page.locator('.ledger-fact').filter({hasText:'蓝漆的票是 71 号'})
    await ledgerFact.getByRole('button',{name:'纠正这条'}).click()
    await ledgerFact.locator('input[name=knowledge]').fill('妹妹知道票号 71，姐姐还不知道。')
    await ledgerFact.locator('textarea[name=basis]').fill('对照第 1 集原句')
    await ledgerFact.getByRole('button',{name:'保存纠正'}).click()
    await page.locator('.ledger-fact').filter({hasText:'作者已纠正'}).filter({hasText:'对照第 1 集原句'}).waitFor()
    assert.equal(calls.length,8)
    await page.locator('.ledger-fact').filter({hasText:'作者已纠正'}).getByRole('button',{name:'恢复原说'}).click()
    await page.locator('.ledger-fact').filter({hasText:'妹妹知道票号，未交代姐姐'}).waitFor()
    await page.locator('.matches summary').filter({hasText:'蓝漆'}).click()
    await page.locator('.matches blockquote').filter({hasText:'蓝漆的票是 71 号'}).waitFor()
    assert.equal(calls.length,8)
    await shot(page,'memory')
    await page.locator('.matches .source').filter({hasText:'蓝漆'}).click()
    await page.getByRole('heading',{name:'第 1 季 · 第 1 集'}).waitFor()
    assert.equal(await field.inputValue(),mine)
    console.log('Journey verified: search local text, trace notes to exact source, reopen the revised episode')
    console.log('Journey verified: device identity, no unpaid send, redeem twice, seven real UI calls billed once')
    console.log('Journey verified: write, compare, discuss, edit, reload, continue from 71, keep first episode')
    await click('连续写作')
    assert.equal(await page.getByLabel('从第几集开始').inputValue(),'3')
    await page.getByLabel('写到第几集').fill('4')
    await page.getByLabel('告诉编剧你的打算').fill('姐妹在末班车上寻找父亲留下的线索。')
    await click('开始连续写作')
    await page.locator('.goal .excerpt').filter({hasText:'报站声'}).waitFor()
    await shot(page,'goal')
    await click('关闭')
    await page.reload()
    const resumeCard = page.locator('.resume article').filter({hasText:'车票上的海'})
    await resumeCard.getByText('正在写第 3 集',{exact:true}).waitFor()
    assert.match(await resumeCard.innerText(),/第 1 季 · 本次 0 \/ 2 集/)
    assert.equal(calls.length,9)
    await page.mouse.move(1,1)
    await shot(page,'home-goal')
    const full = page.viewportSize()
    await page.setViewportSize({...full,width:640,height:400})
    await resumeCard.scrollIntoViewIfNeeded()
    await shot(page,'home-goal-narrow')
    await page.setViewportSize(full)
    await resumeCard.getByRole('button',{name:/看写作进度/}).click()
    await page.locator('.goal .excerpt').filter({hasText:'报站声'}).waitFor()
    assert.equal(calls.length,9)
    holdScene.resolve()
    await page.locator('.goal-progress').filter({hasText:'已交稿'}).waitFor()
    assert.match(await page.locator('.goal-progress').innerText(),/0\.00052/)
    assert.equal(calls.length,10)
    assert.ok(calls[9].some(m=>m.content.includes('只剩一根杆')))
    await click('关闭')
    await page.reload()
    const finishedCard = page.locator('.resume article').filter({hasText:'车票上的海'})
    await finishedCard.getByText('已交稿',{exact:true}).waitFor()
    await finishedCard.getByRole('button',{name:/查看交稿/}).click()
    await page.locator('.goal-progress').filter({hasText:'已交稿'}).waitFor()
    try {
      holdEpisode4 = true
      await Promise.all([
        page.waitForRequest(request => {
          if (request.method() !== 'POST' || !request.url().endsWith('/api/shelf')) return false
          const body = request.postDataJSON()
          return body.action === 'read' && body.target?.episode === 4
        }),
        click('看第 4 集'),
      ])
      await page.getByText('正在处理…',{exact:true}).waitFor()
      await page.getByRole('heading',{name:'第 1 季 · 第 4 集'}).waitFor()
      assert.match(await field.inputValue(),/父亲的领带/)
      assert.equal(await page.getByRole('button',{name:'第 1 集',exact:true}).isDisabled(),true)
      assert.equal(await page.locator('#directory button:not(:disabled)').count(),0)
    } finally {
      holdEpisode4 = false
      releaseEpisode4.resolve()
    }
    await click('第 1 集')
    await page.getByText('已保存 · 第 2 版',{exact:true}).waitFor()
    assert.equal(await field.inputValue(),mine)
    assert.equal(credits.balance().balance,expectedBalance(10))
    await click('第 4 集')
    await page.getByRole('heading',{name:'第 1 季 · 第 4 集'}).waitFor()
    const past='多年前的车站。\n这张蓝漆票是 17 号。\n\n车站那根杆上系着父亲的领带。'
    const mistake='这张蓝漆票是 17 号。'
    await field.fill(past+mistake)
    await page.locator('#save').click()
    await page.getByText('已保存 · 第 2 版',{exact:true}).waitFor()
    await page.getByLabel('审稿线路').selectOption('backup')
    await click('查本集穿帮 · 另计积分')
    await page.locator('.review-note').filter({hasText:'这张蓝漆票的号码'}).waitFor()
    await page.locator('[data-use]').waitFor()
    assert.match(await field.inputValue(),/17 号/)
    await shot(page,'review')
    const locate=page.locator('.review-note [data-locate]')
    const rewrite=page.locator('.review-note [data-rewrite]')
    const paint=button=>button.evaluate(el=>{
      const style=getComputedStyle(el)
      return {color:style.color,background:style.backgroundColor,radius:style.borderRadius}
    })
    const solid=value=>{
      const parts=value.match(/[\d.]+/g)?.map(Number)||[]
      assert.ok(parts.length>=3,`无法读取颜色 ${value}`)
      assert.equal(parts[3]??1,1,`按钮颜色必须不透明 ${value}`)
      return parts.slice(0,3)
    }
    const luminance=rgb=>{
      const [r,g,b]=rgb.map(value=>{
        value/=255
        return value<=.04045?value/12.92:((value+.055)/1.055)**2.4
      })
      return .2126*r+.7152*g+.0722*b
    }
    const assertPill=async button=>{
      const {color,background,radius}=await paint(button)
      const [light,dark]=[luminance(solid(color)),luminance(solid(background))].sort((a,b)=>b-a)
      const ratio=(light+.05)/(dark+.05)
      assert.ok(ratio>=4.5,`审稿按钮对比度 ${ratio.toFixed(2)} 不足`)
      assert.equal(radius,'99px')
    }
    for (const button of [locate,rewrite]) {
      await assertPill(button)
      const resting=(await paint(button)).background
      await button.hover()
      await page.waitForFunction(([el,before])=>getComputedStyle(el).backgroundColor!==before&&
        el.getAnimations().every(animation=>animation.playState==='finished'),[await button.elementHandle(),resting])
      await assertPill(button)
    }
    await locate.focus()
    await page.keyboard.press('Tab')
    const focused=button=>button.evaluate(el=>{
      const style=getComputedStyle(el)
      return [el===document.activeElement,el.matches(':focus-visible'),style.outlineStyle,style.outlineWidth]
    })
    assert.deepEqual(await focused(rewrite),[true,true,'solid','3px'])
    await page.keyboard.press('Shift+Tab')
    assert.deepEqual(await focused(locate),[true,true,'solid','3px'])
    const deskSize=page.viewportSize()
    await page.setViewportSize({...deskSize,width:960})
    await page.locator('.summon').click()
    await click('回原稿改这句')
    assert.equal(await page.locator('.writer').isVisible(),false)
    assert.equal(await page.locator('.preview').isVisible(),false)
    assert.deepEqual(await field.evaluate(el=>[el===document.activeElement,el.selectionStart,
      el.value.slice(el.selectionStart,el.selectionEnd)]),[true,past.length,mistake])
    await shot(page,'review-location')
    await page.keyboard.insertText('妹妹把票放进口袋。')
    assert.equal(await field.inputValue(),past+'妹妹把票放进口袋。')
    await page.setViewportSize(deskSize)
    await click('回原稿改这句')
    await page.getByText('请先保存手上的修改，再按新稿核对。',{exact:true}).waitFor()
    assert.equal(await field.inputValue(),past+'妹妹把票放进口袋。')
    assert.equal(calls.length,11)
    assert.equal(credits.balance().balance,expectedBalance(11))
    await field.fill(past+mistake)
    await click('查看草稿')
    console.log('Journey verified: narrow review selects only the second occurrence, hand edit protected at no charge')
    await click('这句另写')
    assert.match(await page.locator('.retake blockquote').textContent(),/17 号/)
    await click('关闭')
    await page.locator('[data-use]').click()
    await page.getByText('已保存 · 第 3 版',{exact:true}).waitFor()
    assert.equal(await field.inputValue(),past+'这张蓝漆票是 71 号。')
    await page.locator('[data-review]').waitFor()
    assert.equal(await page.locator('[data-locate]').count(),0)
    assert.equal(calls.length,11)
    assert.equal(credits.balance().balance,expectedBalance(11))
    await click('查本集穿帮 · 另计积分')
    await page.getByText(/这次没有可核实的改动建议/).waitFor()
    assert.equal(await page.locator('.desk-input [role=alert]').textContent(),'')
    assert.equal(calls.length,12)
    assert.equal(credits.balance().balance,expectedBalance(12))
    assert.match(await field.inputValue(),/71 号/)
    console.log('Journey verified: explicit no change ends review without a stream error or new draft')
    await click('连续写作')
    await page.locator('[data-polish="deep"]').click()
    await page.locator('.polish-board form').waitFor()
    assert.equal(await page.getByRole('radio',{name:/精细打磨/}).isChecked(),true)
    await page.getByLabel('这次打磨的要求').fill('收短解释，保留线索。')
    await page.getByLabel(/我确认以上原稿范围和版本/).check()
    await click('开始打磨')
    await page.locator('[data-diff] ins').filter({hasText:'卡在半个字'}).waitFor()
    assert.equal(calls.length,15)
    await page.getByLabel('比较打磨前后').selectOption('4')
    await page.locator('[data-diff] ins').filter({hasText:'迎风拧了两圈'}).waitFor()
    await shot(page,'polish')
    await page.getByText('恢复整部原稿',{exact:true}).click()
    await click('确认恢复整部')
    await page.getByText(/已恢复到本次打磨前/).waitFor()
    await click('看第 4 集')
    await page.getByText('已保存 · 第 5 版',{exact:true}).waitFor()
    assert.match(await field.inputValue(),/车站那根杆上系着父亲的领带/)
    await click('第 3 集')
    await page.getByText('已保存 · 第 3 版',{exact:true}).waitFor()
    assert.match(await field.inputValue(),/报站声突然停住/)
    assert.equal(credits.balance().balance,expectedBalance(15))
    await click('连续写作')
    await click('新委托')
    await page.getByLabel('从第几集开始').fill('5')
    await page.getByLabel('写到第几集').fill('6')
    await page.getByLabel('告诉编剧你的打算').fill('接着写门童的秘密。红伞在场记里叫借走的雨具。')
    assert.equal(await page.getByLabel(/边写边查穿帮/).count(),0)
    assert.equal(await page.getByLabel('先构思铺垫和落点').count(),0)
    await click('开始连续写作')
    await page.locator('.goal-progress').filter({hasText:'已交稿'}).waitFor()
    assert.equal(await page.getByText('查看连写中修正的穿帮',{exact:true}).count(),0)
    assert.equal(calls.length,17)
    await shot(page,'goal-plain')
    await click('导出本季')
    await page.getByText('已收录 6 集',{exact:true}).waitFor()
    assert.equal(await page.getByLabel('收录范围').locator('option:checked').innerText(),'第 1 季')
    await click('关闭')
    await click('连续写作')
    await click('看第 6 集')
    await page.getByRole('heading',{name:'第 1 季 · 第 6 集'}).waitFor()
    await click('第 5 集')
    await page.getByText('已保存 · 第 1 版',{exact:true}).waitFor()
    assert.match(await field.inputValue(),/门童把红伞锁进柜子/)
    await prompt.fill('别说破谁借了伞。')
    await click('换个写法')
    const cards=page.locator('.craft article')
    await cards.first().waitFor()
    assert.equal(await cards.count(),3)
    await shot(page,'techniques')
    await click('关闭')
    assert.equal(calls.length,17)
    assert.equal(await prompt.inputValue(),'别说破谁借了伞。')
    await click('换个写法')
    await cards.filter({hasText:'手上护着另一件'}).getByRole('button',{name:'试写一版'}).click()
    await page.locator('.preview ins').first().waitFor()
    assert.ok(calls[17].some(m=>m.content.includes('不合常理的在意')))
    assert.equal(credits.balance().balance,expectedBalance(18))
    await click('回到原稿')
    assert.match(await field.inputValue(),/门童把红伞锁进柜子/)
    await page.locator('.method-used summary').click()
    await page.locator('.method-used p').filter({hasText:'不合常理的在意'}).waitFor()
    console.log('Journey verified: read method cards for free, try one version, keep the original and inspect the source')
    console.log('Journey verified: one finite pass, scene differences, one-click grouped restore, no extra charge')
    console.log('Journey verified: cited review one call, preview keeps original until author adopts revision 3')
    console.log('Journey verified: Goal survives reload, streams early, saves 3 and 4 once, and preserves 1')
    console.log('Journey verified: plain goal writes 5 and 6 with no auto check, rewrite or correction UI')

    await page.goto(host.origin)
    await click('新建作品')
    await page.getByLabel('作品名称').fill('暗房里的人')
    await page.getByLabel('中国',{exact:true}).check()
    await click('开始创作')
    await page.locator('.switch-note').click()
    const discarded='之前考虑过让妹妹去开琴行。'
    await page.getByLabel('创作灵感',{exact:true}).fill(discarded)
    await page.locator('#save').click()
    await input.waitFor()
    await input.fill('妹妹开了一家照相馆。先帮我总结成简报，剩下的你发挥。')
    await click('发送')
    const candidate=page.getByLabel('编辑简报')
    await candidate.waitFor()
    assert.equal(await candidate.inputValue(),'你定下的\n妹妹经营一家照相馆。\n\n还可以这样补\n停电那一晚，暗房里有人在等照片。')
    await page.reload()
    await page.getByText('暗房里的人',{exact:true}).first().click()
    await candidate.waitFor()
    assert.equal(calls.length,19)
    await page.getByText('对照我的原话',{exact:true}).click()
    assert.ok(calls.at(-1).some(m=>m.content.includes(discarded)))
    assert.deepEqual(await page.locator('.proposal details p').allTextContents(),[
      '灵感手记　'+discarded,'妹妹开了一家照相馆。先帮我总结成简报，剩下的你发挥。'
    ])
    await shot(page,'brief-sources')
    await page.getByText('对照我的原话',{exact:true}).click()
    await candidate.fill((await candidate.inputValue()).replace('照相馆。','照相馆，每周一休息。'))
    await shot(page,'auto-brief')
    await click('确认简报，写总结')
    await page.getByLabel('编辑总结').waitFor()
    assert.match(calls.at(-1).at(-1).content,/每周一休息/)
    assert.doesNotMatch(JSON.stringify(calls.at(-1)),/琴行/)
    const missing = route => route.request().postDataJSON().action === 'lookup'
      ? route.fulfill({status:409,json:{code:'unknown'}}) : route.continue()
    await page.route('**/api/shelf',missing)
    await source.locator('summary').click()
    await source.getByText(/找不到当时的简报/).waitFor()
    assert.doesNotMatch(await source.innerText(),/照相馆|琴行/)
    await source.locator('summary').click()
    await page.unroute('**/api/shelf',missing)
    await source.locator('summary').click()
    await source.getByText(/照相馆，每周一休息/).waitFor()
    assert.doesNotMatch(await source.innerText(),/琴行/)
    console.log('Journey verified: notebook visible next to author words, omitted from confirmed brief request')
    assert.equal(calls.length,20)
    console.log('Journey verified: brief from chat, optional conversion, reload, author correction and explicit consent')
    await click('采用这份总结')
    await page.getByRole('heading',{name:'第 1 季 · 灵感总结'}).waitFor()
    await click('连续写作')
    await page.getByLabel('写到第几集').fill('2')
    await page.getByLabel('告诉编剧你的打算').fill('停电时有人进了暗房，最后让她看到照片。')
    assert.equal(await page.getByLabel('先构思铺垫和落点').count(),0)
    assert.equal(await page.getByLabel(/边写边查穿帮/).count(),0)
    await shot(page,'goal-form')
    await click('开始连续写作')
    await page.locator('.goal-progress').filter({hasText:'已交稿'}).waitFor()
    assert.equal(calls.length,22)
    assert.equal(credits.balance().balance,expectedBalance(22))
    await shot(page,'goal-written')
    await click('看第 2 集')
    await page.getByRole('heading',{name:'第 1 季 · 第 2 集'}).waitFor()
    assert.match(await field.inputValue(),/举着红灯/)
    console.log('Journey verified: plain goal writes two episodes with no sketch or auto check')
    await click('联动改稿')
    await page.locator('.linked textarea').fill('暗房和照片里那盏红灯，都改成蓝色。')
    await page.locator('.linked input').fill('红灯')
    await click('查看涉及范围 · 免费')
    await page.locator('.linked .link-total').waitFor()
    assert.equal(calls.length,22)
    await click('请编剧先给提议')
    await page.locator('.link-diffs ins').first().waitFor()
    assert.match(await field.inputValue(),/举着红灯/)
    await shot(page,'linked')
    await click('整组采用 · 2 页')
    await page.getByText('整组已保存',{exact:true}).waitFor()
    await click('关闭')
    await page.waitForFunction(()=>document.querySelector('#text')?.value.includes('举着蓝灯'))
    await page.reload()
    await page.getByText('暗房里的人',{exact:true}).first().click()
    await page.locator('[data-ep="1"]').click()
    await page.waitForFunction(()=>document.querySelector('#text')?.value.includes('一盏蓝灯'))
    await click('联动改稿')
    await click('撤回这组改动 · 2 页')
    await page.getByText('已撤回这次联动',{exact:true}).waitFor()
    await click('关闭')
    await page.waitForFunction(()=>document.querySelector('#text')?.value.includes('一盏红灯'))
    await page.locator('[data-ep="2"]').click()
    await page.waitForFunction(()=>document.querySelector('#text')?.value.includes('举着红灯'))
    assert.equal(calls.length,23)
    assert.equal(credits.balance().balance,expectedBalance(23))
    console.log('Journey verified: linked preview, atomic adoption, reload and grouped undo, charged only for the proposal')
    await page.locator('[data-move="season"]').click()
    await page.locator('[data-sequel]').click()
    await page.locator('.opening p').filter({hasText:'上一季写到了第 2 集'}).waitFor()
    await shot(page,'sequel')
    assert.equal(calls.length,23)
    await input.fill('不跳时间，和我聊聊开头。')
    await click('发送')
    await page.locator('.prior-source').filter({hasText:'第 1 季第 2 集的结尾'}).waitFor()
    assert.match(await page.locator('.turn .reply').innerText(),/举灯的人/)
    await shot(page,'sequel-chat')
    assert.equal(calls.length,24)
    console.log('Journey verified: next season starts with the restored ending, opening it is free')
    async function reopenEpisode() {
      await page.reload()
      await page.getByText('暗房里的人',{exact:true}).first().click()
      await page.locator('[data-ep="2"]').click()
      await page.waitForFunction(()=>document.querySelector('#text')?.value.includes('举着红灯'))
      await click('换个写法')
    }
    await reopenEpisode()
    await cards.filter({hasText:'手上护着另一件'}).getByRole('button',{name:'同题两版'}).click()
    await page.locator('.tryouts textarea').fill('让妹妹藏起一张底片，保留照片上的红灯。')
    await click('开始试写 · 两次调用')
    await page.locator('[data-pick="1"]').waitFor()
    assert.match(await field.inputValue(),/举着红灯/)
    assert.equal(calls.length,26)
    const blind=await page.locator('.tryouts').innerText()
    assert.doesNotMatch(blind,/手上护着另一件|未加试验写法|Token|0\.00026|0\.00052/)
    assert.deepEqual(await page.locator('.tryouts .two-sheets article header small').allInnerTexts(),['',''])
    assert.deepEqual(calls.slice(-2).map(m=>JSON.parse(m[1].content.split('\n').at(-1)).optional.length).sort(),[0,1])
    await shot(page,'compare-two')
    await page.locator('.tryouts textarea').fill('我更想知道她为什么藏。')
    await click('更想追 B')
    await page.locator('[data-adopt]').waitFor()
    assert.match(await field.inputValue(),/举着红灯/)
    const headers=await page.locator('.tryouts .two-sheets article header').allInnerTexts()
    assert.equal(headers.length,2)
    assert.ok(headers.every(header=>/26\s*Token/.test(header)&&/秒/.test(header)&&!/0\.00026|积分/.test(header)))
    const charge=await page.locator('.tryouts').innerText()
    assert.match(charge,/0\.00052/)
    assert.doesNotMatch(charge,/0\.00026/)
    await shot(page,'picked')
    await click('关闭')
    await reopenEpisode()
    await click('回看历次试写与反馈')
    await page.locator('.tryouts').filter({hasText:'0.00052'}).waitFor()
    const reloaded=await page.locator('.tryouts').innerText()
    const reloadedHeaders=await page.locator('.tryouts .two-sheets article header').allInnerTexts()
    assert.equal(reloadedHeaders.length,2)
    assert.ok(reloadedHeaders.every(header=>/26\s*Token/.test(header)&&!/0\.00026|积分/.test(header)))
    assert.doesNotMatch(reloaded,/0\.00026/)
    assert.match(await field.inputValue(),/举着红灯/)
    await click('采用 B 稿')
    await page.waitForFunction(()=>document.querySelector('#text')?.value.includes('藏进掌心'))
    assert.equal(calls.length,26)
    assert.equal(credits.balance().balance,expectedBalance(26))
    console.log('Journey verified: paired drafts hidden until choice, two charges, reload and explicit adoption')
    const original=await field.inputValue()
    const replaced=original.replace('藏进掌心','背到身后')
    await field.evaluate(node=>{
      const start=node.value.indexOf('藏进掌心')
      node.focus()
      node.setSelectionRange(start,start+4)
    })
    await click('选段另写')
    assert.equal(await page.locator('.retake blockquote').textContent(),'藏进掌心')
    await page.locator('.retake textarea').fill('让妹妹做个更明显的藏东西的动作。')
    await shot(page,'retake')
    await click('另写这段')
    await page.locator('.preview ins').filter({hasText:'背到身后'}).waitFor()
    assert.equal(await field.inputValue(),original)
    assert.doesNotMatch(JSON.stringify(calls.at(-1)),/藏进掌心/)
    await page.reload()
    await page.getByText('暗房里的人',{exact:true}).first().click()
    await page.locator('[data-ep="2"]').click()
    await click('查看草稿')
    assert.equal(await page.locator('.preview del').textContent(),'藏进掌心')
    await page.getByRole('button',{name:'采用这版',exact:true}).waitFor()
    const wide=page.viewportSize()
    await page.setViewportSize({...wide,width:960})
    await page.getByRole('button',{name:'采用草稿',exact:true}).waitFor()
    await page.setViewportSize(wide)
    await click('采用这版')
    await page.waitForFunction(value=>document.querySelector('#text')?.value===value,replaced)
    await click('历史版本')
    await page.locator('dialog select').selectOption('1')
    await page.locator('pre').filter({hasText:original}).waitFor()
    await click('恢复这一版')
    await page.waitForFunction(value=>document.querySelector('#text')?.value===value,original)
    assert.equal(calls.length,27)
    assert.equal(credits.balance().balance,expectedBalance(27))
    console.log('Journey verified: retake masked, selected, compared after reload, adopted and restored')
    await click('换个写法')
    await click('回看历次试写与反馈')
    await click('记一次反馈')
    await page.getByLabel('平台或来源').fill('周末试映')
    await page.getByLabel('发布后经过几小时').fill('24')
    await page.getByLabel('A 稿播放').fill('2000')
    await page.getByLabel('A 稿点赞').fill('100')
    await page.getByLabel('A 稿评论',{exact:true}).fill('24')
    await page.getByLabel('A 稿评论要点').fill('好多人问，照片里还有谁？')
    await page.getByLabel('B 稿点赞').fill('0')
    await page.getByLabel('B 稿评论要点').fill('喜欢暗房里的配乐。')
    await page.getByLabel('下次想验证什么？').fill('保留照片，先把两段配乐换成相同的。')
    await click('存下这次反馈')
    await page.getByText('24 条',{exact:true}).waitFor()
    assert.match(await page.locator('.responses').innerText(),/暂时算不出/)
    await click('关闭')
    await click('换个写法')
    await cards.first().getByRole('button',{name:'同题两版'}).click()
    await click('开始试写 · 两次调用')
    await page.locator('[data-pick="0"]').waitFor()
    await click('关闭')
    await page.reload()
    await page.getByText('暗房里的人',{exact:true}).first().click()
    await page.locator('[data-ep="2"]').click()
    await click('换个写法')
    await click('回看历次试写与反馈')
    await click('上一组')
    await page.getByText('24 条',{exact:true}).waitFor()
    assert.match(await page.locator('.tryouts').innerText(),/更想追 B/)
    assert.equal(await page.locator('[data-adopt]').count(),0)
    await shot(page,'audience')
    await click('下一组')
    await page.locator('[data-pick="0"]').waitFor()
    assert.equal(await page.locator('.responses').count(),0)
    assert.equal(await field.inputValue(),original)
    assert.equal(calls.length,29)
    assert.equal(credits.balance().balance,expectedBalance(29))
    await click('关闭')
    console.log('Journey verified: audience observations scoped to each blind pair, history after restart without further charges')

    await page.goto(host.origin)
    await click('新建作品')
    await page.getByLabel('作品名称').fill('迟来的钢琴课')
    await page.getByLabel('北美',{exact:true}).check()
    await click('开始创作')
    await input.waitFor()
    await click('进入稿纸')
    await click('换个写法')
    const reverse = cards.filter({hasText:'别人躲开，他为什么留下？'})
    await reverse.locator('summary').click()
    await reverse.getByText(/GoodShort/).waitFor()
    assert.equal(await cards.filter({hasText:'早知道主角会赢'}).count(),0)
    await shot(page,'opposite-choice')
    await click('关闭')
    assert.equal(calls.length,29)
    assert.equal(credits.balance().balance,expectedBalance(29))
    console.log('Journey verified: North American method and evidence available before writing, no call or charge')

    const five = []
    for (let i = 0; i < 5; i++) {
      const { id } = await readShelf({ action:'create', title:'同名五部', market:'CN' })
      const one = `同名五部第 ${i+1} 部，第一季第 1 集原稿。`
      for (const [season, text] of [[1, one], [2, `同名五部第 ${i+1} 部，第二季最近保存。`]]) {
        const target = { project:id, season, episode:1 }
        const base = (await readShelf({ action:'read', target })).revision
        await readShelf({ action:'save', target, operation:crypto.randomUUID(), base, text })
      }
      five.push({ id, one })
      const plan = crypto.randomUUID()
      // 同段起停，借第一次读库后的 signal 检查停下，不进模型也不保存新稿。
      const started = agent.goals.execute({ action:'start', id:plan, project:id, season:1, start:1, end:1,
        prompt:'先写第一季这一集，等作者回来继续。', onlyPolish:false })
      const stopped = agent.goals.execute({ action:'stop', project:id, season:1, id:plan })
      await started
      await stopped
      await agent.goals.wait()
    }
    const pausedPlans = agent.goals.execute({ action:'progress' }).filter(plan => five.some(book => book.id === plan.project))
    assert.ok(pausedPlans.length === 5 && pausedPlans.every(plan => plan.state === 'paused' && plan.season === 1))

    await page.goto(host.origin)
    const resumePanel = page.locator('.resume')
    await resumePanel.locator('article').first().waitFor()
    const total = Number(await resumePanel.locator('.badge').innerText())
    const resumeItems = resumePanel.locator('article')
    const desktop = page.viewportSize()
    const at = text => page.waitForFunction(expected => document.querySelector('.resume-range')?.textContent === expected, text)
    const expect = async (text, count) => {
      await at(text)
      assert.equal(await resumeItems.count(), count)
    }
    const turnButton = name => resumePanel.getByRole('button', { name, exact:true })
    const turn = async (name, pointer = false) => {
      const button = turnButton(name)
      if (pointer) return button.click()
      await button.focus()
      await page.keyboard.press('Enter')
    }
    const inView = () => page.evaluate(() => {
      const el = document.activeElement, rect = el.getBoundingClientRect()
      return !!el.closest('.resume') && el.tagName === 'BUTTON' && rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth
    })
    const firstRange = `第 1–4 条 · 共 ${total} 条`
    assert.ok(total > 4)
    await expect(firstRange, 4)
    assert.equal(await turnButton('上一组').isDisabled(), true)
    assert.equal(await turnButton('下一组').isEnabled(), true)

    const pagingRequests = []
    const watchPaging = request => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/')) pagingRequests.push(path)
    }
    page.on('request', watchPaging)
    const callsBefore = calls.length, balanceBefore = credits.balance().balance
    await turn('下一组')
    await expect(`第 5–8 条 · 共 ${total} 条`, 4)
    const fifth = resumeItems.first().locator('button[data-goal]')
    const fifthId = await fifth.getAttribute('data-goal')
    assert.equal(await fifth.getAttribute('data-season'), '1')
    assert.match(await fifth.getAttribute('aria-label'), /^继续写作 · 同名五部 第 1 季$/)
    assert.match(await resumeItems.first().innerText(), /已暂停[\s\S]*第 1 季 · 本次 0 \/ 1 集/)
    assert.equal(await inView(), true)
    assert.equal(await page.evaluate(() => document.activeElement.dataset.goal), fifthId)
    await page.mouse.move(1, 1)
    await shot(page, 'home-resume-next')

    await turn('上一组')
    await expect(firstRange, 4)
    await turn('下一组', true)
    await page.getByLabel('搜索作品').fill('同名五部')
    await expect('第 1–4 条 · 共 5 条', 4)
    await turn('下一组')
    await expect('第 5 条 · 共 5 条', 1)
    assert.equal(await turnButton('下一组').isDisabled(), true)
    assert.equal(await turnButton('上一组').isEnabled(), true)
    assert.equal(await resumeItems.locator('button[data-goal]').getAttribute('data-goal'), fifthId)
    assert.equal(await resumeItems.locator('button[data-goal]').getAttribute('data-season'), '1')
    assert.equal(await inView(), true)
    await page.mouse.move(1, 1)
    await shot(page, 'home-resume-last')

    await page.setViewportSize({ width:640, height:400 })
    await turn('上一组', true)
    await expect('第 1–4 条 · 共 5 条', 4)
    await turn('下一组', true)
    await expect('第 5 条 · 共 5 条', 1)
    assert.equal(await inView(), true)
    await page.mouse.move(1, 1)
    await shot(page, 'home-resume-narrow')
    await page.setViewportSize(desktop)

    await page.getByLabel('搜索作品').fill('')
    await expect(firstRange, 4)
    await turn('下一组', true)
    await expect(`第 5–8 条 · 共 ${total} 条`, 4)
    await click('北美')
    await page.waitForFunction(() => document.querySelector('.resume .badge')?.textContent === '3')
    assert.equal(await resumePanel.locator('.resume-pager').count(), 0)
    assert.equal(await resumeItems.count(), 3)
    await click('全部市场')
    await expect(firstRange, 4)
    await turn('下一组', true)
    await expect(`第 5–8 条 · 共 ${total} 条`, 4)
    await click('全部作品')
    await page.waitForFunction(() => document.querySelector('.resume') === null)
    await click('作品首页')
    await expect(firstRange, 4)
    assert.deepEqual(pagingRequests, [])
    assert.equal(calls.length, callsBefore)
    assert.equal(credits.balance().balance, balanceBefore)
    page.off('request', watchPaging)

    await page.getByLabel('搜索作品').fill('同名五部')
    await expect('第 1–4 条 · 共 5 条', 4)
    await turn('下一组', true)
    await expect('第 5 条 · 共 5 条', 1)
    const fifthBook = (await readShelf({ action:'catalog' })).find(book => book.project.id === fifthId)
    assert.equal(fifthBook.entries[0].season, 2)
    await resumeItems.locator('button[data-goal]').click()
    await page.getByRole('heading', { name:'连续写作 · 第 1 季' }).waitFor()
    await page.locator('.goal .goal-progress > div > strong').filter({ hasText:'已暂停' }).waitFor()
    await click('关闭')
    await page.getByRole('heading', { name:'第 1 季 · 第 1 集' }).waitFor()
    assert.equal(await field.inputValue(), five.find(book => book.id === fifthId).one)
    console.log('Journey verified: home resume pages, resets after filters and navigation, keeps focus and view on the last single card, hides controls within four, and opens the fifth same-name plan in season one')
    await click('作品首页')
    await page.getByLabel('搜索作品').fill('')
    await resumePanel.locator('.resume-pager').waitFor()

    const linkedProject=await readShelf({action:'create',title:'末班车联动',market:'CN'})
    const linkedSave=async(episode,text)=>{
      const target={project:linkedProject.id,season:1,episode}
      const base=(await readShelf({action:'read',target})).revision
      await readShelf({action:'save',target,operation:crypto.randomUUID(),base,text})
    }
    await linkedSave(1,linkedEp1)
    await linkedSave(2,linkedEp2)
    await page.goto(host.origin)
    await page.locator('button.row[data-project="'+linkedProject.id+'"]').click()
    await page.locator('[data-ep="1"]').click()
    await page.getByRole('heading',{name:'第 1 季 · 第 1 集'}).waitFor()
    assert.equal(await field.inputValue(),linkedEp1)
    const selectBasis=(text=linkedBasis)=>field.evaluate((node,value)=>{
      const start=node.value.indexOf(value)
      node.focus()
      node.setSelectionRange(start,start+value.length)
    },text)
    const closeReload=async()=>{
      await field.evaluate(node=>{node.dataset.reloading='1'})
      await click('关闭')
      await page.waitForFunction(()=>{
        const node=document.querySelector('#text')
        return node && !node.dataset.reloading && !node.readOnly
      })
    }
    await selectBasis()
    await click('联动改稿')
    await page.locator('.linked .link-basis').waitFor()
    assert.equal(await page.locator('.linked .link-basis blockquote').textContent(),linkedBasis)
    assert.match(await page.locator('.linked .link-basis').innerText(),/第 1 季 · 第 1 集/)
    assert.match(await page.locator('.linked .link-basis').innerText(),/只读依据[\s\S]*依据页保持原样/)
    assert.equal(await page.getByRole('button',{name:'撤下引用',exact:true}).count(),1)
    await page.locator('.linked textarea').fill(linkedPrompt)
    await page.locator('.linked input').fill('寄存票')
    await click('查看涉及范围 · 免费')
    await page.locator('.linked .scope .link-total').waitFor()
    const rangeText=await page.locator('.linked .scope .link-total').innerText()
    assert.match(rangeText,/改动范围 1 \/ 2 页/)
    assert.match(rangeText,/本次只改这 1 页[\s\S]*第 1 季 · 第 1 集[\s\S]*不改这一页/)
    assert.match(rangeText,/共 1 次模型请求/)
    assert.equal(calls.length,29)
    await shot(page,'linked-basis')
    await click('请编剧先给提议')
    await page.waitForFunction(()=>document.querySelectorAll('.link-diffs section').length===1)
    const entry=page.locator('.link-diffs section')
    assert.equal(await entry.count(),1)
    assert.equal(await entry.locator('h3').innerText(),'第 1 季 · 第 2 集')
    const line=entry.locator('p')
    assert.equal(await line.count(),1)
    assert.deepEqual([await line.locator('del').innerText(),await line.locator('ins').innerText()],['17','71'])
    assert.equal(await line.evaluate(node=>node.lastChild.textContent),' 号寄存票')
    assert.equal(await line.evaluate(node=>node.textContent),'17 → 71 号寄存票')
    assert.equal((await readShelf({action:'read',target:{project:linkedProject.id,season:1,episode:2}})).text,linkedEp2)
    await click('关闭')
    await field.evaluate(node=>node.setSelectionRange(0,0))
    await click('联动改稿')
    await page.getByText('提议已备好，原稿未动',{exact:true}).waitFor()
    assert.equal(await page.locator('.linked .link-basis blockquote').textContent(),linkedBasis)
    await click('整组采用 · 1 页')
    await page.getByText('整组已保存',{exact:true}).waitFor()
    await closeReload()
    assert.equal(await field.inputValue(),linkedEp1)
    assert.equal((await readShelf({action:'read',target:{project:linkedProject.id,season:1,episode:2}})).text,linkedAfter)
    assert.equal(credits.balance().balance,expectedBalance(30))
    await field.evaluate(node=>node.setSelectionRange(0,0))
    await click('联动改稿')
    await page.getByText('整组已保存',{exact:true}).waitFor()
    await click('撤回这组改动 · 1 页')
    await page.getByText('已撤回这次联动',{exact:true}).waitFor()
    await closeReload()
    assert.equal(await field.inputValue(),linkedEp1)
    assert.equal((await readShelf({action:'read',target:{project:linkedProject.id,season:1,episode:2}})).text,linkedEp2)
    assert.equal(calls.length,30)
    const newBasis='站台只剩一盏灯'
    await selectBasis(newBasis)
    await click('联动改稿')
    await page.getByText('已撤回这次联动',{exact:true}).waitFor()
    assert.equal(await page.locator('.linked .link-basis blockquote').textContent(),linkedBasis)
    await click('新的改动')
    await page.getByRole('button',{name:'撤下引用',exact:true}).waitFor()
    assert.equal(await page.locator('.linked .link-basis blockquote').textContent(),newBasis)
    await click('撤下引用')
    assert.equal(await page.locator('.linked .link-basis').count(),0)
    await page.locator('.linked textarea').fill(linkedNoBasisPrompt)
    await page.locator('.linked input').fill('寄存票')
    await click('查看涉及范围 · 免费')
    await page.locator('.linked .scope .link-total').waitFor()
    const plainRange=await page.locator('.linked .scope .link-total').innerText()
    assert.match(plainRange,/2 \/ 2 页/)
    assert.doesNotMatch(plainRange,/改动范围|只读依据|不改这一页/)
    await click('请编剧先给提议')
    await page.getByText('没有收到需要联动的改动',{exact:true}).waitFor()
    assert.equal(await page.locator('.linked .link-basis').count(),0)
    assert.equal(calls.length,31)
    assert.equal(credits.balance().balance,expectedBalance(31))
    await click('关闭')
    console.log('Journey verified: saved selection is shown as read-only shared basis and excluded from editable range, can be removed before sending, travels once per batch, and apply/undo keep the basis page intact')
    const sameNameBooks = []
    for (let i = 0; i < 2; i++) sameNameBooks.push(await readShelf({ action:'create', title:chatTitle, market:'CN' }))
    for (const book of sameNameBooks) {
      const target = { project:book.id, season:1, document:'summary' }
      const base = (await readShelf({ action:'read', target })).revision
      await readShelf({ action:'save', target, operation:crypto.randomUUID(), base, text:chatSummary })
    }
    const workA = sameNameBooks[0].id
    const workB = sameNameBooks[1].id
    await page.goto(host.origin)
    const epA1 = { project:workA, season:1, episode:1 }
    await page.locator(`.row[data-project="${workA}"]`).click()
    await page.getByRole('heading', { name:'第 1 季 · 灵感总结' }).waitFor()
    await page.locator('.writer [data-jump="inspiration"]').click()
    await input.waitFor()
    assert.equal(await page.locator('.inspiration').isVisible(), true)
    const chatBaseline = credits.balance().balance
    const chatCalls = calls.length
    draftPhase = 'chatPaper'
    await input.fill(chatAuthor)
    await click('发送')
    await page.getByRole('heading', { name:'第 1 季 · 第 1 集' }).waitFor()
    await page.getByText('已保存 · 第 1 版', { exact:true }).waitFor()
    assert.equal(await field.inputValue(), chatFirst)
    await page.locator('.writer .instruction').filter({ hasText:chatAuthor }).waitFor()
    assert.equal(calls.length, chatCalls + 2)
    assert.equal(credits.balance().balance, chatBaseline - (37 + 5) - (20 + 6))
    const savedA1 = await readShelf({ action:'read', target:epA1 })
    assert.equal(savedA1.text, chatFirst)
    assert.equal(savedA1.revision.number, 1)
    const proposalA = journal.page({ project:workA, season:1 }, null).at(-1)
    assert.equal(proposalA.state, 'proposed')
    assert.equal(proposalA.prompt, chatAuthor)
    assert.equal(proposalA.body, chatProposalReply)
    assert.deepEqual(proposalA.meta.proposal, { episode:1, destination:'paper' })
    assert.deepEqual(proposalA.meta.usage, { input:37, output:5 })
    const firstDraft = journal.find(proposalA.meta.draftOperation)
    assert.equal(firstDraft.turn.kind, 'compose')
    assert.equal(firstDraft.turn.state, 'written')
    assert.equal(firstDraft.turn.prompt, chatAuthor)
    assert.equal(firstDraft.turn.target.episode, 1)
    assert.deepEqual(firstDraft.turn.meta.usage, { input:20, output:6 })
    await shot(page, 'chat-episode')
    console.log('Journey verified: saved summary returns to its conversation, chat proposal uses original words and same summary to save episode 1 with separate usage')

    const callsAfterChat = calls.length
    const balanceAfterChat = credits.balance().balance
    await page.reload()
    await page.locator(`.row[data-project="${workA}"]`).click()
    await page.getByRole('heading', { name:'第 1 季 · 第 1 集' }).waitFor()
    await page.getByText('已保存 · 第 1 版', { exact:true }).waitFor()
    assert.equal(await field.inputValue(), chatFirst)
    await click('灵感')
    await page.locator('.turn').filter({ hasText:'这次提出写第 1 集' }).waitFor()
    assert.equal(await page.locator('.inspiration').isVisible(), true)
    assert.equal(calls.length, callsAfterChat)
    assert.equal(credits.balance().balance, balanceAfterChat)
    await shot(page, 'chat-history')
    console.log('Journey verified: reopen keeps episode 1 and viewing the proposal in history neither starts writing nor charges')

    draftPhase = 'choice'
    await input.fill('给两个开场办法。')
    await click('发送')
    await page.getByText(chatOptions, { exact:true }).waitFor()
    assert.equal(await page.locator('.inspiration').isVisible(), true)
    await input.fill('照第二种写第 3 集。')
    await click('发送')
    await page.getByRole('heading', { name:'第 1 季 · 第 3 集' }).waitFor()
    await page.getByText('已保存 · 第 1 版', { exact:true }).waitFor()
    assert.equal(await field.inputValue(), chatChoice)
    await page.locator('.writer .instruction').filter({ hasText:'照第二种写第 3 集。' }).waitFor()
    assert.equal(calls.length, callsAfterChat + 3)
    assert.equal(credits.balance().balance, balanceAfterChat - (10 + 4) - (30 + 5) - (20 + 6))
    await shot(page, 'chat-choice')

    await click('灵感')
    await input.waitFor()
    const beforeSample = calls.length
    const balanceBeforeSample = credits.balance().balance
    draftPhase = 'sample'
    await input.fill(chatSample)
    await click('发送')
    await page.getByRole('heading', { name:'第 1 季 · 第 1 集' }).waitFor()
    await page.locator('.preview').waitFor()
    await page.locator('.writing-actions [data-use]').waitFor()
    assert.equal(await page.getByText('已保存 · 第 1 版', { exact:true }).isVisible(), true)
    assert.equal(await field.inputValue(), chatFirst)
    assert.equal(calls.length, beforeSample + 2)
    assert.equal(credits.balance().balance, balanceBeforeSample - (31 + 4) - (22 + 8))
    const sampleTurn = journal.page({ project:workA, season:1 }, 1).at(-1)
    assert.equal(sampleTurn.kind, 'preview')
    assert.equal(sampleTurn.state, 'written')
    assert.deepEqual(sampleTurn.meta.usage, { input:22, output:8 })
    await field.fill(chatEdit)
    await page.locator('.writing-actions [data-use]').click()
    await page.getByText('原稿有手改，请先保存。编剧稿已保留。', { exact:true }).waitFor()
    assert.equal(await field.inputValue(), chatEdit)
    assert.equal((await readShelf({ action:'read', target:epA1 })).text, chatFirst)
    const callsBeforeReopen = calls.length
    const balanceBeforeReopen = credits.balance().balance
    await page.reload()
    await page.locator(`.row[data-project="${workA}"]`).click()
    await page.getByRole('heading', { name:'第 1 季 · 第 3 集' }).waitFor()
    await page.getByText('已保存 · 第 1 版', { exact:true }).waitFor()
    assert.equal(await field.inputValue(), chatChoice)
    await page.locator('#directory [data-ep="1"]').click()
    await page.getByRole('heading', { name:'第 1 季 · 第 1 集' }).waitFor()
    await page.getByText('已保存 · 第 1 版', { exact:true }).waitFor()
    assert.equal(await field.inputValue(), chatFirst)
    await page.locator('.writing-actions [data-show]').click()
    await page.locator('.preview').waitFor()
    await page.locator('.writing-actions [data-use]').click()
    await page.getByText('已保存 · 第 2 版', { exact:true }).waitFor()
    assert.equal(await field.inputValue(), chatPreview)
    const savedPreview = await readShelf({ action:'read', target:epA1 })
    assert.equal(savedPreview.text, chatPreview)
    assert.equal(savedPreview.revision.number, 2)
    assert.equal(calls.length, callsBeforeReopen)
    assert.equal(credits.balance().balance, balanceBeforeReopen)
    await shot(page, 'chat-preview')
    console.log('Journey verified: sample proposal keeps existing episode, unsaved hand edit stays, reopened candidate saves only on adoption')

    await click('灵感')
    await input.waitFor()
    const beforeStop = calls.length
    const balanceBeforeStop = credits.balance().balance
    draftPhase = 'stop'
    await input.fill(chatStop)
    await click('发送')
    await page.getByRole('heading', { name:'第 1 季 · 第 2 集' }).waitFor()
    await page.locator('.preview').getByText(chatPartial, { exact:true }).waitFor()
    await click('停一下')
    await page.locator('.preview strong').filter({ hasText:'保留的片段 · 未保存' }).waitFor()
    assert.equal(await field.inputValue(), '')
    const epA2 = { project:workA, season:1, episode:2 }
    assert.equal((await readShelf({ action:'read', target:epA2 })).status, 'empty')
    const stoppedTurn = journal.page({ project:workA, season:1 }, 2).at(-1)
    assert.equal(stoppedTurn.state, 'stopped')
    assert.equal(stoppedTurn.body, chatPartial)
    assert.deepEqual(stoppedTurn.meta.usage, { input:9, output:3 })
    assert.equal(calls.length, beforeStop + 2)
    assert.equal(credits.balance().balance, balanceBeforeStop - (19 + 4) - (9 + 3))
    await shot(page, 'chat-stop')
    console.log('Journey verified: stop keeps the partial chat episode visible without saving an empty target')

    await page.goto(host.origin)
    await page.locator(`.row[data-project="${workB}"]`).click()
    await page.getByRole('heading', { name:'第 1 季 · 灵感总结' }).waitFor()
    await page.locator('.writer [data-jump="1"]').click()
    await page.getByRole('heading', { name:'第 1 季 · 第 1 集' }).waitFor()
    const beforeButton = calls.length
    const balanceBeforeButton = credits.balance().balance
    draftPhase = 'button'
    await click('写第 1 集')
    await page.getByText('已保存 · 第 1 版', { exact:true }).waitFor()
    assert.equal(await field.inputValue(), chatFirst)
    const epB1 = { project:workB, season:1, episode:1 }
    const savedB1 = await readShelf({ action:'read', target:epB1 })
    assert.equal(savedB1.text, chatFirst)
    assert.equal(savedB1.revision.number, 1)
    const buttonTurn = journal.page({ project:workB, season:1 }, 1).at(-1)
    assert.equal(buttonTurn.kind, 'compose')
    assert.equal(buttonTurn.state, 'written')
    assert.equal(buttonTurn.prompt, '依据已定内容，写出第 1 集。')
    assert.deepEqual(buttonTurn.meta.usage, { input:20, output:6 })
    assert.equal(journal.page({ project:workB, season:1 }, null).length, 0)
    assert.equal(calls.length, beforeButton + 1)
    assert.equal(credits.balance().balance, balanceBeforeButton - (20 + 6))
    assert.equal((await readShelf({ action:'catalog' })).filter(book => book.project.title === chatTitle).length, 2)
    console.log('Journey verified: same-name second work saves the same compose episode from the original button with separate usage')

    await click('灵感')
    await input.waitFor()
    const beforeNext = calls.length
    const balanceBeforeNext = credits.balance().balance
    draftPhase = 'next'
    await input.fill(chatNext)
    await click('发送')
    await page.getByRole('heading', { name:'第 1 季 · 第 2 集' }).waitFor()
    await page.getByText('已保存 · 第 1 版', { exact:true }).waitFor()
    assert.equal(await field.inputValue(), chatNextBody)
    const epB2 = { project:workB, season:1, episode:2 }
    const savedB2 = await readShelf({ action:'read', target:epB2 })
    assert.equal(savedB2.text, chatNextBody)
    assert.equal(savedB2.revision.number, 1)
    const nextTurn = journal.page({ project:workB, season:1 }, null).at(-1)
    assert.equal(savedB2.receipt.operation, nextTurn.meta.draftOperation)
    const nextDraft = journal.find(nextTurn.meta.draftOperation)
    assert.deepEqual(nextTurn.meta.usage, { input:29, output:6 })
    assert.deepEqual(nextDraft.turn.meta.usage, { input:24, output:8 })
    assert.equal(calls.length, beforeNext + 2)
    assert.equal(credits.balance().balance, balanceBeforeNext - (29 + 6) - (24 + 8))
    await shot(page, 'chat-next')
    console.log('Journey verified: next episode resolves to episode 2 for the second same-name work and saves with numeric proposal operation and separate usage')
  } finally {
    resume()
    holdScene.resolve()
    holdEpisode4 = false
    releaseEpisode4.resolve()
    await host.close()
    await agent.goals.close()
    journal.close()
    index.close()
    ledger.close()
  }
}
