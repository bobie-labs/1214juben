import { esc, modal, notice } from '../shell/common.mjs'
import { shelf } from '../bridge/api.mjs'
import { FIELD_DEFS } from '../../planning/story-map-core.mjs'
import { stageEntries, parseStageBody, stageRangeText } from '../../planning/structure-core.mjs'
import { arcEntries, arcName, parseArcBody } from '../../planning/arc-core.mjs'
import { episodeEntryAt } from '../../planning/episode-plan-core.mjs'
import {
  LEGACY_DOCUMENTS, legacySource, pickLegacyQuote, createLegacyTransferFlow, legacyRecords,
  findLegacyConfirmation,
} from '../../planning/legacy-core.mjs'

const pointText = range => range ? stageRangeText(range) : '区间待定'

function stageOptions(doc, selected) {
  return '<option value="">新建阶段</option>' + stageEntries(doc).map(entry => {
    const parsed = parseStageBody(entry.body)
    const name = parsed?.name?.trim() || '未命名阶段'
    return `<option value="${esc(entry.id)}"${entry.id === selected ? ' selected' : ''}>已有：${esc(name)} · ${esc(stageRangeText(entry.range))}</option>`
  }).join('')
}

function arcOptions(doc, selected) {
  return '<option value="">新建篇章</option>' + arcEntries(doc).map(entry => {
    const parsed = parseArcBody(entry.body)
    const name = parsed ? arcName({ name:parsed.name }) : '未命名篇章'
    return `<option value="${esc(entry.id)}"${entry.id === selected ? ' selected' : ''}>已有：${esc(name)} · ${esc(pointText(entry.range))}</option>`
  }).join('')
}

function rangeInputs(start, end) {
  const number = value => `<input type="number" min="1" max="4294967295" value="${value}" data-legacy-range="range">`
  return `<div class="legacy-range">
    <label>开始 第 ${number(start.season)} 季 第 ${number(start.episode)} 集</label>
    <label>结束 第 ${number(end.season)} 季 第 ${number(end.episode)} 集</label>
  </div>`
}

function readRange(host) {
  const values = prefix => [...host.querySelectorAll(`[data-legacy-range="${prefix}"]`)].map(input => Number(input.value))
  const [startSeason, startEpisode, endSeason, endEpisode] = values('range')
  const range = {
    start:{ season:startSeason, episode:startEpisode },
    end:{ season:endSeason, episode:endEpisode },
  }
  return range
}

function hasRangeValue(host, prefix) {
  return [...host.querySelectorAll(`[data-legacy-range="${prefix}"]`)].some(input => input.value !== '')
}

