import { modal, dialog, targetLabel, esc } from '../shell/common.mjs'
import { linked } from '../bridge/assistant.mjs'
import { amount } from '../settings/credits.mjs'
import { highlight } from './difference.mjs'

const states={
  proposed:'提议已备好，原稿未动',applied:'整组已保存',restored:'已撤回这次联动',
  unchanged:'没有收到需要联动的改动',failed:'这次没有改动原稿',
  stale:'作品已有新版，请重新核对',interrupted:'上次中断，请查看最近用量',running:'编剧正在对照各页',
}

export function linkedEdit(project,draft,onSaved) {
  modal('联动改稿','<section class="linked"></section>')
  const box=dialog.querySelector('.linked')
  let busy=false, cancel, changed=false
  const active=()=>box.isConnected && dialog.open
  const $=key=>box.querySelector(key)
  const alert=text=>{if(active()) $('[role=alert]').textContent=text}
  dialog.addEventListener('close',()=>{
    cancel?.abort()
    if (changed) onSaved()
  },{once:true})
  function mount(html) {
    box.innerHTML=html+'<p role="alert"></p>'
    dialog.scrollTop=0
  }
  async function run(work) {
    if (busy || !active()) return
    busy=true
    const old=Array.from(box.querySelectorAll('button,input,textarea')).filter(n=>!n.disabled)
    for(const n of old) n.disabled=true
    alert('')
    try { await work() }
    catch (error) {
      alert(error.name==='AbortError'?'已请求停止，已发出的部分仍计用量。稍后可以重开查看。':error.message)
    } finally {
      for(const n of old) n.disabled=false
      busy=false
    }
  }

  function compose(prompt='',filter='',previous=false) {
    mount(`<form><label>这次决定改什么？
      <textarea rows="4" maxlength="8000" required placeholder="把父亲留下的票号从 17 改成 71，保留 17 路公交。"></textarea></label>
      <label>只看含这个词的页（可留空）<input maxlength="120" placeholder="留空会检查整部作品"></label>
      <p class="muted">对照全剧人物、世界观、各季灵感总结、大纲和分集。保留原始灵感和简报。可以先看提议，再决定是否采用。</p>
      ${previous?'<small>开始新提议后，整组撤回只保留最近一次。各页旧稿仍在历史版本里。</small>':''}
      <button class="button">查看涉及范围 · 免费</button></form><div class="scope"></div>`)
    const input=$('textarea'),query=$('input'),info=$('.scope')
    input.value=prompt
    query.value=filter
    input.focus()
    $('form').oninput=()=>{info.replaceChildren();alert('');$('form .button').hidden=false}
    $('form').onsubmit=e=>{
      e.preventDefault()
      const question=input.value.trim(),keyword=query.value.trim()
      if (!question) return alert('用一句话说说你确定要改的事。')
      run(async()=>{
        info.textContent='正在找最新的原稿…'
        const scope=await linked({project,action:'scope',query:keyword})
        if (!active()) return
        if (!scope.selected) {info.textContent='没找到可核对的稿件。可以换个词再找。';return}
        info.innerHTML=`<div class="link-total"><strong>${scope.selected} / ${scope.total} 页</strong>
          <p>${keyword?'只送含这个词的整页。另有 '+(scope.total-scope.selected)+' 页未送审。':''}共 ${scope.requests} 次模型请求，按实际用量扣积分。</p>
          <button class="button">请编剧先给提议</button></div>`
        $('form .button').hidden=true
        const operation=crypto.randomUUID()
        $('div.scope button').onclick=()=>run(async()=>{
          cancel=new AbortController()
          info.innerHTML='<p>正在逐页核对，暂不改稿…</p><button class="mini">停止</button>'
          $('div.scope button').onclick=()=>cancel.abort()
          const view=await linked({project,operation,prompt:question,action:'propose',query:keyword,basis:scope.basis},cancel.signal)
          if(active()) display(view)
        }).finally(()=>{cancel=null;if (info.isConnected){info.replaceChildren();$('form .button').hidden=false}})
      })
    }
  }
  function display(view) {
    if (view.state==='stopped') return compose(view.prompt || draft)
    if (view.state==='idle') return compose(draft)
    const {state,scope,usage,operation,changes=[],message}=view
    const action=state==='proposed'?'apply':state==='applied'?'undo':null
    mount(`<div class="link-total"><strong>${states[state]}</strong>
      <p>${esc(view.prompt)}</p><small>${scope?'核对范围 '+scope.selected+' / '+scope.total+' 页　':''}
      ${usage?'已扣 '+amount(usage.paid)+' 积分'+(usage.pending?' · 用量待核':''):'用量待核'}</small></div>
      ${message?'<p>'+esc(message)+'</p>':''}
      <div class="link-diffs"></div>
      <div class="choices"><button data-new>${state==='running'?'查看进度':'新的改动'}</button>${action?`<button class="button" data-apply>${action==='apply'?'整组采用':'撤回这组改动'} · ${changes.length} 页</button>`:''}</div>`)
    for(const {target,excerpts} of changes) {
      const row=document.createElement('section')
      row.innerHTML='<h3>'+esc(targetLabel(target))+'</h3>'
      for(const edit of excerpts) {
        const line=document.createElement('p'),note=document.createElement('small')
        highlight(line,edit.before,edit.after)
        note.textContent=edit.reason
        row.append(line,note)
      }
      $('.link-diffs').append(row)
    }
    $('[data-new]').onclick=()=>state==='running'?run(refresh):compose(draft || (['stale','interrupted','failed'].includes(state)?view.prompt:''),'',action!==null)
    if (action) $('[data-apply]').onclick=()=>run(async()=>{
      try {
        const next=await linked({project,operation,action})
        if (active()) display(next)
      } finally {
        if (active()) changed=true
        else onSaved()
      }
    })
  }
  mount('<p>正在读取这部作品的改动…</p>')
  async function refresh() {
    const view=await linked({project,action:'status'})
    if (active()) display(view)
  }
  run(refresh)
}
