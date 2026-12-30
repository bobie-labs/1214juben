import { room, stream, accept } from '../bridge/assistant.mjs'
import { shelf, writingSession, authorHandoff } from '../bridge/api.mjs'
import { icon, motif } from '../shell/graphics.mjs'
import { esc, labels, modal, notice } from '../shell/common.mjs'
import { tryTechnique, howWritten } from './techniques.mjs'
import { compareDrafts } from './comparison.mjs'
import { anotherTake } from './retake.mjs'
import { paperRange, markedRange } from '../board/selection.mjs'
import { highlight } from '../board/difference.mjs'
import { EPISODE_FIELDS, BEAT_FIELDS, episodeWritingPlan } from '../../planning/episode-plan-core.mjs'
import { parseMap } from '../../planning/story-map-core.mjs'
import { boundArcAt } from '../../planning/arc-core.mjs'
import { candidateView } from './paper-state.mjs'
import { usageNotice, notSent } from '../settings/usage.mjs'

function summaryLinks(book, season) {
  const last = book.entries.reduce((n,t) => t.season === season ? Math.max(n,t.episode ?? 0) : n,0)
  return `<p>先想人，还是直接开场？随时都可以回来改。</p>
    <button class="next-sheet" data-jump="inspiration">${icon('chat')} 回到灵感对话 ${icon('arrow')}</button>
    <button class="next-sheet" data-jump="map">${icon('outline')} 搭故事骨架 ${icon('arrow')}</button>
    <button class="next-sheet" data-jump="characters">${icon('people')} 全剧人物 ${icon('arrow')}</button>
    <button class="next-sheet" data-jump="outline">${icon('books')} 故事大纲 ${icon('arrow')}</button>
    <button class="next-sheet" data-jump="${last+1}">${icon('film')} 第 ${last+1} 集稿纸 ${icon('arrow')}</button>`
}

function composer(label, saved, episode, methods) {
  return `<div class="dialogue"></div>
    <div class="desk-input">
      <div class="writing-actions">
        <button data-show hidden>查看草稿</button><button data-use hidden>采用这版</button>
      </div>
      <p role="alert"></p>
      <form><textarea rows="3" aria-label="告诉编剧" placeholder="${saved?'想怎么改？也可以先问问我的看法。':'想从哪一幕开始？也可以直接交给我。'}"></textarea>
        <button class="button start">${saved?'按要求改一版':'写'+label} ${icon('pencil')}</button>
        <button class="button pause" type="button" hidden>停一下</button>
      </form>
      <div class="options"><button data-ask>只聊想法</button><button data-peek>先看一版</button>
        ${saved && episode?'<button data-retake>选段另写</button>':''}
        ${methods?.length?'<button data-technique>换个写法</button>':''}
        ${episode?'<button data-move="goal">连写多集</button>':''}</div>
      ${saved && episode ? `<div class="check-scene"><select aria-label="审稿线路">
        <option value="primary">主力复核</option><option value="backup">备用复核</option></select>
        <button data-review>查本集穿帮 · 记录实际模型用量</button></div>` : ''}
      <small>${saved?'保留原稿，确认采用后才更新':'直接写会保存到空白页，预览不改稿'}</small>
    </div>`
}

function planBasis(turn) {
  if (turn.kind !== 'review' || !turn.meta?.reviewPlan) return ''
  const plan = turn.meta.reviewPlan
  if (plan.status === 'blank') return '<p class="plan-basis">对照计划：本集已明确留白，不按集纲追欠账；仍按前文和原稿核对穿帮。</p>'
  if (plan.status !== 'planned') return '<p class="plan-basis">对照计划：本集还没有采用版集纲，只按前文和原稿核对照。</p>'
  const items = [
    plan.from ? '本集承接：' + plan.from : '',
    plan.action ? '本集行动：' + plan.action : '',
    plan.result ? '可观察结果：' + plan.result : '',
    plan.defer ? '暂留事项：' + plan.defer : '',
    plan.constraint ? '后续约束：' + plan.constraint : '',
    plan.scenes ? '关键场次 ' + plan.scenes + ' 场' : '',
  ].filter(Boolean)
  return `<p class="plan-basis">对照计划：${esc(items.join('；') || '已采用但尚无具体任务')}</p>`
}

