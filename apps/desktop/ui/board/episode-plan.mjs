import { candidateStatus } from '../../planning/candidate-core.mjs'
import { accept, room, streamPlanning } from '../bridge/assistant.mjs'
import { shelf } from '../bridge/api.mjs'
import { esc, notice } from '../shell/common.mjs'
import { parseMap } from '../../planning/story-map-core.mjs'
import {
  BEAT_FIELDS, EPISODE_FIELDS, addBeat, beatEntries,
  beatFields, deleteBeat, episodeEntries, episodeEntryAt, episodeFields,
  episodeState, moveBeat, parseEpisodePlanCandidate, parseSceneCandidate, removeEpisodePlan,
  resolveEpisodeDependencies, setEpisodePlan, updateBeat,
} from '../../planning/episode-plan-core.mjs'

const rangeMemory = { project:null, season:null, start:null, end:null }

function fact(kind, entry) {
  const fields = entry ? episodeFields(entry) : null
  if (!fields) return entry && entry.body ? `<p class="plan-warning">这集原文件格式无法核对，原文已保留。</p><pre class="map-raw">${esc(entry.body)}</pre>` : ''
  return EPISODE_FIELDS.map(def => `<label>${def.label}<textarea data-plan-field="${def.key}" data-plan-ep="${entry.position.episode}"
    placeholder="${def.label}（可留空）">${esc(fields[def.key] ?? '')}</textarea></label>`).join('')
}

function beatHtml(entry, index, total) {
  const fields = beatFields(entry) ?? { content:'', audience:'', known:'', choice:'' }
  const title = fields.content.trim() || fields.audience.trim() || '第 ' + (index + 1) + ' 场'
  return `<details class="plan-beat" data-plan-beat="${entry.id}">
    <summary>${index + 1}. ${esc(title)}</summary>
    <div class="plan-beat-fields">${BEAT_FIELDS.map(def => `<label>${def.label}<textarea data-plan-beat-field="${def.key}"
      data-plan-beat-id="${entry.id}" data-plan-ep="${entry.position.episode}"
      placeholder="${def.label}（可留空）">${esc(fields[def.key] ?? '')}</textarea></label>`).join('')}</div>
    <div class="plan-beat-actions">
      <button class="mini" data-plan-move-beat="${entry.id}" data-plan-ep="${entry.position.episode}" data-dir="-1" ${index === 0 ? 'disabled' : ''}>前移</button>
      <button class="mini" data-plan-move-beat="${entry.id}" data-plan-ep="${entry.position.episode}" data-dir="1" ${index === total - 1 ? 'disabled' : ''}>后移</button>
      <button class="mini" data-plan-supplement-beat="${entry.id}" data-plan-ep="${entry.position.episode}">补写这场</button>
      <button class="mini" data-plan-delete-beat="${entry.id}" data-plan-ep="${entry.position.episode}">删除这场</button>
    </div>
  </details>`
}

function candidateUsage(turn) {
  const usage = turn.meta?.usage
  const state = turn.state === 'written' ? '' :
    turn.state === 'stopped' ? '已停止 · 保留片段' :
      turn.state === 'interrupted' ? '已中断 · 保留片段' :
        turn.state === 'running' ? '正在构思' : '未完成 · 保留片段'
  const tokens = usage ? ' · 用量 ' + ((usage.input ?? 0) + (usage.output ?? 0)).toLocaleString('zh-CN') + ' Token' : ' · 用量待核'
  const time = turn.meta?.elapsed ? ' · ' + Math.ceil(turn.meta.elapsed / 1000) + ' 秒' : ''
  return state + time + tokens
}

function candidateBasis(turn, season, summaryPage) {
  const dep = (turn.dependencies ?? []).find(item => item?.target?.document === 'summary' && item.target.season === season)
  const rev = dep?.revision?.number ?? 0
  const kind = turn.scene ? `第 ${turn.scene.episode} 集选中场` : '选中第 ' + (turn.episodes ?? []).join('、') + ' 集'
  if (!summaryPage) return `依据：${kind} · 第 ${season} 季灵感总结生成时第 ${rev} 版 · 当前版本暂时没能读取，无法核对是否已过期`
  const current = summaryPage.revision?.number ?? 0
  return `依据：${kind} · 第 ${season} 季灵感总结生成时第 ${rev} 版 · 当前第 ${current} 版${rev !== current ? ' · 已过期' : ''}`
}

