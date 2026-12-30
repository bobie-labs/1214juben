import { dialog, esc, modal } from '../shell/common.mjs'
import { remember } from '../bridge/assistant.mjs'

const place = p => '第 ' + p.season + ' 季 · 第 ' + p.episode + ' 集'
const stateText = { knows: '知道', misbelieves: '误信', unknown: '未知' }
const stateKey = { 知道: 'knows', 知情: 'knows', 误信: 'misbelieves', 误会: 'misbelieves', 未知: 'unknown', 不知道: 'unknown', 不知: 'unknown' }

function entry(p, i) {
  const facts = p.note?.facts ?? []
  const details = facts.length ? `<details><summary>场记 · ${esc(p.note.recap)}</summary>
    ${facts.map(f => `<p><strong>${esc(f.about)}${f.with ? ' → ' + esc(f.with) : ''}${f.alias ? '（' + esc(f.alias) + '）' : ''}</strong>　${esc(f.knowledge)}</p>
    <blockquote>第 ${f.line} 行　${esc(f.quote)}</blockquote>`).join('')}</details>` : ''
  return `<article><button class="source" data-index="${i}">
    <span>${place(p)} · 第 ${p.line} 行</span>
    <small>${p.exact ? '原文' : p.via ? '场记提到「' + esc(p.via) + '」' : '相关'} · 第 ${p.revision} 版 ↗</small>
    <span>${esc(p.text)}</span></button>${details}</article>`
}

function knowsText(f) {
  const rows = f.knows ?? []
  if (!rows.length) return '未明确（未知）'
  return rows.map(k => `${k.who}：${stateText[k.state] ?? k.state}${k.via ? '（' + k.via + '）' : ''}`).join('；')
}

function knowsLines(f) {
  return (f.knows ?? []).map(k => `${k.who}=${stateText[k.state] ?? k.state}${k.via ? '|' + k.via : ''}`).join('\n')
}

const kindBadge = { character_claim: '人物主张', pending_evidence: '待核证据', audience: '观众知情' }

export function factBadge(f) {
  if (f.status === 'corrected') return '作者已纠正'
  return kindBadge[f.kind] ?? (f.status === 'confirmed' ? '已确认' : '未确认')
}

function factCard(f) {
  const changed = f.status === 'corrected' || f.basis
  const head = [
    `<strong>${esc(f.about ?? '')}</strong>`,
    f.speaker ? `${esc(f.speaker)} 声称` : '',
    f.with ? `对 <strong>${esc(f.with)}</strong>` : '',
    f.matter ? `事项：${esc(f.matter)}` : '',
    f.change ? `变化：${esc(f.change)}` : '',
  ].filter(Boolean).join('　')
  return `<article class="ledger-fact" data-season="${f.season}" data-episode="${f.episode}" data-revision="${f.revision}" data-id="${esc(f.id)}">
    <header>${place(f)} · 第 ${f.revision} 版 · 第 ${f.line} 行
      <span class="fact-badge">${factBadge(f)}</span></header>
    <p class="fact-who">${head}</p>
    <p>${esc(f.knowledge)}</p>
    <p class="fact-boundary"><span>观众知道：${f.audience ? esc(f.audience) : '未明确'}</span><span>角色知情：${esc(knowsText(f))}</span></p>
    <blockquote>${esc(f.quote)}</blockquote>
    ${f.basis ? `<p class="fact-basis">作者依据：${esc(f.basis)}</p>` : ''}
    <div class="fact-actions">
      <button type="button" data-fact-action="edit">纠正这条</button>
      ${changed ? '<button type="button" data-fact-action="default">恢复原说</button>' : ''}
      <button type="button" data-fact-action="hidden">不采用</button>
    </div>
    <form class="fact-edit" hidden>
      <label>人物/对象<input name="about" maxlength="60" value="${esc(f.about ?? '')}" required></label>
      <label>对谁/对象<input name="with" maxlength="60" value="${esc(f.with ?? '')}"></label>
      <label>事项<input name="matter" maxlength="80" value="${esc(f.matter ?? '')}"></label>
      <label>发生了什么<input name="change" maxlength="160" value="${esc(f.change ?? '')}"></label>
      <label>事实说明<input name="knowledge" maxlength="160" value="${esc(f.knowledge ?? '')}" required></label>
      <label>观众知道<input name="audience" maxlength="160" value="${esc(f.audience ?? '')}"></label>
      <label>检索别称<input name="alias" maxlength="40" value="${esc(f.alias ?? '')}"></label>
      <label>角色知情（每行 角色=知道|误信|未知|来源）<textarea name="knows" rows="2">${esc(knowsLines(f))}</textarea></label>
      <label>作者依据<textarea name="basis" rows="2" maxlength="240">${esc(f.basis ?? '')}</textarea></label>
      <div class="fact-actions">
        <button class="button" type="submit">保存纠正</button>
        <button type="button" data-fact-action="edit-close">取消</button>
      </div>
    </form>
  </article>`
}

