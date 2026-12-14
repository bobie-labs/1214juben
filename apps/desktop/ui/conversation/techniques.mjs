import { dialog, esc, modal } from '../shell/common.mjs'
import { icon } from '../shell/graphics.mjs'

export function howWritten(turn) {
  return (turn.meta?.references ?? []).filter(m=>m.title).map(method=>
    `<details class="method-used">
      <summary>试过的手法　${esc(method.title)}</summary>
      <p>${esc(method.technique)}</p>
      <p>${esc(method.avoid)}</p>
      ${method.check?`<p>${esc(method.check)}</p>`:''}
      <small>${esc(method.source)} · 第 ${esc(method.version)} 版</small>
    </details>`).join('')
}

export function tryTechnique(techniques,hasPrompt,draft,compare) {
  modal('换个写法试试',`<section class="craft">
    <p>这些写法还在试验。挑一种喜欢的感觉，先看一稿再决定。</p>
    <div class="craft-grid">${techniques.map((m,i)=>`<article>
      <div class="tint-${[5,3,1][i]}">
        <h3>${esc(m.title)}</h3><p>${esc(m.example)}</p>
      </div>
      <details><summary>怎么用，什么时候不用</summary>
        <p>${esc(m.technique)}</p><p>${esc(m.avoid)}</p><small>${esc(m.source)} · 第 ${esc(m.version)} 版</small>
      </details>
      <footer><button class="button" data-card="${i}">试写一版 ${icon('arrow')}</button>
        <button data-compare="${i}">同题两版</button></footer>
    </article>`).join('')}</div>
    <small>${hasPrompt?'会带上你刚输入的要求，':'按这部作品的设定试写，'}按实际用量扣积分。示例仅供你阅读，不会送给编剧照写。</small>
    <button data-replay>回看历次试写与反馈</button></section>`)
  dialog.querySelector('[data-replay]').onclick=()=>compare()
  for (const b of dialog.querySelectorAll('[data-compare]')) b.onclick=()=>compare(techniques[Number(b.dataset.compare)])
  for (const b of dialog.querySelectorAll('[data-card]')) b.onclick=()=>{
    const {id,version}=techniques[Number(b.dataset.card)]
    dialog.close()
    draft({id,version})
  }
}
