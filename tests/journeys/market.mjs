import assert from 'node:assert/strict'

const china={boards:[{id:'hot',day:'2026-12-14',status:'current',name:'漫剧热播榜',scope:'依据观看与互动排序',
  checked:'2026-12-14T05:00:00Z',url:'https://hongguoduanju.com/rank/hot-comic-drama',editions7:2,editions30:3}],
  works:['巷口小卖部','归来的渡船','雨季不开门','陨石落在梨园里','调解员的第七封信','出城以前','故乡的云','院墙上的脚印'].map((title,i)=>({
    id:String(i),title,tags:['都市','奇幻'],ranks:[{board:'hot',rank:i+1,seen7:1,seen30:2}],
    detail:i<3 ? {url:'https://hongguoduanju.com/',intro:'小卖部只开到雨停。每当店主接过一张旧钞票，街上就多一位早该离开这座城的人。今晚门外站着的，是年轻时的她自己。',episodes:120} : null,
  }))}
const north={boards:[{id:'pine',name:'PineDrama',status:'no_chart',scope:'美国单剧榜待核'}],works:[]}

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
  await shot(page,'market')
  await desk.getByRole('button',{name:'北美',exact:true}).click()
  await desk.getByText(/没有可核的当地单剧榜/).waitFor()
  assert.equal(await desk.getByText('巷口小卖部',{exact:true}).count(),0)
  await desk.getByRole('button',{name:'中国',exact:true}).click()
  await desk.getByRole('button',{name:/归来的渡船/}).click()
  await click('从这个方向聊')
  assert.match(await input.inputValue(),/^先留着我的想法[\s\S]*归来的渡船/)
}
