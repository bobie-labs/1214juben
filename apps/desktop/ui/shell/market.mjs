import { dialog, modal, esc } from './common.mjs'
import { icon } from './graphics.mjs'
import { research } from '../bridge/assistant.mjs'

const labels=['中国','北美','英语参考']
const blank={
  no_chart:'这个页面没有可核的当地单剧榜。',
  unchecked:'还没有查到这一期。',
  stale:'上次的榜单已经过期。',
  clock_mismatch:'电脑时间与上次记录不符。',
  failed:'这次没能读到榜单。',
  edition_reversed:'来源退回到较早的榜期。',
}
const source=(url,label)=>/^https:\/\//.test(url) ?
  `<a href="${esc(url)}" target="_blank" rel="noreferrer noopener">${esc(label)} ${icon('arrow')}</a>` : ''
const date=instant=>new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
  .format(new Date(instant))
const windowLabel=windows=>`近 ${windows.join(' 天和 ')} 天`
const rankChange=(from,to)=>{
  const shift=from.rank-to.rank
  return shift>0?`较 ${from.day} 靠前 ${shift} 位`:shift<0?`较 ${from.day} 靠后 ${-shift} 位`:`与 ${from.day} 名次相同`
}

function list(sample,board,chosen) {
  const rows=sample.works.flatMap(work=>work.ranks.filter(r=>r.board===board.id)
    .map(rank=>({work,rank}))).sort((a,b)=>a.rank.rank-b.rank.rank)
  const active=rows.find(row=>row.work.id===chosen) ?? rows[0]
  const items=rows.map(({work,rank})=>`<button type="button" data-work="${esc(work.id)}" aria-pressed="${active.work===work}">
      <span>${String(rank.rank).padStart(2,'0')}</span><strong>${esc(work.title)}</strong>${icon('arrow')}</button>`)
  return {items:items.join(''),active}
}

function describe(sample,board,active,canDiscuss) {
  if (!active) return `<div class="quiet-market"><h3>${blank[board.status] ?? '暂无单剧资料'}</h3>
    <p>${esc(board.scope)}</p>${source(board.url,'查看来源')}<p>仍可以和编剧聊新故事。</p></div>`
  const {work,rank}=active
  const {detail}=work
  const others=work.ranks.filter(r=>r.board!==board.id).map(r=>{
    const label=sample.boards.find(b=>b.id===r.board)?.name
    return esc(label)+' 第 '+r.rank+' 名'
  })
  const history=(rank.comparisons ?? []).map(({windows,from,to})=>`<p><span>${esc(windowLabel(windows))}</span><strong>${esc(from.day)} 第 ${from.rank} 名 → ${esc(to.day)} 第 ${to.rank} 名</strong><em>${esc(rankChange(from,to))}</em></p>`).join('')
  return `<div class="feature-story">
    <div class="story-heading"><div class="story-label">${esc(board.day)}　/　${esc(board.name)}　·　第 ${rank.rank} 名</div>
      <h3>${esc(work.title)}</h3><div>${esc(work.tags?.join(' · ') || '')}${detail?'　'+detail.episodes+' 集':''}</div></div>
    <div class="story-copy">
      ${detail?`<p class="intro-label">平台简介　${source(detail.url,'原文')}</p><p>${esc(detail.intro)}</p>`:
        '<p>这里有榜单记录，剧情还没有核实。</p>'}
      <div class="appearances">
        <div>近 7 天<strong>${rank.seen7} / ${board.editions7} 期</strong></div>
        <div>近 30 天<strong>${rank.seen30} / ${board.editions30} 期</strong></div>
      </div>
      ${history?`<div class="rank-history">${history}</div>`:''}
      <p class="meaning">上榜期数 / 实际收录期数。${board.editions7<7?'样本还少，只列实际收录情况。':''}</p>
      ${others.length?`<p class="meaning">同时上榜　${others.join(' · ')}</p>`:''}
      ${canDiscuss && rank.rank<=3?`<button class="button" data-topic>从这个方向聊 ${icon('arrow')}</button>`:''}
    </div></div>`
}

function submissionView({cards,problem,watch},item,canBring) {
  if (problem) return `<p role="alert">${esc(problem)}</p>`
  const n=cards[item]
  const pending=watch?.pending.map(p=>`<p>${esc(p.published ?? '日期待核')}　${source(p.url,p.title)}</p>`).join('')
  const fresh=watch?.stale ? '今天的公告还没有核到。' :
    watch?.problem ? '本次没能读取首页。' :
    watch?.partial ? '有原文暂未核对，请稍后检查。' :
    pending ? '发现新线索，内容待核。' : '本次抽查未发现新的相关标题。'
  const report=watch?`<aside class="notice-scan">
    <strong>广电总局首页抽查</strong>　${fresh} ${source(watch.url,'去官网')}
    ${pending || ''}</aside>`:''
  if (!n) return '<div class="quiet-market">还没有核读过本地区资料，请先看平台原文。</div>'+report
  const dates=[n.published?n.published+' 发布':'发布日期未列明',
    n.until?`专项时段 ${n.from} 至 ${n.until}`:n.from?n.from+' 施行':'',
    '核读于 '+n.checked].filter(Boolean)
  return `<div class="chart-meta"><span>按发布对象核对范围，投前再看原文</span></div>
    <div class="chart-columns submission">
      <div><div class="chart-list">${cards.map((c,i)=>`<button type="button" data-card="${i}" aria-pressed="${i===item}">
        <span>${String(i+1).padStart(2,'0')}</span><strong>${esc(c.scope)}${c.warning?' · 待核':''}</strong>${icon('arrow')}</button>`).join('')}</div>
        ${report}</div>
      <article class="feature-story"><div class="story-heading">
        <div class="story-label">${esc(n.scope)}</div><h3>${esc(n.subject)}</h3>
        <div>${esc(n.issuer)}</div></div>
        <div class="story-copy">
          ${n.warning?`<p role="alert">${esc(n.warning)}。请打开原文核实。</p>`:
            `<p>${esc(n.text)}</p><p><b>可以这样做　</b>${esc(n.action)}</p>`}
          <div class="basis">${source(n.url,'打开原文')}${n.matched?'今日正文比对一致':''}</div>
          <p class="meaning">${dates.map(esc).join(' · ')}</p>
          ${canBring&&!n.warning?`<button class="button" data-discuss>带回灵感框 ${icon('arrow')}</button>`:''}
        </div></article>
    </div>`
}

