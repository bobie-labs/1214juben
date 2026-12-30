import { candidateStatus, summaryDependency } from '../../planning/candidate-core.mjs'
import { accept, room, streamPlanning } from '../bridge/assistant.mjs'
import { shelf } from '../bridge/api.mjs'
import { esc, notice } from '../shell/common.mjs'
import {
  FIELD_DEFS, applyDirection, fieldEntry, fieldValue,
  parseMap, parsePremiseCandidate, setField,
} from '../../planning/story-map-core.mjs'
import { episodePlan } from './episode-plan.mjs'
import { structureView } from './structure.mjs'
import { arcView } from './arc.mjs'
import { impactView } from './impact.mjs'
import { legacyView } from './legacy.mjs'

let activeView = 'premise'
let viewProject = null
let legacyMount = 0

const PLACEHOLDERS = {
  core:'谁想要什么，为什么现在非做不可？只写一句也能留稿。',
  world:'这个世界有什么不能绕开的规则或限制？',
  characters:'主要人物各自想要什么，他们从哪里开始互相牵住？',
  conflict:'哪件事让他们的目标迎面相撞？',
  endpoint:'比如：第 200 集成为宗主。也可以留空。',
}

function positionOf(area, kind) {
  if (kind !== 'endpoint') return null
  const season = Number(area.querySelector('[data-map-pos="season"]')?.value)
  const episode = Number(area.querySelector('[data-map-pos="episode"]')?.value)
  if (!Number.isSafeInteger(season) || season < 1 || !Number.isSafeInteger(episode) || episode < 1) return null
  return { season, episode }
}

function chipText(doc, kind, changed) {
  const entry = fieldEntry(doc, kind)
  if (!entry) return '待定'
  return changed ? '已修改 · 待保存' : '第 '+entry.revision+' 次修订'
}

function fieldHtml(def, doc, changed) {
  const entry = fieldEntry(doc, def.kind)
  const position = entry?.position
  return `<section class="map-field" data-field="${def.kind}">
    <header><label for="map-${def.kind}">${def.label}</label>
      <span class="map-chip" data-map-chip="${def.kind}">${chipText(doc, def.kind, changed)}</span></header>
    <textarea id="map-${def.kind}" data-map-kind="${def.kind}" rows="${def.kind === 'core' ? 2 : 3}"
      placeholder="${PLACEHOLDERS[def.kind]}">${esc(fieldValue(doc, def.kind))}</textarea>
    ${def.kind === 'endpoint' ? `<div class="map-position"><span>最迟完成（可留空）</span>
      <label>第 <input type="number" min="1" max="4294967295" data-map-pos="season" value="${position?.season ?? ''}"> 季</label>
      <label>第 <input type="number" min="1" max="4294967295" data-map-pos="episode" value="${position?.episode ?? ''}"> 集</label></div>` : ''}
  </section>`
}

function usageLine(turn) {
  const usage = turn.meta?.usage
  const state = turn.state === 'written' ? '' :
    turn.state === 'stopped' ? '已停止 · 保留片段' :
      turn.state === 'interrupted' ? '已中断 · 保留片段' :
        turn.state === 'running' ? '正在构思' : '未完成 · 保留片段'
  const tokens = usage ? ' · 用量 '+((usage.input ?? 0)+(usage.output ?? 0)).toLocaleString('zh-CN')+' Token' : ' · 用量待核'
  const time = turn.meta?.elapsed ? ' · '+Math.ceil(turn.meta.elapsed/1000)+' 秒' : ''
  return state + time + tokens
}

function basisLine(turn, project, season, summaryPage) {
  const dep = summaryDependency(turn, project, season)
  const rev = dep?.revision?.number ?? 0
  if (!summaryPage) return `依据：第 ${season} 季灵感总结 · 生成时第 ${rev} 版 · 当前版本暂时没能读取，无法核对是否已过期`
  const current = summaryPage.status === 'saved' && summaryPage.text.trim() ? '已保存' : '未保存'
  const old = dep && rev !== (summaryPage.revision?.number ?? 0) ? ' · 已过期' : ''
  return `依据：第 ${season} 季灵感总结 · 生成时第 ${rev} 版${rev ? '' : '（没有已保存总结）'} · 当前${current}第 ${summaryPage.revision?.number ?? 0} 版${old}`
}

