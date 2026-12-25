import { candidateStatus, summaryDependency } from '../../planning/candidate-core.mjs'
import { accept, room, streamPlanning } from '../bridge/assistant.mjs'
import { shelf } from '../bridge/api.mjs'
import { esc, notice } from '../shell/common.mjs'
import { parseStageBody, stageEntries, stageName, stageRangeText } from '../../planning/structure-core.mjs'
import {
  ARC_FIELDS, ARC_LENSES, arcChildren, arcConflicts, arcEpisodes,
  arcLensView, arcLookup, arcName, arcRangeText, mergeArcs, parseArcBody,
  parseArcCandidate, removeArc, setArc, setEpisodeArc, splitArc,
} from '../../planning/arc-core.mjs'

let preferredStage = null
let viewKey = null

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

function sortedStages(doc) {
  return [...stageEntries(doc)].sort((a, b) => {
    if (!a.range) return 1
    if (!b.range) return -1
    return a.range.start.season - b.range.start.season ||
      a.range.start.episode - b.range.start.episode ||
      a.range.end.season - b.range.end.season ||
      a.range.end.episode - b.range.end.episode
  })
}

function sortedChildren(doc, stageId) {
  return [...arcChildren(doc, stageId)].sort((a, b) => {
    if (!a.range) return 1
    if (!b.range) return -1
    return a.range.start.season - b.range.start.season ||
      a.range.start.episode - b.range.start.episode ||
      a.range.end.season - b.range.end.season ||
      a.range.end.episode - b.range.end.episode
  })
}

function rangeFields(range) {
  return {
    startSeason:range?.start?.season ?? '',
    startEpisode:range?.start?.episode ?? '',
    endSeason:range?.end?.season ?? '',
    endEpisode:range?.end?.episode ?? '',
  }
}

function arcCardHtml(doc, entry, stages) {
  const values = parseArcBody(entry.body)
  const range = rangeFields(entry.range)
  const stageOptions = [`<option value="" ${!entry.parent ? 'selected' : ''}>未归属阶段（草稿）</option>`,
    ...stages.map(stage => {
      const valuesOfStage = parseStageBody(stage.body)
      const stageLabel = stageName(valuesOfStage ?? { name:'' }) + (stage.range ? ` · ${stageRangeText(stage.range)}` : ' · 区间待定')
      return `<option value="${stage.id}" ${entry.parent === stage.id ? 'selected' : ''}>${esc(stageLabel)}</option>`
    })].join('')
  if (!values) {
    return `<article class="arc-card" data-arc-card="${entry.id}">
      <header><h3>篇章 · 原文件格式无法核对</h3><span class="map-chip">第 ${entry.revision} 次修订</span></header>
      <p class="map-warning">这个篇章原文件格式无法核对，原文已保留，可撤销为已保存版本后重写。</p>
      <pre class="map-raw">${esc(entry.body)}</pre>
      <div class="map-direction-actions"><button class="mini" type="button" data-arc-delete-btn="${entry.id}">删除这个篇章</button></div>
    </article>`
  }
  const episodes = arcEpisodes(doc, entry.id).map(episode =>
    `<span class="arc-episode-chip">第 ${episode.position.season} 季第 ${episode.position.episode} 集集纲
      <button type="button" class="mini" data-arc-detach="${episode.position.season}:${episode.position.episode}">解除主要归属</button></span>`).join('')
  const splitSeason = entry.range?.start.season ?? ''
  const splitEpisode = entry.range?.start.episode ?? ''
  return `<article class="arc-card" data-arc-card="${entry.id}" data-arc-parent="${entry.parent ?? ''}">
    <header>
      <h3>篇章 · <span data-arc-title="${entry.id}">${esc(arcName(values, '未命名篇章'))}</span></h3>
      <span class="map-chip" data-arc-revision="${entry.id}">第 ${entry.revision} 次修订</span>
      <span class="muted" data-arc-range-text="${entry.id}">${entry.range ? esc(stageRangeText(entry.range)) : '区间待定'}</span>
    </header>
    <label>所属阶段（可空，空了仍是草稿）<select data-arc-field="stage">${stageOptions}</select></label>
    <div class="arc-range">
      <span>起止区间（含两端，可全部留空存草稿）：第
        <input type="number" min="1" max="4294967295" data-arc-field="start-season" value="${range.startSeason}"> 季
        第 <input type="number" min="1" max="4294967295" data-arc-field="start-episode" value="${range.startEpisode}"> 集
        至第 <input type="number" min="1" max="4294967295" data-arc-field="end-season" value="${range.endSeason}"> 季
        第 <input type="number" min="1" max="4294967295" data-arc-field="end-episode" value="${range.endEpisode}"> 集</span>
    </div>
    <label>篇章名称（可空）<input type="text" data-arc-field="name" value="${esc(values.name ?? '')}" placeholder="例如：先解决今晚住处"></label>
    <div class="arc-fields">${ARC_FIELDS.map(def => `<label data-arc-field-label="${def.key}" data-lens="${def.lens}">${def.label}
      <textarea rows="2" data-arc-field="${def.key}" placeholder="${def.label}（可留空）">${esc(values[def.key] ?? '')}</textarea></label>`).join('')}</div>
    <div class="arc-attached">${episodes ? `<strong>已挂到本篇的主要归属：</strong>${episodes}` : '<span class="muted">还没有集纲挂到本篇。</span>'}</div>
    <div class="arc-card-actions">
      <span class="arc-split-box">拆到第
        <input type="number" min="1" max="4294967295" data-arc-split="season" value="${splitSeason}"> 季
        <input type="number" min="1" max="4294967295" data-arc-split="episode" value="${splitEpisode}"> 集
        <button type="button" class="mini" data-arc-split-btn="${entry.id}">拆成两篇</button></span>
      <button type="button" class="mini" data-arc-merge-btn="${entry.id}">与下一篇合并</button>
      <button type="button" class="mini" data-arc-delete-btn="${entry.id}">删除这个篇章</button>
    </div>
  </article>`
}

