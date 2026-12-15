import assert from 'node:assert/strict'
import { submission } from '../../apps/research/policy/watch.mjs'
import { notices } from '../../apps/research/policy/notices.mjs'

const at=new Date('2026-12-15T05:00:00Z')
const edition='2026-12-15'
const caseURL='https://www.nrta.gov.cn/col/col114/art/2026/art_ffde1ff68d7d48038fd4838b3b7baba5.html'
const archive={
  last:()=>({instant:at.toISOString(),edition,digest:'fixture'}),
  history:()=>[{edition,instant:at.toISOString(),digest:'fixture',rows:notices('CN',edition)}],
}

const titles=['巷口小卖部','归来的渡船','雨季不开门','陨石落在梨园里','调解员的第七封信','出城以前','故乡的云','院墙上的脚印']
// 热播榜样例实际收录的三期：11-30（仅近30天）、12-09（近7天最早）、12-14（当期）。
const hotHistory=[
  {seen7:2,seen30:2,comparisons:[{windows:[7,30],from:{day:'2026-12-09',rank:4},to:{day:'2026-12-14',rank:1}}]},
  {seen7:1,seen30:1,comparisons:[]},
  {seen7:2,seen30:2,comparisons:[{windows:[7,30],from:{day:'2026-12-09',rank:3},to:{day:'2026-12-14',rank:3}}]},
  {seen7:2,seen30:3,comparisons:[
    {windows:[7],from:{day:'2026-12-09',rank:5},to:{day:'2026-12-14',rank:4}},
    {windows:[30],from:{day:'2026-11-30',rank:6},to:{day:'2026-12-14',rank:4}},
  ]},
  {seen7:2,seen30:3,comparisons:[
    {windows:[7],from:{day:'2026-12-09',rank:2},to:{day:'2026-12-14',rank:5}},
    {windows:[30],from:{day:'2026-11-30',rank:3},to:{day:'2026-12-14',rank:5}},
  ]},
  {seen7:2,seen30:3,comparisons:[
    {windows:[7],from:{day:'2026-12-09',rank:7},to:{day:'2026-12-14',rank:6}},
    {windows:[30],from:{day:'2026-11-30',rank:8},to:{day:'2026-12-14',rank:6}},
  ]},
  {seen7:1,seen30:2,comparisons:[
    {windows:[30],from:{day:'2026-11-30',rank:5},to:{day:'2026-12-14',rank:7}},
  ]},
  {seen7:2,seen30:3,comparisons:[
    {windows:[7],from:{day:'2026-12-09',rank:6},to:{day:'2026-12-14',rank:8}},
    {windows:[30],from:{day:'2026-11-30',rank:7},to:{day:'2026-12-14',rank:8}},
  ]},
]
const china={boards:[
  {id:'hot',day:'2026-12-14',status:'current',name:'漫剧热播榜',scope:'依据观看与互动排序',
    checked:'2026-12-14T05:00:00Z',url:'https://hongguoduanju.com/rank/hot-comic-drama',editions7:2,editions30:3},
  {id:'new',day:'2026-12-14',status:'current',name:'漫剧新剧榜',scope:'依据近期上架与观看排序',
    checked:'2026-12-14T05:00:00Z',url:'https://hongguoduanju.com/rank/new-comic-drama',editions7:1,editions30:1},
],works:titles.map((title,i)=>({
  id:String(i),title,tags:['都市','奇幻'],
  ranks:[
    {board:'hot',rank:i+1,seen7:hotHistory[i].seen7,seen30:hotHistory[i].seen30,comparisons:hotHistory[i].comparisons},
    {board:'new',rank:i+1,seen7:1,seen30:1,comparisons:[]},
  ],
  detail:i<3 ? {url:'https://hongguoduanju.com/',intro:'小卖部只开到雨停。每当店主接过一张旧钞票，街上就多一位早该离开这座城的人。今晚门外站着的，是年轻时的她自己。',episodes:120} : null,
}))}
china.guidance=submission(archive,'CN',at)
const north={boards:[{id:'pine',name:'PineDrama',status:'no_chart',scope:'美国单剧榜待核'}],works:[],
  guidance:submission(archive,'NA',at)}

export const sampleDesk={
  view:()=>({updating:false,markets:[china,north,{boards:[{id:'vertical',name:'Vertical Charts',status:'failed',scope:'英语参考'}],works:[]}]}),
}