function directionHtml(direction, index, turn, status) {
  const fields = [
    ['一句话前提', direction.premise],
    ['世界限制', direction.world],
    ['人物目标与关系起点', direction.characters],
    ['核心冲突', direction.conflict],
  ]
  const body = fields.map(([label, value]) => `<div><dt>${label}</dt><dd>${value ? esc(value) : '<span class="muted">待定</span>'}</dd></div>`).join('')
  const actions = [
    status.adoptable ? `<button class="mini" data-map-adopt="${index}" data-map-turn="${turn.operation}">采用这版</button>` : '',
    status.adoptable ? `<button class="mini" data-map-edit="${index}" data-map-turn="${turn.operation}">改一改</button>` : '',
    status.adopted ? '' : `<button class="mini" data-map-drop="${index}" data-map-turn="${turn.operation}">放弃</button>`,
  ].join('')
  return `<article class="map-direction">
    <h4>方向 ${index + 1} · ${esc(direction.choice)}</h4>
    <dl>${body}</dl>
    ${actions ? `<div class="map-direction-actions">${actions}</div>` : ''}
  </article>`
}

function turnHtml(turn, { project, season, summaryPage, mapRevision, mapOperation }) {
  const found = candidateStatus(turn, { project, season, summaryRevision:summaryPage?.revision?.number ?? -1,
    mapRevision, mapOperation })
  const status = !summaryPage && found && !found.adopted
    ? { ...found, adoptable:false, code:'summary_unreadable',
      reason:'本季灵感总结暂时没能读取，无法核对这版候选的依据，请重新读取。' } : found
  const parsed = turn.state === 'written' ? parsePremiseCandidate(turn.body) : { ok:false, raw:turn.body }
  const warning = status.reason && status.reason !== '已采用'
    ? `<p class="map-warning" role="status">${esc(status.reason)}</p>` : ''
  const adopted = status.adopted ? '<span class="map-chip">已采用</span>' : ''
  const raw = !parsed.ok && turn.body
    ? `<p class="map-warning">${turn.state === 'written' ? '返回格式无法核对，原文已保留；可以手动整理到上面的前提里，不会自动重试或另收费。' : '没有收全，原文片段已保留，不能当作候选采用。'}</p>
       <pre class="map-raw">${esc(turn.body)}</pre>` : ''
  const directions = parsed.ok ? parsed.directions.map((item, index) => directionHtml(item, index, turn, status)).join('') : ''
  return `<details class="map-candidate" data-map-candidate="${turn.operation}" ${status.adopted || status.adoptable ? 'open' : ''}>
    <summary>${esc(turn.prompt)} ${adopted}</summary>
    <p class="map-meta">${esc(basisLine(turn, project, season, summaryPage))} · ${esc(usageLine(turn))}</p>
    ${warning}${raw}${directions}
  </details>`
}

