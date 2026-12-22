import { app, dialog, events, modal, notice, targetLabel } from '../shell/common.mjs'
import { shelf } from '../bridge/api.mjs'
import { paper } from './paper.mjs'
import { paperText, paperRange } from './selection.mjs'
import { pointer } from '../shell/catalog.mjs'
import { compare, versions } from './versions.mjs'
import { inspiration } from '../conversation/inspiration.mjs'
import { writer } from '../conversation/writer.mjs'
import { findScenes } from './memory.mjs'
import { goalPanel } from './goal.mjs'
import { polishPanel } from './polish.mjs'
import { linkedEdit } from './linked.mjs'
import { deliver } from './delivery.mjs'
import { prepareDraftDependencies } from '../../planning/legacy-core.mjs'
import { storyMap } from './story-map.mjs'

const same = (a,b) => a.season === b.season && a.episode === b.episode && a.document === b.document

export async function edit(book, start, home, resumeGoal = false) {
  let target = start
  let page = await shelf('read', { target })
  let season = target.season ?? book.entries.find(t => t.season)?.season ?? 1
  let busy = false
  let chatDraft = false
  let pending
  let pendingHadLegacy = false
  let field
  const legacyPending = []
  const clearLegacyPending = () => { legacyPending.length = 0 }
  const id = book.project.id
  const at = part => pointer(id, season, part)
  const dirty = () => field.value !== paperText(page.text)
  const $ = selector => app.querySelector(selector)

  const listeners = new AbortController()
  window.addEventListener('beforeunload', e => {
    if (busy || dirty() || pending || chatDraft) { e.preventDefault(); e.returnValue = true }
  }, { signal:listeners.signal })
  window.addEventListener('keydown', e => {
    if (dialog.open || e.isComposing) return
    if (e.key === 'Escape') $('.book-room')?.classList.remove('expanded')
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (!$('#save').disabled) commit()
    }
  }, { signal:listeners.signal })

  function refresh() {
    const changed = dirty()
    $('#state').textContent = busy ? '正在处理…' : pending ? '保存待核对' : changed ? '未保存' :
      page.status === 'saved' ? '已保存 · 第 '+page.revision.number+' 版' : '尚无内容'
    field.readOnly = busy || !!pending
    for (const form of app.querySelectorAll('.writer form,.inspiration form')) {
      const input = form.querySelector('textarea')
      input.disabled = busy || !!pending
      form.inert = input.disabled
    }
    $('#save').disabled = busy || (!pending && (!changed || !field.value.trim()))
    const save = $('#save')
    if (pending) save.textContent = '核对保存'
    else if (save.textContent === '核对保存') save.textContent = target.document === 'inspiration' ? '保存灵感' : '保存'
    if ($('#length')) $('#length').textContent = field.value.replace(/\s/g,'').length.toLocaleString('zh-CN')+' 字'
    const history = $('[data-move="versions"]')
    history.disabled = busy || !!pending || page.status !== 'saved'
    history.hidden = page.status !== 'saved'
  }

  function lockNavigation(locked) {
    for (const button of app.querySelectorAll('#directory button, .menu-open, .idea-room > header button, [data-jump]'))
      button.disabled = locked
  }

  async function perform(fn) {
    if (busy) return
    busy = true
    lockNavigation(true)
    $('#problem').textContent = ''
    refresh()
    try { await fn() }
    catch (e) { $('#problem').textContent = e.message }
    finally {
      busy = false
      if (!listeners.signal.aborted) {
        lockNavigation(false)
        refresh()
      }
    }
  }

  function commit(from) {
    return perform(async () => {
      const request = $('.writer form textarea')?.value
      if (!pending) {
        const data = { target, operation:crypto.randomUUID(), base:page.revision }
        const baseDependencies = field.dataset.dependencies
          ? JSON.parse(field.dataset.dependencies) : []
        const draft = target.document === 'map'
          ? prepareDraftDependencies({
            base:baseDependencies, mapText:field.value, project:id, confirmations:legacyPending,
          })
          : { dependencies:baseDependencies, legacyCount:0 }
        pendingHadLegacy = draft.legacyCount > 0
        pending = from ? ['restore', { ...data, from }] :
          ['save', {
            ...data, text:field.value,
            ...(draft.dependencies.length ? { dependencies:draft.dependencies } : {}),
          }]
      }
      let saved
      try {
        saved = await shelf(...pending)
      } catch (e) {
        if (e.code === 'edited') {
          const [{ text }, current] = await Promise.all([
            shelf('lookup', { target, operation:pending[1].operation }), shelf('read', { target }),
          ])
          pending = undefined
          pendingHadLegacy = false
          compare(current, text, chosen => {
            page = current
            if (chosen === current.text) {
              clearLegacyPending()
              delete field.dataset.dependencies
              render(request)
              return
            }
            // Keep the visible draft, its map doc and pending source guards; only move the save base forward.
            field.value = chosen
            refresh()
          })
          return
        }
        if (e.code === 'stale_inputs' && pendingHadLegacy) {
          pending = undefined
          pendingHadLegacy = false
          throw Object.assign(new Error(
            `${e.message} 有 ${legacyPending.length} 笔未保存的旧作转入需要核对：请在旧作转入页重新预览同一段并确认当前版本，或在故事地图里删除/替换那笔旧稿文字后再保存。草稿仍保留在页面，磁盘地图、历史与正文没有改动。`,
          ), { code:e.code })
        }
        if (e.code && e.code !== 'verify') pending = undefined
        pendingHadLegacy = false
        throw e
      }
      if (saved.status !== 'saved' || saved.receipt?.operation !== pending[1].operation)
        throw new Error('还不能确认保存结果，请再核对一次。')
      const latest = await shelf('read', { target })
      if (saved.revision.number === latest.revision.number &&
          (latest.receipt?.operation !== saved.receipt.operation || latest.text !== saved.text))
        throw new Error('读回的版本和刚提交的内容不一致，已保留输入。')
      pending = undefined
      if (saved.revision.number !== latest.revision.number) {
        page = latest
        render(request)
        notice('已保存，之后又有更新。你刚保存的内容可在历史版本中找到。')
        return
      }
      page = saved
      clearLegacyPending()
      book.entries = [target, ...book.entries.filter(t => !same(t,target))]
      const position = field.selectionStart
      const scroll = field.scrollTop
      render(request)
      if (!from) {
        field.setSelectionRange(position,position)
        field.scrollTop = scroll
      }
      notice(from ? '恢复成功，原稿已留在历史版本里。' : '已保存到这台电脑')
    })
  }

  function leave(next, discard = next) {
    if (busy) return false
    if (pending) { notice('上次保存还没核对，请先点「核对保存」。'); return false }
    if (!dirty() && !chatDraft) return next()
    modal('这几句还没保存', '<p>留在这里可以继续修改。直接离开会放弃未保存的改动。</p><div class="choices"><button id="discard">放弃修改</button><button id="stay" autofocus class="button">继续编辑</button></div>')
    dialog.querySelector('#discard').onclick = () => {
      dialog.close()
      clearLegacyPending()
      discard()
    }
    dialog.querySelector('#stay').onclick = () => dialog.close()
    return false
  }

  async function loadPage(to, reload, keptInput, handoff) {
    if (reload) {
      const bookNow=(await shelf('catalog')).find(b=>b.project.id===id)
      if (!bookNow) throw new Error('没有找到这部作品，请回首页核对。')
      book.entries=bookNow.entries
    }
    const fresh=await shelf('read',{target:to})
    page=fresh
    target=to
    season=target.season ?? season
    render(keptInput, handoff)
    return fresh
  }

  function openPage(to, reload, keptInput, handoff) {
    return perform(() => loadPage(to, reload, keptInput, handoff))
  }

  function go(to, reload=false, handoff=null) {
    if (!reload && same(target,to)) { $('.book-room')?.classList.remove('expanded'); return true }
    // A blocked handoff is dropped; discarding unsaved edits navigates without drafting.
    return leave(() => openPage(to,reload,'',handoff), handoff ? () => openPage(to,reload,'') : undefined)
  }

  function jump(kind) {
    const seasons = kind === 'season'
    const unit = seasons ? '季' : '集'
    const known = [...new Set(book.entries.flatMap(t => {
      if (seasons) return t.season ? [t.season] : []
      return t.season === season && t.episode ? [t.episode] : []
    }))].sort((a,b) => a-b)
    const next = (known.at(-1) ?? 0) + 1
    const following=season+1
    const resume=known.includes(following)
    const shortcut=seasons && following<=4294967295 ? `<button type="button" class="continue-season" data-sequel>
      <strong>${resume?'回到下一季灵感':'创作下一季'} · 第 ${following} 季</strong>
      <span>在同一部作品里，从第 ${season} 季接着聊。</span></button>` : ''
    modal('打开或新建一'+unit, `<form>${shortcut}
      <label>第几${unit}<input name="number" autofocus type="number" required min="1" max="4294967295" value="${next}"></label>
      <p class="muted">${known.length ? '已有第 '+known.slice(0,12).join('、')+(known.length>12?'…':'')+' '+unit+'。' : ''}填写新编号，保存内容后就会出现在目录里。</p>
      <button class="button">打开</button></form>`)
    const form = dialog.querySelector('form')
    if (shortcut) form.querySelector('[data-sequel]').onclick=()=>{
      dialog.close()
      go(pointer(id,following,'inspiration'),true)
    }
    form.onsubmit = e => {
      e.preventDefault()
      dialog.close()
      const n = form.elements.number.valueAsNumber
      const latest = book.entries.find(t => t.season === n)
      go(seasons ? latest ?? pointer(id,n,'inspiration') : at(n))
    }
  }

  function openPolish(level = null) {
    polishPanel({project:id,season},{
      blocked:()=>busy || dirty() || !!pending || $('#text')?.readOnly,
      open:n=>go(at(n),true),
      deliver:()=>deliver(book.project,season),
      initialLevel:level,
    })
  }

  function openGoal() {
    const last = book.entries.reduce((n,t)=>t.season===season ? Math.max(n,t.episode ?? 0) : n,0)
    const next = target.episode && page.status!=='saved' ? target.episode : last+1
    const input = $('.writer form textarea')
    goalPanel({project:id,season},next,input?.value ?? '',{
      blocked:()=>busy || dirty() || !!pending || input?.readOnly,
      exportSeason:()=>deliver(book.project,season),
      openPolish,
      start(text) {
        if (input && input.value===text) {input.value='';chatDraft=false}
      },
      open:n=>go(at(n),true),
    })
  }

  function render(keptInput = '', handoff = null) {
    chatDraft = !!keptInput
    document.title = book.project.title + ' · 漫剧工坊'
    app.innerHTML = paper(book,target,season)
    const room = app.firstElementChild
    field = $('#text')
    field.value = page.text
    field.oninput = refresh
    if (target.document === 'inspiration') {
      inspiration({ root:room, book, season, dirty, open:(to,handoff=null)=>go(to,false,handoff),
        onDraft(value) { if (room.isConnected) chatDraft = value }
      }).catch(() => {
        if (room.isConnected) notice('暂时没能打开对话。可以先把灵感记在这里。')
      })
    } else if (target.document === 'map') {
      storyMap({ root:room, book, season, target, page, field, legacyPending,
        dirty:()=>dirty() || busy || !!pending,
        open:to=>go(to),
        update(saved,keep) {
          page = saved
          book.entries = [target, ...book.entries.filter(t => !same(t,target))]
          render(keep)
        }
      }).catch(() => {
        if (room.isConnected) notice('暂时没能连接编剧。故事地图仍可手写保存。')
      })
    } else {
      writer({ root:room, book, season, target, page, keptInput, dirty:()=>dirty() || busy || !!pending,
        handoff,
        open:part=>go(at(part)),
        onDraft(value) { if (room.isConnected) chatDraft = value },
        update(saved,keep) {
          page = saved
          book.entries = [target, ...book.entries.filter(t => !same(t,target))]
          render(keep)
        }
      }).then(() => { if (room.isConnected) refresh() }).catch(() => {
        if (room.isConnected) notice('暂时没能连接编剧。已保存的正文仍可阅读和修改。')
      })
    }
    $('#save').onclick = () => commit()
    events(room, 'doc', key => go(at(key)))
    events(room, 'ep', n => go(at(Number(n))))
    events(room, 'move', action => {
      if (busy) return
      if (action === 'home') leave(() => {
        listeners.abort()
        app.replaceChildren()
        home()
      })
      if (action === 'board') go(book.entries.find(t => t.season === season && t.episode) ?? at(1))
      if (action === 'map') go(pointer(id, season, 'map'))
      if (action === 'versions') {
        if (dirty()) return notice('请先保存手里的修改，再恢复旧稿。')
        perform(() => versions(target,page.revision,commit,null,field.value))
      }
      if (action === 'season' || action === 'episode') jump(action)
      if (action === 'memory') findScenes(id,season,go,target.episode ?? null)
      if (action === 'linked') {
        const input = $('.writer form textarea')
        if (pending || dirty() || input?.readOnly) return notice('请先保存手里的修改，等这次写作结束。')
        const range = page.status === 'saved' && page.receipt?.operation ? paperRange(field,page.text) : null
        const selection = range && range.end > range.start ? {
          operation: page.receipt.operation, start: range.start, end: range.end,
          quote: page.text.slice(range.start,range.end), where: targetLabel(target),
        } : null
        linkedEdit(id,input?.value ?? '',()=>{
          if (!room.isConnected) return
          if (dirty() || busy || pending || input?.readOnly) return notice('联动操作已结束，请保留手里的文字，重开核对。')
          openPage(target,true,input?.value)
        },selection)
      }
      if (action === 'deliver') {
        if (pending || dirty()) return notice('请先保存手里的修改，再导出正式稿。')
        deliver(book.project,season,target.episode)
      }
      if (action === 'goal') openGoal()
      if (action === 'polish') openPolish()
      if (action === 'menu') room.classList.toggle('expanded')
      if (action === 'next') {
        const last = book.entries.reduce((n,t)=>t.season === season ? Math.max(n,t.episode ?? 0) : n,0)
        go(at(last+1))
      }
    })
    refresh()
    if (busy) lockNavigation(true)
    field.focus({ preventScroll:true })
    $('.episodes [aria-pressed=true]')?.scrollIntoView({block:'nearest'})
    window.scrollTo(0,0)
  }
  render()
  if (resumeGoal === 'polish') openPolish()
  else if (resumeGoal) openGoal()
}
