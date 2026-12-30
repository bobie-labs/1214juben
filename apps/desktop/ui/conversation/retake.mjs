import { dialog, esc, modal, notice } from '../shell/common.mjs'

export function anotherTake(page,{start,end},submit) {
  const selected=page.text.slice(start,end).trim()
  if (!selected) return notice('先在稿纸上选中想换掉的句子，再点「选段另写」。')
  modal('选段另写',`<form class="retake">
    <div>换掉这一段</div>
    <blockquote>${esc(selected)}</blockquote>
    <label>这次想让谁做什么？
      <textarea required rows="3" maxlength="1600" placeholder="比如，只拍等在门外的阿陶。他看不见屋里发生的事。"></textarea>
    </label>
    <p class="muted">编剧会读已有设定和前后文，不看这里选中的原句。试写会调用模型，采用后才改原稿。</p>
    <button class="button" disabled>另写这段</button>
  </form>`)
  const form=dialog.querySelector('.retake')
  const text=form.querySelector('textarea')
  text.oninput=()=>{form.querySelector('button').disabled=!text.value.trim()}
  form.onsubmit=e=>{
    e.preventDefault()
    if (!text.value.trim()) return
    dialog.close()
    submit({cut:{start,end},prompt:text.value.trim()})
  }
  text.focus()
}
