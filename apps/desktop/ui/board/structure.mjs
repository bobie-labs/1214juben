import { candidateStatus, summaryDependency } from '../../planning/candidate-core.mjs'
import { accept, room, streamPlanning } from '../bridge/assistant.mjs'
import { shelf } from '../bridge/api.mjs'
import { esc, notice } from '../shell/common.mjs'
import { fieldEntry, setField } from '../../planning/story-map-core.mjs'
import {
  MILESTONE_FIELDS, PROGRESS_OPTIONS, STAGE_FIELDS, parseStageBody, parseStageCandidate,
  removeStage, setStage, stageCoverage, stageEntries, stageLookup, stageName,
  stageRangeText,
} from '../../planning/structure-core.mjs'

const progressLabel = key => PROGRESS_OPTIONS.find(option => option.key === key)?.label ?? key

function usageLine(turn) {
  const usage = turn.meta?.usage
  const state = turn.state === 'written' ? '' :
    turn.state === 'stopped' ? '已停止 · 保留片段' :
      turn.state === 'interrupted' ? '已中断 · 保留片段' :
        turn.state === 'running' ? '正在构思' : '未完成 · 保留片段'
  const tokens = usage ? ' · 用量 ' + ((usage.input ?? 0) + (usage.output ?? 0)).toLocaleString('zh-CN') + ' Token' : ' · 用量待核'
  const time = turn.meta?.elapsed ? ' · ' + Math.ceil(turn.meta.elapsed / 1000) + ' 秒' : ''
  return state + time + tokens
}

function milestoneHtml(milestone, index) {
  const options = PROGRESS_OPTIONS.map(option =>
    `<option value="${option.key}" ${milestone.actual === option.key ? 'selected' : ''}>${option.label}</option>`).join('')
  const value = key => esc(milestone[key] ?? '')
  return `<div class="str-milestone" data-str-milestone="${index}">
    <header><strong>里程碑 ${index + 1}</strong><small>计划与实绩分开记录</small></header>
    <div class="str-milestone-grid">
      <label>位置季（可空）<input type="number" min="1" max="4294967295" data-str-ms="at-season" value="${milestone.at?.season ?? ''}"></label>
      <label>位置集（可空）<input type="number" min="1" max="4294967295" data-str-ms="at-episode" value="${milestone.at?.episode ?? ''}"></label>
      <label>主要事件 · 计划<textarea rows="2" data-str-ms="event">${value('event')}</textarea></label>
      <label>人物计划变化 · 计划<textarea rows="2" data-str-ms="character">${value('character')}</textarea></label>
      <label>预期情感 · 计划<textarea rows="2" data-str-ms="emotion">${value('emotion')}</textarea></label>
      <label>实绩状态<select data-str-ms="actual">${options}</select></label>
      <label>实绩说明<textarea rows="2" data-str-ms="actualNote">${esc(milestone.actualNote ?? '')}</textarea></label>
    </div>
    <div class="str-milestone-actions"><button class="mini" type="button" data-str-remove-milestone="${index}">删除这个里程碑</button></div>
  </div>`
}

