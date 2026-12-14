import { dialog, esc, modal } from '../shell/common.mjs'
import { icon } from '../shell/graphics.mjs'
import { shelf } from '../bridge/api.mjs'
import { selectEpisodes, assemble, gaps, filename } from './edition.mjs'
import { plainCopy, readingCopy } from './reading-copy.mjs'

function download(name,content,type) {
  const file=new Blob([content],{type:type+';charset=utf-8'})
  const url=URL.createObjectURL(file)
  const button=document.createElement('a')
  button.download=name
  button.href=url
  button.click()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}

export async function deliver({id:project,title},season,episode) {
  modal('导出剧本',`<div class="delivery"><p role="status">正在核对已保存的集数…</p></div>`)
  const box=dialog.querySelector('.delivery')
  const active=()=>box.isConnected && dialog.open
  const controller=new AbortController()
  const {signal}=controller
  dialog.addEventListener('close',()=>{if (!active()) controller.abort()},{once:true})
  try {
    const heads=await shelf('episodes',{project})
    if (!active()) return
    const choices=[
      {label:'第 '+season+' 季',scope:{project,season}},
      {label:'全剧',scope:{project}},
    ]
    if (episode) choices.unshift({label:'第 '+season+' 季 · 第 '+episode+' 集',scope:{project,season,episode}})
    const available=choices.filter(c=>selectEpisodes(heads,c.scope).length)
    if (!available.length) {
      box.textContent='这里还没有保存过分集。写好一集，保存后再来导出。'
      return
    }
    box.innerHTML=`<div class="delivery-cover">
      <small>分集剧本　/　正式稿</small><h3>${esc(title)}</h3>
      <div data-count></div></div>
      <label>收录范围<select>
        ${available.map((c,n)=>`<option value="${n}">${c.label}</option>`).join('')}
      </select></label>
      <details hidden><summary>还有空缺，查看未收录的集数</summary><p></p></details>
      <small>只导出已保存的正文，不带聊天和试稿。另存的副本不会改动作品。</small>
      <div class="formats"><button class="button" data-format="html">保存阅读版 ${icon('arrow')}</button>
        <button class="mini" data-format="txt">存为纯文本</button></div>
      <p role="status"></p>`
    const select=box.querySelector('select')
    const missed=box.querySelector('details')
    const message=box.querySelector('[role=status]')
    const option=()=>available[select.selectedIndex]
    function show() {
      const {scope}=option()
      const list=selectEpisodes(heads,scope)
      const missing=scope.episode ? [] : gaps(list)
      box.querySelector('[data-count]').textContent='已收录 '+list.length+' 集'
      missed.hidden=!missing.length
      missed.open=false
      missed.querySelector('p').textContent=missing.join('、')
      message.textContent='阅读版带可点击目录，能离线阅读和打印。'
    }
    select.onchange=show
    show()
    for(const button of box.querySelectorAll('button')) button.onclick=async()=>{
      const {label,scope}=option()
      const skips=scope.episode ? [] : gaps(selectEpisodes(heads,scope))
      const format=button.dataset.format
      box.inert=true
      message.textContent='核对正文与版本中…'
      try {
        const pages=await assemble(shelf,heads,scope,signal)
        if (!active() || signal.aborted) return
        const name=filename(title,label,format)
        if (format==='html') download(name,readingCopy(title,pages,skips),'text/html')
        else download(name,plainCopy(title,pages,skips),'text/plain')
        message.textContent='已请求下载「'+name+'」。请在下载列表核对。'
      } catch(e) {
        if (active()) message.textContent=e.code==='stale_inputs'?'有新稿保存，请重新打开导出。':e.message
      } finally {box.inert=false}
    }
  } catch(e) {
    if (active()) box.textContent=e.message
  }
}
