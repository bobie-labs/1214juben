import { shelf, saveDraft } from '../bridge/api.mjs'
import { room } from '../bridge/assistant.mjs'
import { esc, notice } from '../shell/common.mjs'
import { setEntryDependencies } from '../../planning/story-map-core.mjs'
import {
  addEntryReference, analyzeImpact, decideReference, entryLabel, manuscriptLabel,
  referenceLabel, removeEntryReference,
} from '../../planning/impact-core.mjs'

const targetKey = target => JSON.stringify(target ?? {})

function depText(reference, doc) {
  const number = reference?.revision?.number
  return `${referenceLabel(reference, doc)} · 引用第 ${number ?? '?'} 次修订`
}

function matchText(match, doc) {
  const current = match.currentRevision == null ? '条目已移除' : `当前第 ${match.currentRevision} 次修订`
  return `${match.label} · 引用第 ${match.refRevision ?? '?'} 次修订（${current}）`
}

export function impactView({
  host, book, season, page, getDoc, setDoc,
}) {
  const project = book.project.id
  const state = { manuscripts:[], candidates:[], sourceId:null, loading:true, error:'' }
  host.innerHTML = `<div class="impact-view">
    <header class="impact-head">
      <div><h3>改纲影响与明确引用</h3>
        <p class="muted">只核对已登记的明确引用和条目归属；未登记的隐含依赖不会靠字面相似或临时推断补齐，也不会自动改写任何文稿。</p></div>
      <button type="button" class="mini" id="impact-refresh">重新核对</button>
    </header>
    <p id="impact-error" class="map-warning" role="alert"></p>
    <section id="impact-summary" class="impact-summary" aria-live="polite"></section>
    <section id="impact-refs" class="impact-refs"></section>
    <section id="impact-report" class="impact-report"></section>
  </div>`

  const errorNode = host.querySelector('#impact-error')
  const summaryNode = host.querySelector('#impact-summary')
  const refsNode = host.querySelector('#impact-refs')
  const reportNode = host.querySelector('#impact-report')

  let request = 0
  async function collect() {
    const id = ++request
    state.loading = true
    state.error = ''
    errorNode.textContent = ''
    summaryNode.textContent = '正在读取正式稿和候选…'
    reportNode.replaceChildren()
    let manuscripts, episodes, session
    try {
      [manuscripts, episodes, session] = await Promise.all([
        shelf('manuscripts', { project }),
        shelf('episodes', { project }),
        room({ project, season, part:'map' }),
      ])
    } catch (error) {
      if (id !== request) return
      state.loading = false
      state.error = error?.message || String(error)
      render()
      return
    }
    if (id !== request) return
    const seen = new Map()
    for (const change of [...episodes, ...manuscripts]) {
      if (!change?.target || change.project_version == null) continue
      const key = targetKey(change.target)
      const prev = seen.get(key)
      if (!prev || (change.base + 1) > (prev.base + 1)) seen.set(key, change)
    }
    state.manuscripts = [...seen.values()].map(change => ({
      target:change.target, operation:change.operation, revision:change.base + 1,
      references:change.references ?? [], label:manuscriptLabel(change.target),
    }))
    state.candidates = (session.turns ?? []).filter(turn =>
      turn.state === 'written' && (turn.planReferences?.length ||
        turn.dependencies?.some(dep => dep?.target?.entry))
    ).map(turn => ({
      operation:turn.operation, kind:turn.kind, target:turn.target,
      references:turn.planReferences ?? turn.dependencies ?? [],
      label:`候选：${(turn.prompt ?? turn.kind ?? '').slice(0, 30)}`,
    }))
    state.loading = false
    const doc = getDoc()
    if (!state.sourceId || !doc.entries.some(entry => entry.id === state.sourceId))
      state.sourceId = doc.entries[0]?.id ?? null
    render()
  }

  function reportNow() {
    if (state.error) return null
    try {
      return analyzeImpact({
        project, season, beforeText:page.text, afterDoc:getDoc(),
        manuscripts:state.manuscripts, candidates:state.candidates,
      })
    } catch (error) {
      state.error = error.message
      return null
    }
  }

  function showError() {
    errorNode.textContent = state.error
    summaryNode.textContent = '这次没能核对改纲影响：' + state.error
    reportNode.replaceChildren()
  }

  function renderRefs(doc) {
    const entries = [...doc.entries].sort((a, b) => entryLabel(a).localeCompare(entryLabel(b), 'zh-CN'))
    if (!entries.length) {
      refsNode.innerHTML = '<p class="muted">故事地图还没有条目。先写下前提、结构、篇章或集纲，再登记明确引用。</p>'
      return
    }
    if (!state.sourceId || !entries.some(entry => entry.id === state.sourceId)) state.sourceId = entries[0].id
    const source = entries.find(entry => entry.id === state.sourceId)
    const options = (selected, exclude) => entries.filter(entry => entry.id !== exclude)
      .map(entry => `<option value="${esc(entry.id)}"${entry.id === selected ? ' selected' : ''}>${esc(entryLabel(entry))}</option>`)
      .join('')
    const deps = source.dependencies.length
      ? source.dependencies.map((dep, index) =>
        `<li>${esc(depText(dep, doc))}
          <button type="button" class="mini" data-impact-remove="${index}">删去引用</button></li>`).join('')
      : '<li class="muted">还没有登记的明确引用。</li>'
    refsNode.innerHTML = `<div class="impact-refs-head">
        <h4>条目明确引用</h4><small>手写也能登记；改动这里的引用会修改故事地图草稿，保存后才生效。</small>
      </div>
      <div class="impact-ref-add">
        <label>哪个条目引用<select id="impact-source">${options(source.id, null)}</select></label>
        <label>依据条目<select id="impact-target">${options('', source.id)}</select></label>
        <button type="button" class="mini" id="impact-add-ref">添加明确引用</button>
      </div>
      <p class="muted">当前：${esc(entryLabel(source))} · 第 ${source.revision} 次修订</p>
      <ul class="impact-ref-list" data-impact-deps>${deps}</ul>`
  }

  function render() {
    const doc = getDoc()
    renderRefs(doc)
    if (state.loading) {
      summaryNode.textContent = '正在读取正式稿和候选…'
      reportNode.replaceChildren()
      return
    }
    if (state.error) {
      showError()
      return
    }
    errorNode.textContent = ''
    const report = reportNow()
    if (!report) { showError(); return }
    const { counts, changes, titleOnlyChanges, affected, scenes, affectedManuscripts,
      affectedCandidates, staleManuscripts, staleEntries, stale, after } = report
    summaryNode.innerHTML = `<p data-impact-counts="1"><strong>改纲影响：</strong>
      实质改动 ${counts.changed} 项 · 受影响计划 ${counts.affected} 项 · 相关场次 ${counts.scenes} 项 ·
      正式稿 ${counts.manuscripts} 份 · 候选 ${counts.candidates} 个 · 待处理依据差异 ${counts.stale} 条</p>
      ${counts.changed || counts.titleOnly
        ? ''
        : '<p class="muted" data-impact-clean="1">草稿与已保存版本一致，没有待采用的改纲变化。</p>'}
      <p class="muted">改纲、换序或恢复前先看这里；提示只作核对，不会锁住编辑，也不会自动重排其他篇或自动重写正文。</p>`
    const section = (name, title, body) =>
      `<section class="impact-section" data-impact-section="${name}"><h4>${title}</h4>${body}</section>`
    const changedHtml = changes.length
      ? `<ul>${changes.map(change => {
        const kind = change.kind === 'added' ? '新增' : change.kind === 'removed' ? '移除' : '修改'
        return `<li>${esc(change.label)} · ${kind}${change.titleOnly ? '' : `（第 ${change.beforeRevision ?? 0} 次 → 第 ${change.afterRevision ?? 0} 次修订）`}</li>`
      }).join('')}</ul>`
      : '<p class="muted">没有改动条目。</p>'
    const titleHtml = titleOnlyChanges.length
      ? `<p class="muted">仅改说明性标题（不触发全书重算）：${titleOnlyChanges.map(change => esc(change.label)).join('、')}</p>`
      : ''
    const affectedHtml = affected.length
      ? `<ul>${affected.map(item => {
        const path = item.trace.map(step =>
          step.relation ? `${esc(step.label)}（${esc(step.relation)}）` : esc(step.label)).join(' → ')
        return `<li>${esc(item.label)} · ${item.depth > 1 ? '间接依赖' : '直接依赖'}：${path}</li>`
      }).join('')}</ul>`
      : '<p class="muted">没有条目依赖这次实质改动。</p>'
    const scenesHtml = scenes.length
      ? `<ul>${scenes.map(item => `<li>${esc(item.label)} · ${item.layer === 'beat' ? '场次' : '所属集纲'}（${esc(item.relation)}）</li>`).join('')}</ul>`
      : '<p class="muted">没有相关的场次条目。</p>'
    const manuscriptHtml = affectedManuscripts.length
      ? `<ul>${affectedManuscripts.map(item => `<li>${esc(item.label)} · 当前第 ${item.revision ?? '?'} 版
          <ul>${item.matches.map(match => `<li>${esc(matchText(match, after))} · ${esc(match.reason)}${match.stale ? ' · 依据有差异' : ''}</li>`).join('')}</ul></li>`).join('')}</ul>`
      : '<p class="muted">没有已保存正式稿引用这些改动。旧稿仍可打开、比较和导出；采用新计划不会改写历史版本。</p>'
    const candidateHtml = affectedCandidates.length
      ? `<ul>${affectedCandidates.map(item => `<li>${esc(item.label)} · ${item.matches.map(match => esc(match.label)).join('、')}</li>`).join('')}</ul>`
      : '<p class="muted">没有候选引用这些改动。</p>'
    const staleRows = []
    for (const [index, item] of staleManuscripts.entries()) {
      for (const one of item.stale) {
        staleRows.push(`<li data-impact-stale-manuscript="${index}">
          <strong>${esc(item.label)}</strong> · ${esc(one.label)} · 引用第 ${one.refRevision ?? '?'} 次修订，当前第 ${one.currentRevision ?? '?'} 次修订
          <span class="muted">（${one.reason === 'missing' ? '引用条目已不在当前故事地图' : '条目内容已有变化'}）</span>
          <span class="impact-actions">
            <button type="button" class="mini" data-impact-manuscript="${index}" data-impact-entry="${esc(one.entryId)}" data-impact-choice="kept">保留原依据</button>
            <button type="button" class="mini" data-impact-manuscript="${index}" data-impact-entry="${esc(one.entryId)}" data-impact-choice="updated">改用新依据</button>
          </span></li>`)
      }
    }
    for (const [index, one] of staleEntries.entries()) {
      staleRows.push(`<li data-impact-stale-entry="${index}">
        <strong>${esc(one.sourceLabel)}</strong> 引用的 ${esc(one.label)} · 引用第 ${one.refRevision ?? '?'} 次修订，当前第 ${one.currentRevision ?? '?'} 次修订
        <span class="muted">（${one.reason === 'missing' ? '引用条目已不在当前故事地图' : '条目内容已有变化'}）</span>
        <span class="impact-actions">
          <button type="button" class="mini" data-impact-entry-decision="${index}" data-impact-choice="kept">保留原依据</button>
          <button type="button" class="mini" data-impact-entry-decision="${index}" data-impact-choice="updated">改用新依据</button>
        </span></li>`)
    }
    const staleHtml = staleRows.length
      ? `<ul class="impact-stale-list">${staleRows.join('')}</ul>`
      : '<p class="muted">没有待处理的依据版本差异。</p>'
    reportNode.innerHTML = [
      section('changed', '这次改了什么', changedHtml + titleHtml),
      section('affected', '受影响的计划与间接依赖', affectedHtml),
      section('scenes', '涉及场次', scenesHtml),
      section('manuscripts', '相关正式稿', manuscriptHtml),
      section('candidates', '相关候选', candidateHtml),
      section('stale', '待处理的依据差异（可先保留，不锁编辑）', staleHtml),
      `<p class="muted" data-impact-unverified="1">未登记为明确引用的隐含依赖可能遗漏；这里不会凭字面相似或临时模型推断补全。${stale.length ? ` 当前有 ${stale.length} 条依据差异需要你确认。` : ''}</p>`,
    ].join('')
  }

  async function decideManuscript(index, entryId, choice) {
    const item = state.manuscripts[index]
    if (!item) return
    state.error = ''
    try {
      const current = await shelf('read', { target:item.target })
      if (current.status !== 'saved') throw new Error('这一页还没有正式保存版本。')
      const entry = getDoc().entries.find(one => one.id === entryId)
      if (!entry) throw new Error('当前故事地图里已经没有这个条目。')
      const refs = [...(current.receipt?.references ?? [])]
      const at = refs.findIndex(ref => ref?.target?.entry === entryId)
      if (at < 0) throw new Error('这一版正式稿里没有登记这条引用。')
      refs[at] = decideReference(refs[at], choice, { entry })
      const saved = await saveDraft({
        action:'save', target:item.target, operation:crypto.randomUUID(), base:current.revision,
        text:current.text, references:refs,
      })
      const readbackState = saved?.readback?.state
      if (readbackState !== 'confirmed' && readbackState !== 'superseded')
        throw new Error('还不能确认保存结果，请再核对一次。')
      notice(choice === 'kept'
        ? '已保留原依据并记入版本记录，旧稿出处不变。'
        : '已改用新依据并记入版本记录，新版本保留旧稿出处。')
      await collect()
    } catch (error) {
      state.error = error.message
      render()
    }
  }

  function decideEntry(index, choice) {
    const report = reportNow()
    const one = report?.staleEntries?.[index]
    if (!one) return
    const doc = getDoc()
    const source = doc.entries.find(entry => entry.id === one.sourceEntryId)
    const target = doc.entries.find(entry => entry.id === one.entryId)
    if (!source || !target) {
      state.error = '当前故事地图里已找不到引用或被引用的条目。'
      render()
      return
    }
    const deps = source.dependencies.map(dep => dep?.target?.entry === one.entryId
      ? decideReference(dep, choice, { entry:target }) : dep)
    setDoc(setEntryDependencies(doc, source.id, deps))
    notice('已把依据选择记入故事地图草稿，保存后生效。')
    render()
  }

  host.addEventListener('click', event => {
    const button = event.target.closest('button')
    if (!button) return
    if (button.id === 'impact-refresh') { collect(); return }
    if (button.id === 'impact-add-ref') {
      const sourceId = refsNode.querySelector('#impact-source')?.value
      const targetId = refsNode.querySelector('#impact-target')?.value
      if (!sourceId || !targetId || sourceId === targetId) return
      try {
        setDoc(addEntryReference(getDoc(), sourceId, targetId, season))
        state.sourceId = sourceId
        render()
      } catch (error) { state.error = error.message; render() }
      return
    }
    if (button.dataset.impactRemove !== undefined) {
      const sourceId = state.sourceId
      const source = getDoc().entries.find(entry => entry.id === sourceId)
      const dep = source?.dependencies?.[Number(button.dataset.impactRemove)]
      if (!source || !dep?.target?.entry) return
      try {
        setDoc(removeEntryReference(getDoc(), sourceId, dep.target.entry))
        render()
      } catch (error) { state.error = error.message; render() }
      return
    }
    if (button.dataset.impactManuscript !== undefined) {
      decideManuscript(Number(button.dataset.impactManuscript), button.dataset.impactEntry,
        button.dataset.impactChoice)
      return
    }
    if (button.dataset.impactEntryDecision !== undefined) {
      decideEntry(Number(button.dataset.impactEntryDecision), button.dataset.impactChoice)
    }
  })
  host.addEventListener('change', event => {
    if (event.target?.id === 'impact-source') {
      state.sourceId = event.target.value
      render()
    }
  })

  collect()
}