function evidence(turn,current,enabled,open) {
  const findings = (turn.meta?.findings ?? []).map((finding, i) => {
    const agreed = typeof finding.agreement === 'string' && finding.agreement.length > 0
    const basis = agreed ? finding.agreement : finding.plan
    const basisLabel = agreed ? '约定' : '计划'
    const heading = agreed ? '对照约定与原稿' : '对照计划与原稿'
    const where = !finding.source ? '' : !Number.isInteger(finding.part)
      ? (labels[finding.part] || finding.part) : '第 ' + finding.season + ' 季第 ' + finding.part + ' 集'
    const sourceInline = agreed && finding.source === finding.agreement
    const planEditable = !agreed || finding.part === '本集计划'
    return `<details class="review-note finding" open data-finding="${i}">
      <summary>${esc(finding.type)} · ${heading}</summary>
      <div class="finding-compare">
        <div><small>${basisLabel}${sourceInline ? '（' + esc(where) + '）' : ''}</small><blockquote>${esc(basis)}</blockquote></div>
        <div><small>${finding.line ? '本集第 ' + finding.line + ' 行原句' : '本集原句'}</small><blockquote>${finding.quote ? esc(finding.quote) : '正文没有对应原句'}</blockquote></div>
      </div>
      <p>${esc(finding.reason)}</p>
      ${finding.source && !sourceInline ? `<blockquote>${esc(where)}　「${esc(finding.source)}」</blockquote>` : ''}
      <p class="finding-state" data-finding-state="${i}"></p>
      <div class="choices"><button class="mini" type="button" data-keep-finding="${i}">保留原稿</button>${open && planEditable ? `<button class="mini" type="button" data-change-plan="${i}">去故事地图改计划</button>` : ''}</div>
    </details>`
  }).join('')
  if (!turn.meta?.edits?.length) return findings
  return findings + turn.meta.edits.map(({season,part,line,before,reason,source},i)=>{
    const where = Number.isInteger(part) ? '第 '+season+' 季第 '+part+' 集' : labels[part] || part
    return `<details class="review-note" open>
      <summary>本集第 ${line} 行 · 核对依据</summary>
      <p>${esc(reason)}</p><blockquote>${esc(where)}　「${esc(source)}」</blockquote>
      <p>本集原句　「${esc(before)}」</p>
      ${current?`<button class="mini" data-locate="${i}">回原稿改这句</button>`:''}
      ${current && enabled?`<button class="mini" data-rewrite="${i}">这句另写</button>`:''}</details>`
  }).join('')
}

function turnView(t, page, current, enabled, open) {
  const tail = candidateView(t, page).tail
  const timing = t.meta?.elapsed ? ' · '+Math.ceil(t.meta.elapsed/1000)+' 秒' : ''
  const usage = t.meta?.usage
  const charge = usage ? ' · '+(usage.input+usage.output).toLocaleString('zh-CN')+' Token' : ' · 用量待核'
  const body = t.kind === 'discuss' ? `<p>${esc(t.body)}</p>` :
    t.body ? `<details><summary>回看这次的文字</summary><p>${esc(t.body)}</p></details>` : ''
  return `<section class="exchange">
    <div class="instruction">${esc(t.prompt)}</div>${planBasis(t)}${evidence(t,current,enabled,open)}${body}${howWritten(t)}
    <small>${t.kind==='review' && t.meta?.route ? (t.meta.route==='backup'?'备用复核 · ':'主力复核 · '):''}${usageNotice(t) ?? tail+timing+charge}</small></section>`
}