export async function exploreMarket(page,shot,click) {
  const input=page.getByLabel('说说你的想法')
  await input.fill('先留着我的想法')
  await click('看市场')
  const desk=page.locator('.market-view')
  await desk.getByText('巷口小卖部',{exact:true}).first().waitFor()
  assert.equal(await desk.getByRole('link',{name:'看原榜'}).getAttribute('href'),china.boards[0].url)
  const history=desk.locator('.rank-history')
  assert.match(await history.textContent(),/近 7 天和 30 天.*2026-12-09 第 4 名 → 2026-12-14 第 1 名.*较 2026-12-09 靠前 3 位/)
  assert.match(await desk.locator('.meaning').first().textContent(),/样本还少，只列实际收录情况/)
  await shot(page,'market')
  const wide=page.viewportSize()
  await page.setViewportSize({...wide,width:640})
  try {
    const narrow=await page.evaluate(()=>{
      const root=document.querySelector('.market-view')
      const dialog=root.closest('dialog')
      const box=root.getBoundingClientRect()
      const inside=el=>{
        const r=el.getBoundingClientRect()
        return r.left>=box.left-1 && r.right<=box.right+1
      }
      const fits=el=>inside(el) && el.scrollWidth<=el.clientWidth+1
      const history=[...root.querySelectorAll('.rank-history p,.rank-history strong,.rank-history em')]
      const buttons=[...root.querySelectorAll('button')].filter(b=>!b.closest('.chart-list'))
      return {
        page:document.documentElement.scrollWidth>window.innerWidth,
        dialog:dialog.scrollWidth>dialog.clientWidth+1,
        root:root.scrollWidth>root.clientWidth+1,
        history:history.filter(el=>!fits(el)).map(el=>el.textContent),
        buttons:buttons.filter(el=>!fits(el)).map(el=>el.textContent.trim()),
      }
    })
    assert.equal(narrow.page,false)
    assert.equal(narrow.dialog,false)
    assert.equal(narrow.root,false)
    assert.deepEqual(narrow.history,[])
    assert.deepEqual(narrow.buttons,[])
    await shot(page,'market-narrow')
  } finally {
    await page.setViewportSize(wide)
  }
  await desk.getByRole('button',{name:'漫剧新剧榜',exact:true}).click()
  assert.deepEqual(await desk.locator('.appearances strong').allTextContents(),['1 / 1 期','1 / 1 期'])
  assert.equal(await desk.locator('.rank-history').count(),0)
  assert.match(await desk.locator('.meaning').first().textContent(),/只列实际收录/)
  assert.doesNotMatch(await desk.locator('.feature-story').innerText(),/两期|新上榜|连续/)
  await desk.getByRole('button',{name:'漫剧热播榜',exact:true}).click()
  await desk.getByText('巷口小卖部',{exact:true}).first().waitFor()
  await click('投稿提醒')
  await desk.getByText(/不能推断全国禁止/).waitFor()
  assert.equal(await desk.getByRole('link',{name:'打开原文'}).getAttribute('href'),china.guidance.cards[0].url)
  await shot(page,'submission')
  await desk.getByRole('button',{name:/红果作品与机构处置/}).click()
  await desk.getByText(/《1\*\*机》/).waitFor()
  assert.match(await desk.locator('.submission .feature-story').innerText(),/《1\*\*机》/)
  assert.equal(await desk.getByRole('link',{name:'打开原文'}).getAttribute('href'),caseURL)
  await shot(page,'submission-case')
  await desk.getByRole('button',{name:/片名和宣推/}).click()
  await desk.getByText(/专项时段/).waitFor()
  await desk.getByRole('button',{name:'北美',exact:true}).click()
  await desk.getByText(/没有可核的当地单剧榜/).waitFor()
  assert.equal(await desk.getByText('巷口小卖部',{exact:true}).count(),0)
  await click('投稿提醒')
  await desk.getByText(/发布日期未列明/).waitFor()
  assert.equal(await desk.getByText(/国家广播电视总局/).count(),0)
  assert.equal(await desk.locator('[data-discuss]').count(),0)
  await click('英语参考')
  assert.equal(await desk.getByText('投稿提醒').count(),0)
  await desk.getByRole('button',{name:'中国',exact:true}).click()
  await click('投稿提醒')
  await click('带回灵感框')
  assert.match(await input.inputValue(),/^先留着我的想法[\s\S]*不能推断全国禁止/)
  await click('看市场')
  await desk.getByRole('button',{name:'中国',exact:true}).click()
  await desk.getByRole('button',{name:/归来的渡船/}).click()
  assert.deepEqual(await desk.locator('.appearances strong').allTextContents(),['1 / 2 期','1 / 3 期'])
  assert.equal(await desk.locator('.rank-history').count(),0)
  assert.match(await desk.locator('.meaning').first().textContent(),/只列实际收录/)
  assert.doesNotMatch(await desk.locator('.feature-story').innerText(),/两期|新上榜|连续/)
  await click('从这个方向聊')
  assert.match(await input.inputValue(),/^先留着我的想法[\s\S]*归来的渡船/)
}