export function arcView({ host, book, season, page, dirty, getDoc, setDoc, perform, update }) {
  const project = book.project.id
  const mapTarget = { project, document:'map' }
  const summaryTarget = { project, season, document:'summary' }
  let turns = []
  let summaryPage = null
  let summaryUnreadable = false
  let running = null
  let liveText = ''
  let lens = 'all'
  const dismissed = new Set()
  const key = project + ':' + season
  if (viewKey !== key) { viewKey = key; preferredStage = null }
  const stageList = () => sortedStages(getDoc())
  function resolveStage() {
    const stages = stageList()
    if (preferredStage && stages.some(stage => stage.id === preferredStage)) return preferredStage
    preferredStage = stages[0]?.id ?? ''
    return preferredStage
  }

  host.innerHTML = `<section class="arc-board">
    <header class="arc-top">
      <section class="arc-stage-picker">
        <h3>选择阶段展开篇章</h3>
        <label>阶段 <select id="arc-stage-select"></select></label>
        <p id="arc-stage-info" class="muted"></p>
      </section>
      <section class="arc-overview">
        <h3>冲突与承接</h3>
        <div id="arc-notices"></div>
      </section>
    </header>
    <section class="arc-list">
      <header><h3>篇章安排</h3>
        <button class="mini" id="arc-add" type="button">添加一个篇章</button>
        <small>每篇有自己的局部目标或独立情感价值，可拆分、合并、不等长；空档、重叠、跨阶段或归属未定只提示，不自动改期或替作者选择。</small></header>
      <div id="arc-list-body"></div>
      <div id="arc-unassigned"></div>
    </section>
    <section class="arc-lookup">
      <header><h3>按集查看篇章归属</h3>
        <span>第 <input id="arc-lookup-season" type="number" min="1" max="4294967295" value="${season}"> 季
        第 <input id="arc-lookup-episode" type="number" min="1" max="4294967295" value="1"> 集</span>
        <button class="mini" id="arc-lookup-go" type="button">查看归属</button>
      </header>
      <div id="arc-lookup-result"></div>
      <div class="arc-attach-box">
        <label>本集集纲的主要归属 <select id="arc-attach-select"></select></label>
        <button type="button" class="mini" id="arc-attach-save">保存主要归属</button>
        <small>只改集纲挂在哪一篇；原稿、季集和历史身份不变。未挂篇或副线不抢占主要归属。</small>
      </div>
    </section>
    <section class="arc-lenses">
      <header><h3>按线索查看</h3>
        <div class="arc-lens-tabs" role="tablist">
          ${ARC_LENSES.map(item => `<button type="button" class="arc-lens-tab" data-arc-lens="${item.key}" role="tab">${item.label}</button>`).join('')}
        </div>
        <small>只是查看同一份安排的不同角度，不发请求、不另计积分。</small>
      </header>
      <div id="arc-lens-result"></div>
    </section>
    <section class="map-ai arc-ai">
      <header><h3>请编剧只展开选中阶段</h3><small>另计积分 · 只读本季已保存总结、作品前提、指定终点和选中阶段</small></header>
      <p id="arc-basis" class="map-basis">正在核对依据…</p>
      <form id="arc-ask">
        <textarea id="arc-prompt" rows="3" placeholder="可选，例如：第一篇先解决住处问题，第二篇承接债务。"></textarea>
        <div class="map-ai-actions">
          <button class="button" id="arc-generate" type="submit">请编剧构思篇章候选</button>
          <button class="button pause" id="arc-stop" type="button" hidden>停一下</button>
        </div>
        <small>只展开选中的这一个阶段，不生成其他阶段全文；候选只留在这里，由你勾选、改写或明确采用，不改正式结构、其他阶段或已存稿。</small>
      </form>
      <p id="arc-problem" role="alert"></p>
      <div id="arc-live" class="map-live" hidden></div>
      <div id="arc-candidates" class="map-candidates"><p class="muted">正在读取候选…</p></div>
    </section>
  </section>`

  const $ = selector => host.querySelector(selector)
  function showProblem(message) {
    const node = $('#arc-problem')
    if (node) node.textContent = message || ''
  }
  function renderStageSelect() {
    const select = $('#arc-stage-select')
    if (!select) return
    const current = resolveStage()
    select.innerHTML = stageList().length
      ? stageList().map(stage => {
          const values = parseStageBody(stage.body)
          const text = stageName(values ?? { name:'' }) + (stage.range ? ` · ${stageRangeText(stage.range)}` : ' · 区间待定')
          return `<option value="${stage.id}" ${stage.id === current ? 'selected' : ''}>${esc(text)}</option>`
        }).join('')
      : '<option value="">还没有阶段</option>'
    select.value = current
  }
  function renderStageInfo() {
    const node = $('#arc-stage-info')
    if (!node) return
    const stage = stageList().find(item => item.id === resolveStage())
    if (!stage) { node.textContent = '还没有阶段；可以先在全剧结构里添加阶段，或把篇章留作未归属草稿。'; return }
    const values = parseStageBody(stage.body)
    const rangeText = stage.range ? stageRangeText(stage.range) : '阶段区间待定'
    const goal = values?.goal?.trim() ? values.goal.trim() : '阶段目标待定'
    node.textContent = `${stageName(values ?? { name:'' })} · ${rangeText} · ${goal} · 只展开这个阶段`
  }
  function renderList() {
    const box = $('#arc-list-body')
    const unassigned = $('#arc-unassigned')
    if (!box || !unassigned) return
    const doc = getDoc()
    const stages = stageList()
    const selected = resolveStage()
    const stage = stages.find(item => item.id === selected)
    const cards = selected ? sortedChildren(doc, selected) : []
    box.innerHTML = stage
      ? cards.length
        ? `<p class="arc-stage-line">${esc(stageName(parseStageBody(stage.body) ?? { name:'' }))}${stage.range ? ' · ' + esc(stageRangeText(stage.range)) : ''}</p>${cards.map(entry => arcCardHtml(doc, entry, stages)).join('')}`
        : `<p class="muted">「${esc(stageName(parseStageBody(stage.body) ?? { name:'' }))}」还没有篇章。可以直接手写一篇，或明确请编剧只展开这个阶段。</p>`
      : '<p class="muted">还没有阶段。篇章可以先存为未归属草稿。</p>'
    const loose = (doc.entries ?? []).filter(entry => entry.layer === 'arc' && entry.kind === 'arc' &&
      (!entry.parent || !stages.some(stageItem => stageItem.id === entry.parent)))
    unassigned.innerHTML = loose.length
      ? `<h4 class="arc-loose-title">未归属阶段（草稿）</h4>${loose.map(entry => arcCardHtml(doc, entry, stages)).join('')}`
      : ''
    renderLens()
  }
  function renderNotices() {
    const box = $('#arc-notices')
    if (!box) return
    const doc = getDoc()
    const selected = resolveStage() || null
    const { notices } = arcConflicts(doc, selected)
    const hasAnything = (doc.entries ?? []).some(entry => entry.layer === 'arc' || entry.layer === 'structure')
    box.innerHTML = notices.length
      ? `<ul class="arc-notices">${notices.map(item => `<li class="arc-notice ${item.kind}">${esc(item.text)}</li>`).join('')}</ul>`
      : hasAnything
        ? '<p class="muted">篇章覆盖连续，承接清楚。</p>'
        : '<p class="muted">还没有篇章；手写或明确委托构思后再检查冲突。</p>'
  }
  function renderLookup() {
    const box = $('#arc-lookup-result')
    if (!box) return
    const seasonNum = Number($('#arc-lookup-season')?.value)
    const episodeNum = Number($('#arc-lookup-episode')?.value)
    let result
    try { result = arcLookup(getDoc(), seasonNum, episodeNum) }
    catch {
      box.innerHTML = '<p class="map-warning">请填写有效的季号和集号。</p>'
      return
    }
    const stageMatch = result.stage.matches[0]
    const stageText = result.stage.state === 'covered'
      ? `所属阶段：${esc(stageName(stageMatch.fields ?? { name:'' }))}${stageMatch.entry.range ? '（' + esc(stageRangeText(stageMatch.entry.range)) + '）' : ''}`
      : result.stage.state === 'overlap' ? '所属阶段重叠，请在全剧结构核对。' : '所属阶段：不属于任何阶段'
    const matchHtml = result.matches.map(match => {
      const values = match.fields
      const marks = [match.atStart ? '起点' : '', match.atEnd ? '末集' : ''].filter(Boolean).join(' · ')
      const primary = result.primary?.entry.id === match.entry.id ? '<span class="map-chip">主要归属</span>' : ''
      if (!values) return `<article class="arc-lookup-arc"><p class="map-warning">这个篇章原文件格式无法核对，原文已保留。</p><pre class="map-raw">${esc(match.entry.body)}</pre></article>`
      const fields = ARC_FIELDS.filter(def => values[def.key].trim()).map(def =>
        `<div><dt>${def.label}</dt><dd>${esc(values[def.key])}</dd></div>`).join('')
      return `<article class="arc-lookup-arc">
        <h4>${esc(arcName(values))}（${esc(arcRangeText(match.entry.range))}）${marks ? ` <span class="map-chip">${marks}</span>` : ''} ${primary}</h4>
        <dl class="arc-lookup-fields">${fields || '<div><dt>内容</dt><dd>待定</dd></div>'}</dl>
      </article>`
    }).join('')
    const heading = result.matches.length
      ? result.matches.length > 1
        ? `<p class="map-warning">一集落入两篇：第 ${seasonNum} 季第 ${episodeNum} 集同时在 ${result.matches.length} 个篇章区间内，请由作者指定主要归属。</p>`
        : ''
      : `<p class="map-warning">第 ${seasonNum} 季第 ${episodeNum} 集不在任何篇章区间内。</p>`
    const warnings = result.warnings.length
      ? `<ul class="arc-warnings">${result.warnings.map(text => `<li class="map-warning">${esc(text)}</li>`).join('')}</ul>` : ''
    const unattached = result.matches.length === 1 && !result.primary
      ? '<p class="arc-unattached-note">本集在区间内，但还没有由作者指定主要归属；写作时不自动带入篇章约束。</p>' : ''
    const previous = result.previous.entry
      ? `「${esc(arcName(result.previous.fields ?? { name:'' }))}」（${esc(arcRangeText(result.previous.entry.range))}）` : '待定'
    const next = result.next.entry
      ? `「${esc(arcName(result.next.fields ?? { name:'' }))}」（${esc(arcRangeText(result.next.entry.range))}）` : '待定'
    box.innerHTML = `<p class="arc-stage-ground">${stageText}</p>
      <p class="arc-sequence">承接顺序：前篇 ${previous} → 本集 → 后续 ${next}</p>
      ${heading}${warnings}${unattached}${matchHtml || '<p class="muted">本集暂无区间内篇章。</p>'}`
    const attach = $('#arc-attach-select')
    if (attach) {
      const all = [...arcEntriesFlat(getDoc())].sort((a, b) => {
        if (!a.range) return 1
        if (!b.range) return -1
        return a.range.start.season - b.range.start.season || a.range.start.episode - b.range.start.episode
      })
      const current = result.attached?.entry.id ?? ''
      attach.innerHTML = `<option value="">未指定主要归属（写作不自动带入）</option>` + all.map(entry =>
        `<option value="${entry.id}">「${esc(arcName(parseArcBody(entry.body) ?? { name:'' }))}」（${esc(arcRangeText(entry.range))}）</option>`).join('')
      attach.value = all.some(entry => entry.id === current) ? current : ''
      attach.disabled = !all.length
    }
    const attachButton = $('#arc-attach-save')
    if (attachButton) attachButton.disabled = false
  }
  function arcEntriesFlat(doc) {
    return (doc.entries ?? []).filter(entry => entry.layer === 'arc' && entry.kind === 'arc')
  }
  function renderLens() {
    const box = $('#arc-lens-result')
    if (!box) return
    for (const tab of host.querySelectorAll('[data-arc-lens]')) {
      const on = tab.dataset.arcLens === lens
      tab.classList.toggle('active', on)
      tab.setAttribute('aria-selected', on ? 'true' : 'false')
    }
    const selected = resolveStage()
    if (!selected) { box.innerHTML = '<p class="muted">先选择一个阶段，再按人物、剧情或情感查看线索。</p>'; return }
    const view = arcLensView(getDoc(), selected, lens)
    const arcs = view.arcs.filter(arc => arc.fields.length)
    const arcHtml = arcs.map(arc => `<article class="arc-lens-arc" data-arc-lens-arc="${arc.id}">
      <h4>${esc(arc.name)}（${esc(arcRangeText(arc.range))}）</h4>
      <dl class="arc-lookup-fields">${arc.fields.map(field =>
        `<div><dt>${field.label}</dt><dd>${esc(field.text)}</dd></div>`).join('')}</dl>
    </article>`).join('')
    const milestoneHtml = view.milestones.length
      ? `<div class="arc-lens-milestones"><h4>阶段里程碑里的这一线索</h4>${view.milestones.map(m => `<p>${m.at ? `第 ${m.at.season} 季第 ${m.at.episode} 集 · ` : ''}${m.fields.map(field => `${field.label}：${esc(field.text)}`).join('；')}</p>`).join('')}</div>`
      : ''
    box.innerHTML = arcHtml || milestoneHtml
      ? `${arcHtml}${milestoneHtml}`
      : '<p class="muted">这一线索下还没有篇章安排。</p>'
  }
  function renderBasis() {
    const node = $('#arc-basis')
    if (!node) return
    const stage = stageList().find(item => item.id === resolveStage())
    const stageText = stage ? stageName(parseStageBody(stage.body) ?? { name:'' }) : '未选择阶段'
    const summary = !summaryPage
      ? (summaryUnreadable ? '暂时没能读取，当前版本无法核对' : '正在核对…')
      : summaryPage.status === 'saved' && summaryPage.text.trim()
        ? `第 ${summaryPage.revision?.number ?? 0} 版`
        : '未保存（只读补充）'
    node.textContent = `依据：本季灵感总结 ${summary}，以及作品前提、指定终点和选中阶段「${stageText}」；不读取其他阶段全文。`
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
    const stage = stageList().find(item => item.id === turn.stageId)
    const stageNote = turn.stageId
      ? `<p class="map-meta">所属阶段：${esc(stage ? stageName(parseStageBody(stage.body) ?? { name:'' }) : '已改动或已删除')}</p>` : ''
    let parsed = null
    let body = ''
    if (turn.state !== 'written') {
      body = `<p class="map-warning">${turn.state === 'running' ? '正在构思候选。' : '没有收全，原文片段已保留，不能当作候选采用。'}</p>
        ${turn.body ? `<pre class="map-raw">${esc(turn.body)}</pre>` : ''}`
    } else {
      parsed = parseArcCandidate(turn.body)
      if (!parsed.ok) {
        body = `<p class="map-warning">返回格式无法核对，原文已保留；可以手动整理到上面的篇章里，不会自动重试或另收费。</p><pre class="map-raw">${esc(turn.body)}</pre>`
      } else {
        body = parsed.arcs.map((arc, index) => `<article class="arc-candidate-arc" data-arc-candidate-item="${index}">
          <h4><label><input type="checkbox" data-arc-pick value="${index}" checked> ${esc(arc.name ? arc.name : '未命名篇章')} · ${esc(arcRangeText(arc.range))}</label></h4>
          <dl class="arc-lookup-fields">${ARC_FIELDS.filter(def => arc.fields[def.key].trim()).map(def =>
            `<div><dt>${def.label}</dt><dd>${esc(arc.fields[def.key])}</dd></div>`).join('')}</dl>
        </article>`).join('')
      }
    }
    const action = status.adoptable && parsed?.ok
      ? `<button class="mini" type="button" data-arc-adopt="${turn.operation}">采用勾选的篇章</button>` : ''
    const dismiss = status.adopted ? ''
      : `<button class="mini" type="button" data-arc-drop="${turn.operation}">放弃</button>`
    return `<details class="map-candidate" data-arc-candidate="${turn.operation}" ${status.adopted || status.adoptable ? 'open' : ''}>
      <summary>${esc(turn.prompt)} ${adopted}</summary>
      ${stageNote}
      <p class="map-meta">${esc(basis)} · ${esc(usageLine(turn))}</p>
      ${warning}${body}
      ${action || dismiss ? `<div class="map-direction-actions">${action}${dismiss}</div>` : ''}
    </details>`
  }
  function renderCandidates() {
    const box = $('#arc-candidates')
    if (!box) return
    const list = turns.filter(turn => turn.kind === 'arc' && !dismissed.has(turn.operation)).reverse()
    if (!list.length) {
      box.innerHTML = '<p class="muted">还没有篇章候选。手写也能直接保存；明确委托构思后，候选只留在这里。</p>'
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
      if (host.isConnected) showProblem('暂时没能连接编剧。篇章安排仍可手写保存。')
    }
    try {
      const fresh = await shelf('read', { target:summaryTarget })
      if (!host.isConnected) return
      summaryPage = fresh
      summaryUnreadable = false
    } catch {
      summaryPage = null
      summaryUnreadable = true
      if (host.isConnected) showProblem('本季灵感总结暂时没能读取，当前依据版本无法核对；篇章安排仍可手写保存。')
    }
    if (!host.isConnected) return
    renderBasis()
    renderCandidates()
  }
  function setGenerating(active) {
    const generate = $('#arc-generate')
    const stop = $('#arc-stop')
    const prompt = $('#arc-prompt')
    if (generate) generate.hidden = active
    if (stop) stop.hidden = !active
    if (prompt) prompt.readOnly = active
    const live = $('#arc-live')
    if (live) { live.hidden = !active; if (!active) live.textContent = '' }
  }
  async function generate() {
    if (running) return
    if (dirty()) return showProblem('请先保存或取消手里的修改，再请编剧构思。')
    const stageId = resolveStage()
    if (!stageId) return showProblem('先选择一个阶段，再请编剧只展开这个阶段的篇章。')
    const promptBox = $('#arc-prompt')
    const prompt = promptBox?.value.trim() || '请只展开选中阶段，按故事需要拆出各有结果、互有承接的篇章候选。'
    showProblem('')
    const controller = new AbortController()
    running = controller
    liveText = ''
    setGenerating(true)
    const live = $('#arc-live')
    if (live) live.textContent = '正在只展开选中阶段…'
    let operation
    let outcome = 'stopped'
    try {
      operation = crypto.randomUUID()
      const request = { project, season, operation, kind:'arc', stageId, prompt }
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
    const box = host.querySelector(`[data-arc-candidate="${turn.operation}"]`)
    const picked = [...(box?.querySelectorAll('[data-arc-pick]:checked') ?? [])].map(input => Number(input.value))
    if (!picked.length) return showProblem('先勾选要采用的篇章，再点采用。')
    const stageId = turn.stageId
    if (!stageId) return showProblem('这版候选没有所属阶段，无法采用。')
    showProblem('')
    return perform(async () => {
      try {
        const saved = await accept({ project, season, part:'map', operation:turn.operation, selected:picked })
        if (!host.isConnected) return
        notice(saved.adoption?.message ?? '篇章已保存，已从本机读回。')
        if (saved.adoption?.state === 'superseded') return refreshMapPage(saved.adoption.message)
        preferredStage = stageId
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
  function readArcNode(node) {
    const raw = key => node.querySelector(`[data-arc-field="${key}"]`)?.value ?? ''
    const rawNumber = key => node.querySelector(`[data-arc-field="${key}"]`)?.value?.trim() ?? ''
    const parts = ['start-season', 'start-episode', 'end-season', 'end-episode'].map(rawNumber)
    let range = null
    if (parts.some(Boolean)) {
      if (parts.some(value => !value))
        throw new RangeError('篇章起止季集无效：请把开始和结束的季、集都填完整，或全部留空。')
      const numbers = parts.map(Number)
      if (numbers.some(value => !Number.isSafeInteger(value) || value < 1 || value > 4294967295))
        throw new RangeError('篇章起止季集无效：请填写有效的季号和集号。')
      range = { start:{ season:numbers[0], episode:numbers[1] }, end:{ season:numbers[2], episode:numbers[3] } }
    }
    const fields = Object.fromEntries(ARC_FIELDS.map(def => [def.key, raw(def.key)]))
    return { range, name:raw('name'), fields, stageId:node.querySelector('[data-arc-field="stage"]')?.value || null }
  }
  function saveArcNode(node, { rerender = false } = {}) {
    const id = node?.dataset.arcCard
    if (!id) return false
    const existing = getDoc().entries.find(entry => entry.id === id)
    if (!existing) return false
    try {
      const values = readArcNode(node)
      const next = setArc(getDoc(), { id, ...values, source:{ kind:'author' }, dependencies:existing.dependencies ?? [] })
      setDoc(next)
      const fresh = getDoc().entries.find(entry => entry.id === id)
      const chip = host.querySelector(`[data-arc-revision="${id}"]`)
      if (chip && fresh) chip.textContent = `第 ${fresh.revision} 次修订`
      const title = host.querySelector(`[data-arc-title="${id}"]`)
      if (title) title.textContent = arcName(parseArcBody(fresh?.body) ?? { name:'' })
      const rangeNode = host.querySelector(`[data-arc-range-text="${id}"]`)
      if (rangeNode) rangeNode.textContent = fresh?.range ? stageRangeText(fresh.range) : '区间待定'
      showProblem('')
      renderNotices()
      renderStageInfo()
      renderLookup()
      renderLens()
      if (rerender) renderList()
      return true
    } catch (error) {
      showProblem(error.message)
      return false
    }
  }
  function episodeFromKey(value) {
    const [s, e] = String(value).split(':').map(Number)
    return { season:s, episode:e }
  }

  host.onchange = event => {
    const target = event.target
    if (target.matches?.('#arc-stage-select')) {
      preferredStage = target.value
      showProblem('')
      renderStageSelect()
      renderStageInfo()
      renderList()
      renderNotices()
      renderBasis()
      return
    }
    if (target.matches?.('[data-arc-field="stage"]')) {
      const node = target.closest('[data-arc-card]')
      if (!node) return
      if (saveArcNode(node)) {
        renderList()
        renderStageInfo()
      }
    }
  }
  host.oninput = event => {
    const target = event.target
    if (target.matches?.('[data-arc-field]') && !target.matches?.('select')) {
      const node = target.closest('[data-arc-card]')
      if (node) saveArcNode(node)
      return
    }
    if (target.matches?.('#arc-lookup-season') || target.matches?.('#arc-lookup-episode')) renderLookup()
  }
  host.onclick = event => {
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    if (button.id === 'arc-add') {
      try {
        const next = setArc(getDoc(), {
          stageId:resolveStage() || null, range:null, name:'', fields:{},
          source:{ kind:'author' }, dependencies:[],
        })
        setDoc(next)
        renderList()
        renderNotices()
        renderStageInfo()
        renderLookup()
        renderLens()
        showProblem('')
        const card = host.querySelector('[data-arc-card]:last-of-type input[data-arc-field="name"]')
        card?.focus?.()
      } catch (error) { showProblem(error.message) }
      return
    }
    if (button.dataset.arcDeleteBtn) {
      const id = button.dataset.arcDeleteBtn
      setDoc(removeArc(getDoc(), id))
      renderList()
      renderNotices()
      renderStageInfo()
      renderLookup()
      renderLens()
      showProblem('')
      notice('已删除这个篇章；挂在上面的集纲已解除归属，原稿、季集和历史身份没有改动。')
      return
    }
    if (button.dataset.arcSplitBtn) {
      const id = button.dataset.arcSplitBtn
      const node = host.querySelector(`[data-arc-card="${id}"]`)
      if (!node) return
      try {
        const seasonNum = Number(node.querySelector('[data-arc-split="season"]')?.value)
        const episodeNum = Number(node.querySelector('[data-arc-split="episode"]')?.value)
        const next = splitArc(getDoc(), id, { season:seasonNum, episode:episodeNum })
        setDoc(next)
        renderList()
        renderNotices()
        renderStageInfo()
        renderLookup()
        renderLens()
        showProblem('')
        notice('已拆成两篇；原版仍留在故事地图已保存版本里，可以恢复。')
      } catch (error) { showProblem(error.message) }
      return
    }
    if (button.dataset.arcMergeBtn) {
      const id = button.dataset.arcMergeBtn
      const doc = getDoc()
      const entry = doc.entries.find(item => item.id === id)
      if (!entry) return
      const siblings = sortedChildren(doc, entry.parent)
      const at = siblings.findIndex(item => item.id === id)
      const nextArc = siblings[at + 1]
      if (!nextArc) { showProblem('本篇后面没有同一阶段下的相邻篇章可合并。'); return }
      try {
        const next = mergeArcs(doc, id, nextArc.id)
        setDoc(next)
        renderList()
        renderNotices()
        renderStageInfo()
        renderLookup()
        renderLens()
        showProblem('')
        notice('已合并相邻两篇；原版仍留在故事地图已保存版本里，可以恢复。')
      } catch (error) { showProblem(error.message) }
      return
    }
    if (button.dataset.arcDetach) {
      const { season:s, episode:e } = episodeFromKey(button.dataset.arcDetach)
      try {
        setDoc(setEpisodeArc(getDoc(), s, e, null))
        renderList()
        renderNotices()
        renderLookup()
        renderLens()
        showProblem('')
        notice(`第 ${s} 季第 ${e} 集集纲已解除主要归属；原稿、季集和历史身份不变。`)
      } catch (error) { showProblem(error.message) }
      return
    }
    if (button.id === 'arc-lookup-go') {
      renderLookup()
      return
    }
    if (button.id === 'arc-attach-save') {
      const seasonNum = Number($('#arc-lookup-season')?.value)
      const episodeNum = Number($('#arc-lookup-episode')?.value)
      const arcId = $('#arc-attach-select')?.value || null
      try {
        const next = setEpisodeArc(getDoc(), seasonNum, episodeNum, arcId)
        if (next === getDoc()) {
          showProblem('')
          notice('这一集的主要归属没有变化。')
          return
        }
        setDoc(next)
        renderList()
        renderNotices()
        renderLookup()
        renderLens()
        showProblem('')
        notice(arcId
          ? `第 ${seasonNum} 季第 ${episodeNum} 集集纲已挂到篇章；原稿、季集和历史身份不变。`
          : `第 ${seasonNum} 季第 ${episodeNum} 集集纲已解除主要归属；原稿、季集和历史身份不变。`)
      } catch (error) { showProblem(error.message) }
      return
    }
    if (button.dataset.arcLens) {
      lens = button.dataset.arcLens
      renderLens()
      return
    }
    if (button.id === 'arc-stop') {
      running?.abort()
      const live = $('#arc-live')
      if (live) live.textContent = (live.textContent || '') + '\n正在停下，已保留片段…'
      return
    }
    if (button.dataset.arcDrop) {
      dismissed.add(button.dataset.arcDrop)
      renderCandidates()
      notice('已放弃这版篇章候选，正式结构没有改动。')
      return
    }
    if (button.dataset.arcAdopt) {
      const turn = turns.find(item => item.operation === button.dataset.arcAdopt)
      if (turn) adopt(turn)
    }
  }
  $('#arc-ask').onsubmit = event => {
    event.preventDefault()
    generate()
  }

  renderStageSelect()
  renderStageInfo()
  renderList()
  renderNotices()
  renderLookup()
  renderBasis()
  void refreshRemote()
}
