import { app, dialog, events, modal, notice, targetLabel } from '../shell/common.mjs'
import { shelf, saveDraft } from '../bridge/api.mjs'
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
import { mapDraft } from './map-draft.mjs'
import { storyMap } from './story-map.mjs'

const same = (a,b) => a.season === b.season && a.episode === b.episode && a.document === b.document

export async function edit(book, start, home, resumeGoal = false) {
  let target = start
  let page = await shelf('read', { target })
  let season = target.season ?? book.entries.find(t => t.season)?.season ?? 1
  let busy = false
  let chatDraft = false
  let pending
  let field
  let map
  const id = book.project.id
  const at = part => pointer(id, season, part)
  const dirty = () => map ? map.dirty : field.value !== paperText(page.text)
  const locked = () => busy || Boolean(pending)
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
    if (map) $('#story-map-root').inert = locked()
    else field.readOnly = locked()
    for (const form of app.querySelectorAll('.writer form,.inspiration form')) {
      const input = form.querySelector('textarea')
      input.disabled = busy || !!pending
      form.inert = input.disabled
    }
    const save = $('#save')
    save.disabled = busy || (!pending && (!!map?.turn || !changed || (!map && !field.value.trim())))
    save.title = map?.turn ? '请在前提候选中选择采用这版，或取消候选。' : ''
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

  function clearProblem() {
    $('#problem').textContent = ''
  }

  function showProblem(message) {
    const box = $('#problem')
    box.textContent = ''
    if (!message) return
    const text = document.createElement('span')
    text.textContent = message
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'mini'
    close.setAttribute('aria-label', '关闭错误提示')
    close.textContent = '关闭'
    close.onclick = clearProblem
    box.append(text, close)
  }

  async function perform(fn) {
    if (busy) return
    busy = true
    lockNavigation(true)
    refresh()
    try { await fn() }
    catch (e) { showProblem(e.message) }
    finally {
      busy = false
      if (!listeners.signal.aborted) {
        lockNavigation(false)
        refresh()
      }
    }
  }

  function commit(from) {
    if (!from && map?.turn) return
    return perform(async () => {
      const request = $('.writer form textarea')?.value
      if (!pending) {
        const common = { target, operation:crypto.randomUUID(), base:page.revision }
        if (from) pending = { action:'restore', data:{ ...common, from }, legacyCount:0 }
        else {
          const draft = map ? map.submission() : { text:field.value, dependencies:[], legacyCount:0 }
          pending = {
            action:'save',
            data:{ ...common, text:draft.text,
              ...(draft.dependencies.length ? { dependencies:draft.dependencies } : {}),
              ...(draft.legacyCount > 0 ? { legacyCount:draft.legacyCount } : {}) },
            legacyCount:draft.legacyCount,
          }
        }
      }
      const attempt = pending
      let saved
      try {
        saved = await saveDraft({ action:attempt.action, ...attempt.data })
      } catch (e) {
        // 主链结论说原稿有更新才开对照；界面不再按错误码名单判断。
        if (e.disposition?.needsConflictCompare) {
          const [{ text }, current] = await Promise.all([
            shelf('lookup', { target, operation:attempt.data.operation }), shelf('read', { target }),
          ])
          showProblem(e.message)
          compare(current, text, choice => {
            if (choice === 'mine' && map)
              map.keepAgainst(current, attempt.action === 'restore' ? text : undefined)
            clearProblem()
            pending = undefined
            page = current
            if (choice === 'saved' || map) render(request, null, choice === 'mine')
            else {
              field.value = text
              refresh()
            }
          })
          return
        }
        // 主链说有旧作转入笔数才显示旧作转入指引，笔数与指引都由主链给；界面不再按错误码自拼。
        if (e.disposition?.legacyCount > 0) {
          pending = undefined
          const notice = e.disposition.notice
          throw Object.assign(new Error(notice
            ? `${e.message} 旧作转入 ${e.disposition.legacyCount} 笔：${notice}`
            : e.message), { code:e.code })
        }
        // 只有主链明确说这次没留下待核对时才清入口；没有结论就不推断，这次可能已经写入。
        if (e.disposition && !e.disposition.pending) pending = undefined
        throw e
      }
      const state = saved.readback?.state
      if (state !== 'confirmed' && state !== 'superseded')
        throw new Error('还不能确认保存结果，请再核对一次。')
      pending = undefined
      if (state === 'superseded') {
        page = saved.readback.current
        render(request)
        notice('已保存，之后又有更新。你刚保存的内容可在历史版本中找到。')
        return
      }
      const { readback, ...record } = saved
      page = record
      book.entries = [target, ...book.entries.filter(t => !same(t,target))]
      const position = field?.selectionStart
      const scroll = field?.scrollTop
      render(request)
      if (field && attempt.action === 'save') {
        field.setSelectionRange(position,position)
        field.scrollTop = scroll
      }
      notice(attempt.action === 'restore' ? '恢复成功，原稿已留在历史版本里。' : '已保存到这台电脑')
    })
  }

  function leave(next, discard = next) {
    if (busy) return false
    if (pending) { notice('上次保存还没核对，请先点「核对保存」。'); return false }
    if (!dirty() && !chatDraft) return next()
    modal('这几句还没保存', '<p>留在这里可以继续修改。直接离开会放弃未保存的改动。</p><div class="choices"><button id="discard">放弃修改</button><button id="stay" autofocus class="button">继续编辑</button></div>')
    dialog.querySelector('#discard').onclick = () => {
      dialog.close()
      discard()
    }
    dialog.querySelector('#stay').onclick = () => dialog.close()
    return false
  }

  async function loadPage(to, reload, keptInput, handoff) {
    if (reload) {
      const bookNow=(await shelf('catalog')).find(b=>b.project.id===id)
      if (!bookNow) throw new Error('没有找到这部作品，请回首页核对。')
      if (bookNow.damaged) throw new Error('这部作品的清单损坏，无法打开，请回首页核对。')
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
      blocked:()=>locked() || dirty(),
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

  function render(keptInput = '', handoff = null, keepMap = false) {
    chatDraft = !!keptInput
    document.title = book.project.title + ' · 漫剧工坊'
    app.innerHTML = paper(book,target,season)
    const room = app.firstElementChild
    field = $('#text')
    map = target.document === 'map' ? (keepMap ? map : mapDraft(id, page)) : null
    if (field) {
      field.value = page.text
      field.oninput = refresh
    }
    if (target.document === 'inspiration') {
      inspiration({ root:room, book, season, dirty, open:(to,handoff=null)=>go(to,false,handoff),
        onDraft(value) { if (room.isConnected) chatDraft = value }
      }).catch(() => {
        if (room.isConnected) showProblem('暂时没能打开对话。可以先把灵感记在这里。')
      })
    } else if (target.document === 'map') {
      storyMap({ root:room, book, season, page, draft:map, locked, perform, changed:refresh,
        dirty:()=>dirty() || locked(),
        update(saved,keep) {
          page = saved
          book.entries = [target, ...book.entries.filter(t => !same(t,target))]
          render(keep)
        }
      }).catch(() => {
        if (room.isConnected) showProblem('暂时没能连接编剧。故事地图仍可手写保存。')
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
        if (room.isConnected) showProblem('暂时没能连接编剧。已保存的正文仍可阅读和修改。')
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
        perform(() => versions(target,page.revision,commit,null,map ? page.text : field.value))
      }
      if (action === 'season' || action === 'episode') jump(action)
      if (action === 'memory') findScenes(id,season,go,target.episode ?? null)
      if (action === 'linked') {
        const input = $('.writer form textarea')
        if (pending || dirty() || input?.readOnly) return notice('请先保存手里的修改，等这次写作结束。')
        const range = field && page.status === 'saved' && page.receipt?.operation ? paperRange(field,page.text) : null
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
    field?.focus({ preventScroll:true })
    $('.episodes [aria-pressed=true]')?.scrollIntoView({block:'nearest'})
    window.scrollTo(0,0)
  }
  render()
  if (resumeGoal === 'polish') openPolish()
  else if (resumeGoal) openGoal()
}