export async function storyMap({ root, book, season, page, draft, dirty, locked, perform, changed, update }) {
  const area = root.querySelector('#story-map-root')
  if (!area) return
  const project = book.project.id
  if (viewProject !== project) { viewProject = project; activeView = 'premise' }
  const summaryTarget = { project, season, document:'summary' }
  const mapTarget = { project, document:'map' }
  if (draft.invalidBaseline)
    notice('故事地图原文件格式无法核对，已保留原文件；请先备份或核对后再改。')
  let summaryPage = null
  let summaryUnreadable = false
  let turns = []
  let running = null
  let liveText = ''
  const dismissed = new Set()

  area.innerHTML = `<div class="map-tabs" role="tablist">
      <button type="button" class="map-tab" data-map-tab="premise" role="tab">故事前提</button>
      <button type="button" class="map-tab" data-map-tab="structure" role="tab">全剧结构</button>
      <button type="button" class="map-tab" data-map-tab="arc" role="tab">篇章</button>
      <button type="button" class="map-tab" data-map-tab="plan" role="tab">分集集纲</button>
      <button type="button" class="map-tab" data-map-tab="impact" role="tab">改纲影响</button>
      <button type="button" class="map-tab" data-map-tab="legacy" role="tab">旧作转入</button>
    </div>
    <div id="map-premise-panel">
    <p class="map-lead">先放下一句前提、世界限制、一个具体场面或一个终点。只写一句也能留稿，没填的先标待定。</p>
    <div id="map-draft" class="map-draft" hidden></div>
    <form id="map-form" class="map-form">${FIELD_DEFS.map(def => fieldHtml(def, draft.doc, false)).join('')}</form>
    <section class="map-ai">
      <header><h3>请编剧一起想</h3><small>记录实际模型用量 · 只读本季已保存的总结和你的补充</small></header>
      <p id="map-basis" class="map-basis">正在核对依据…</p>
      <form id="map-ask">
        <textarea id="map-prompt" rows="3" placeholder="只写一句灵感也行，例如：借条决定一家人的住处。"></textarea>
        <div class="map-ai-actions">
          <button class="button" id="map-generate" type="submit">请编剧构思候选</button>
          <button class="button pause" id="map-stop" type="button" hidden>停一下</button>
        </div>
        <small>候选会保留在这里，不会改正式前提，也不会进剧情事实。由你挑选方向、改写、采用或放弃。</small>
      </form>
      <p id="map-problem" role="alert"></p>
      <div id="map-live" class="map-live" hidden></div>
      <div id="map-candidates" class="map-candidates"><p class="muted">正在读取候选…</p></div>
    </section>
    </div>
    <div id="map-structure-panel" hidden></div>
    <div id="map-arc-panel" hidden></div>
    <div id="map-plan-panel" hidden></div>
    <div id="map-impact-panel" hidden></div>
    <div id="map-legacy-panel" hidden></div>
    <footer><span id="map-length"></span><span>Ctrl / ⌘ + S 保存</span></footer>`

  function visibleFields() {
    return [...area.querySelectorAll('[data-map-kind]')]
  }
  function renderDraftStatus() {
    const doc = draft.doc
    for (const def of FIELD_DEFS) {
      const chip = area.querySelector('[data-map-chip="'+def.kind+'"]')
      if (chip) chip.textContent = chipText(doc, def.kind, draft.dirty)
    }
    area.querySelector('#map-length').textContent = doc.entries.length
      ? doc.entries.length+' 项 · '+doc.entries.reduce((sum, entry) => sum + entry.body.replace(/\s/g,'').length, 0).toLocaleString('zh-CN')+' 字'
      : '尚无内容'
  }
  const getDoc = () => draft.doc
  function setDoc(next, action) {
    if (locked()) return
    draft.edit(next, action)
    renderDraftStatus()
    changed()
  }
  function mountPlan() {
    const panel = area.querySelector('#map-plan-panel')
    if (!panel) return
    panel.replaceChildren()
    const host = document.createElement('div')
    panel.append(host)
    episodePlan({
      host, book, season, page, dirty,
      getDoc, setDoc, perform,
      update,
    })
  }
  function mountStructure() {
    const panel = area.querySelector('#map-structure-panel')
    if (!panel) return
    panel.replaceChildren()
    const host = document.createElement('div')
    panel.append(host)
    structureView({
      host, book, season, page, dirty,
      getDoc, setDoc, perform,
      update,
    })
  }
  function mountArc() {
    const panel = area.querySelector('#map-arc-panel')
    if (!panel) return
    panel.replaceChildren()
    const host = document.createElement('div')
    panel.append(host)
    arcView({
      host, book, season, page, dirty,
      getDoc, setDoc, perform,
      update,
    })
  }
  function mountImpact() {
    const panel = area.querySelector('#map-impact-panel')
    if (!panel) return
    panel.replaceChildren()
    const host = document.createElement('div')
    panel.append(host)
    impactView({
      host, book, season, page,
      getDoc, setDoc,
    })
  }
  function mountLegacy() {
    const panel = area.querySelector('#map-legacy-panel')
    if (!panel) return
    panel.replaceChildren()
    const host = document.createElement('div')
    panel.append(host)
    const mount = ++legacyMount
    legacyView({
      host, book, season,
      getDoc,
      setDoc: (next, dependencies, action) => setDoc(next, action),
      isActive: () => !locked() && activeView === 'legacy' && mount === legacyMount,
      pending: draft.confirmations,
    })
  }
  function setView(view, initial = false) {
    if (['structure','plan','arc','legacy'].includes(view) && draft.turn) {
      showProblem('先采用或取消手里的候选，再编辑地图的其他部分。')
      view = 'premise'
    }
    activeView = view
    const premise = area.querySelector('#map-premise-panel')
    const structure = area.querySelector('#map-structure-panel')
    const arc = area.querySelector('#map-arc-panel')
    const plan = area.querySelector('#map-plan-panel')
    const impact = area.querySelector('#map-impact-panel')
    const legacy = area.querySelector('#map-legacy-panel')
    if (premise) premise.hidden = view !== 'premise'
    if (structure) structure.hidden = view !== 'structure'
    if (arc) arc.hidden = view !== 'arc'
    if (plan) plan.hidden = view !== 'plan'
    if (impact) impact.hidden = view !== 'impact'
    if (legacy) legacy.hidden = view !== 'legacy'
    for (const tab of area.querySelectorAll('[data-map-tab]')) {
      const on = tab.dataset.mapTab === view
      tab.classList.toggle('active', on)
      tab.setAttribute('aria-selected', on ? 'true' : 'false')
    }
    if (view === 'plan') mountPlan()
    else if (view === 'structure') mountStructure()
    else if (view === 'arc') mountArc()
    else if (view === 'impact') mountImpact()
    else if (view === 'legacy') mountLegacy()
    else if (!initial) renderFields()
  }

  function renderFields() {
    const doc = draft.doc
    for (const textarea of visibleFields()) {
      const kind = textarea.dataset.mapKind
      textarea.value = fieldValue(doc, kind)
    }
    const entry = fieldEntry(doc, 'endpoint')
    const seasonInput = area.querySelector('[data-map-pos="season"]')
    const episodeInput = area.querySelector('[data-map-pos="episode"]')
    if (seasonInput) seasonInput.value = entry?.position?.season ?? ''
    if (episodeInput) episodeInput.value = entry?.position?.episode ?? ''
    renderDraftStatus()
  }
  function showProblem(message) {
    const node = area.querySelector('#map-problem')
    if (node) node.textContent = message || ''
  }
  function updateBasis() {
    const node = area.querySelector('#map-basis')
    if (!node) return
    if (!summaryPage)
      node.textContent = summaryUnreadable
        ? '本季灵感总结暂时没能读取，当前版本无法核对；故事地图仍可手写保存。'
        : '正在核对依据…'
    else if (summaryPage.status === 'saved' && summaryPage.text.trim())
      node.textContent = `依据：第 ${season} 季灵感总结 · 第 ${summaryPage.revision?.number ?? 0} 版。生成时只读这份总结和下面的补充。`
    else
      node.textContent = `本季还没有已保存的灵感总结。生成时只读你在下面写的补充；也可以先手写或保存一句灵感。`
  }
  function renderDraftBar() {
    const bar = area.querySelector('#map-draft')
    if (!bar) return
    const draftTurn = draft.turn
    if (!draftTurn) { bar.hidden = true; bar.replaceChildren(); return }
    const found = candidateStatus(draftTurn, { project, season,
      summaryRevision:summaryPage?.revision?.number ?? -1, mapRevision:page.revision?.number ?? 0,
      mapOperation:page.receipt?.operation })
    const status = !summaryPage && found && !found.adopted
      ? { ...found, adoptable:false, code:'summary_unreadable',
        reason:'本季灵感总结暂时没能读取，无法核对这版候选的依据，请重新读取。' } : found
    bar.hidden = false
    bar.innerHTML = `<p>正在修改候选：${esc(draftTurn.prompt)}</p>
      <div class="map-direction-actions">
        <button class="mini" data-map-save-candidate ${status.adoptable ? '' : 'disabled'}>采用这版</button>
        <button class="mini" data-map-cancel-draft>取消候选</button>
      </div>${status.adoptable ? '' : `<p class="map-warning">${esc(status.reason)}</p>`}`
  }
  function renderCandidates() {
    const box = area.querySelector('#map-candidates')
    if (!box) return
    const list = turns.filter(turn => turn.kind === 'premise' && !dismissed.has(turn.operation)).reverse()
    if (!list.length) {
      box.innerHTML = '<p class="muted">还没有候选。手写也能直接保存；明确委托构思后，候选只留在这里。</p>'
      return
    }
    box.innerHTML = list.map(turn => turnHtml(turn, { project, season, summaryPage,
      mapRevision:page.revision?.number ?? 0, mapOperation:page.receipt?.operation })).join('')
  }
  function findTurn(operation) {
    return turns.find(turn => turn.operation === operation)
  }
  function candidateDirection(turn, index) {
    const parsed = turn.state === 'written' ? parsePremiseCandidate(turn.body) : { ok:false }
    return parsed.ok ? parsed.directions[Number(index)] : null
  }
  function sourceOf(turn) {
    const dep = summaryDependency(turn, project, season)
    return { summary:{ season, revision:dep?.revision?.number ?? 0 } }
  }
  function loadCandidate(turn, direction, index) {
    if (dirty()) return showProblem('请先保存或取消手里的修改，再载入候选。')
    const source = sourceOf(turn)
    const next = applyDirection(parseMap(page.text, project), direction, {
      operation:turn.operation, source, dependencies:turn.dependencies ?? [],
    })
    draft.loadCandidate(next, { ...turn, direction:index })
    renderFields()
    changed()
    renderDraftBar()
    renderCandidates()
    showProblem('')
    notice('候选已放进上面的前提里，可以继续改，确认后再采用。')
  }
  function cancelDraft() {
    draft.cancelCandidate()
    renderFields()
    changed()
    renderDraftBar()
    renderCandidates()
    showProblem('')
    notice('已取消候选，正式前提没有改动。')
  }
  async function refreshRemote() {
    try {
      const session = await room({ project, season, part:'map' })
      if (!root.isConnected) return
      if (session.offline) notice(session.offline)
      turns = session.turns ?? []
    } catch {
      if (root.isConnected) showProblem('暂时没能连接编剧。故事地图仍可手写保存。')
    }
    try {
      const fresh = await shelf('read', { target:summaryTarget })
      if (!root.isConnected) return
      summaryPage = fresh
      summaryUnreadable = false
    } catch {
      summaryPage = null
      summaryUnreadable = true
      if (root.isConnected) showProblem('本季灵感总结暂时没能读取，当前依据版本无法核对；故事地图仍可手写保存。')
    }
    if (!root.isConnected) return
    updateBasis()
    renderDraftBar()
    renderCandidates()
  }
  async function adopt(turn, index, edited) {
    if (running || locked()) return
    if (dirty() && !edited) return showProblem('请先保存或取消手里的修改，再采用候选。')
    if (dirty() && edited && !draft.turn) return showProblem('请先保存或取消手里的修改，再采用候选。')
    return perform(async () => {
      showProblem('')
      try {
        const doc = draft.doc
        const endpoint = fieldEntry(doc, 'endpoint')
        const edits = edited ? Object.fromEntries(FIELD_DEFS.filter(def => def.layer === 'premise')
          .map(def => [def.kind, fieldValue(doc, def.kind)])) : undefined
        const saved = await accept({ project, season, part:'map', operation:turn.operation, direction:index, edits,
          endpoint:{ body:endpoint?.body ?? '', position:endpoint?.position ?? null } })
        if (!root.isConnected) return
        notice(saved.adoption?.message ?? '故事前提已保存，已从本机读回。')
        if (saved.adoption?.state === 'superseded') {
          update(await shelf('read', { target:{ project, document:'map' } }))
          return
        }
        update(saved)
      } catch (error) {
        if (!root.isConnected) return
        showProblem(error.message)
        // 主链结论决定要不要重读；这块没有独立地图页，重读一律走远端。
        if (error.outcome?.reread === 'current_page' || error.outcome?.reread === 'list') {
          await refreshRemote()
          showProblem(error.message)
        }
      }
    })
  }
  function setGenerating(active) {
    const generate = area.querySelector('#map-generate')
    const stop = area.querySelector('#map-stop')
    const prompt = area.querySelector('#map-prompt')
    if (generate) generate.hidden = active
    if (stop) stop.hidden = !active
    if (prompt) prompt.readOnly = active
    const live = area.querySelector('#map-live')
    if (live) {
      live.hidden = !active
      if (!active) live.textContent = ''
    }
  }
  async function generate() {
    if (running) return
    if (dirty()) return showProblem('请先保存或取消手里的修改，再请编剧构思。')
    const promptInput = area.querySelector('#map-prompt')
    const typed = promptInput.value.trim()
    const hasSummary = summaryPage?.status === 'saved' && summaryPage.text.trim()
    const prompt = typed || (hasSummary ? '请只依据本季灵感总结，整理故事前提，并给出具体人物选择。' : '')
    if (!prompt) return showProblem('先写一句灵感，或先保存本季灵感总结。')
    showProblem('')
    const controller = new AbortController()
    running = controller
    liveText = ''
    setGenerating(true)
    const live = area.querySelector('#map-live')
    if (live) live.textContent = '正在构思候选…'
    let operation
    let outcome = 'stopped'
    try {
      operation = crypto.randomUUID()
      const request = { project, season, operation, kind:'premise', prompt }
      outcome = await streamPlanning(request, delta => {
        if (!root.isConnected) return
        liveText += delta
        if (live) live.textContent = liveText
      }, controller.signal)
    } catch (error) {
      if (!controller.signal.aborted && root.isConnected)
        showProblem(error.message || '这次构思没有完成，已保留已有内容。')
    } finally {
      const wasAborted = controller.signal.aborted
      running = null
      setGenerating(false)
      await refreshRemote()
      if (root.isConnected && operation && outcome === 'written' && !wasAborted &&
          turns.some(turn => turn.operation === operation && turn.state === 'written'))
        promptInput.value = ''
    }
  }

  area.addEventListener('input', event => {
    if (locked()) return
    const target = event.target
    if (target?.matches?.('[data-map-kind]')) {
      const kind = target.dataset.mapKind
      setDoc(setField(draft.doc, kind, target.value, { position:positionOf(area, kind) }))
    } else if (target?.matches?.('[data-map-pos]')) {
      const endpoint = area.querySelector('[data-map-kind="endpoint"]')
      setDoc(setField(draft.doc, 'endpoint', endpoint?.value ?? '', { position:positionOf(area, 'endpoint') }))
    }
  })
  area.addEventListener('click', event => {
    if (locked()) return
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    if (button.dataset.mapTab) {
      setView(button.dataset.mapTab)
      return
    }
    if (button.id === 'map-stop') {
      running?.abort()
      const live = area.querySelector('#map-live')
      if (live) live.textContent = (live.textContent || '') + '\n正在停下，已保留片段…'
      return
    }
    const operation = button.dataset.mapTurn
    const turn = operation ? findTurn(operation) : null
    if (button.hasAttribute('data-map-edit') && turn) {
      const direction = candidateDirection(turn, button.dataset.mapEdit)
      if (direction) loadCandidate(turn, direction, Number(button.dataset.mapEdit))
      return
    }
    if (button.hasAttribute('data-map-adopt') && turn) {
      adopt(turn, Number(button.dataset.mapAdopt), false)
      return
    }
    if (button.hasAttribute('data-map-drop') && operation) {
      dismissed.add(operation)
      renderCandidates()
      notice('已放弃这版候选，正式前提没有改动。')
      return
    }
    if (button.hasAttribute('data-map-save-candidate') && draft.turn) {
      adopt(draft.turn, draft.turn.direction, true)
      return
    }
    if (button.hasAttribute('data-map-cancel-draft')) {
      cancelDraft()
    }
  })
  area.querySelector('#map-ask').onsubmit = event => {
    event.preventDefault()
    generate()
  }

  renderDraftStatus()
  setView(activeView, true)
  await refreshRemote()
  if (root.isConnected && turns.length && summaryPage) renderCandidates()
}