export async function legacyView({ host, book, season, getDoc, setDoc, isActive, pending }) {
  const project = book.project.id
  const area = document.createElement('div')
  area.className = 'legacy-panel'
  host.append(area)
  let sources = {}
  let snapshot = null
  let previewSelection = null
  const ownsView = () => host.isConnected && (!isActive || Boolean(isActive()))
  const flow = createLegacyTransferFlow({ getDoc, setDoc, isActive:ownsView })

  area.innerHTML = `<p class="map-lead">旧稿、已保存大纲、总结和手记都保持原样。这里不自动迁移、不叫模型、不记录模型用量；只有你选一段、看过来源和目标并采用，才进入故事地图草稿，保存后才写入作品。旧稿自己的历史版本仍可独立恢复。</p>
    <div class="legacy-sources"></div>
    <div class="legacy-editor" hidden>
      <section class="legacy-source">
        <label>旧稿来源<select data-legacy-doc></select></label>
        <p class="map-meta" data-legacy-meta></p>
        <textarea data-legacy-text readonly rows="12" aria-label="旧稿原文"></textarea>
        <p class="muted" data-legacy-selection>请在原文里拖选一段文字，再选择去向。</p>
      </section>
      <section class="legacy-target">
        <label>放到哪里<select data-legacy-type>
          <option value="premise">故事前提</option>
          <option value="stage">阶段</option>
          <option value="arc">篇章</option>
          <option value="episode">集纲</option>
        </select></label>
        <div data-legacy-target-fields></div>
      </section>
      <button type="button" class="button" data-legacy-preview>预览来源和目标</button>
      <p role="status" data-legacy-status></p>
      <div class="legacy-preview" data-legacy-preview-area></div>
    </div>
    <section class="legacy-records" data-legacy-records></section>`

  const $ = selector => area.querySelector(selector)
  const editor = $('.legacy-editor')
  const sourceBox = $('.legacy-sources')
  const docSelect = $('[data-legacy-doc]')
  const textArea = $('[data-legacy-text]')
  const meta = $('[data-legacy-meta]')
  const selectionHint = $('[data-legacy-selection]')
  const typeSelect = $('[data-legacy-type]')
  const targetFields = $('[data-legacy-target-fields]')
  const status = $('[data-legacy-status]')
  const previewArea = $('[data-legacy-preview-area]')
  const recordsArea = $('[data-legacy-records]')

  function setStatus(message) {
    if (status) status.textContent = message || ''
  }

  function renderTargetFields() {
    const doc = getDoc()
    const type = typeSelect.value
    if (type === 'premise') {
      targetFields.innerHTML = `<label>前提位置<select data-legacy-premise-kind>${FIELD_DEFS
        .filter(def => def.layer === 'premise')
        .map(def => `<option value="${def.kind}">${esc(def.label)}</option>`).join('')}</select></label>`
      return
    }
    if (type === 'stage') {
      const stage = stageEntries(doc)[0]
      const start = stage?.range?.start ?? { season, episode:1 }
      const end = stage?.range?.end ?? { season, episode:10 }
      targetFields.innerHTML = `<label>目标阶段<select data-legacy-stage>${stageOptions(doc)}</select></label>
        <div data-legacy-new-stage>
          <label>阶段名称<input data-legacy-name placeholder="例如：第一阶段"></label>
          ${rangeInputs(start, end)}
        </div>`
    } else if (type === 'arc') {
      targetFields.innerHTML = `<label>目标篇章<select data-legacy-arc>${arcOptions(doc)}</select></label>
        <div data-legacy-new-arc>
          <label>篇章名称<input data-legacy-name placeholder="例如：欠条风波"></label>
          <label>所属阶段（可空）<select data-legacy-stage-parent>
            <option value="">不归属阶段</option>
            ${stageEntries(doc).map(entry => {
              const parsed = parseStageBody(entry.body)
              return `<option value="${esc(entry.id)}">${esc(parsed?.name?.trim() || '未命名阶段')}</option>`
            }).join('')}
          </select></label>
          ${rangeInputs({ season, episode:1 }, { season, episode:10 })}
        </div>`
    } else {
      targetFields.innerHTML = `<div class="legacy-range">
        <label>第 <input type="number" min="1" max="4294967295" value="${season}" data-legacy-ep-season> 季</label>
        <label>第 <input type="number" min="1" max="4294967295" value="1" data-legacy-episode> 集</label>
      </div>`
    }
    toggleNewTargetFields()
  }

  function toggleNewTargetFields() {
    const stage = $('[data-legacy-stage]')
    if (stage) $('[data-legacy-new-stage]').hidden = Boolean(stage.value)
    const arc = $('[data-legacy-arc]')
    if (arc) $('[data-legacy-new-arc]').hidden = Boolean(arc.value)
  }

  function targetFromUI() {
    const type = typeSelect.value
    if (type === 'premise') return { type, kind:$('[data-legacy-premise-kind]').value }
    if (type === 'stage') {
      const id = $('[data-legacy-stage]').value
      if (id) return { type, id }
      return { type, name:$('[data-legacy-name]')?.value ?? '', range:readRange(host) }
    }
    if (type === 'arc') {
      const id = $('[data-legacy-arc]').value
      if (id) return { type, id }
      return {
        type, name:$('[data-legacy-name]')?.value ?? '',
        stageId:$('[data-legacy-stage-parent]')?.value || null,
        range:hasRangeValue(host, 'range') ? readRange(host) : null,
      }
    }
    return {
      type:'episode',
      season:Number($('[data-legacy-ep-season]').value),
      episode:Number($('[data-legacy-episode]').value),
    }
  }

  function renderSources() {
    const available = LEGACY_DOCUMENTS.filter(doc => sources[doc.key])
    if (!available.length) {
      editor.hidden = true
      sourceBox.innerHTML = `<p class="map-warning">这份旧作在第 ${season} 季还没有已保存的大纲、总结或手记。仍可在上面的前提、全剧结构等页手动整理，或继续写已有分集；不会凭旧短构思自动推定整剧安排。</p>`
      return
    }
    editor.hidden = false
    const picked = snapshot && sources[snapshot.document] ? sources[snapshot.document] : available[0]
    snapshot = sources[picked.key]
    sourceBox.replaceChildren()
    docSelect.innerHTML = available.map(doc =>
      `<option value="${doc.key}">${esc(doc.label)} · 第 ${sources[doc.key].season} 季第 ${sources[doc.key].revision} 版</option>`).join('')
    docSelect.value = snapshot.document
    textArea.value = snapshot.text
    meta.textContent = `来源：${snapshot.label} · 第 ${snapshot.season} 季 · 第 ${snapshot.revision} 版。下面这段原文与旧稿原文件保持一致，不会被这里改写。`
    selectionHint.textContent = `请在原文里拖选一段文字（共 ${snapshot.text.length} 字），再选择去向。`
  }

  function renderRecords() {
    const records = legacyRecords(getDoc())
    const waiting = Array.isArray(pending) ? pending.length : 0
    const waitingLine = waiting
      ? `<p class="map-warning">还有 ${waiting} 笔已采用的旧稿转入等着随地图保存；来源换版后要先在预览里确认当前版本，或删掉对应的旧稿文字。</p>`
      : ''
    if (!records.length) {
      recordsArea.innerHTML = '<h4>已转入的记录</h4><p class="muted">还没有从旧稿转入的条目。采用并保存后会在这里留下来源和原文片段。</p>' + waitingLine
      return
    }
    recordsArea.innerHTML = `<h4>已转入的记录</h4>${waitingLine}${records.map((record, index) => {
      const source = record.source
      return `<article class="legacy-record">
        <strong>${esc(record.label)}</strong>
        <p class="map-meta">来自 ${esc(source.documentLabel ?? source.document)} · 第 ${source.season} 季 · 第 ${source.revision} 版</p>
        <blockquote>${esc(source.quote)}</blockquote>
        <button type="button" class="mini" data-legacy-lookup="${index}">回看旧来源</button>
      </article>`
    }).join('')}`
  }

  function renderPreview() {
    const preview = flow.current
    if (!preview) {
      previewArea.replaceChildren()
      return
    }
    const result = preview.result
    const target = result.target
    const reconfirmable = result.status === 'duplicate' && result.canReconfirm && result.source &&
      result.target?.entry && Array.isArray(pending)
      ? findLegacyConfirmation(pending, result.target.entry.id, result.source, preview.quote)
      : null
    const options = result.status === 'needs_choice' ? `<fieldset><legend>目标已有内容，请明确选择</legend>
      <label><input type="radio" name="legacy-mode" value="append"${preview.mode === 'append' ? ' checked' : ''}> 追加到现有内容后面</label>
      <label><input type="radio" name="legacy-mode" value="replace"${preview.mode === 'replace' ? ' checked' : ''}> 替换现有内容（旧地图版本仍可在历史版本找回）</label>
    </fieldset>` : ''
    const next = result.ok ? `<p><strong>采用后${esc(target.slotName)}：</strong></p><pre class="legacy-next">${esc(result.nextBody)}</pre>` : ''
    previewArea.innerHTML = `<article class="legacy-preview-card">
      <div><strong>来源：</strong>${esc(preview.snapshot.label)} · 第 ${preview.snapshot.season} 季 · 第 ${preview.snapshot.revision} 版</div>
      <blockquote data-legacy-preview-quote>${esc(preview.quote)}</blockquote>
      <div><strong>目标：</strong>${esc(target?.label ?? '未指定')}</div>
      <div><strong>${esc(target?.slotName ?? '现有内容')}：</strong><span class="legacy-current">${esc(target?.current || '（空）')}</span></div>
      ${target?.whole && target.whole !== target.current ? `<details><summary>目标条目的其他内容</summary><pre class="legacy-next">${esc(target.whole)}</pre></details>` : ''}
      ${options}
      <p class="map-warning" role="status">${esc(result.message ?? '')}</p>
      ${next}
      <div class="choices">
        <button type="button" class="button" data-legacy-adopt${result.ok ? '' : ' disabled'}>采用到地图</button>
        ${reconfirmable ? `<button type="button" class="mini" data-legacy-reconfirm>确认沿用第 ${preview.snapshot.revision} 版来源（不重复正文）</button>` : ''}
        <button type="button" class="mini" data-legacy-cancel>取消预览</button>
      </div>
    </article>`
  }

  const readSnapshot = ({ source, target }) => shelf('legacy_snapshot', { source, target })
  const readSource = ({ target }) => shelf('read', { target })
  function invalidatePreview() {
    previewSelection = null
    flow.invalidate()
    renderPreview()
  }
  const sameSelection = (left, right) => Boolean(left && right &&
    left.start === right.start && left.end === right.end)
  function applySourceChange(outcome) {
    const { source, refreshed } = outcome
    if (refreshed) {
      sources[refreshed.document] = refreshed
      snapshot = refreshed
      textArea.value = refreshed.text
      meta.textContent = `来源：${refreshed.label} · 第 ${refreshed.season} 季 · 第 ${refreshed.revision} 版。原文已有更新，请重新选择要转入的段落。`
      selectionHint.textContent = `请在原文里拖选一段文字（共 ${refreshed.text.length} 字），再选择去向。`
    } else {
      delete sources[source.document]
      snapshot = null
      renderSources()
    }
  }

  async function doPreview() {
    setStatus('')
    if (!snapshot) return
    const selection = { start:textArea.selectionStart, end:textArea.selectionEnd }
    let quote
    try {
      quote = pickLegacyQuote(snapshot, selection.start, selection.end)
    } catch (error) {
      invalidatePreview()
      return setStatus(error.message)
    }
    let target
    try { target = targetFromUI() } catch (error) {
      invalidatePreview()
      return setStatus(error.message)
    }
    const previousSelection = previewSelection
    previewSelection = selection
    const source = snapshot
    const started = flow.start({ source, quote, target, readSnapshot })
    renderPreview()
    const outcome = await started
    if (outcome.kind === 'busy') {
      previewSelection = flow.current ? previousSelection : null
      return
    }
    if (!ownsView() || outcome.kind === 'stale') return
    if (!flow.current) previewSelection = null
    if (outcome.kind === 'source_changed') {
      applySourceChange(outcome)
      renderPreview()
      return setStatus('旧稿原文或版本已有变化，请重新选择后再采用；地图没有被改动。')
    }
    renderPreview()
    if (outcome.kind === 'error') setStatus(outcome.message)
  }

  async function chooseMode(mode) {
    const outcome = await flow.chooseMode({ mode, readSnapshot })
    if (!ownsView() || outcome.kind === 'stale' || outcome.kind === 'busy') return
    if (!flow.current) previewSelection = null
    if (outcome.kind === 'source_changed') {
      applySourceChange(outcome)
      renderPreview()
      return setStatus('旧稿原文或版本已有变化，请重新选择后再采用；地图没有被改动。')
    }
    renderPreview()
    if (outcome.kind === 'error' || outcome.kind === 'blocked') setStatus(outcome.message)
  }

  async function adopt() {
    const outcome = await flow.adopt({ readSource, readSnapshot })
    if (!ownsView() || outcome.kind === 'stale' || outcome.kind === 'busy' || outcome.kind === 'ignored') return
    if (!flow.current) previewSelection = null
    if (outcome.kind === 'adopted') {
      renderPreview()
      renderRecords()
      notice('已采用这段旧稿到故事地图草稿，请保存后写入作品。')
      return setStatus('已采用到地图草稿。点击顶部「保存」后生效；原旧稿和历史版本没有被改动。')
    }
    if (outcome.kind === 'blocked') {
      renderPreview()
      return setStatus(outcome.message)
    }
    if (outcome.kind === 'source_changed') {
      applySourceChange(outcome)
      renderPreview()
      return setStatus('旧稿原文或版本已有变化，请重新选择后再采用；地图没有被改动。')
    }
    if (outcome.kind === 'error') {
      renderPreview()
      return setStatus(outcome.message)
    }
  }

  async function reconfirm() {
    const outcome = await flow.reconfirm({ readSource, readSnapshot })
    if (!ownsView() || outcome.kind === 'stale' || outcome.kind === 'busy' || outcome.kind === 'ignored') return
    if (!flow.current) previewSelection = null
    if (outcome.kind === 'confirmed') {
      renderPreview()
      renderRecords()
      notice('已确认沿用当前旧稿版本，请保存后写入作品。')
      return setStatus('已确认沿用当前旧稿版本；地图草稿保留原来的文字，保存后生效，原旧稿和历史版本没有被改动。')
    }
    if (outcome.kind === 'blocked') {
      renderPreview()
      return setStatus(outcome.message)
    }
    if (outcome.kind === 'source_changed') {
      applySourceChange(outcome)
      renderPreview()
      return setStatus('旧稿原文或版本又有变化，请重新选择后再确认；地图没有被改动。')
    }
    if (outcome.kind === 'error') {
      renderPreview()
      return setStatus(outcome.message)
    }
  }

  async function lookup(index) {
    const record = legacyRecords(getDoc())[Number(index)]
    if (!record) return
    const source = record.source
    const target = { project, season:source.season, document:source.document }
    let text = source.quote
    try {
      const page = source.operation
        ? await shelf('lookup', { target, operation:source.operation })
        : await shelf('read', { target })
      if (page?.text) text = page.text
    } catch {}
    modal('回看旧来源', `<p>${esc(source.documentLabel ?? source.document)} · 第 ${source.season} 季 · 第 ${source.revision} 版</p>
      <p class="muted">这是转入时引用的旧稿版本。原旧稿未被改动；要恢复它的某次旧版，请到「${esc(source.documentLabel ?? source.document)}」的历史版本里独立恢复，不会改动当前故事地图。</p>
      <pre class="version-text">${esc(text)}</pre>`)
  }

  area.addEventListener('change', event => {
    const target = event.target
    if (target === docSelect) {
      snapshot = sources[docSelect.value] ?? null
      invalidatePreview()
      setStatus('')
      if (snapshot) {
        textArea.value = snapshot.text
        meta.textContent = `来源：${snapshot.label} · 第 ${snapshot.season} 季 · 第 ${snapshot.revision} 版。下面这段原文与旧稿原文件保持一致，不会被这里改写。`
        selectionHint.textContent = `请在原文里拖选一段文字（共 ${snapshot.text.length} 字），再选择去向。`
      }
    } else if (target === typeSelect) {
      invalidatePreview()
      setStatus('')
      renderTargetFields()
    } else if (target.matches?.('[data-legacy-stage], [data-legacy-arc]')) {
      toggleNewTargetFields()
      invalidatePreview()
      setStatus('')
    } else if (target.matches?.('input[name="legacy-mode"]')) {
      chooseMode(target.value)
    } else if (target.matches?.('[data-legacy-name], [data-legacy-stage-parent], [data-legacy-range], [data-legacy-ep-season], [data-legacy-episode], [data-legacy-premise-kind]')) {
      invalidatePreview()
      setStatus('')
    }
  })
  area.addEventListener('input', event => {
    const target = event.target
    if (target === textArea || target.matches?.('input[name="legacy-mode"]')) return
    if (target.matches?.('[data-legacy-name], [data-legacy-range], [data-legacy-ep-season], [data-legacy-episode]')) {
      invalidatePreview()
      setStatus('')
    }
  })
  area.addEventListener('click', event => {
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    if (button.hasAttribute('data-legacy-preview')) doPreview()
    else if (button.hasAttribute('data-legacy-adopt')) adopt()
    else if (button.hasAttribute('data-legacy-reconfirm')) reconfirm()
    else if (button.hasAttribute('data-legacy-cancel')) {
      invalidatePreview()
      setStatus('已取消预览，地图没有改动。')
    } else if (button.hasAttribute('data-legacy-lookup')) lookup(button.dataset.legacyLookup)
  })
  textArea.addEventListener('select', () => {
    const selection = { start:textArea.selectionStart, end:textArea.selectionEnd }
    if ((previewSelection || flow.current) && !sameSelection(previewSelection, selection)) {
      invalidatePreview()
      setStatus('')
    }
    const len = textArea.selectionEnd - textArea.selectionStart
    selectionHint.textContent = len > 0 ? `已选择 ${len} 个字。` : `请在原文里拖选一段文字（共 ${textArea.value.length} 字），再选择去向。`
  })

  for (const doc of LEGACY_DOCUMENTS) {
    try {
      const page = await shelf('read', { target:{ project, season, document:doc.key } })
      const captured = legacySource(page, project, season, doc.key)
      if (captured) sources[doc.key] = captured
    } catch {}
  }
  if (!ownsView()) return
  renderSources()
  renderTargetFields()
  renderRecords()
}