export function marketDesk(region='CN',draft) {
  modal('市场情报',`<section class="market-view">
    <div class="market-tools"><div class="segmented">${labels.map((label,i)=>`<button data-market="${i}">${label}</button>`).join('')}</div>
    <button data-update>检查更新</button></div>
    <p role="status">正在查看本机资料…</p><div class="rankings"></div>
    </section>`)
  const root=dialog.querySelector('.market-view')
  const panel=root.querySelector('.rankings')
  const update=root.querySelector('[data-update]')
  const progress=root.querySelector('[role=status]')
  const valid=()=>dialog.open && root.isConnected
  const selected=Number(region==='NA')
  let regionIndex=selected,index=0,chosen,data,timer,card=0
  function draw() {
    for (const b of root.querySelectorAll('[data-market]')) b.setAttribute('aria-pressed',Number(b.dataset.market)===regionIndex)
    if (!data?.markets) return
    const sample=data.markets[regionIndex]
    const {guidance}=sample
    const nav=`<div class="chart-nav">${sample.boards.map((b,i)=>`<button data-chart="${i}" aria-pressed="${i===index}">${esc(b.name)}</button>`).join('')}
      ${guidance?`<button data-chart="-1" aria-pressed="${index===-1}">投稿提醒</button>`:''}</div>`
    if (index===-1 && guidance) {
      const at=guidance.watch?.checked
      progress.textContent=data.updating?'正在检查更新…':(at?'上次检查 '+date(at):'人工核读记录')+'　·　查看不发模型请求'
      panel.innerHTML=nav+submissionView(guidance,card,!!draft && selected===regionIndex)
      const discuss=panel.querySelector('[data-discuss]')
      if (discuss) discuss.onclick=()=>{
        const n=guidance.cards[card]
        dialog.close()
        draft(`请帮我结合故事看一眼这条投稿提醒（${n.issuer}，${n.scope}，核读于 ${n.checked}）。${n.text} 有关的地方请给我保留情绪效果的改法。没有依据就说待核，先别改稿。`)
      }
      return
    }
    const board=sample.boards[index]
    const {items,active}=list(sample,board,chosen)
    const last=board.checked?'上次检查 '+date(board.checked):'还没核过'
    progress.textContent=data.problem ?? (data.updating?'正在更新，先看本机已有资料…':last+'　·　只查看公开资料，不发模型请求')
    panel.innerHTML=`${nav}
      <div class="chart-meta"><span>${esc(board.scope)}${board.day?'　·　'+esc(board.day):''}</span>${source(board.url,'看原榜')}</div>
      <div class="chart-columns">${items?`<div class="chart-list">${items}</div>`:''}
      ${describe(sample,board,active,!!draft && selected===regionIndex)}</div>`
    const topic=panel.querySelector('[data-topic]')
    if (topic) topic.onclick=()=>{
      dialog.close()
      draft('参考'+board.day+'的'+board.name+'第'+active.rank.rank+'名《'+active.work.title+'》。从现有资料看，观众可能在期待什么？请帮我换一组人物和处境，聊个原创开场。')
    }
  }
  root.addEventListener('click',e=>{
    const b=e.target.closest('button')
    if (!b) return
    if (b.hasAttribute('data-market')) {regionIndex=Number(b.dataset.market);index=0;chosen=null;card=0}
    else if (b.hasAttribute('data-card')) card=Number(b.dataset.card)
    else if (b.hasAttribute('data-chart')) {index=Number(b.dataset.chart);chosen=null}
    else if (b.hasAttribute('data-work')) chosen=b.dataset.work
    else return
    const scroll=panel.querySelector('.chart-list')?.scrollTop
    draw()
    if (b.hasAttribute('data-card')) panel.querySelector('[data-card][aria-pressed=true]').focus({preventScroll:true})
    if (chosen) {
      const list=panel.querySelector('.chart-list')
      list.scrollTop=scroll
      list.querySelector('[aria-pressed=true]').focus({preventScroll:true})
    }
  })
  async function read(force=false) {
    if (!valid()) return
    update.disabled=true
    try {
      const next=await research(force)
      if (!valid()) return
      update.disabled=!!next.updating
      if (next.updating) timer=setTimeout(read,1600)
      if (data?.updating && next.updating) return
      data=next
      if (!data.markets) {
        panel.replaceChildren()
        progress.textContent=data.problem ?? '市场资料暂未连接。'
        return
      }
      draw()
    } catch {
      if (!valid()) return
      progress.textContent='暂时没有连上市场资料。可以重查，或先聊自己的想法。'
      update.disabled=false
    }
  }
  update.onclick=()=>read(true)
  dialog.addEventListener('close',()=>clearTimeout(timer),{once:true})
  draw()
  read()
}
