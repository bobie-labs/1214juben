import { app, dialog, esc, events, modal, notice } from './common.mjs'
import { shelf } from '../bridge/api.mjs'
import { goal as goalRequest } from '../bridge/assistant.mjs'
import { icon } from './graphics.mjs'
import { marketDesk } from './market.mjs'
import { library } from './library.mjs'
import { edit } from '../board/editor.mjs'
import { credits } from '../bridge/assistant.mjs'
import { wallet } from '../settings/credits.mjs'
import { activationProjection } from '../settings/activation-core.mjs'
import { updates } from '../settings/updates.mjs'
import { storage } from '../settings/storage.mjs'

const filters = { query: '', region: '', section: 'home' }
let activation = activationProjection()

async function home() {
  app.setAttribute('aria-busy', 'true')
  try {
    const [books, plans] = await Promise.all([
      shelf('catalog'),
      // Progress is optional; a missing or broken assistant must not hide local books.
      goalRequest({ action: 'progress' }).catch(() => []),
    ])
    library(books, filters, open, create, Array.isArray(plans) ? plans : [], activation)
  } catch (e) {
    app.innerHTML = `<section class="failure"><h1>作品库暂时打不开</h1>
      <p>${esc(e.message)}</p><button class="button" id="again">重新读取</button></section>`
    app.querySelector('#again').onclick = home
  } finally {
    app.removeAttribute('aria-busy')
  }
}
async function open(book, target, resumeGoal = false, resumeKind = 'write') {
  if (app.inert) return
  app.inert = true
  try {
    await edit(book, target, home, resumeGoal ? (resumeKind==='polish' ? 'polish' : true) : false)
  } catch (e) {
    notice(e.message)
  } finally {
    app.inert = false
    app.querySelector('#text')?.focus({ preventScroll:true })
  }
}
function create() {
  modal('新建作品', `
    <form id="create">
      <label>作品名称<input name="title" placeholder="给故事起个名字" autocomplete="off" required autofocus></label>
      <fieldset><legend>想写给哪里的观众？</legend>
        <div class="choice">
          <label><input type="radio" name="market" value="CN" required>中国</label>
          <label><input type="radio" name="market" value="NA">北美</label>
        </div>
      </fieldset>
      <p class="muted">题材、人物和集数，进来慢慢聊。</p>
      <p role="alert"></p>
      <button class="button">开始创作 ${icon('arrow')}</button>
    </form>`)
  const form = dialog.querySelector('form')
  form.onsubmit = async event => {
    event.preventDefault()
    const title = form.elements.title.value.trim()
    if (!title) return form.elements.title.focus()
    const submit = form.querySelector('button')
    if (submit.disabled) return
    submit.disabled = true
    const dismiss = dialog.querySelector('#dismiss')
    dismiss.disabled = true
    dialog.oncancel = e => e.preventDefault()
    try {
      const project = await shelf('create', { title, market: form.elements.market.value })
      dialog.close()
      Object.assign(filters, { query: '', region: '', section: 'home' })
      const book = { project, entries: [] }
      await edit(book, { project: project.id, season: 1, document: 'inspiration' }, home)
    } catch (e) {
      if (!dialog.open) { await home(); notice(e.message) }
      else form.querySelector('[role=alert]').textContent = e.message
    } finally {
      dialog.oncancel = null
      submit.disabled = false
      dismiss.disabled = false
    }
  }
}

events(document, 'guide', key => {
  if (key==='market') return marketDesk(filters.region)
  if (key === 'wallet') return wallet()
  if (key === 'update') return updates()
  if (key === 'storage') return storage(async()=>{
    Object.assign(filters, { query: '', region: '', section: 'home' })
    await home()
  })
  modal('从第一句话开始', '<p>新建作品，取个名字，选好市场。先记下最想看到的一场戏，也可以直接打开稿纸。</p><p>在作品里切换人物、大纲和剧本。保存后，点「历史版本」可以找回旧稿。</p><p>按 Ctrl / ⌘ + K 找作品。编辑时按 Ctrl / ⌘ + S 保存。</p>')
})
document.addEventListener('keydown', e => {
  if (dialog.open || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k') return
  const search = document.querySelector('#search')
  if (search) { e.preventDefault(); search.focus(); search.select() }
})
async function boot() {
  try { activation = activationProjection(await credits()) }
  catch { activation = activationProjection() }
  await home()
}
boot()
