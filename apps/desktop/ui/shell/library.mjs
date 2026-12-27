import { app, esc, events, market, targetLabel } from './common.mjs'
import { counts, selectBooks, destination, pointer, resumeCards, progressTitle, damagedBooks } from './catalog.mjs'
import { brand, dots, icon, motif } from './graphics.mjs'

const sections = [
  ['home','home','作品首页'],['all','books','全部作品'],['inspiration','chat','创作灵感'],
  ['characters','people','全剧人物'],['world','world','世界观'],['map','outline','故事地图'],['outline','outline','故事大纲'],['episodes','film','分集剧本'],
]
const date = ms => new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(ms)
const projectTitle = book => esc(book.project.title)
const total = book => book.entries.filter(t => t.episode).length
const focus = t => t?.episode ? '第 ' + t.episode + ' 集' : targetLabel(t).split(' · ').at(-1)

function status(books) {
  const n = counts(books)
  const items = [['全部作品',n.works,'部'],['中国市场',n.cn,'部'],['北美市场',n.na,'部'],['已存灵感',n.ideas,'篇'],['故事大纲',n.plans,'篇'],['分集剧本',n.episodes,'集']]
  return `<section class="strip"><div class="local"><small>存储位置</small><b>当前电脑</b></div>
    ${items.map(([label,value,unit],i) => `<div class="stat hue-${i}"><b>${label}</b><span>${value} ${unit}</span></div>`).join('')}</section>`
}
function cover(book, index) {
  const count = total(book)
  const entry = book.entries[0]
  const badge = entry?.season ? '第 ' + entry.season + ' 季' : market(book.project.market)
  return `<button class="cover tint-${index}" data-project="${book.project.id}" title="${projectTitle(book)}">
    <span class="cover-name">${projectTitle(book)}</span><span class="open-arrow">${icon('arrow')}</span>
    ${motif(index)}
    <span class="cover-foot"><span class="numbers"><span class="sr">${count} 集</span>${dots(count)}
      <span class="small-badge">${badge}</span></span>
      <span>${count ? '已写集数' : '尚无正文'} · ${market(book.project.market)}市场</span></span>
    </button>`
}
function goalCard(book, plan, index) {
  const total = plan.onlyPolish ? (plan.total ?? plan.end-plan.start+1) : plan.end-plan.start+1
  const count = plan.onlyPolish ? (plan.finishedItems ?? 0) : plan.saved+plan.skipped
  const step = progressTitle(plan)
  const action = plan.onlyPolish
    ? (['paused','interrupted'].includes(plan.state) ? '继续打磨' : plan.state==='done' ? '查看打磨' : '看打磨进度')
    : (['paused','interrupted'].includes(plan.state) ? '继续写作' : plan.state==='done' ? '查看交稿' : '看写作进度')
  return `<article><span class="task-icon ${index>1?'simple':''}">${icon('film')}</span>
    <div><h3>${projectTitle(book)}</h3><p><strong>${step}</strong><br>第 ${plan.season} 季 · 本次 ${count} / ${total} 集</p>
    <button class="mini" data-goal="${book.project.id}" data-season="${plan.season}" data-kind="${plan.onlyPolish?'polish':'write'}"
      aria-label="${action} · ${projectTitle(book)} 第 ${plan.season} 季">${action}</button></div>
    </article>`
}
const PAGE = 4
function resumeCard({book, plan, entry}, i) {
  if (plan) return goalCard(book, plan, i)
  const t = entry
  return `<article><span class="task-icon ${i>1?'simple':''}">${icon(t.episode ? 'film' : 'pencil')}</span>
    <div><h3>${projectTitle(book)}</h3><p>${targetLabel(t)}<br>${date(book.updated_ms)} 保存</p>
    <button class="mini" data-project="${book.project.id}">${t.episode?'接着写':'打开'+focus(t)}</button></div>
    </article>`
}
function resumeRange(cards, page) {
  const start = page * PAGE
  const end = Math.min(cards.length, start + PAGE)
  return `${end - start === 1 ? '第 ' + end : '第 ' + (start + 1) + '–' + end} 条 · 共 ${cards.length} 条`
}
function resume(cards, page = 0) {
  const body = cards.slice(page * PAGE, page * PAGE + PAGE).map(resumeCard).join('')
  const pager = cards.length > PAGE ? `<footer class="resume-pager">
    <span class="resume-range" aria-live="polite">${resumeRange(cards, page)}</span>
    <div><button type="button" class="mini" data-resume="prev" ${page ? '' : 'disabled'}>上一组</button>
    <button type="button" class="mini" data-resume="next" ${(page + 1) * PAGE < cards.length ? '' : 'disabled'}>下一组</button></div>
  </footer>` : ''
  return `<aside class="resume paper"><header><h2>继续<span>创作</span></h2><b class="badge">${cards.length}</b></header>
    <p class="muted">${cards.some(card=>card.plan) ? '正在写的委托和上次保存的位置' : '回到上次保存的位置'}</p>
    ${cards.length ? `<div class="resume-list">${body}</div>` : '<p class="nothing">保存第一段灵感后，就能从这里接着写。</p>'}${pager}</aside>`
}
function table(books) {
  return `<section class="list paper"><header><h2>作品<span>列表</span></h2><span class="live">${books.length} 部</span></header>
    <div class="row columns"><span>作品名称</span><span>目标市场</span><span>已写集数</span><span>最近保存</span></div>
    ${books.map(book => `<button class="row" data-project="${book.project.id}">
      <strong>${projectTitle(book)}</strong><span>${market(book.project.market)}</span><span>${total(book)}</span>
      <span>${date(book.updated_ms)}</span></button>`).join('')}</section>`
}
function damagedSection(list) {
  if (!list.length) return ''
  return `<section class="damaged paper"><header><h2>无法打开的作品</h2><span class="live">${list.length} 部</span></header>
    ${list.map(book => `<div class="damaged-row" data-damaged="${book.project.id}">
      <strong>清单损坏暂时无法打开</strong><span>${esc(book.code ?? '')}</span></div>`).join('')}</section>`
}
function empty() {
  return `<section class="first"><div class="first-art" aria-hidden="true">${[1,4,0].map(i=>`<div class="tint-${i}">${motif(i)}</div>`).join('')}</div>
    <h2>你最想看到<span>哪一场戏？</span></h2>
    <p>从一个名字开始。故事还没想好也没关系。</p>
    <button class="button" data-create>${icon('add')}新建第一部作品</button></section>`
}

