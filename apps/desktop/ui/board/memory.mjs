import { dialog, esc, modal } from '../shell/common.mjs'
import { remember } from '../bridge/assistant.mjs'

const place = p => '第 '+p.season+' 季 · 第 '+p.episode+' 集'
function entry(p,i) {
  const details = p.note ? `<details><summary>场记 · ${esc(p.note.recap)}</summary>
    ${p.note.facts.map(f=>`<p><strong>${esc(f.about)}${f.alias?'（'+esc(f.alias)+'）':''}</strong>　${esc(f.knowledge)}</p>
    <blockquote>第 ${f.line} 行　${esc(f.quote)}</blockquote>`).join('')}</details>` : ''
  return `<article><button class="source" data-index="${i}">
    <span>${place(p)} · 第 ${p.line} 行</span>
    <small>${p.exact?'原文':p.via?'场记提到「'+esc(p.via)+'」':'相关'} · 第 ${p.revision} 版 ↗</small>
    <span>${esc(p.text)}</span></button>${details}</article>`
}

export function findScenes(project, season, open) {
  modal('查前文',`<section class="recall">
    <form><label>在全剧正文和场记中搜索
      <input type="search" autofocus maxlength="240" placeholder="人名、物件，或一句对白"></label>
      <button class="button">查找</button></form>
    <p role="status"></p><div class="matches"></div><div class="arrange"></div>
    <p role="alert"></p></section>`)
  const box = dialog.querySelector('.recall')
  const $ = selector => box.querySelector(selector)
  const search = $('input')
  const status = $('[role=status]')
  const warning = $('[role=alert]')
  const area = $('.arrange')
  const results = $('.matches')
  let running = false
  async function show(work) {
    if (running) return
    running = true
    warning.textContent = ''
    search.disabled = $('form button').disabled = true
    status.textContent = work ? '正在整理场记，不会改动正文…' : '正在核对当前版本…'
    results.replaceChildren()
    area.replaceChildren()
    try {
      if (work) {
        const answer = await remember({project,season,operation:crypto.randomUUID(),operations:work.map(p=>p.operation)})
        if (answer.status!=='written') warning.textContent = answer.message ||
          '本次没有更新场记。原稿未改动，请核对积分与最新稿件。'
      }
      const {hits,total,organized,work:batch} = await remember({project,season,query:search.value.trim()})
      if (!box.isConnected) return
      status.textContent = total ? `全剧 ${total} 集 · 已整理 ${organized} 集场记`+
        (hits.length ? ' · 点原文打开对应一集' : ' · 没找到，试试更短的词') : '写完第一集就能来这里找原句了。'
      results.innerHTML = hits.map(entry).join('')
      for (const b of results.querySelectorAll('button')) b.onclick = ()=>{
        const p = hits[b.dataset.index]
        dialog.close()
        open({project,season:p.season,episode:p.episode})
      }
      if (batch.length) {
        area.innerHTML = `<p>场记会标出人物知道的事和伏笔，供续写参考。可以对照原句检查。</p>
          <small>${batch.map(place).join('、')}</small>
          <button class="button">整理这 ${batch.length} 集 · 消耗积分</button>`
        area.querySelector('button').onclick = ()=>show(batch)
      }
    } catch (e) {
      status.textContent = '这次没能核实前文。'
      warning.textContent = e instanceof TypeError ? '请检查连接，重新打开后核对。' : e.message
    } finally {
      running = false
      search.disabled = $('form button').disabled = false
      if (!work && box.isConnected) search.focus()
    }
  }
  $('form').onsubmit = e=>{e.preventDefault();show()}
  show()
}
