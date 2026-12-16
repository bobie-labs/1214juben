import { esc, labels, market, targetLabel } from '../shell/common.mjs'
import { brand, icon, motif } from '../shell/graphics.mjs'

import { docs } from '../shell/catalog.mjs'

export function paper(book, target, season) {
  const { title, market:region } = book.project
  const idea = target.document === 'inspiration'
  const back = `<button data-move="home" class="back">${icon('back')}作品首页</button>`
  const info = `<span id="state" role="status"></span>
    <button data-move="versions" class="history">${icon('clock')}历史版本</button>`
  const status = '<p role="alert" id="problem"></p>'
  const titleTag = `<strong class="book-name" title="${esc(title)}">${esc(title)}</strong>`
  if (idea) return `<div class="idea-room">
    <header>${back}${titleTag}<button class="mini" data-move="map">搭故事骨架 ${icon('arrow')}</button><button class="mini" data-move="board">进入稿纸 ${icon('arrow')}</button></header>
    <div class="idea-body">
      <div class="spark tint-0">${motif(4)}</div>
      <div class="eyebrow">${market(region)}市场　·　第 ${season} 季</div>
      <h1>聊聊<span>《${esc(title)}》</span></h1>
      <p>你脑海里最先浮现的，是一个人，还是一场戏？<br>随便写几句，没想好的地方可以留白。</p>
      <section class="paper">
        <textarea id="text" aria-label="创作灵感" placeholder="我想写一个故事……"></textarea>
        <footer>${info}<button class="button" id="save">保存灵感 ${icon('ok')}</button></footer>
      </section>${status}
    </div></div>`

  const active = part => String(part === (target.document ?? target.episode))
  const link = (key, glyph) => `<button data-doc="${key}" aria-pressed="${active(key)}">${icon(glyph)}${labels[key]}</button>`
  const episodes = book.entries.filter(t => t.season === season && t.episode).map(t => t.episode)
  if (target.episode && !episodes.includes(target.episode)) episodes.push(target.episode)
  if (!episodes.length) episodes.push(1)
  const nav = `<nav id="directory">
    ${brand}${back}<h2>${esc(title)}</h2><p class="eyebrow">${market(region)}市场</p>
    ${link('world','world')}${link('characters','people')}${link('map','outline')}
    <button data-move="memory">${icon('search')}查前文</button>
    <button data-move="linked">${icon('pencil')}联动改稿</button>
    <button data-move="goal">${icon('film')}连续写作</button>
    <button data-move="polish">${icon('pencil')}打磨</button>
    <button data-move="deliver">${icon('export')}导出剧本</button>
    <button data-move="season" class="season">第 ${season} 季 <span>切换季</span></button>
    ${docs.map((key,i)=>link(key,['chat','idea','books','outline'][i])).join('')}
    <header><strong>分集剧本</strong><button data-move="episode" aria-label="打开指定集">跳到…</button></header>
    <div class="episodes">${episodes.sort((a,b)=>a-b).map(num=>`<button data-ep="${num}" aria-pressed="${active(num)}">
    ${icon('film')}第 ${num} 集</button>`).join('')}</div>
    <button data-move="next">${icon('add')}写下一集</button></nav>`
  const mapPage = target.document === 'map'
  return `<div class="book-room">${nav}<section class="paper sheet">
    <header><button class="circle menu-open" data-move="menu" aria-label="展开作品目录" aria-controls="directory">${icon('menu')}</button>
      ${titleTag}<span class="info">${info}</span>
      <button id="save" class="button">${icon('save')}保存</button></header>
    ${status}
    ${mapPage ? `<div class="writing map-writing"><div class="eyebrow">全剧资料</div>
      <h1>${targetLabel(target)}</h1><div id="story-map-root"></div>
      <textarea id="text" aria-label="${targetLabel(target)}" hidden></textarea></div>` :
    `<div class="writing"><div class="eyebrow">${target.episode?'分集剧本':target.season?'本季资料':'全剧资料'}</div>
      <h1>${targetLabel(target)}</h1>
      <textarea id="text" aria-label="${targetLabel(target)}" placeholder="从这里开始写…"></textarea>
      <footer><span id="length"></span><span>Ctrl / ⌘ + S 保存</span></footer></div>`}
    </section></div>`
}
