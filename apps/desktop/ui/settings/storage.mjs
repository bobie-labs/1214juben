import { dialog, esc, market, modal, notice } from '../shell/common.mjs'
import { icon } from '../shell/graphics.mjs'
import { shelf } from '../bridge/api.mjs'
import { download } from '../bridge/download.mjs'
import { filename } from '../board/edition.mjs'
import { DRAFT_LIMITS, excerpt, formatGaps, formatNumbers, inspectDrafts } from './drafts.mjs'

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

const mb = bytes => bytes / 1024 ** 2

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
    <div class="store-import">
      <h3>导入第一季散稿</h3>
      <p>其他软件写好的第一季，每集存成一个 UTF-8 文本文件（.txt 或 .md，可带 BOM）。文件名开头写明确集号，例如 <code>1.txt</code>、<code>010.md</code>、<code>第2集 风起.txt</code>；不猜年份、季号或长文里的内部章节。</p>
      <small>一次最多 ${DRAFT_LIMITS.files} 份，单份不超过 ${mb(DRAFT_LIMITS.file)} MiB，合计不超过 ${mb(DRAFT_LIMITS.total)} MiB。确认后才新建一部独立作品并归入第 1 季，每集从第 1 版保存。</small>
      <input type="file" accept=".txt,.md,text/plain,text/markdown" multiple hidden>
      <button class="load-drafts">选择散稿文件 ${icon('arrow')}</button>
      <div class="draft-preview"></div>
    </div>
    <p role="status"></p><div role="alert"></div>
  </section>`)
  const root=dialog.querySelector('.store-tools')
  const find=q=>root.querySelector(q)
  const active=()=>dialog.open && root.isConnected
  const status=find('[role=status]')
  const problem=find('[role=alert]')
  const preview=find('.store-preview')
  const draftsPreview=find('.draft-preview')
  const draftInput=find('.store-import input[type=file]')
  async function perform(wait,action,writing=false,tail=' 如有中断，请先回首页核对副本。') {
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
      problem.textContent=e.message+(writing?tail:'')
    } finally {
      root.inert=false
      if (writing) { close.disabled=false; dialog.oncancel=null }
    }
  }
  function showProblems(problems) {
    const list=document.createElement('ul')
    list.className='store-problems'
    for (const message of problems) {
      const item=document.createElement('li')
      item.textContent=message
      list.append(item)
    }
    problem.replaceChildren(list)
  }
  function showDraftPreview(result) {
    draftsPreview.replaceChildren()
    const form=document.createElement('form')
    const summary=document.createElement('p')
    summary.className='draft-summary'
    summary.textContent='将新建独立作品，归入第 1 季，共 '+result.episodes.length+' 集：第 '+formatNumbers(result.episodes.map(row=>row.episode))+' 集。'
    form.append(summary)
    if (result.missing.length) {
      const gaps=document.createElement('p')
      gaps.className='draft-gaps'
      gaps.textContent='缺号：'+formatGaps(result.missing)+'。可以只导入部分集，之后仍可继续补写。'
      form.append(gaps)
    }
    const list=document.createElement('ol')
    list.className='draft-list'
    for (const row of result.episodes) {
      const item=document.createElement('li')
      const number=document.createElement('b')
      number.textContent='第 '+row.episode+' 集'
      const file=document.createElement('span')
      file.className='draft-file'
      file.textContent=row.name
      const snippet=document.createElement('span')
      snippet.className='draft-snippet'
      snippet.textContent=excerpt(row.text)
      item.append(number,file,snippet)
      list.append(item)
    }
    form.append(list)
    const titleLabel=document.createElement('label')
    titleLabel.textContent='作品名称'
    const title=document.createElement('input')
    title.name='title'
    title.required=true
    title.autocomplete='off'
    title.placeholder='给这部作品起个名字'
    titleLabel.append(title)
    form.append(titleLabel)
    const fieldset=document.createElement('fieldset')
    const legend=document.createElement('legend')
    legend.textContent='想写给哪里的观众？'
    fieldset.append(legend)
    const choice=document.createElement('div')
    choice.className='choice'
    for (const [value,label] of [['CN','中国'],['NA','北美']]) {
      const item=document.createElement('label')
      const radio=document.createElement('input')
      radio.type='radio'
      radio.name='market'
      radio.value=value
      radio.required=true
      item.append(radio,document.createTextNode(label))
      choice.append(item)
    }
    fieldset.append(choice)
    form.append(fieldset)
    const note=document.createElement('p')
    note.className='muted'
    note.textContent='确认后才新建作品，把所选 '+result.episodes.length+' 集同时写入第 1 季第 1 版；不会改动已有作品或备份。'
    form.append(note)
    const actions=document.createElement('div')
    actions.className='draft-actions'
    const cancel=document.createElement('button')
    cancel.type='button'
    cancel.className='draft-cancel'
    cancel.textContent='取消'
    const submit=document.createElement('button')
    submit.className='button'
    submit.textContent='导入为第一季作品'
    actions.append(cancel,submit)
    form.append(actions)
    cancel.onclick=()=>{
      if (root.inert) return
      draftInput.value=''
      draftsPreview.replaceChildren()
      status.textContent=''
      problem.textContent=''
    }
    form.onsubmit=event=>{
      event.preventDefault()
      if (!active() || root.inert) return
      const titleText=title.value.trim()
      if (!titleText) return title.focus()
      const picked=form.querySelector('input[name=market]:checked')
      if (!picked) return form.querySelector('input[name=market]').focus()
      const episodes=result.episodes.map(({episode,text})=>({episode,text}))
      perform('正在新建作品并写入每一集…',async()=>{
        await shelf('import_drafts',{title:titleText,market:picked.value,episodes})
        dialog.close()
        await reload()
        notice('《'+titleText+'》已作为独立作品导入第 1 季，共 '+result.episodes.length+' 集。')
      },true,' 没有自动重试。如有中断，请先回首页核对作品是否已创建。')
    }
    draftsPreview.append(form)
    form.scrollIntoView({block:'nearest'})
  }

  const file=find('.store-restore input[type=file]')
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
  find('.load-drafts').onclick=()=>draftInput.click()
  draftInput.onchange=()=>{
    const chosen=[...draftInput.files]
    draftInput.value=''
    if (!chosen.length) return
    draftsPreview.replaceChildren()
    perform('正在读取散稿并核对文件…',async()=>{
      const result=await inspectDrafts(chosen)
      if (!active()) return
      if (!result.ok) return showProblems(result.problems)
      showDraftPreview(result)
    })
  }

  await perform('正在读取本机作品…',async()=>{
    const books=await shelf('catalog')
    if (!active()) return
    if (!books.length) {
      find('.store-choice').textContent='还没有本机作品，可以先恢复一份备份，或导入第一季散稿。'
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