export function episodePlan({ host, book, season, page, dirty, getDoc, setDoc, perform, update }) {
  const project = book.project.id
  const mapTarget = { project, document:'map' }
  const summaryTarget = { project, season, document:'summary' }
  let turns = []
  let summaryPage = null
  let summaryUnreadable = false
  let running = null
  let liveText = ''
  const dismissed = new Set()

  const doc0 = getDoc()
  const existing = episodeEntries(doc0, season).map(entry => entry.position.episode)
  const remembered = rangeMemory.project === project && rangeMemory.season === season
  let start = remembered && rangeMemory.start ? rangeMemory.start : existing.length ? Math.min(...existing) : 1
  let end = remembered && rangeMemory.end ? rangeMemory.end : existing.length ? Math.max(...existing) : 1

  host.innerHTML = `<section class="plan-board">
    <header class="plan-tools">
      <div class="plan-range">
        <span>按集排集纲：第 <input id="plan-start" type="number" min="1" max="4294967295" value="${start}"> 集 至 第
        <input id="plan-end" type="number" min="1" max="4294967295" value="${end}"> 集</span>
        <button class="mini" id="plan-show" type="button">展开这几集</button>
        <small>只看选中的几集，未选中的集保持原样；一次最多 12 集。</small>
      </div>
      <div class="plan-generate">
        <label for="plan-prompt">补充要求（可留空）</label>
        <textarea id="plan-prompt" rows="2" placeholder="例如：第 5 集交欠条，第 6 集烧毁，第 7 集房东追租。"></textarea>
        <label class="plan-check"><input id="plan-annotate" type="checkbox" checked> 同时附上关键场次（可不写，也可不展开）</label>
        <div class="plan-generate-actions">
          <button class="button" id="plan-generate" type="button">按选中集构思集纲</button>
          <button class="button pause" id="plan-stop" type="button" hidden>停一下</button>
        </div>
      </div>
      <p id="plan-basis" class="map-basis">正在核对依据…</p>
      <p id="plan-problem" role="alert"></p>
      <div id="plan-live" class="map-live" hidden></div>
    </header>
    <div id="plan-episodes"></div>
    <section class="plan-candidates">
      <header><h3>集纲候选</h3><small>展开查看不发请求；候选不改正式地图，也不写正文或剧情事实</small></header>
      <div id="plan-candidate-list"><p class="muted">正在读取候选…</p></div>
    </section>
  </section>`

  const $ = selector => host.querySelector(selector)
  const episodeBox = () => $('#plan-episodes')
  const candidateBox = () => $('#plan-candidate-list')
  function showProblem(message) {
    const node = $('#plan-problem')
    if (node) node.textContent = message || ''
  }
  function manuscriptSaved(episode) {
    return (book.entries ?? []).some(entry => entry.project === project && entry.season === season && entry.episode === episode)
  }
  function readSavedDoc() {
    try { return parseMap(page.text, project) } catch { return null }
  }
  function selectedRange() {
    const a = Number($('#plan-start')?.value)
    const b = Number($('#plan-end')?.value)
    if (!Number.isSafeInteger(a) || a < 1 || !Number.isSafeInteger(b) || b < a) {
      showProblem('请填写有效的起止集号。'); return null
    }
    if (b - a + 1 > 12) { showProblem('一次最多展开 12 集。'); return null }
    return { start:a, end:b }
  }
  function ranges() {
    const list = []
    for (let n = start; n <= end; n++) list.push(n)
    return list
  }
  function fieldInputs(ep) {
    const node = host.querySelector(`[data-plan-episode="${ep}"]`)
    if (!node) return null
    const fields = {}
    for (const def of EPISODE_FIELDS)
      fields[def.key] = node.querySelector(`[data-plan-field="${def.key}"]`)?.value ?? ''
    return fields
  }
  function updateStateChip(ep) {
    const chip = host.querySelector(`[data-plan-state="${ep}"]`)
    if (chip) chip.textContent = episodeState(episodeEntryAt(getDoc(), season, ep), manuscriptSaved(ep))
  }
  function dependencyText(doc, entry) {
    if (!entry) return ''
    return (entry.dependencies ?? []).filter(dep => dep?.target?.entry && dep.target.season === season)
      .map(dep => dep.target.episode).filter(Number.isSafeInteger).filter((v, i, a) => a.indexOf(v) === i).join(',')
  }
  function restoreFromSaved(ep, savedDoc) {
    const current = getDoc()
    const oldEntry = episodeEntryAt(current, season, ep)
    let entries = current.entries.filter(entry => entry !== oldEntry &&
      !(oldEntry && entry.layer === 'beat' && entry.parent === oldEntry.id))
    const savedEntry = episodeEntryAt(savedDoc, season, ep)
    if (savedEntry) entries = [...entries, savedEntry, ...beatEntries(savedDoc, savedEntry.id)]
    setDoc({ ...current, entries })
  }
  function renderEpisodes() {
    const doc = getDoc()
    const box = episodeBox()
    if (!box) return
    box.innerHTML = ranges().map(ep => {
      const entry = episodeEntryAt(doc, season, ep)
      const fields = entry ? episodeFields(entry) : null
      const blank = fields?.blank === true
      const beats = entry && fields && !blank ? beatEntries(doc, entry.id) : []
      const state = episodeState(entry, manuscriptSaved(ep))
      const parentNote = entry?.parent ? '所属阶段/篇章：已连接' : '所属阶段/篇章：待定'
      const normal = entry && fields && !blank
      const raw = entry && !fields ? `<p class="plan-warning">这集原文件格式无法核对，原文已保留，可撤销为已保存版本后重写。</p><pre class="map-raw">${esc(entry.body)}</pre>` : ''
      const blankNote = blank ? '<p class="plan-blank">这一集已明确留白，暂不安排任务。</p>' : ''
      const actions = [
        normal || raw ? `<button class="mini" data-plan-blank="${ep}" type="button">改为明确留白</button>` : '',
        blank ? `<button class="mini" data-plan-unblank="${ep}" type="button">取消留白，改回待定</button>` : '',
        entry ? `<button class="mini" data-plan-undo="${ep}" type="button">恢复为已保存版本</button>` : '',
      ].join('')
      return `<article class="plan-episode" data-plan-episode="${ep}">
        <header><h3>第 ${ep} 集</h3><span class="plan-chip" data-plan-state="${ep}">${state}</span>
          <span class="muted">${parentNote}</span></header>
        ${raw}${blankNote}
        <div class="plan-fields">${normal ? fact('episode', entry) : blank ? '' :
          EPISODE_FIELDS.map(def => `<label>${def.label}<textarea data-plan-field="${def.key}" data-plan-ep="${ep}"
            placeholder="${def.label}（可留空）">${esc(fields?.[def.key] ?? '')}</textarea></label>`).join('')}</div>
        ${normal ? `<div class="plan-meta-row">
          <span class="muted">第 ${entry.id ? entry.revision : 1} 次修订</span>
          <label>明确承接上游集号（可留空）<input type="text" data-plan-depends="${ep}" value="${esc(dependencyText(doc, entry))}" placeholder="例如：5"></label>
        </div>` : ''}
        ${normal ? `<section class="plan-beats">
          <h4>关键场次（可选，按顺序；展开查看不发请求）</h4>
          ${beats.map((beat, index) => beatHtml(beat, index, beats.length)).join('')}
          <div class="plan-beat-add">
            <strong>加一场</strong>
            ${BEAT_FIELDS.map(def => `<label>${def.label}<textarea data-plan-new-beat="${def.key}" data-plan-ep="${ep}"
              placeholder="${def.label}（可留空）"></textarea></label>`).join('')}
            <button class="mini" data-plan-add-beat="${ep}" type="button">加入本集</button>
          </div></section>` : ''}
        <footer class="plan-episode-actions">${actions}</footer>
      </article>`
    }).join('')
  }
  function applyRange() {
    const range = selectedRange()
    if (!range) return false
    start = range.start
    end = range.end
    Object.assign(rangeMemory, { project, season, start, end })
    renderEpisodes()
    return true
  }
  function updateBasis() {
    const node = $('#plan-basis')
    if (!node) return
    if (!summaryPage)
      node.textContent = summaryUnreadable
        ? '本季灵感总结暂时没能读取，当前版本无法核对；集纲仍可手写保存。'
        : '正在核对依据…'
    else if (summaryPage.status === 'saved' && summaryPage.text.trim())
      node.textContent = `依据：第 ${season} 季已保存灵感总结（第 ${summaryPage.revision?.number ?? 0} 版）和本作品已保存的地图条目。只读这两份材料。`
    else node.textContent = `本季还没有已保存的灵感总结；这次只读本作品已保存的地图条目和你的补充。`
  }
  function turnGate(turn) {
    const status = candidateStatus(turn, { project, season, summaryRevision:summaryPage?.revision?.number ?? -1,
      mapRevision:page.revision?.number ?? 0, mapOperation:page.receipt?.operation })
    return !summaryPage && status && !status.adopted
      ? { ...status, adoptable:false, code:'summary_unreadable',
        reason:'本季灵感总结暂时没能读取，无法核对这版候选的依据，请重新读取。' } : status
  }
  function episodeCandidateHtml(turn, parsed, status) {
    return parsed.episodes.map(item => {
      const fields = EPISODE_FIELDS.map(def => `<div><dt>${def.label}</dt><dd>${item.fields[def.key] ? esc(item.fields[def.key]) : '<span class="muted">留空</span>'}</dd></div>`).join('')
      const scenes = item.scenes.length ? `<details class="plan-candidate-scenes"><summary>${item.scenes.length} 场关键场次附注</summary>
        ${item.scenes.map((scene, index) => `<div class="plan-candidate-scene"><strong>第 ${index + 1} 场</strong>
          ${BEAT_FIELDS.filter(def => scene[def.key]).map(def => `<p><span>${def.label}：</span>${esc(scene[def.key])}</p>`).join('')}</div>`).join('')}
        </details>` : ''
      const depends = item.dependsOn.length ? `<p class="muted">明确承接：第 ${item.dependsOn.join('、')} 集</p>` : ''
      return `<article class="plan-candidate-episode">
        <label class="plan-pick"><input type="checkbox" data-plan-pick-ep="${item.episode}" data-plan-turn="${turn.operation}"
          value="${item.episode}" ${status.adoptable ? 'checked' : 'disabled'}> <strong>采用第 ${item.episode} 集这一版</strong></label>
        <dl>${fields}</dl>${depends}${scenes}
      </article>`
    }).join('')
  }
  function candidateHtml(turn) {
    const status = turnGate(turn)
    const warning = status.reason && status.reason !== '已采用'
      ? `<p class="map-warning" role="status">${esc(status.reason)}</p>` : ''
    const adopted = status.adopted ? '<span class="map-chip">已采用</span>' : ''
    let body = ''
    let action = ''
    if (turn.state !== 'written') {
      body = `<p class="map-warning">${turn.state === 'running' ? '正在构思候选。' : '没有收全，原文片段已保留，不能当作候选采用。'}</p>
        ${turn.body ? `<pre class="map-raw">${esc(turn.body)}</pre>` : ''}`
    } else if (turn.scene) {
      const parsed = parseSceneCandidate(turn.body, { episode:turn.scene.episode })
      if (!parsed.ok) {
        body = `<p class="map-warning">返回格式无法核对，原文已保留；可以手动整理到对应场次里，不会自动重试或另收费。</p><pre class="map-raw">${esc(turn.body)}</pre>`
      } else {
        body = `<article class="plan-candidate-episode"><strong>第 ${turn.scene.episode} 集 · 补写选中场</strong>
          ${BEAT_FIELDS.map(def => `<p><span>${def.label}：</span>${parsed.scene[def.key] ? esc(parsed.scene[def.key]) : '<span class="muted">留空</span>'}</p>`).join('')}
          </article>`
        if (status.adoptable)
          action = `<button class="mini" data-plan-adopt-scene="${turn.operation}" type="button">采用这场</button>`
      }
    } else {
      const parsed = parseEpisodePlanCandidate(turn.body, { episodes:turn.episodes })
      if (!parsed.ok) {
        body = `<p class="map-warning">返回格式无法核对，原文已保留；可以手动整理到上面的集纲里，不会自动重试或另收费。</p><pre class="map-raw">${esc(turn.body)}</pre>`
      } else {
        body = episodeCandidateHtml(turn, parsed, status)
        if (status.adoptable)
          action = `<button class="mini" data-plan-adopt-turn="${turn.operation}" type="button">采用勾选的集</button>`
      }
    }
    const dismiss = status.adopted ? '' :
      `<button class="mini" data-plan-drop-turn="${turn.operation}" type="button">放弃</button>`
    return `<details class="map-candidate" data-plan-candidate="${turn.operation}" ${status.adopted || status.adoptable ? 'open' : ''}>
      <summary>${esc(turn.prompt)} ${adopted}</summary>
      <p class="map-meta">${esc(candidateBasis(turn, season, summaryPage))} · ${esc(candidateUsage(turn))}</p>
      ${warning}${body}
      ${action || dismiss ? `<div class="map-direction-actions">${action}${dismiss}</div>` : ''}
      ${status.adopted ? '' : ''}
    </details>`
  }
  function renderCandidates() {
    const box = candidateBox()
    if (!box) return
    const list = turns.filter(turn => turn.kind === 'episode-plan' && !dismissed.has(turn.operation)).reverse()
    if (!list.length) {
      box.innerHTML = '<p class="muted">还没有集纲候选。手写也能直接保存；明确委托后，候选只留在这里。</p>'
      return
    }
    box.innerHTML = list.map(candidateHtml).join('')
  }
  async function refreshRemote() {
    let roomOk = true
    try {
      const session = await room({ project, season, part:'map' })
      if (!host.isConnected) return false
      if (session.offline) notice(session.offline)
      turns = session.turns ?? []
    } catch {
      roomOk = false
      if (host.isConnected) showProblem('暂时没能连接编剧。集纲仍可手写保存。')
    }
    try {
      const fresh = await shelf('read', { target:summaryTarget })
      if (!host.isConnected) return false
      summaryPage = fresh
      summaryUnreadable = false
    } catch {
      summaryPage = null
      summaryUnreadable = true
      if (host.isConnected) showProblem('本季灵感总结暂时没能读取，当前依据版本无法核对；集纲仍可手写保存。')
    }
    if (!host.isConnected) return false
    updateBasis()
    renderCandidates()
    return roomOk
  }
  function setGenerating(active) {
    const gen = $('#plan-generate')
    const stop = $('#plan-stop')
    const prompt = $('#plan-prompt')
    if (gen) gen.hidden = active
    if (stop) stop.hidden = !active
    if (prompt) prompt.readOnly = active
    const live = $('#plan-live')
    if (live) { live.hidden = !active; if (!active) live.textContent = '' }
  }
  async function generate(scene) {
    if (running) return
    if (dirty()) return showProblem('请先保存或取消手里的修改，再请编剧构思。')
    const promptBox = $('#plan-prompt')
    let prompt = promptBox?.value.trim() || ''
    if (scene) prompt = prompt || ('只补写选中的这一场：' + (scene.content || '').slice(0, 120) || '只补写选中的这一场。')
    else if (!prompt) prompt = '请按选中的集排集纲。'
    let request
    if (scene) {
      request = { project, season, operation:crypto.randomUUID(), kind:'episode-plan', prompt,
        scene:{ episode:scene.episode, beatId:scene.beatId, content:scene.content } }
    } else {
      const range = selectedRange()
      if (!range) return
      const episodes = []
      for (let n = range.start; n <= range.end; n++) episodes.push(n)
      request = { project, season, operation:crypto.randomUUID(), kind:'episode-plan', prompt,
        episodes, annotate:Boolean($('#plan-annotate')?.checked) }
    }
    showProblem('')
    const controller = new AbortController()
    running = controller
    liveText = ''
    setGenerating(true)
    const live = $('#plan-live')
    if (live) live.textContent = '正在构思候选…'
    let outcome = 'stopped'
    try {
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
      if (host.isConnected && outcome === 'written' && !wasAborted && !scene && promptBox)
        promptBox.value = ''
    }
  }
  async function refreshMapPage() {
    const fresh = await shelf('read', { target:mapTarget })
    if (!host.isConnected) return
    if (fresh.status === 'saved') update(fresh)
    const roomOk = await refreshRemote()
    if (!roomOk) throw new Error('候选记录读取失败')
  }
  async function submitSelection(operation, selected, scene = false) {
    if (running) return
    if (dirty()) return showProblem('请先保存或取消手里的修改，再采用候选。')
    if (!scene && !selected.length) return showProblem('先勾选要采用的集，再点采用。')
    showProblem('')
    return perform(async () => {
      const intent = { project, season, part:'map', operation, ...(scene ? {} : { selected }) }
      try {
        const saved = await accept(intent)
        if (!host.isConnected) return
        const adoption = saved?.adoption
        if (adoption?.state === 'superseded') {
          notice(adoption.message || '这版集纲已保存过；当前地图已有新版，没有覆盖。')
          try { await refreshMapPage() } catch (error) {
            showProblem((adoption.message || '这版集纲已保存过；当前地图已有新版，没有覆盖。') + ' 刷新最新地图失败：' + error.message)
          }
        } else {
          notice(adoption?.message || '集纲已保存，已从本机读回。')
          update(saved)
        }
      } catch (error) {
        if (!host.isConnected) return
        let message = error.message
        // 主链结论决定要重读哪一层；没有结论就不刷新，界面不按错误码自己推断。
        const reread = error.outcome?.reread
        if (reread === 'current_page') {
          try { await refreshMapPage() } catch (refreshError) {
            message = error.message + ' 刷新最新地图失败：' + refreshError.message + ' 请重新打开作品核对后再采用。'
          }
        } else if (reread === 'list') {
          await refreshRemote()
        }
        showProblem(message)
      }
    })
  }
  function adoptEpisodes(turn, operation) {
    if (running) return
    if (dirty()) return showProblem('请先保存或取消手里的修改，再采用候选。')
    const box = host.querySelector(`[data-plan-candidate="${operation}"]`)
    const picked = [...(box?.querySelectorAll('[data-plan-pick-ep]') ?? [])]
      .filter(input => input.checked).map(input => Number(input.value))
    if (!picked.length) return showProblem('先勾选要采用的集，再点采用。')
    submitSelection(operation, picked, false)
  }
  function adoptScene(turn, operation) {
    if (running) return
    if (dirty()) return showProblem('请先保存或取消手里的修改，再采用候选。')
    submitSelection(operation, null, true)
  }

  host.oninput = event => {
    const target = event.target
    if (target.matches?.('[data-plan-field]')) {
      const ep = Number(target.dataset.planEp)
      const doc = getDoc()
      const entry = episodeEntryAt(doc, season, ep)
      if (!entry && !(target.value.trim() || EPISODE_FIELDS.some(def => def.key !== target.dataset.planField &&
        (host.querySelector(`[data-plan-field="${def.key}"][data-plan-ep="${ep}"]`)?.value ?? '').trim()))) return
      const wasNew = !entry
      const fields = fieldInputs(ep)
      if (!EPISODE_FIELDS.some(def => (fields?.[def.key] ?? '').trim())) {
        setDoc(removeEpisodePlan(doc, season, ep))
        renderEpisodes()
        return
      }
      const next = setEpisodePlan(doc, { season, episode:ep, fields, source:{ kind:'author' },
        dependencies:entry?.dependencies ?? [] })
      setDoc(next)
      if (wasNew) {
        renderEpisodes()
        const again = host.querySelector(`[data-plan-field="${target.dataset.planField}"][data-plan-ep="${ep}"]`)
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length) }
      } else updateStateChip(ep)
      return
    }
    if (target.matches?.('[data-plan-depends]')) {
      const ep = Number(target.dataset.planDepends)
      const doc = getDoc()
      const entry = episodeEntryAt(doc, season, ep)
      const fields = episodeFields(entry)
      if (!entry || !fields || fields.blank) return
      const numbers = target.value.split(/[，,\s]+/).map(value => Number(value.trim())).filter(n => Number.isSafeInteger(n) && n > 0 && n !== ep)
      const kept = (entry.dependencies ?? []).filter(dep => !dep?.target?.entry)
      const next = setEpisodePlan(doc, { season, episode:ep,
        fields:Object.fromEntries(EPISODE_FIELDS.map(def => [def.key, fields[def.key]])),
        source:{ kind:'author' }, dependencies:[...kept, ...resolveEpisodeDependencies(doc, season, numbers, ep)] })
      setDoc(next)
      return
    }
    if (target.matches?.('[data-plan-beat-field]')) {
      const ep = Number(target.dataset.planEp)
      const beatId = target.dataset.planBeatId
      const doc = getDoc()
      const beat = doc.entries.find(entry => entry.id === beatId && entry.layer === 'beat' && entry.kind === 'beat')
      if (!beat) return
      const fields = {}
      for (const def of BEAT_FIELDS)
        fields[def.key] = host.querySelector(`[data-plan-beat-field="${def.key}"][data-plan-beat-id="${beatId}"]`)?.value ?? ''
      if (!BEAT_FIELDS.some(def => fields[def.key].trim())) {
        showProblem('这一场至少写一项；要删掉请点「删除这场」。')
        return
      }
      const result = updateBeat(doc, beatId, fields, { source:{ kind:'author' }, dependencies:beat.dependencies ?? [] })
      setDoc(result.doc)
      showProblem('')
    }
  }

  host.onclick = event => {
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    if (button.id === 'plan-show') { applyRange(); return }
    if (button.id === 'plan-generate') { generate(null); return }
    if (button.id === 'plan-stop') {
      running?.abort()
      const live = $('#plan-live')
      if (live) live.textContent = (live.textContent || '') + '\n正在停下，已保留片段…'
      return
    }
    if (button.dataset.planBlank) {
      const ep = Number(button.dataset.planBlank)
      setDoc(setEpisodePlan(getDoc(), { season, episode:ep, blank:true, source:{ kind:'author' } }))
      renderEpisodes(); return
    }
    if (button.dataset.planUnblank) {
      const ep = Number(button.dataset.planUnblank)
      setDoc(removeEpisodePlan(getDoc(), season, ep))
      renderEpisodes(); return
    }
    if (button.dataset.planUndo) {
      const ep = Number(button.dataset.planUndo)
      const savedDoc = readSavedDoc()
      if (savedDoc) { restoreFromSaved(ep, savedDoc); renderEpisodes(); showProblem('') }
      else showProblem('已保存的故事地图无法核对，无法恢复到已保存版本；原文件仍保留。')
      return
    }
    if (button.dataset.planAddBeat) {
      const ep = Number(button.dataset.planAddBeat)
      const doc = getDoc()
      const entry = episodeEntryAt(doc, season, ep)
      if (!entry || !episodeFields(entry) || episodeFields(entry).blank)
        return showProblem('请先写这一集的任务，再加关键场次。')
      const fields = {}
      for (const def of BEAT_FIELDS)
        fields[def.key] = host.querySelector(`[data-plan-new-beat="${def.key}"][data-plan-ep="${ep}"]`)?.value ?? ''
      if (!BEAT_FIELDS.some(def => fields[def.key].trim()))
        return showProblem('这场还没有内容，至少写一项再加进来。')
      try {
        const result = addBeat(doc, entry.id, fields, { source:{ kind:'author' } })
        setDoc(result.doc); showProblem(''); renderEpisodes()
      } catch (error) { showProblem(error.message) }
      return
    }
    if (button.dataset.planMoveBeat) {
      const ep = Number(button.dataset.planEp)
      const entry = episodeEntryAt(getDoc(), season, ep)
      if (entry) { setDoc(moveBeat(getDoc(), entry.id, button.dataset.planMoveBeat, Number(button.dataset.dir))); renderEpisodes() }
      return
    }
    if (button.dataset.planDeleteBeat) {
      const ep = Number(button.dataset.planEp)
      const entry = episodeEntryAt(getDoc(), season, ep)
      if (entry) { setDoc(deleteBeat(getDoc(), button.dataset.planDeleteBeat)); renderEpisodes() }
      return
    }
    if (button.dataset.planSupplementBeat) {
      const ep = Number(button.dataset.planEp)
      const beatId = button.dataset.planSupplementBeat
      const doc = getDoc()
      const beat = doc.entries.find(entry => entry.id === beatId && entry.layer === 'beat' && entry.kind === 'beat')
      const fields = beat ? beatFields(beat) : null
      if (!fields) return showProblem('这一场原文无法核对。')
      if (dirty()) return showProblem('请先保存或取消手里的修改，再请编剧补写。')
      generate({ episode:ep, beatId, content:fields.content || fields.audience || '' })
      return
    }
    if (button.dataset.planAdoptTurn) {
      const operation = button.dataset.planAdoptTurn
      const turn = turns.find(item => item.operation === operation)
      if (turn) adoptEpisodes(turn, operation)
      return
    }
    if (button.dataset.planAdoptScene) {
      const operation = button.dataset.planAdoptScene
      const turn = turns.find(item => item.operation === operation)
      if (turn) adoptScene(turn, operation)
      return
    }
    if (button.dataset.planDropTurn) {
      dismissed.add(button.dataset.planDropTurn)
      renderCandidates()
      notice('已放弃这版候选，正式地图没有改动。')
    }
  }

  host.onchange = event => {
    const target = event.target
    if (target.id === 'plan-start' || target.id === 'plan-end') applyRange()
  }

  renderEpisodes()
  refreshRemote()
}