function parseKnows(value) {
  return String(value ?? '').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const cut = line.indexOf('=')
    const who = (cut < 0 ? line : line.slice(0, cut)).trim()
    const rest = cut < 0 ? '' : line.slice(cut + 1)
    const bar = rest.indexOf('|')
    const state = (bar < 0 ? rest : rest.slice(0, bar)).trim()
    const via = bar < 0 ? '' : rest.slice(bar + 1).trim()
    return { who, state: stateKey[state] ?? state, ...(via ? { via } : {}) }
  })
}

export function findScenes(project, season, open, currentEpisode = null) {
  modal('查前文', `<section class="recall">
    <form><label>在全剧正文和场记中搜索
      <input type="search" autofocus maxlength="240" placeholder="人名、物件，或一句对白"></label>
      ${currentEpisode ? `<label class="scope">取证范围
        <select name="scope"><option value="all">全剧（含后续）</option><option value="through">截至第 ${currentEpisode} 集</option></select></label>` : ''}
      <button class="button">查找</button></form>
    <p role="status"></p>
    <section class="ledger" hidden>
      <h3>事实账本</h3>
      <p class="ledger-summary"></p>
      <div class="ledger-facts"></div>
      <p class="ledger-unknown"></p>
      <details class="ledger-states"><summary>正文确认状态</summary><div></div></details>
    </section>
    <div class="matches"></div><div class="arrange"></div>
    <p role="alert"></p></section>`)
  const box = dialog.querySelector('.recall')
  const $ = selector => box.querySelector(selector)
  const search = $('input[type=search]')
  const scope = $('select[name=scope]')
  const searchForm = $('form')
  const status = $('[role=status]')
  const warning = $('[role=alert]')
  const area = $('.arrange')
  const results = $('.matches')
  const ledger = $('.ledger')
  const ledgerSummary = $('.ledger-summary')
  const ledgerFacts = $('.ledger-facts')
  const ledgerUnknown = $('.ledger-unknown')
  const ledgerStates = $('.ledger-states')
  let running = false

  const chosenScope = () => scope?.value === 'through' && currentEpisode
    ? { through: { season, episode: currentEpisode } } : {}

  function renderLedger(data) {
    const facts = data.facts ?? []
    const states = data.states ?? []
    const confirmed = states.filter(s => s.state === 'confirmed').length
    const unorganized = states.filter(s => s.state === 'unorganized')
    ledger.hidden = !data.total
    ledgerSummary.textContent = `事实账本：${facts.length} 条${data.scope ? `（截至第 ${data.scope.season} 季第 ${data.scope.episode} 集）` : ''} · 已确认 ${confirmed} 集 / 未整理 ${unorganized.length} 集`
    ledgerFacts.innerHTML = facts.map(factCard).join('')
    const parts = []
    if (!facts.length) parts.push(search.value.trim()
      ? '没有已确认的事实；未知。仍可按有效原文续写。'
      : '输入人物、物件或事项，查看谁对谁、在哪件事上、发生了什么，以及观众与角色各自的知情范围。')
    if (unorganized.length) {
      const names = unorganized.slice(0, 6).map(s => place(s)).join('、')
      parts.push(`${names}${unorganized.length > 6 ? ` 等 ${unorganized.length} 集` : ''}尚未整理事实，知情显示未知；仍可回看并引用原文续写。`)
    }
    ledgerUnknown.textContent = parts.join(' ')
    ledgerStates.hidden = !states.length
    if (states.length) {
      ledgerStates.querySelector('summary').textContent = `正文确认状态 · 已确认 ${confirmed} 集 / 未整理 ${unorganized.length} 集`
      ledgerStates.querySelector('div').innerHTML = states.map(s =>
        `<span>${place(s)}：${s.state === 'confirmed' ? '已确认' : '未整理'}（第 ${s.revision} 版）</span>`).join('')
    }
  }

  async function show(work) {
    if (running) return
    running = true
    warning.textContent = ''
    search.disabled = searchForm.querySelector('button').disabled = true
    if (scope) scope.disabled = true
    status.textContent = work ? '正在整理场记，不会改动正文…' : '正在核对当前版本…'
    results.replaceChildren()
    area.replaceChildren()
    try {
      if (work) {
        const answer = await remember({
          project, season, operation: crypto.randomUUID(),
          operations: work.map(p => p.operation), ...chosenScope(),
        })
        if (answer.status !== 'written') {
          const usage = answer.usage
            ? `本次用量：输入 ${answer.usage.input ?? '—'} / 输出 ${answer.usage.output ?? '—'}。`
            : ''
          warning.textContent = (answer.message || '本次没有更新场记。原稿未改动，请核对模型请求与最新稿件。') + usage
        }
      }
      const data = await remember({
        project, season, query: search.value.trim(), ...chosenScope(),
      })
      if (!box.isConnected) return
      const { hits, total, organized, work: batch } = data
      const span = data.scope ? `（截至第 ${data.scope.season} 季第 ${data.scope.episode} 集）` : ''
      status.textContent = total ? `全剧 ${total} 集 · 已整理 ${organized} 集场记${span}` +
        (hits.length ? ' · 点原文打开对应一集' : ' · 没找到，试试更短的词') : '写完第一集就能来这里找原句了。'
      renderLedger(data)
      results.innerHTML = hits.map(entry).join('')
      for (const b of results.querySelectorAll('button')) b.onclick = () => {
        const p = hits[b.dataset.index]
        dialog.close()
        open({ project, season: p.season, episode: p.episode })
      }
      if (batch.length) {
        area.innerHTML = `<p>场记会标出谁对谁、发生了什么，以及观众与角色各自的知情范围和伏笔，供续写参考。可以对照原句检查。</p>
          <small>${batch.map(place).join('、')}</small>
          <button class="button">整理这 ${batch.length} 集 · 记录模型用量</button>`
        area.querySelector('button').onclick = () => show(batch)
      }
    } catch (e) {
      status.textContent = '这次没能核实前文。'
      warning.textContent = e instanceof TypeError ? '请检查连接，重新打开后核对。' : e.message
    } finally {
      running = false
      search.disabled = searchForm.querySelector('button').disabled = false
      if (scope) scope.disabled = false
      if (!work && box.isConnected) search.focus()
    }
  }

  async function correctFact(card, payload) {
    if (running) return
    running = true
    warning.textContent = ''
    try {
      await remember({
        project, action: 'correct',
        season: Number(card.dataset.season), episode: Number(card.dataset.episode),
        revision: Number(card.dataset.revision), sourceKey: card.dataset.id, ...payload,
      })
      running = false
      await show()
    } catch (e) {
      status.textContent = '这次没能保存纠正。'
      warning.textContent = e instanceof TypeError ? '请检查连接，重新打开后核对。' : e.message
    } finally {
      running = false
    }
  }

  searchForm.onsubmit = e => { e.preventDefault(); show() }
  if (scope) scope.onchange = () => show()
  box.addEventListener('click', event => {
    const button = event.target.closest?.('button[data-fact-action]')
    if (!button) return
    const card = button.closest('.ledger-fact')
    const form = card?.querySelector('.fact-edit')
    if (!card) return
    if (button.dataset.factAction === 'edit') {
      if (form) { form.hidden = false; form.querySelector('input')?.focus() }
      return
    }
    if (button.dataset.factAction === 'edit-close') {
      if (form) form.hidden = true
      return
    }
    if (button.dataset.factAction === 'default')
      correctFact(card, { decision: 'default' })
    if (button.dataset.factAction === 'hidden')
      correctFact(card, { decision: 'hidden' })
  })
  box.addEventListener('submit', event => {
    const form = event.target.closest?.('.fact-edit')
    if (!form) return
    event.preventDefault()
    const card = form.closest('.ledger-fact')
    const data = new FormData(form)
    const fields = {
      about: String(data.get('about') ?? ''),
      with: String(data.get('with') ?? ''),
      matter: String(data.get('matter') ?? ''),
      change: String(data.get('change') ?? ''),
      knowledge: String(data.get('knowledge') ?? ''),
      audience: String(data.get('audience') ?? ''),
      alias: String(data.get('alias') ?? ''),
      knows: parseKnows(data.get('knows')),
    }
    correctFact(card, {
      decision: 'corrected', fields, basis: String(data.get('basis') ?? ''),
    })
  })
  show()
}
