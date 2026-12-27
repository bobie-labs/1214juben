import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { emptyMap, serializeMap } from '../../apps/desktop/planning/story-map-core.mjs'

function polishPayload(req) {
  try {
    const data=JSON.parse(req.messages?.[1]?.content ?? '')
    return data?.档位 ? data : null
  } catch { return null }
}

export async function polishJourney(page, shelf, shot) {
  const click = name => page.getByRole('button',{name,exact:true}).click()
  const readShelf = async request => {
    const {ok,value}=await shelf(request)
    assert.ok(ok,JSON.stringify(value))
    return value
  }
  const saveShelf = async (target,text) => {
    const before=await readShelf({action:'read',target})
    return readShelf({action:'save',target,operation:randomUUID(),base:before.revision,text,dependencies:[]})
  }
  const allRequests=[]
  const writingRequests=[]
  const polishRequests=[]
  const journal=openJournal(':memory:')
  const ledger=openLedger(':memory:')
  const owner='e'.repeat(64)
  const credits=openDeviceClient(bindDevice(ledger,owner,async (input,output)=>{
    const data=polishPayload(input)
    if (data) {
      allRequests.push(input)
      polishRequests.push(input)
      const system=input.messages[0].content
      const stage=system.includes('独立审读人')?'audit':system.includes('清单是建议')?'edit':'outline'
      if (stage==='outline')
        output(JSON.stringify({items:data.本次范围.map(row=>({episode:row.episode,work:'按档位打磨第 '+row.episode+' 集。'}))}))
      else if (stage==='edit')
        output(JSON.stringify({edits:data.本次范围.map(row=>({
          episode:row.episode,before:row.text,after:'打磨后：'+row.text,
        }))}))
      else output(JSON.stringify({keep:true,reason:'人物和线索都保留。'}))
      return {status:'written',usage:{input:20,output:10},reported:'fixture'}
    }
    allRequests.push(input)
    writingRequests.push(input)
    output('第1集交卷正文：欠条压在票箱下。')
    return {status:'written',usage:{input:20,output:6},reported:'fixture'}
  }), deviceKeyFromCredential(owner), owner)
  credits.redeem(ledger.issue())
  const index=openIndex(':memory:',shelf)
  const memory=storyMemory(index,credits.write)
  const agent=studioAgent({shelf,journal,write:credits.write,memory,taskUsage:credits.taskUsage})
  agent.goals=openGoals({file:':memory:',journal,agent,shelf,credits,memory})
  const host=await startPreview({shelf,agent,credits})
  try {
    const legacyTitle='旧作整部打磨'
    const legacy=(await readShelf({action:'create',title:legacyTitle,market:'CN'})).id
    await saveShelf({project:legacy,season:1,document:'summary'},'旧作总结：妹妹保管欠条。')
    await saveShelf({project:legacy,document:'characters'},'妹妹嘴硬，姐姐沉默。')
    await saveShelf({project:legacy,document:'world'},'旧车站只剩一盏灯。')
    await saveShelf({project:legacy,season:1,document:'outline'},'第1集：欠条在票箱里。\n第2集：债主上门。')
    await saveShelf({project:legacy,season:1,episode:1},'旧作第一集：她把欠条压在票箱下。')
    await saveShelf({project:legacy,season:1,episode:2},'旧作第二集：债主在雨里敲门。')

    await page.goto(host.origin)
    await page.locator('.cover').filter({hasText:legacyTitle}).click()
    await page.locator('button[data-move="polish"]').waitFor()
    await click('打磨')
    await page.locator('.polish-board form').waitFor()
    assert.match(await page.locator('.polish-board .finish-caption').innerText(),/第 1 至 2 集 · 已保存 2 集/)
    assert.equal(await page.locator('.polish-board input[name=level]:checked').count(),0)
    assert.equal(allRequests.length,0)

    // 原稿不经过重写，直接阅读并导出。
    await page.locator('.polish-board select[name=read]').selectOption('1')
    await page.locator('#polish-open').click()
    await page.getByRole('heading',{name:'第 1 季 · 第 1 集'}).waitFor()
    assert.equal(await page.locator('#text').inputValue(),'旧作第一集：她把欠条压在票箱下。')
    await click('打磨')
    await page.locator('.polish-board form').waitFor()
    await page.locator('#polish-export').click()
    await page.getByText('已收录 2 集',{exact:true}).waitFor()
    await click('关闭')
    await click('打磨')
    await page.locator('.polish-board form').waitFor()
    assert.equal(allRequests.length,0)
    assert.equal(ledger.balance(owner).balance_tokens,100_000_000)

    // 选择档位和填写要求不收费；提交前退出也不收费。
    await page.locator('.polish-board input[name=level][value=standard]').check()
    await page.getByLabel('这次打磨的要求').fill('整部旧作按第二档单独打磨。')
    await page.getByLabel(/我确认以上原稿范围和版本/).check()
    await shot(page,'polish-form')
    assert.equal(allRequests.length,0)
    assert.equal(ledger.balance(owner).balance_tokens,100_000_000)
    await page.locator('#dismiss').click()
    await page.locator('dialog').waitFor({state:'hidden'})
    assert.equal(allRequests.length,0)
    assert.equal(ledger.balance(owner).balance_tokens,100_000_000)

    await click('打磨')
    await page.locator('.polish-board form').waitFor()
    await page.locator('.polish-board input[name=level][value=standard]').check()
    await page.getByLabel('这次打磨的要求').fill('整部旧作按第二档单独打磨。')
    await page.getByLabel(/我确认以上原稿范围和版本/).check()
    await click('开始打磨')
    await page.locator('.polish-board .goal-progress').filter({hasText:'已交稿'}).waitFor()
    assert.equal(writingRequests.length,0)
    assert.equal(polishRequests.length,3)
    assert.equal(polishRequests.every(req=>req.task===polishRequests[0].task),true)
    assert.equal(polishRequests.every(req=>polishPayload(req).档位==='standard'),true)
    assert.equal(polishRequests.every(req=>polishPayload(req).委托范围.起===1 && polishPayload(req).委托范围.止===2),true)
    assert.equal(polishRequests[0].messages[0].content.includes('可以重排关键场次'),true)
    const legacyPlan=agent.goals.execute({project:legacy,season:1,action:'polishStatus'})
    assert.equal(legacyPlan.state,'done')
    assert.equal(legacyPlan.id,polishRequests[0].task)
    assert.equal(ledger.balance(owner).balance_tokens,100_000_000-90)

    await page.getByLabel('比较打磨前后').selectOption('2')
    await page.locator('[data-diff]').filter({hasText:'打磨后：旧作第二集'}).waitFor()
    const polishedTwo=await readShelf({action:'read',target:{project:legacy,season:1,episode:2}})
    assert.equal(polishedTwo.text,'打磨后：旧作第二集：债主在雨里敲门。')
    await click('恢复这一集')
    await page.locator('[data-message]').filter({hasText:'已恢复第 2 集'}).waitFor()
    const restoredTwo=await readShelf({action:'read',target:{project:legacy,season:1,episode:2}})
    assert.equal(restoredTwo.text,'旧作第二集：债主在雨里敲门。')
    assert.equal(restoredTwo.revision.number,3)
    const stillOne=await readShelf({action:'read',target:{project:legacy,season:1,episode:1}})
    assert.equal(stillOne.text,'打磨后：旧作第一集：她把欠条压在票箱下。')
    const oldPolish=await readShelf({action:'lookup',target:{project:legacy,season:1,episode:2},
      operation:polishedTwo.receipt.operation})
    assert.equal(oldPolish.text,'打磨后：旧作第二集：债主在雨里敲门。')
    await shot(page,'polish-result')

    // 重开仍能比较原稿和新版，恢复整部只恢复尚未恢复的集。
    await page.locator('#dismiss').click()
    await page.reload()
    await page.locator('.cover').filter({hasText:legacyTitle}).click()
    await page.locator('button[data-move="polish"]').waitFor()
    await click('打磨')
    await page.locator('[data-message]').filter({hasText:'已恢复第 2 集'}).waitFor()
    await page.getByLabel('比较打磨前后').selectOption('2')
    await page.locator('[data-diff]').filter({hasText:'打磨后：旧作第二集'}).waitFor()
    assert.equal(polishRequests.length,3)
    await page.getByText('恢复整部原稿',{exact:true}).click()
    await click('确认恢复整部')
    await page.locator('[data-message]').filter({hasText:'已恢复到本次打磨前'}).waitFor()
    const restoredOne=await readShelf({action:'read',target:{project:legacy,season:1,episode:1}})
    const restoredAllTwo=await readShelf({action:'read',target:{project:legacy,season:1,episode:2}})
    assert.equal(restoredOne.text,'旧作第一集：她把欠条压在票箱下。')
    assert.equal(restoredOne.revision.number,3)
    assert.equal(restoredAllTwo.text,'旧作第二集：债主在雨里敲门。')
    assert.equal(restoredAllTwo.revision.number,3)
    assert.equal(polishRequests.length,3)
    assert.equal(ledger.balance(owner).balance_tokens,100_000_000-90)
    await shot(page,'polish-restored')

    // 旧精修版本在历史版本里照常能打开。
    await page.locator('#dismiss').click()
    await page.locator('#directory [data-ep="2"]').click()
    await page.getByRole('heading',{name:'第 1 季 · 第 2 集'}).waitFor()
    await click('历史版本')
    await page.locator('dialog select[name=version]').waitFor()
    const versionValue=await page.locator('dialog select[name=version]').evaluate(node=>{
      const option=[...node.options].find(item=>item.textContent.includes('第 2 版'))
      return option?.value ?? ''
    })
    assert.ok(versionValue,'找不到打磨后的旧精修版本')
    await page.locator('dialog select[name=version]').selectOption(versionValue)
    await page.locator('dialog .version-text').filter({hasText:'打磨后：旧作第二集'}).waitFor()
    await page.locator('#dismiss').click()

    // #151 交卷版本：写完单集不自动打磨，作者从手动入口进入独立板块。
    const handedTitle='交卷后打磨'
    const handed=(await readShelf({action:'create',title:handedTitle,market:'CN'})).id
    await saveShelf({project:handed,season:1,document:'summary'},'本季总结：一张欠条。')
    await saveShelf({project:handed,season:1,document:'inspiration'},'从一张欠条开始。')
    await saveShelf({project:handed,document:'map'},serializeMap(emptyMap(handed),handed))
    await page.goto(host.origin)
    await page.locator('.cover').filter({hasText:handedTitle}).click()
    await page.locator('button[data-move="goal"]').waitFor()
    await click('连续写作')
    await page.getByLabel('从第几集开始').fill('1')
    await page.getByLabel('写到第几集').fill('1')
    await page.getByLabel('告诉编剧你的打算').fill('写完第一集交卷。')
    await click('开始连续写作')
    await page.locator('.goal-progress').filter({hasText:'已交稿'}).waitFor()
    const writingPlan=agent.goals.execute({project:handed,season:1,action:'writingStatus'})
    assert.equal(writingPlan.state,'done')
    assert.equal(writingRequests.length,1)
    assert.equal(writingRequests[0].task,writingPlan.id)
    assert.equal(polishRequests.length,3)
    assert.deepEqual(agent.goals.execute({project:handed,season:1,action:'polishStatus'}),{state:'idle'})
    assert.equal(ledger.balance(owner).balance_tokens,100_000_000-116)

    await page.locator('[data-polish="deep"]').click()
    await page.locator('.polish-board form').waitFor()
    assert.equal(await page.locator('.polish-board input[name=level][value=deep]').isChecked(),true)
    assert.match(await page.locator('.polish-board .finish-caption').innerText(),/第 1 至 1 集 · 已保存 1 集/)
    assert.equal(allRequests.length,4)
    await page.getByLabel('这次打磨的要求').fill('交卷后单独精细打磨。')
    await page.getByLabel(/我确认以上原稿范围和版本/).check()
    await click('开始打磨')
    await page.locator('.polish-board .goal-progress').filter({hasText:'已交稿'}).waitFor()
    assert.equal(polishRequests.length,6)
    const handedPolish=agent.goals.execute({project:handed,season:1,action:'polishStatus'})
    assert.equal(handedPolish.state,'done')
    assert.equal(handedPolish.id,polishRequests[3].task)
    assert.notEqual(handedPolish.id,writingPlan.id)
    assert.equal(polishRequests.slice(3).every(req=>req.task===handedPolish.id),true)
    assert.equal(polishPayload(polishRequests[3]).档位,'deep')
    assert.equal(polishRequests[3].messages[0].content.includes('可跨集看弧光'),true)
    assert.equal(handedPolish.usage.paid,90)
    assert.equal(ledger.balance(owner).balance_tokens,100_000_000-206)
    await page.locator('[data-diff]').filter({hasText:'打磨后：第1集交卷正文'}).waitFor()
    await page.waitForTimeout(400)
    assert.equal(polishRequests.length,6)
    assert.equal(ledger.balance(owner).balance_tokens,100_000_000-206)
    await shot(page,'polish-handed')
    console.log('Journey verified: legacy manuscript confirms original, reads/exports, three tiers and separate polish panel; single and whole restore keep old polish version readable; writing completion does not auto polish')
  } finally {
    await host.close()
    await agent.goals.close()
    journal.close()
    index.close()
    ledger.close()
  }
}
