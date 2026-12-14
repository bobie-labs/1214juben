import { dialog, esc, modal, targetLabel } from '../shell/common.mjs'
import { shelf } from '../bridge/api.mjs'

export async function versions(target, revision, apply) {
  const list = await shelf('history', { target })
  if (!list.length) throw new Error('第一次保存后，这里会留下可恢复的版本。')
  modal('历史版本', `<form>
    <label>${esc(targetLabel(target))}<select name="version">${list.reverse().map((r, i) =>
      `<option value="${i}">第 ${r.base+1} 版${r.base+1 === revision.number ? ' · 当前打开' : ''}${r.restored_from ? '　从第 '+r.restored_from+' 版恢复' : ''}</option>`
    ).join('')}</select></label>
    <pre class="version-text"></pre>
    <p class="muted">恢复后会多存一个版本，原稿仍可找回。</p>
    <p role="alert"></p>
    <button class="button" disabled>恢复这一版</button>
  </form>`)
  const form = dialog.querySelector('form')
  const select = form.elements.version
  const output = form.querySelector('pre')
  const confirm = form.querySelector('button')
  const error = form.querySelector('[role=alert]')
  let request = 0
  async function show() {
    const id = ++request
    const entry = list[select.value]
    confirm.disabled = true
    error.textContent = ''
    output.textContent = '正在读取…'
    try {
      const page = await shelf('lookup', { target, operation:entry.operation })
      if (request !== id) return
      output.textContent = page.text
      confirm.disabled = page.revision.number === revision.number
    } catch (e) {
      if (request !== id) return
      output.textContent = ''
      error.textContent = e.message
    }
  }
  select.onchange = show
  form.onsubmit = e => {
    e.preventDefault()
    if (!confirm.disabled) {
      dialog.close()
      apply(list[select.value].base + 1)
    }
  }
  await show()
}

export function compare(current, proposal, choose) {
  modal('原稿有更新', `<p>另一处先保存了新版本。两份文字都在，请选一份继续编辑。</p>
    <h3>当前已保存</h3><pre class="version-text">${esc(current.text)}</pre>
    <h3>这次的修改</h3><pre class="version-text">${esc(proposal)}</pre>
    <div class="choices"><button class="mini" id="saved">回到已保存的版本</button>
    <button class="mini" id="mine">继续编辑我的修改</button></div>`)
  for (const id of ['saved', 'mine']) {
    dialog.querySelector('#'+id).onclick = () => {
      dialog.close()
      choose(id === 'saved' ? current.text : proposal)
    }
  }
}