function stageHtml(entry, index) {
  const values = parseStageBody(entry.body)
  const range = entry.range
  if (!values || !range) {
    return `<article class="str-stage" data-stage-card="${entry.id}">
      <header><h3>阶段 ${index + 1}</h3><span class="map-chip">第 ${entry.revision} 次修订</span></header>
      <p class="map-warning">这个阶段原文件格式无法核对，原文已保留，可撤销为已保存版本后重写。</p>
      <pre class="map-raw">${esc(entry.body)}</pre>
      <div class="map-direction-actions"><button class="mini" type="button" data-str-delete-stage="${entry.id}">删除这个阶段</button></div>
    </article>`
  }
  const fieldValue = key => esc(values[key] ?? '')
  const progressOptions = PROGRESS_OPTIONS.map(option =>
    `<option value="${option.key}" ${values.progress === option.key ? 'selected' : ''}>${option.label}</option>`).join('')
  return `<article class="str-stage" data-stage-card="${entry.id}">
    <header>
      <h3>阶段 ${index + 1} · <span data-str-title="${entry.id}">${esc(stageName(values, '未命名阶段'))}</span></h3>
      <span class="map-chip" data-str-revision="${entry.id}">第 ${entry.revision} 次修订</span>
    </header>
    <div class="str-range">
      <span>起止区间（含两端）：第 <input type="number" min="1" max="4294967295" data-str-field="start-season" value="${range.start.season}"> 季
      第 <input type="number" min="1" max="4294967295" data-str-field="start-episode" value="${range.start.episode}"> 集
      至第 <input type="number" min="1" max="4294967295" data-str-field="end-season" value="${range.end.season}"> 季
      第 <input type="number" min="1" max="4294967295" data-str-field="end-episode" value="${range.end.episode}"> 集</span>
      <small>${esc(stageRangeText(range))} · 可在故事前提里定结局，也可先定边界再补目标。</small>
    </div>
    <label>阶段名称（可空）<input type="text" data-str-field="name" value="${esc(values.name ?? '')}" placeholder="例如：失去住处"></label>
    <div class="str-fields">${STAGE_FIELDS.map(def => `<label>${def.label}<textarea rows="2" data-str-field="${def.key}"
      placeholder="${def.label}（可留空）">${fieldValue(def.key)}</textarea></label>`).join('')}</div>
    <label>达成状态（实绩）<select data-str-field="progress">${progressOptions}</select></label>
    <p class="str-progress-note">计划按上面的目标和完成标志记录；达成状态由作者自己核对，保存正文不会自动标成完成。${values.progress === 'partial'
      ? ` 部分达成转段：未竟事项${values.unfinished.trim() ? '见上' : '待定'}，后续承接${values.next.trim() ? '见上' : '待定'}。`
      : ''}</p>
    <section class="str-milestones">
      <header><h4>里程碑</h4><button class="mini" type="button" data-str-add-milestone="${entry.id}">添加里程碑</button></header>
      <div class="str-milestone-list">${values.milestones.length
        ? values.milestones.map((milestone, i) => milestoneHtml(milestone, i)).join('')
        : '<p class="muted">还没有里程碑；可以从主要事件、人物计划变化和预期情感补起。</p>'}</div>
    </section>
    <div class="map-direction-actions"><button class="mini" type="button" data-str-delete-stage="${entry.id}">删除这个阶段</button></div>
  </article>`
}

