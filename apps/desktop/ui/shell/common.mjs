import { icon } from './graphics.mjs'

export const app = document.querySelector('#app')
export const dialog = document.querySelector('dialog')
export const esc = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')

let noticeTimer
export function notice(text) {
  const output = document.querySelector('#notice')
  clearTimeout(noticeTimer)
  output.textContent = text
  noticeTimer = setTimeout(() => { output.textContent = '' }, 3800)
}

export function modal(title, body) {
  if (dialog.open) dialog.close()
  dialog.innerHTML = `<header><h2 id="dialog-title">${esc(title)}</h2>
    <button class="circle" type="button" id="dismiss" aria-label="关闭">${icon('close')}</button></header>${body}`
  dialog.querySelector('#dismiss').onclick = () => dialog.close()
  dialog.showModal()
}

export const market = code => code === 'CN' ? '中国' : '北美'
export const labels = { inspiration:'灵感', brief:'创作简报', summary:'灵感总结', outline:'故事大纲', characters:'全剧人物', world:'世界观', map:'故事地图' }
export function targetLabel(t) {
  if (!t) return '还没动笔'
  return (t.season ? '第 ' + t.season + ' 季 · ' : '') + (t.episode ? '第 ' + t.episode + ' 集' : labels[t.document])
}

export const events = (root, action, handler) => {
  root.addEventListener('click', e => {
    const button = e.target.closest('button[data-' + action + ']')
    if (button && !button.disabled) handler(button.dataset[action], button)
  })
}
