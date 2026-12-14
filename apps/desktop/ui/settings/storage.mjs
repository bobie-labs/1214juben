import { dialog, esc, market, modal, notice } from '../shell/common.mjs'
import { icon } from '../shell/graphics.mjs'
import { shelf } from '../bridge/api.mjs'
import { download } from '../bridge/download.mjs'
import { filename } from '../board/edition.mjs'

function bookName({project,entries,updated_ms}) {
  const episodes=entries.filter(e=>e.episode).length
  return [project.title,market(project.market),episodes+' 集',
    new Date(updated_ms).toLocaleString('zh-CN'),project.id.slice(0,6)].join(' · ')
}

async function readFile(file) {
  if (file.size>64*1024**2) throw new Error('本机版暂时只能打开 64 MiB 以内的作品备份。')
  const bytes=await file.arrayBuffer()
  try {
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  } catch(e) {
    if (!(e instanceof SyntaxError || e instanceof TypeError)) throw e
    throw new Error('无法读出这份备份，请选择工坊保存的 .juben 文件。')
  }
}

export async function storage(reload) {
  modal('本机存储',`<section class="store-tools">
    <div class="store-card">
      <span>${icon('books')} 作品备份</span>
      <h3>连同旧稿一起带走</h3>
      <p>含这部作品已保存的灵感、设定、各季正文与历史版本。不含聊天、候选稿、运行任务和积分。</p>
    </div>
    <div class="store-choice"></div>
    <small>文件未加密，请妥善保管。只想给别人看正文，请在稿纸上点「导出剧本」。</small>
    <div class="store-restore">
      <h3>从备份恢复</h3>
      <p>先在本机核对内容。确认后另建一份，原作品不动。</p>
      <input type="file" accept=".juben" hidden>
      <button class="load-book">选择备份文件 ${icon('arrow')}</button>
      <div class="store-preview"></div>
    </div>
    <p role="status"></p><p role="alert"></p>
  </section>`)
  const root=dialog.querySelector('.store-tools')
  const find=q=>root.querySelector(q)
  const active=()=>dialog.open && root.isConnected
  const status=find('[role=status]')
  const problem=find('[role=alert]')
  const preview=find('.store-preview')
  async function perform(wait,action,writing=false) {
    if (!active() || root.inert) return
    const close=dialog.querySelector('#dismiss')
    if (writing) {
      close.disabled=true
      dialog.oncancel=event=>event.preventDefault()
    }
    root.inert=true
    status.textContent=wait
    problem.textContent=''
    try {
      const message=await action()
      if (active()) status.textContent=message??''
    } catch(e) {
      status.textContent=''
      problem.textContent=e.message+(writing?' 如有中断，请先回首页核对副本。':'')
    } finally {
      root.inert=false
      if (writing) { close.disabled=false; dialog.oncancel=null }
    }
  }

  const file=find('input[type=file]')
  find('.load-book').onclick=()=>file.click()
  file.onchange=()=>{
    const chosen=file.files[0]
    if (!chosen) return
    file.value=''
    preview.replaceChildren()
    perform('正在核对作品和每一版正文…',async()=>{
      const backup=await readFile(chosen)
      const info=await shelf('inspect_backup',{backup})
      if (!active()) return
      preview.innerHTML=`<form>
        <p>《${esc(info.title)}》 · ${market(info.market)} · ${info.episodes} 集 · 共 ${info.versions} 次保存</p>
        <label>副本名称<input name="copy" required></label>
        <button class="button">恢复为新作品 ${icon('arrow')}</button>
      </form>`
      const form=find('form')
      form.elements.copy.value=info.title+'（副本）'
      form.onsubmit=e=>{
        e.preventDefault()
        const title=form.elements.copy.value.trim()
        if (!title) return form.elements.copy.focus()
        perform('正在恢复旧稿并核对版本…',async()=>{
          await shelf('import_copy',{title,backup})
          dialog.close()
          await reload()
          notice('《'+title+'》已恢复为独立副本。')
        },true)
      }
      form.scrollIntoView({block:'nearest'})
    })
  }

  await perform('正在读取本机作品…',async()=>{
    const books=await shelf('catalog')
    if (!active()) return
    if (!books.length) {
      find('.store-choice').textContent='还没有本机作品，可以先恢复一份备份。'
      return
    }
    find('.store-choice').innerHTML=`<label>要备份的作品<select>
      ${books.map(book=>`<option value="${esc(book.project.id)}">${esc(bookName(book))}</option>`).join('')}
    </select></label><button class="button save-book">下载作品备份 ${icon('arrow')}</button>`
    find('.save-book').onclick=()=>perform('核对历史版本中…',async()=>{
      const {project}=books[find('select').selectedIndex]
      const backup=await shelf('backup',{project:project.id})
      if (!active()) return
      const name=filename(project.title,'作品备份','juben')
      download(name,JSON.stringify(backup),'application/json')
      return '已请求下载「'+name+'」。请在下载列表核对。'
    })
  })
}