export function structureView({ host, book, season, page, dirty, getDoc, setDoc, perform, update }) {
  const project = book.project.id
  const mapTarget = { project, document:'map' }
  const summaryTarget = { project, season, document:'summary' }
  let turns = []
  let summaryPage = null
  let summaryUnreadable = false
  let running = null
  let liveText = ''
  const dismissed = new Set()

  const endpoint = fieldEntry(getDoc(), 'endpoint')
  host.innerHTML = `<section class="str-board">
    <header class="str-top">
      <section class="str-endpoint">
        <h3>指定终点与结局方向</h3>
        <p class="muted">写清最后兑现什么。位置是作者指定的最迟完成季集，可留空；改终点不会自动移动阶段边界。</p>
        <textarea id="str-endpoint-text" rows="2" placeholder="例如：第 200 集成为宗主，旧欠条被烧掉。">${esc(endpoint?.body ?? '')}</textarea>
        <div class="map-position"><span>最迟完成（可留空）</span>
          <label>第 <input type="number" min="1" max="4294967295" data-str-endpoint-pos="season" value="${endpoint?.position?.season ?? ''}"> 季</label>
          <label>第 <input type="number" min="1" max="4294967295" data-str-endpoint-pos="episode" value="${endpoint?.position?.episode ?? ''}"> 集</label></div>
      </section>
      <section class="str-overview">
        <h3>覆盖与衔接</h3>
        <div id="str-coverage"></div>
      </section>
    </header>
    <section class="str-stages">
      <header><h3>阶段安排</h3>
        <button class="mini" id="str-add-stage" type="button">添加一个阶段</button>
        <small>四段、五段或自定不等长都可以；空档和重叠只提示，不会自动均分或替作者选择。</small></header>
      <div id="str-stage-list"></div>
    </section>
    <section class="str-lookup">
      <header><h3>按集查看阶段归属</h3>
        <span>第 <input id="str-lookup-season" type="number" min="1" max="4294967295" value="${season}"> 季
        第 <input id="str-lookup-episode" type="number" min="1" max="4294967295" value="1"> 集</span>
        <button class="mini" id="str-lookup-go" type="button">查看归属</button>
      </header>
      <div id="str-lookup-result"></div>
    </section>
    <section class="map-ai str-ai">
      <header><h3>请编剧构思阶段候选</h3><small>另计积分 · 只读本季已保存的总结和地图里的前提、终点、已有阶段</small></header>
      <p id="str-basis" class="map-basis">正在核对依据…</p>
      <form id="str-ask">
        <textarea id="str-prompt" rows="3" placeholder="可选，例如：第一阶段到第 200 集结束，重点写失去住处。"></textarea>
        <div class="map-ai-actions">
          <button class="button" id="str-generate" type="submit">请编剧构思阶段候选</button>
          <button class="button pause" id="str-stop" type="button" hidden>停一下</button>
        </div>
        <small>候选只留在这里，不改正式结构、人物起点或已存稿；由你勾选、改写或明确采用。</small>
      </form>
      <p id="str-problem" role="alert"></p>
      <div id="str-live" class="map-live" hidden></div>
      <div id="str-candidates" class="map-candidates"><p class="muted">正在读取候选…</p></div>
    </section>
  </section>`

  const $ = selector => host.querySelector(selector)
  function showProblem(message) {
    const node = $('#str-problem')
    if (node) node.textContent = message || ''
  }
  function sortedStages() {
    return [...stageEntries(getDoc())].sort((a, b) => {
      if (!a.range) return 1
      if (!b.range) return -1
      return a.range.start.season - b.range.start.season ||
        a.range.start.episode - b.range.start.episode ||
        a.range.end.season - b.range.end.season ||
        a.range.end.episode - b.range.end.episode
    })
  }
  function renderStages() {
    const box = $('#str-stage-list')
    if (!box) return
    const stages = sortedStages()
    box.innerHTML = stages.length
      ? stages.map((entry, index) => stageHtml(entry, index)).join('')
      : '<p class="muted">还没有阶段。可先定终点，再点「添加一个阶段」手排边界；或明确请编剧构思候选。</p>'
  }
  function renderCoverage() {
    const box = $('#str-coverage')
    if (!box) return
    const { notices, stages } = stageCoverage(getDoc())
    box.innerHTML = notices.length
      ? `<ul class="str-notices">${notices.map(noticeItem =>
        `<li class="str-notice ${noticeItem.kind}">${esc(noticeItem.text)}</li>`).join('')}</ul>`
      : stages.length
        ? '<p class="muted">阶段覆盖连续，指定终点已定。</p>'
        : '<p class="muted">还没有阶段；指定终点已定，可添加阶段边界。</p>'
  }
  function renderLookup() {
    const box = $('#str-lookup-result')
    if (!box) return
    const seasonNum = Number($('#str-lookup-season')?.value)
    const episodeNum = Number($('#str-lookup-episode')?.value)
    let result
    try { result = stageLookup(getDoc(), seasonNum, episodeNum) }
    catch {
      box.innerHTML = '<p class="map-warning">请填写有效的季号和集号。</p>'
      return
    }
    if (result.state === 'gap') {
      box.innerHTML = `<p class="map-warning">空档：第 ${seasonNum} 季第 ${episodeNum} 集不属于任何阶段。</p>`
      return
    }
    const heading = result.state === 'overlap'
      ? `<p class="map-warning">重叠：第 ${seasonNum} 季第 ${episodeNum} 集同时属于 ${result.matches.length} 个阶段，请明确安排。</p>`
      : ''
    const cards = result.matches.map(({ entry, fields, atStart, atEnd }) => {
      if (!fields) return `<article class="str-lookup-stage"><p class="map-warning">这个阶段原文件格式无法核对，原文已保留。</p><pre class="map-raw">${esc(entry.body)}</pre></article>`
      const range = entry.range
      const marks = [atStart ? '阶段起点' : '', atEnd ? '阶段终点' : ''].filter(Boolean).join(' · ')
      const milestones = fields.milestones.length
        ? `<ul class="str-lookup-milestones">${fields.milestones.map((m, i) => {
          const at = m.at ? `第 ${m.at.season} 季第 ${m.at.episode} 集` : '位置待定'
          return `<li><strong>里程碑 ${i + 1}${m.at ? ' · ' + esc(at) : ' · 位置待定'}</strong>
            <span>计划：${esc([m.event, m.character, m.emotion].filter(Boolean).join('；') || '待定')}</span>
            <span>实绩：${progressLabel(m.actual)}${m.actualNote ? ' · ' + esc(m.actualNote) : ''}</span></li>`
        }).join('')}</ul>` : ''
      return `<article class="str-lookup-stage">
        <h4>第 ${seasonNum} 季第 ${episodeNum} 集属于：${esc(stageName(fields))}（${esc(stageRangeText(range))}）${marks ? ` <span class="map-chip">${marks}</span>` : ''}</h4>
        <dl class="str-lookup-fields">
          <div><dt>阶段目标</dt><dd>${fields.goal.trim() ? esc(fields.goal) : '待定'}</dd></div>
          <div><dt>完成标志</dt><dd>${fields.completion.trim() ? esc(fields.completion) : '待定'}</dd></div>
          <div><dt>关键转折</dt><dd>${fields.turns.trim() ? esc(fields.turns) : '待定'}</dd></div>
          <div><dt>长线承诺</dt><dd>${fields.promise.trim() ? esc(fields.promise) : '待定'}</dd></div>
          <div><dt>达成状态（实绩）</dt><dd>${progressLabel(fields.progress)}${fields.progress === 'partial'
            ? ` · 未竟事项：${fields.unfinished.trim() ? esc(fields.unfinished) : '待定'} · 后续承接：${fields.next.trim() ? esc(fields.next) : '待定'}` : ''}</dd></div>
        </dl>
        ${atEnd ? '<p class="str-completion">本集是阶段末集，按上面的完成标志核对；实绩由作者记录，不自动标成完成或改期。</p>' : ''}
        ${milestones}
      </article>`
    }).join('')
    box.innerHTML = heading + cards
  }
  function renderBasis() {
    const node = $('#str-basis')
    if (!node) return
    if (!summaryPage)
      node.textContent = summaryUnreadable
        ? '本季灵感总结暂时没能读取，当前版本无法核对；手写保存不受影响。'
        : '正在核对依据…'
    else if (summaryPage.status === 'saved' && summaryPage.text.trim())
      node.textContent = `依据：第 ${season} 季灵感总结 · 第 ${summaryPage.revision?.number ?? 0} 版，以及地图里的前提、终点和已有阶段。生成时只读这些和下面的补充。`
    else
      node.textContent = '本季还没有已保存的灵感总结。生成时只读地图里的前提、终点、已有阶段和你下面的补充。'
  }
  function candidateHtml(turn) {
    const found = candidateStatus(turn, { project, season,
      summaryRevision:summaryPage?.revision?.number ?? -1, mapRevision:page.revision?.number ?? 0,
      mapOperation:page.receipt?.operation })
    const status = !summaryPage && found && !found.adopted
      ? { ...found, adoptable:false, code:'summary_unreadable',
        reason:'本季灵感总结暂时没能读取，无法核对这版候选的依据，请重新读取。' } : found
    const warning = status.reason && status.reason !== '已采用'
      ? `<p class="map-warning" role="status">${esc(status.reason)}</p>` : ''
    const adopted = status.adopted ? '<span class="map-chip">已采用</span>' : ''
    const dep = summaryDependency(turn, project, season)
    const depRev = dep?.revision?.number ?? 0
    const summaryNow = summaryPage?.revision?.number ?? 0
    const basis = `依据：第 ${season} 季灵感总结生成时第 ${depRev} 版 · ${summaryPage ? `当前第 ${summaryNow} 版${depRev !== summaryNow ? ' · 已过期' : ''}` : '当前版本暂时没能读取，无法核对是否已过期'}`
    let parsed = null
    let body = ''
    if (turn.state !== 'written') {
      body = `<p class="map-warning">${turn.state === 'running' ? '正在构思候选。' : '没有收全，原文片段已保留，不能当作候选采用。'}</p>
        ${turn.body ? `<pre class="map-raw">${esc(turn.body)}</pre>` : ''}`
    } else {
      parsed = parseStageCandidate(turn.body)
      if (!parsed.ok) {
        body = `<p class="map-warning">返回格式无法核对，原文已保留；可以手动整理到上面的阶段里，不会自动重试或另收费。</p><pre class="map-raw">${esc(turn.body)}</pre>`
      } else {
        body = parsed.stages.map((stage, index) => {
          const range = stageRangeText(stage.range)
          const milestones = stage.milestones.length
            ? `<ul class="str-candidate-milestones">${stage.milestones.map(m => `<li>${m.at ? `第 ${m.at.season} 季第 ${m.at.episode} 集 · ` : ''}${esc([m.event, m.character, m.emotion].filter(Boolean).join('；'))}</li>`).join('')}</ul>`
            : ''
          return `<article class="str-candidate-stage">
            <h4><label><input type="checkbox" data-str-pick value="${index}" checked> ${esc(stageName(stage, '未命名阶段'))} · ${esc(range)}</label></h4>
            <dl class="str-lookup-fields">
              ${STAGE_FIELDS.filter(def => stage.fields[def.key].trim()).map(def =>
                `<div><dt>${def.label}</dt><dd>${esc(stage.fields[def.key])}</dd></div>`).join('')}
            </dl>${milestones}
          </article>`
        }).join('')
      }
    }
    const action = status.adoptable && parsed?.ok
      ? `<button class="mini" type="button" data-str-adopt="${turn.operation}">采用勾选的阶段</button>` : ''
    const dismiss = status.adopted ? ''
      : `<button class="mini" type="button" data-str-drop="${turn.operation}">放弃</button>`
    return `<details class="map-candidate" data-str-candidate="${turn.operation}" ${status.adopted || status.adoptable ? 'open' : ''}>
      <summary>${esc(turn.prompt)} ${adopted}</summary>
      <p class="map-meta">${esc(basis)} · ${esc(usageLine(turn))}</p>
      ${warning}${body}
      ${action || dismiss ? `<div class="map-direction-actions">${action}${dismiss}</div>` : ''}
    </details>`
  }
  function renderCandidates() {
    const box = $('#str-candidates')
    if (!box) return
    const list = turns.filter(turn => turn.kind === 'structure' && !dismissed.has(turn.operation)).reverse()
    if (!list.length) {
      box.innerHTML = '<p class="muted">还没有阶段候选。手写也能直接保存；明确委托构思后，候选只留在这里。</p>'
      return
    }
    box.innerHTML = list.map(candidateHtml).join('')
  }
  async function refreshRemote() {
    try {
      const session = await room({ project, season, part:'map' })
      if (!host.isConnected) return
      if (session.offline) notice(session.offline)
      turns = session.turns ?? []
    } catch {
      if (host.isConnected) showProblem('暂时没能连接编剧。全剧结构仍可手写保存。')
    }
    try {
      const fresh = await shelf('read', { target:summaryTarget })
      if (!host.isConnected) return
      summaryPage = fresh
      summaryUnreadable = false
    } catch {
      summaryPage = null
      summaryUnreadable = true
      if (host.isConnected) showProblem('本季灵感总结暂时没能读取，当前依据版本无法核对；全剧结构仍可手写保存。')
    }
    if (!host.isConnected) return
    renderBasis()
    renderCandidates()
  }
  function setGenerating(active) {
    const generate = $('#str-generate')
    const stop = $('#str-stop')
    const prompt = $('#str-prompt')
    if (generate) generate.hidden = active
    if (stop) stop.hidden = !active
    if (prompt) prompt.readOnly = active
    const live = $('#str-live')
    if (live) { live.hidden = !active; if (!active) live.textContent = '' }
  }
  async function generate() {
    if (running) return
    if (dirty()) return showProblem('请先保存或取消手里的修改，再请编剧构思。')
    const promptBox = $('#str-prompt')
    const prompt = promptBox?.value.trim() || '请按已定的故事前提和指定终点，构思阶段候选。'
    showProblem('')
    const controller = new AbortController()
    running = controller
    liveText = ''
    setGenerating(true)
    const live = $('#str-live')
    if (live) live.textContent = '正在构思候选…'
    let operation
    let outcome = 'stopped'
    try {
      operation = crypto.randomUUID()
      const request = { project, season, operation, kind:'structure', prompt }
      outcome = await streamPlanning(request, delta => {
        if (!host.isConnected) return
        liveText += delta
        if (live) live.textContent = liveText
      }, controller.signal)
    } catch (error) {
      if (!controller.signal.aborted && host.isConnected)
        showProblem(error.message || '这次构思没有完成，已保留已有内容。')
    } finally {
      const wasAborted = controller.signal.aborted
      running = null
      setGenerating(false)
      await refreshRemote()
      if (host.isConnected && operation && outcome === 'written' && !wasAborted && promptBox)
        promptBox.value = ''
    }
  }
  async function refreshMapPage(message) {
    try {
      const fresh = await shelf('read', { target:mapTarget })
      if (!host.isConnected) return
      if (fresh.status !== 'saved') throw new Error('未读到已保存版本。')
      update(fresh)
    } catch (error) {
      if (host.isConnected) showProblem(message + ' 刷新最新地图失败：' + error.message)
    }
  }
  async function adopt(turn) {
    if (running) return
    if (dirty()) return showProblem('请先保存或取消手里的修改，再采用候选。')
    const box = host.querySelector(`[data-str-candidate="${turn.operation}"]`)
    const picked = [...(box?.querySelectorAll('[data-str-pick]:checked') ?? [])].map(input => Number(input.value))
    if (!picked.length) return showProblem('先勾选要采用的阶段，再点采用。')
    showProblem('')
    return perform(async () => {
      try {
        const saved = await accept({ project, season, part:'map', operation:turn.operation, selected:picked })
        if (!host.isConnected) return
        notice(saved.adoption?.message ?? '阶段已保存，已从本机读回。')
        if (saved.adoption?.state === 'superseded') return refreshMapPage(saved.adoption.message)
        update(saved)
      } catch (error) {
        if (!host.isConnected) return
        showProblem(error.message)
        if (error.code === 'edited') await refreshMapPage(error.message)
        else if (error.code === 'stale_inputs') {
          await refreshRemote()
          showProblem(error.message)
        }
        else {
          await refreshRemote()
          showProblem(error.message)
        }
      }
    })
  }
  function readStage(node) {
    const raw = key => node.querySelector(`[data-str-field="${key}"]`)?.value ?? ''
    const number = key => {
      const value = raw(key).trim()
      return value ? Number(value) : NaN
    }
    const fields = Object.fromEntries(STAGE_FIELDS.map(def => [def.key, raw(def.key)]))
    const milestones = [...node.querySelectorAll('[data-str-milestone]')].map(row => {
      const value = key => row.querySelector(`[data-str-ms="${key}"]`)?.value ?? ''
      const seasonRaw = value('at-season').trim()
      const episodeRaw = value('at-episode').trim()
      let at = null
      if (seasonRaw || episodeRaw) {
        const atSeason = Number(seasonRaw)
        const atEpisode = Number(episodeRaw)
        if (!Number.isSafeInteger(atSeason) || atSeason < 1 || !Number.isSafeInteger(atEpisode) || atEpisode < 1)
          throw new RangeError('里程碑位置需要同时填写有效的季和集，或两格留空。')
        at = { season:atSeason, episode:atEpisode }
      }
      return {
        event:value('event'), character:value('character'), emotion:value('emotion'),
        actual:value('actual') || 'pending', actualNote:value('actualNote'), at,
      }
    })
    return {
      range:{ start:{ season:number('start-season'), episode:number('start-episode') },
        end:{ season:number('end-season'), episode:number('end-episode') } },
      name:raw('name'), fields, progress:raw('progress') || 'pending', milestones,
    }
  }
  function saveStageNode(node) {
    const id = node?.dataset.stageCard
    if (!id) return
    const existing = getDoc().entries.find(entry => entry.id === id)
    if (!existing) return
    try {
      const values = readStage(node)
      const next = setStage(getDoc(), { id, ...values, source:{ kind:'author' }, dependencies:existing.dependencies ?? [] })
      setDoc(next)
      const fresh = getDoc().entries.find(entry => entry.id === id)
      const chip = host.querySelector(`[data-str-revision="${id}"]`)
      if (chip && fresh) chip.textContent = `第 ${fresh.revision} 次修订`
      const title = host.querySelector(`[data-str-title="${id}"]`)
      if (title) title.textContent = stageName(parseStageBody(fresh?.body) ?? {}, '未命名阶段')
      showProblem('')
      renderCoverage()
      renderLookup()
    } catch (error) {
      showProblem(error.message)
    }
  }

  host.oninput = event => {
    const target = event.target
    if (target.matches?.('#str-endpoint-text') || target.matches?.('[data-str-endpoint-pos]')) {
      const seasonValue = Number($('[data-str-endpoint-pos="season"]')?.value)
      const episodeValue = Number($('[data-str-endpoint-pos="episode"]')?.value)
      const position = Number.isSafeInteger(seasonValue) && seasonValue > 0 &&
        Number.isSafeInteger(episodeValue) && episodeValue > 0
        ? { season:seasonValue, episode:episodeValue } : null
      setDoc(setField(getDoc(), 'endpoint', $('#str-endpoint-text')?.value ?? '', { position }))
      renderCoverage()
      renderLookup()
      return
    }
    if (target.matches?.('[data-str-field]') || target.matches?.('[data-str-ms]')) {
      saveStageNode(target.closest('[data-stage-card]'))
      return
    }
    if (target.matches?.('#str-lookup-season') || target.matches?.('#str-lookup-episode')) {
      renderLookup()
    }
  }

  host.onclick = event => {
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    if (button.id === 'str-add-stage') {
      const next = setStage(getDoc(), {
        range:{ start:{ season, episode:1 }, end:{ season, episode:1 } },
        name:'', fields:{}, progress:'pending', milestones:[],
        source:{ kind:'author' }, dependencies:[],
      })
      setDoc(next)
      renderStages()
      renderCoverage()
      renderLookup()
      showProblem('')
      return
    }
    if (button.dataset.strDeleteStage) {
      const id = button.dataset.strDeleteStage
      setDoc(removeStage(getDoc(), id))
      renderStages()
      renderCoverage()
      renderLookup()
      showProblem('')
      notice('已删除这个阶段；已经保存的集纲、人物起点和正文没有改动。')
      return
    }
    if (button.dataset.strAddMilestone) {
      const node = host.querySelector(`[data-stage-card="${button.dataset.strAddMilestone}"]`)
      if (!node) return
      try {
        const values = readStage(node)
        values.milestones.push({ event:'', character:'', emotion:'', actual:'pending', actualNote:'', at:null })
        setDoc(setStage(getDoc(), { id:button.dataset.strAddMilestone, ...values,
          source:{ kind:'author' }, dependencies:getDoc().entries.find(entry => entry.id === button.dataset.strAddMilestone)?.dependencies ?? [] }))
        renderStages()
        renderCoverage()
        renderLookup()
        showProblem('')
      } catch (error) { showProblem(error.message) }
      return
    }
    if (button.dataset.strRemoveMilestone) {
      const node = button.closest('[data-stage-card]')
      if (!node) return
      try {
        const values = readStage(node)
        values.milestones.splice(Number(button.dataset.strRemoveMilestone), 1)
        const id = node.dataset.stageCard
        setDoc(setStage(getDoc(), { id, ...values,
          source:{ kind:'author' }, dependencies:getDoc().entries.find(entry => entry.id === id)?.dependencies ?? [] }))
        renderStages()
        renderCoverage()
        renderLookup()
        showProblem('')
      } catch (error) { showProblem(error.message) }
      return
    }
    if (button.id === 'str-lookup-go') {
      renderLookup()
      return
    }
    if (button.id === 'str-stop') {
      running?.abort()
      const live = $('#str-live')
      if (live) live.textContent = (live.textContent || '') + '\n正在停下，已保留片段…'
      return
    }
    if (button.dataset.strDrop) {
      dismissed.add(button.dataset.strDrop)
      renderCandidates()
      notice('已放弃这版阶段候选，正式结构没有改动。')
      return
    }
    if (button.dataset.strAdopt) {
      const turn = turns.find(item => item.operation === button.dataset.strAdopt)
      if (turn) adopt(turn)
    }
  }
  $('#str-ask').onsubmit = event => {
    event.preventDefault()
    generate()
  }

  renderStages()
  renderCoverage()
  renderLookup()
  void refreshRemote()
}
