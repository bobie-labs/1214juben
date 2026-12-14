import { esc } from '../shell/common.mjs'

const counts={plays:'播放',likes:'点赞',comments:'评论'}
const digits=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2})

export function perHundred({likes,comments}) {
  if (likes==null || likes===0 || comments==null) return '暂时算不出'
  const ratio=comments*100/likes
  return (ratio>0 && ratio<0.01?'不足 0.01':digits.format(ratio))+' 条'
}

function side(v,i) {
  const num=n=>n==null?'未填':digits.format(n)
  return `<section class="results tint-${i?5:1}"><strong>${i?'B':'A'} 稿</strong>
    <dl>${Object.entries(counts).map(([field,name])=>`<div><dt>${name}</dt><dd>${num(v[field])}</dd></div>`).join('')}</dl>
    <span>每 100 个赞对应的评论　<b>${perHundred(v)}</b></span>
    ${v.note?`<p>${esc(v.note)}</p>`:''}</section>`
}

export function audience(notes) {
  const recent=notes.length-1
  return `<div class="responses">
    <header><strong>观众反应${notes.length?' · '+notes.length:''}</strong>
      <button class="mini" data-note>记一次反馈</button></header>
    ${notes.length?notes.map((note,i)=>`<details ${i===recent?'open':''}>
      <summary>${esc(note.platform)} · 发布后 ${note.hours} 小时　<small>${new Date(note.created).toLocaleString('zh-CN')} 记录</small></summary>
      <div class="results-pair">${note.variants.map(side).join('')}</div>
      ${note.next?`<p><b>下次试试　</b>${esc(note.next)}</p>`:''}
    </details>`).reverse().join(''):''}
    <small>${notes.length?'手动记录。评论可能在说剧情、画面或配乐。每百赞评论只反映互动，不代表收益。':'有播放、点赞或评论时再记。只保存在这台电脑，不调用模型。'}</small>
  </div>`
}

export function reportForm() {
  return `<form class="watch">
    <h3>观众记住了哪一刻？</h3>
    <small>一条记录用同一个平台和时长。只知道一份就只填那份，没看到的数字请留空。</small>
    <div class="observation"><label>平台或来源<input name="platform" required maxlength="60" placeholder="例如，红果"></label>
      <label>发布后经过几小时<input type="number" min="1" step="1" name="hours" required placeholder="例如，24"></label></div>
    <div class="results-pair">${['A','B'].map((name,i)=>`<section class="results tint-${i?5:1}">
      <strong>${name} 稿</strong>
      <div class="figures">${Object.entries(counts).map(([field,label])=>`<label>${label}
        <input type="number" min="0" step="1" name="${name}-${field}" aria-label="${name} 稿${label}" placeholder="未知"></label>`).join('')}</div>
      <label>观众怎么说？<textarea rows="2" maxlength="600" name="${name}-note" aria-label="${name} 稿评论要点" placeholder="哪句话让人想追？是在夸画面吗？"></textarea></label>
    </section>`).join('')}</div>
    <label>下次想验证什么？<textarea rows="2" maxlength="600" name="next" placeholder="比如保留反转，换回同一首配乐再看。"></textarea></label>
    <div class="choices"><button type="button" class="mini" data-cancel>返回两稿</button><button class="button">存下这次反馈</button></div>
  </form>`
}

export function reportData(form) {
  const values=new FormData(form)
  const read=key=>values.get(key).trim()
  const number=key=>read(key)===''?null:Number(read(key))
  const variant=letter=>({
    ...Object.fromEntries(Object.keys(counts).map(k=>[k,number(letter+'-'+k)])),
    note:read(letter+'-note'),
  })
  return {platform:read('platform'),hours:number('hours'),variants:['A','B'].map(variant),next:read('next')}
}