export function library(books, filters, open, create, plans = [], activation = { label:'激活状态未知' }) {
  document.title = '我的作品 · 漫剧工坊'
  app.innerHTML = `<div class="desk">
    <nav>${brand}<div class="menu">${sections.map(([id, glyph, title]) =>
      `<button data-section="${id}" title="${title}">${icon(glyph)}<span>${title}</span></button>`).join('')}</div>
      <div class="utility"><button data-guide="market" title="市场情报">${icon('chart')}<span>市场情报</span></button>
      <button data-guide="storage">${icon('monitor')}<span>本机存储</span></button>
      <button data-guide="help">${icon('help')}<span>使用帮助</span></button></div>
    </nav>
    <div class="canvas">
      <div class="topbar">
        <label class="search">${icon('search')}<input id="search" aria-label="搜索作品" type="search" placeholder="搜索作品…" value="${esc(filters.query)}">
        <kbd>${/Mac/.test(navigator.platform)?'⌘':'Ctrl '}K</kbd></label>
        <button class="profile" data-guide="wallet" aria-label="积分与兑换"><span>本机作者<small>${esc(activation.label)} · 积分与兑换</small></span><b>作</b></button>
        <button class="button" data-guide="update">检查更新</button>
      </div>
      <header class="heading"><div><div class="eyebrow">创作工作台　·　AI 漫剧</div><h1></h1><p class="scope"></p></div>
      <div class="controls"><div class="segmented">${[['','全部市场'],['CN','中国'],['NA','北美']].map(([id,t])=>`<button data-region="${id}">${t}</button>`).join('')}</div>
        <button class="button" data-create>${icon('add')}新建作品</button></div></header>
      <div id="results"></div></div></div>`

  const desk = app.querySelector('.desk')
  let page = 0
  let cards = []
  const draw = () => {
    page = 0
    const items = selectBooks(books, filters)
    cards = resumeCards(items, plans)
    const dashboard = filters.section === 'home'
    const title = dashboard ? '我的作品' : sections.find(s => s[0] === filters.section)[2]
    desk.querySelector('h1').innerHTML = title.slice(0,2) + '<span>' + title.slice(2) + '</span>'
    desk.querySelector('.scope').textContent = items.length + ' 部作品 · ' + counts(items).episodes + ' 集剧本'
    for (const b of desk.querySelectorAll('[data-region],[data-section]')) {
      const [field] = Object.keys(b.dataset)
      b.setAttribute('aria-pressed', String(filters[field] === b.dataset[field]))
    }
    const showCards = dashboard && items.length
    const body = showCards ? `<div class="split"><div><header class="subhead">
      <h2>最近<span>作品</span></h2><button data-section="all">查看全部 ${icon('arrow')}</button></header>
      <div class="covers">${items.slice(0,6).map(cover).join('')}</div>${table(items)}</div>${resume(cards, page)}</div>`
      : items.length ? table(items) : books.length ? `<section class="zero paper"><h2>没有符合条件的作品</h2>
      <p>可以换个名字搜索，或回到作品首页。</p><button class="button" data-reset>查看全部作品</button></section>` : empty()
    desk.querySelector('#results').innerHTML = (books.length&&dashboard ? status(books) : '') + body
      + (dashboard ? damagedSection(damagedBooks(books)) : '')
  }
  desk.querySelector('#search').oninput = e => { filters.query = e.target.value; draw() }
  events(desk, 'region', region => { filters.region = region; draw() })
  events(desk, 'section', section => { filters.section = section; draw() })
  events(desk, 'reset', () => {
    Object.assign(filters, { query: '', region: '', section: 'home' })
    desk.querySelector('#search').value = ''
    draw()
  })
  events(desk, 'resume', direction => {
    const pages = Math.ceil(cards.length / PAGE)
    const next = Math.min(pages - 1, Math.max(0, page + (direction === 'next' ? 1 : -1)))
    if (next === page) return
    page = next
    const aside = desk.querySelector('.resume')
    const list = aside.querySelector('.resume-list')
    list.innerHTML = cards.slice(page * PAGE, page * PAGE + PAGE).map(resumeCard).join('')
    aside.querySelector('.resume-range').textContent = resumeRange(cards, page)
    aside.querySelector('[data-resume="prev"]').disabled = page === 0
    aside.querySelector('[data-resume="next"]').disabled = page === pages - 1
    const first = list.querySelector('article')
    first?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    first?.querySelector('button')?.focus({ preventScroll: true })
  })
  events(desk, 'create', create)
  events(desk, 'project', id => {
    const book = books.find(b => b.project.id === id)
    open(book, destination(book, filters.section))
  })
  events(desk, 'goal', (id, button) => {
    const book = books.find(b => b.project.id === id)
    const season = Number(button.dataset.season)
    if (!book || !season) return
    const target = book.entries.find(t => t.season === season) ?? pointer(book.project.id, season, 'inspiration')
    open(book, target, true, button.dataset.kind ?? 'write')
  })
  draw()
}