export async function writer({ root, book, season, target, page, keptInput, dirty, onDraft, open, update, handoff }) {
  const part = target.episode ?? target.document
  let writingSessionId = null
  if (Number.isSafeInteger(Number(target.episode))) {
    const formal = await shelf('read', { target:{ project:target.project, season, document:'writing_session' } })
    if (formal.status === 'saved' && formal.text && formal.receipt?.target?.document === 'writing_session') {
      const value = JSON.parse(formal.text)
      const mapPage = await shelf('read', { target:{ project:target.project, document:'map' } })
      const arc = boundArcAt(parseMap(mapPage.text, target.project), season, Number(target.episode))
      const structure = value.structureRefs?.find(reference => reference.target?.entry === arc?.entry.id)
      if (value.status === 'open' && arc?.entry.id === value.arcId &&
        structure?.revision?.number === arc.entry.revision) writingSessionId = value.sessionId
    }
  }
  let key = { project:target.project,season,part, ...(writingSessionId ? { writingSessionId } : {}) }
  const session = await room({...key,market:book.project.market})
  if (root.isConnected && session.offline) notice(session.offline)
  if (!root.isConnected || (!session.enabled && !session.turns.length && !session.archiveOnly)) return
  const links = part === 'summary' || part === 'brief'
  const label = target.episode ? '第 '+part+' 集' : labels[part]
  root.classList.add('with-agent')
  const panel = document.createElement('aside')
  panel.className = 'writer paper'
  panel.innerHTML = `<header><div class="spark tint-4">${motif(4)}</div>
      <div><h2>创作搭档</h2><small>${links?'接着创作':label}</small></div>
      <button class="close-panel circle" aria-label="收起编剧">${icon('close')}</button></header>
    ${links?summaryLinks(book,season):composer(label,page.status==='saved',target.episode,session.techniques)}`
  root.append(panel)
  const summon = document.createElement('button')
  summon.className = 'mini summon'
  summon.textContent = '编剧'
  root.querySelector('#save').before(summon)
  summon.onclick = () => panel.classList.add('revealed')
  panel.querySelector('.close-panel').onclick = () => panel.classList.remove('revealed')
  if (links) {
    for (const b of panel.querySelectorAll('[data-jump]')) b.onclick = () => open(Number(b.dataset.jump) || b.dataset.jump)
    return
  }

  const $ = s => panel.querySelector(s)
  const feed = $('.dialogue')
  const basis = document.createElement('details')
  basis.className = 'episode-basis'
  basis.hidden = true
  feed.before(basis)
  let currentArc = null
  let sessionState = null
  async function readSession() {
    const page = await shelf('read', { target:{ project:target.project, season, document:'writing_session' } })
    if (page.status !== 'saved' || !page.text) return null
    const value = JSON.parse(page.text)
    if (value.arcId !== currentArc?.arcId) return null
    const structure = value.structureRefs?.find(reference => reference.target?.entry === currentArc.arcId)
    return structure?.revision?.number === currentArc.entryRevision ? value : { ...value, structureStale:true }
  }
  async function toggleSession(button) {
    button.disabled = true
    try {
      sessionState = await readSession()
      if (sessionState?.status === 'open') {
        await writingSession('close', { project:target.project, season, sessionId:sessionState.sessionId,
          progressRef:{ target, revision:page.revision } })
        sessionState = null
        const { writingSessionId: _closed, ...withoutSession } = key
        key = withoutSession
      } else {
        const result = await writingSession('open', { project:target.project, season, arcId:currentArc.arcId,
          seasonStart:currentArc.boundary.start, seasonEnd:currentArc.boundary.end,
          structureRefs:[{ target:{ project:target.project, document:'map', entry:currentArc.arcId }, revision:{ number:currentArc.entryRevision } }] })
        sessionState = JSON.parse(result.text)
        key = { ...key, writingSessionId:sessionState.sessionId }
      }
      button.textContent = sessionState?.status === 'open' ? '关闭本篇 Session' : '开启本篇 Session'
    } catch (error) { notice(error.message) }
    finally { button.disabled = false }
  }
  async function showBasis() {
    if (!Number.isSafeInteger(Number(target.episode))) return
    let doc
    try {
      const page = await shelf('read',{ target:{ project:target.project, document:'map' } })
      doc = parseMap(page.text, target.project)
    } catch {
      // 读不到要明说：作者看不到集纲时不该以为本集本来就没有依据。
      if (!root.isConnected || !basis.isConnected) return
      basis.innerHTML = `<summary>本集集纲 · 第 ${esc(String(target.episode))} 集 · 暂时没能读取</summary>
        <p>暂时没能读取本集集纲。可以先按你的要求写。</p>`
      basis.hidden = false
      basis.open = true
      return
    }
    if (!root.isConnected || !basis.isConnected) return
    const plan = episodeWritingPlan(doc, season, Number(target.episode))
    if (!plan || plan.status === 'none') return
    if (plan.status === 'blank') {
      basis.innerHTML = `<summary>本集集纲 · 第 ${esc(String(target.episode))} 集</summary>
        <p class="basis-empty">作者标为明确留白；仍可直接按你的要求写。</p>`
      basis.hidden = false
      return
    }
    const fields = EPISODE_FIELDS.filter(def => plan.episode?.[def.key]).map(def =>
      `<div><dt>${esc(def.label)}</dt><dd>${esc(plan.episode[def.key])}</dd></div>`).join('')
    const scenes = plan.scenes?.length ? `<h3>本集关键场次</h3><ol class="basis-scenes">${plan.scenes.map(scene =>
      `<li>${BEAT_FIELDS.filter(def => scene[def.key]).map(def =>
        `<p><strong>${esc(def.label)}</strong>${esc(scene[def.key])}</p>`).join('')}</li>`).join('')}</ol>` : ''
    const stages = plan.stages?.length ? `<h3>当前阶段边界</h3><div class="basis-stages">${plan.stages.map(stage => {
      const range = `第 ${stage.boundary.start.season} 季第 ${stage.boundary.start.episode} 集至第 ${stage.boundary.end.season} 季第 ${stage.boundary.end.episode} 集`
      return `<p><strong>${esc(stage.name || '未命名阶段')}</strong>${stage.goal ? esc(stage.goal) : '阶段目标待定'} · ${range}${stage.completion ? ` · 末集完成标志：${esc(stage.completion)}` : ''}</p>`
    }).join('')}</div>` : ''
    const arc = plan.arc ? (() => {
      const bound = boundArcAt(doc, season, Number(target.episode))
      currentArc = { ...plan.arc, arcId:bound?.entry.id, entryRevision:bound?.entry.revision }
      if (!currentArc.arcId) return ''
      const range = `第 ${plan.arc.boundary.start.season} 季第 ${plan.arc.boundary.start.episode} 集至第 ${plan.arc.boundary.end.season} 季第 ${plan.arc.boundary.end.episode} 集`
      const fields = [
        ['局部目标或难题', plan.arc.goal], ['转折', plan.arc.turn], ['结果', plan.arc.result],
        ['代价', plan.arc.cost], ['兑现或延续的承诺', plan.arc.promise], ['当前揭露的部分', plan.arc.reveal],
        ['人物或关系变化', plan.arc.character], ['对后篇的影响', plan.arc.impact], ['独立情感价值', plan.arc.emotion],
      ].filter(([, value]) => value).map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')
      const handoff = Number(target.episode) === plan.arc.boundary.end.episode && plan.arc.boundary.end.season === season
        ? `<details class="author-handoff" data-author-handoff-form><summary>确认篇末交接</summary>
          <label>下一篇 ID<input data-handoff-to placeholder="例如 arc-2"></label>
          <label>已确认事实<textarea data-handoff-facts rows="2"></textarea></label>
          <label>未决事项<textarea data-handoff-unresolved rows="2"></textarea></label>
          <label>后篇约束<textarea data-handoff-constraints rows="2"></textarea></label>
          <button type="button" class="mini" data-confirm-handoff>确认交接并保存</button></details>` : ''
      return `<h3>当前篇章边界</h3><div class="basis-arcs"><p><strong>${esc(plan.arc.name || '未命名篇章')}</strong>${range}</p>${fields ? `<dl class="basis-fields">${fields}</dl>` : ''}
        <button type="button" class="mini" data-writing-session>开启本篇 Session</button>${handoff}</div>`
    })() : ''
    basis.innerHTML = `<summary>本集集纲 · 第 ${esc(String(target.episode))} 集${plan.scenes?.length ? ` · ${plan.scenes.length} 场` : ''}</summary>
      <dl class="basis-fields">${fields}</dl>${stages}${arc}${scenes}`
    basis.hidden = false
    basis.open = true
    const sessionButton = basis.querySelector('[data-writing-session]')
    if (sessionButton) {
      sessionState = await readSession()
      sessionButton.textContent = sessionState?.status === 'open' ? '关闭本篇 Session' : '开启本篇 Session'
      sessionButton.onclick = () => toggleSession(sessionButton)
    }
    const handoffButton = basis.querySelector('[data-confirm-handoff]')
    if (handoffButton) handoffButton.onclick = async () => {
      const lines = selector => [...basis.querySelector(selector).value.split(/\r?\n/u)].map(line => line.trim()).filter(Boolean)
      const toArcId = basis.querySelector('[data-handoff-to]').value.trim()
      if (!toArcId) return notice('请填写下一篇 ID。')
      handoffButton.disabled = true
      try {
        const session = await readSession()
        await authorHandoff({ project:target.project, season, handoff:{
          handoffId:globalThis.crypto.randomUUID(), fromArcId:currentArc.arcId, toArcId,
          sourceSessionId:session?.sessionId ?? null, confirmedFacts:lines('[data-handoff-facts]'),
          unresolvedItems:lines('[data-handoff-unresolved]'), downstreamConstraints:lines('[data-handoff-constraints]'),
          commitments:[], exclusions:[],
        }, confirmedFormalRevision:page.revision,
        sourceRefs:[{ target:{ project:target.project, season, episode:Number(target.episode) }, revision:page.revision }] })
        handoffButton.textContent = '交接已确认并保存'
      } catch (error) { notice(error.message); handoffButton.disabled = false }
    }
  }
  const input = $('textarea')
  input.value = keptInput
  const show = $('[data-show]')
  const use = $('[data-use]')
  const stop = $('.pause')
  const error = $('[role=alert]')
  const preview = document.createElement('section')
  preview.className = 'preview'
  preview.hidden = true
  preview.innerHTML = `<header><strong>草稿</strong>
    <button class="mini" data-hide>回到原稿</button>
    <button class="mini" data-stop hidden>停止</button>
    <button class="mini" data-approve hidden>采用草稿</button></header><div tabindex="0"></div>`
  const text = preview.querySelector('div')
  root.querySelector('.sheet').append(preview)
  preview.querySelector('[data-hide]').onclick = () => { preview.hidden = true }
  const inlineStop = preview.querySelector('[data-stop]')
  const approve = preview.querySelector('[data-approve]')
  let last, running, accepting = false
  function compare(body, title, fragment=false) {
    if (page.text && body && !fragment) {
      highlight(text,page.text,body)
      title = body === page.text ? '和当前稿相同' : '对照 · 红色为原文，绿色为建议'
      const insertion=text.querySelector('ins')
      if (insertion) requestAnimationFrame(()=>insertion.scrollIntoView({block:'center'}))
    } else text.textContent = body
    preview.querySelector('strong').textContent = title
    preview.hidden = false
    panel.classList.remove('revealed')
  }
  function locks() {
    const busy = !!running || accepting
    input.readOnly = busy
    for (const b of panel.querySelectorAll('.desk-input button,.review-note button')) b.disabled = busy
    stop.disabled = false
    stop.hidden = !running
    inlineStop.hidden = !running || accepting
    approve.hidden = busy || use.hidden
    $('.start').hidden = !!running
    onDraft(!!input.value || accepting)
  }
  function display(turns) {
    last = turns.at(-1)
    feed.innerHTML = turns.length ? turns.map(t=>turnView(t,page,
      last===t && t.kind==='review' && t.base.number===page.revision.number,session.enabled,open)).join('') :
      `<div class="first"><h3>${page.text?'想听听我的看法？':'我们从哪里起笔？'}</h3>
        <p>${page.text?'可以找前后不一致的地方，也可以把这场戏换一种写法。':'你来定方向。我会先读这部作品已经写好的内容。'}</p></div>`
    feed.scrollTop = feed.scrollHeight
    const candidate = candidateView(last, page)
    show.hidden = !candidate.ready
    use.hidden = !candidate.adoptable
    preview.hidden = true
  }
  function fail(e) {
    error.textContent = e instanceof TypeError ? '连接中断，请重新打开本页核对。' : e.message
    if (!preview.hidden) preview.querySelector('strong').textContent = '尚未保存 · 请回看编剧消息'
  }
  async function adopt(turn) {
    if (!root.isConnected || accepting) return
    if (dirty()) return fail(new Error('原稿有手改，请先保存。编剧稿已保留。'))
    accepting = true
    locks()
    try {
      const saved = await accept({ ...key,operation:turn.operation })
      if (root.isConnected && !dirty()) {
        onDraft(false)
        update(saved,input.value)
        notice(label+(saved.adoption?.message ?? '已保存，已从本机读回。'))
      }
    } catch (e) { fail(e) }
    finally { accepting = false; locks() }
  }
  async function ask(kind,method,selection,handoff) {
    if (running || accepting) return
    if (dirty()) return fail(new Error('请先保存手上的修改，让编剧按新版继续。'))
    const typed = input.value.trim()
    if (handoff) kind = handoff.destination === 'paper' && page.status === 'empty' ? 'compose' : 'preview'
    const prompt = handoff ? handoff.prompt :
      selection?.prompt || typed || (kind==='review'?'对照前文，检查本集有无穿帮。':kind === 'discuss' ? '从人物、因果和连续性看，哪里最值得再想想？' :
        page.text ? '保住明确设定，给这页做一次有针对性的润色。' : '依据已定内容，写出'+label+'。')
    const operation = handoff ? handoff.operation : crypto.randomUUID()
    const request = { ...key,operation,prompt,kind,revision:page.revision.number,after:last?.operation }
    if (handoff) request.proposal = handoff.proposal
    else {
      // Only explicit text typed for a full single-episode compose can become a read-only review requirement.
      if (kind==='compose' && Number.isInteger(target?.episode) && typed) request.typed=true
      if (method) request.method=method
      if (selection) request.cut=selection.cut
      if (kind==='review') request.reviewRoute = $('.check-scene select').value
    }
    running = new AbortController()
    error.textContent = ''
    show.hidden = use.hidden = true
    locks()
    const draft = kind !== 'discuss'
    feed.insertAdjacentHTML('beforeend',`<section class="exchange"><div class="instruction">${esc(prompt)}</div>
      <p></p><small>正在准备…</small></section>`)
    const tail = feed.lastElementChild
    if (draft && kind!=='review') compare('','正在准备'+label+'…')
    else if (kind==='review') {preview.hidden=true;tail.querySelector('small').textContent='正在对照前文和这场戏…'}
    const pane = draft ? text : tail.querySelector('p')
    feed.scrollTop = feed.scrollHeight
    let complete = false
    try {
      complete = await stream(request, delta => {
        if (!root.isConnected) return
        const scroller = draft ? text : feed
        const follow = scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight < 80
        if (draft) preview.querySelector('strong').textContent = selection?'正在另写这一段 · 尚未保存':'正在写'+label+' · 尚未保存'
        tail.querySelector('small').textContent = draft ? '正在写稿…' : '正在回答…'
        pane.append(delta)
        if (follow) scroller.scrollTop = scroller.scrollHeight
      },running.signal) === 'written'
    } catch (e) { if (!running.signal.aborted) fail(e) }
    try {
      const fresh = await room(running.signal.aborted ? { ...key, operation } : key)
      if (!root.isConnected) return
      display(fresh.turns)
      if (last?.operation !== operation) return
      if (!selection && !notSent(last)) input.value = ''
      if (draft && last.body) showDraft()
      if (draft && complete && !running.signal.aborted &&
        last?.kind === 'compose' && page.status === 'empty' && candidateView(last, page).adoptable) await adopt(last)
    } catch (e) { fail(e) }
    finally { running = null; locks() }
  }
  input.oninput = locks
  $('form').onsubmit = e => { e.preventDefault(); ask('compose') }
  inlineStop.onclick = stop.onclick = () => running?.abort()
  function comparePair(method) {
    compareDrafts({
      key,prompt:input.value.trim() || (page.text?'按原稿的设定和结局，换个写法。':'依据已定内容，写出'+label+'。'),
      after:last?.operation,revision:page.revision.number,
      save(saved) {
        if (!root.isConnected) return
        if (dirty() || accepting || running) return notice('试写已保存，请留好手里的文字，重新打开核对。')
        update(saved,input.value)
        notice(label+'已保存，原稿可以从历史版本找回。')
      },
    },method)
  }
  if ($('[data-technique]')) $('[data-technique]').onclick = () => {
    if (dirty()) return fail(new Error('先保存手上的修改，编剧才能试写。'))
    tryTechnique(session.techniques,!!input.value.trim(),method=>ask('preview',method),comparePair)
  }
  $('[data-peek]').onclick = () => ask('preview')
  $('[data-ask]').onclick = () => ask('discuss')
  if ($('[data-review]')) $('[data-review]').onclick = () => ask('review')
  function showDraft() {
    const partial=last.state!=='written'
    compare(last.body,candidateView(last,page).title,partial && last.kind==='retake')
  }
  function rewrite(range) {
    if (dirty()) return fail(new Error('请先保存手上的修改，再选段另写。'))
    anotherTake(page,range,selection=>{if(root.isConnected) ask('retake',undefined,selection)})
  }
  if ($('[data-retake]')) $('[data-retake]').onclick = () => rewrite(paperRange(root.querySelector('#text'),page.text))
  feed.onclick=e=>{
    const keep=e.target.closest('[data-keep-finding]')
    if (keep) {
      const note=keep.closest('.review-note')
      const state=note?.querySelector('[data-finding-state]')
      if (state) state.textContent='已保留原稿；查稿意见不会改计划或正文，可照常保存交稿。'
      return
    }
    const changePlan=e.target.closest('[data-change-plan]')
    if (changePlan) { open('map'); return }
    const b=e.target.closest('[data-rewrite],[data-locate]')
    if (!b || b.disabled) return
    if (dirty()) return notice('请先保存手上的修改，再按新稿核对。')
    const edit=last.meta.edits[Number(b.dataset.locate ?? b.dataset.rewrite)]
    const range=markedRange(page.text,edit)
    if (!range) return notice('原句与稿纸对不上，请按新稿核对。')
    if (b.hasAttribute('data-rewrite')) return rewrite({start:edit.at,end:edit.at+edit.before.length})
    preview.hidden=true
    panel.classList.remove('revealed')
    const field=root.querySelector('#text')
    field.setSelectionRange(range.start,range.end)
    field.focus()
  }
  show.onclick = showDraft
  approve.onclick = use.onclick = () => adopt(last)
  display(session.turns)
  locks()
  // 依据渲染出错不是「读不到」：走本面板既有错误区，别让作者以为本集没有集纲。
  showBasis().catch(fail)
  if (!session.enabled) $('form').parentElement.replaceChildren('暂时离线，已保留创作记录。')
  if (session.archiveOnly) {
    const history=document.createElement('button')
    history.className='mini'
    history.textContent='回看历次试写与反馈'
    history.onclick=()=>{
      if (dirty()) return notice('请先保存手上的修改。')
      modal('历次试写','<section class="craft"></section>')
      comparePair()
    }
    $('.desk-input').append(history)
  }
  if (handoff && root.isConnected && session.enabled && Number(target.episode) === handoff.episode &&
      !session.turns.some(t => t.operation === handoff.operation) && !dirty())
    await ask(undefined, undefined, undefined, handoff)
}
