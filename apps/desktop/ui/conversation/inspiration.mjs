import { dialog, esc, market, modal, notice } from '../shell/common.mjs'
import { icon, motif } from '../shell/graphics.mjs'
import { marketDesk } from '../shell/market.mjs'
import { room, stream, accept } from '../bridge/assistant.mjs'
import { shelf } from '../bridge/api.mjs'
import { creditNotice, notSent } from '../settings/credits.mjs'

const requests = {
  ideas:'我还没想好，帮我推荐三个方向。',
  brief:'聊完了，先给我一份简报核对。',
  summary:'照刚才确认的简报写灵感总结，没说到的地方可以自由发挥。',
}

function sourceLines(board) {
  const stamp=board.status==='current' ? esc(board.day) : '没有可用近期榜期'
  const link=(url,label)=>/^https:\/\//.test(url) ?
    `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label)
  const rows=board.titles?.map(t=>`<br>${t.rank}. ${link(t.source,t.title)}`).join('') ?? ''
  return `<p>${link(board.url,board.name)} · ${stamp}<br>${esc(board.scope)}${rows}</p>`
}

function turnHtml(turn) {
  const end=turn.chatClosing ?? turn.dependencies?.find(d=>d.season_end)
  const source=end?.revision.number && turn.state==='written' ? `<small class="prior-source">这次参考了第 ${end.target.season} 季第 ${end.target.episode} 集的结尾 · 第 ${end.revision.number} 版</small>` : ''
  const boards = turn.meta?.boards
  const gap=boards?.length && !boards.some(b=>b.status==='current')
  const note=gap || (turn.kind==='ideas' && boards && !boards.length) ?
    '<p class="idea-source">这次没有可核实的本地市场榜单，下面的建议仅供构思。</p>' : ''
  const sources = boards?.length ? `<details><summary>这次参考了什么</summary>
    ${boards.map(sourceLines).join('')}</details>` : ''
  const stopped = turn.state === 'running' ? '正在写…' : turn.state === 'stopped' ? '已停止，片段留在这里。' :
    turn.state === 'written' ? '' : turn.state === 'proposed'
      ? (turn.meta?.proposal
        ? `这次提出写第 ${turn.meta.proposal.episode} 集（${turn.meta.proposal.destination === 'sample' ? '先看候选' : '交给稿纸'}）。`
        : '这次提出写一集剧本。')
      : '这次没写完。你说的话已保留，没有自动重试。'
  return `<article class="turn"><div class="mine">${esc(turn.prompt)}</div>
    <div class="author">${icon('pencil')} 编剧</div>${note}
    ${turn.kind === 'summary' && turn.state === 'written' ? '<details class="brief-origin"><summary>对照当时确认的简报</summary><p role="status"></p></details>' : ''}
    <div class="reply">${esc(turn.body)}</div>
    <small>${creditNotice(turn) ?? stopped}</small>${source}${sources}</article>`
}

function bindBrief(details, turn, key) {
  const body = details.querySelector('p')
  let requested = false
  details.ontoggle = async () => {
    if (!details.open || requested) return
    requested = true
    if (!turn.briefOperation) {
      body.textContent = '没有记录这份总结所用的简报版本。'
      return
    }
    body.textContent = '正在读取当时的简报…'
    try {
      const page = await shelf('lookup',{ target:{ ...key, document:'brief' }, operation:turn.briefOperation })
      body.textContent = page.text
    } catch (error) {
      requested = false
      body.textContent = error.code === 'unknown' ? '找不到当时的简报。请到创作简报查看历史版本。' : error.message
    }
  }
}

export async function inspiration({ root, book, season, open, dirty, onDraft }) {
  const key = { project:book.project.id, season }
  const note = root.querySelector('.idea-body')
  const isHere = () => root.isConnected
  const initial = await room(key)
  if (isHere() && initial.offline) notice(initial.offline)
  if (!isHere() || (!initial.enabled && !initial.turns.length)) return
  const toggle = document.createElement('button')
  toggle.className = 'switch-note'
  root.querySelector('header .mini').before(toggle)
  const chat = document.createElement('section')
  chat.className = 'inspiration'
  const project = book.project
  const end=book.entries.reduce((n,t)=>t.season===season-1?Math.max(n,t.episode ?? 0):n,0)
  const intro=season===1 ? '有哪一幕，你已经很想看了？<br>哪怕只有一句话也行。还没灵感的话，我可以先想几个方向。' :
    end ? `上一季写到了第 ${end} 集。想紧接着最后一幕，还是先跳过一段时间？<br>不用从头讲，聊的时候我会回看上一季的结尾和已保存的设定。` :
      '上一季还没有保存的分集。有什么人或事，你想留到这一季？'
  chat.innerHTML = `<div class="transcript">
    <div class="opening"><div class="spark tint-0">${motif(4)}</div>
    <span class="eyebrow">${market(project.market)}市场　·　第 ${season} 季</span>
    <h1>聊聊<span>《${esc(project.title)}》</span></h1>
    <p>${intro}</p></div>
    <div class="turns"></div></div>
    <div class="composer">
      <p role="alert"></p>
      <div class="shortcuts"><button data-kind="ideas">${icon('idea')} 帮我找方向</button>
        <button data-charts>${icon('chart')} 看市场</button>
        <button data-kind="brief">${icon('outline')} 聊完了，整理简报</button></div>
      <form class="paper"><textarea aria-label="说说你的想法" rows="2" placeholder="随便说说，故事可以从这里开始…"></textarea>
        <button class="button">发送 ${icon('arrow')}</button><button type="button" class="button stop" hidden>停一下</button>
      </form>
      <small>对话保存在本机 · 发送时将相关内容交给模型</small>
    </div>`
  root.append(chat)
  const $ = s => chat.querySelector(s)
  const list = $('.turns')
  const input = $('form textarea')
  const send = $('form button')
  const stop = $('.stop')
  const problem = $('[role=alert]')
  const feed = $('.transcript')
  let last, busy = false, unsaved = false, running
  const jump = () => { feed.scrollTop = feed.scrollHeight }
  function track() { onDraft(!!input.value || unsaved || busy) }
  $('[data-charts]').onclick = () => marketDesk(project.market,text=>{
    if (!isHere() || busy) return
    input.value+=(input.value?'\n':'')+text
    track()
    input.focus()
  })
  function switchPane(showChat) {
    if (showChat && dirty()) return
    chat.hidden = !showChat
    note.hidden = showChat
    toggle.textContent = showChat ? '灵感手记' : '回到对话'
    if (showChat) { jump(); input.focus({ preventScroll:true }) }
    else note.querySelector('textarea').focus()
  }
  toggle.onclick = () => {
    if (chat.hidden && dirty()) {
      root.querySelector('#problem').textContent = '先保存这份手记，再回到对话。'
      return
    }
    if (!chat.hidden && (unsaved || input.value)) {
      problem.textContent = '对话里还有没提交的文字，请先保留或发出。'
      return
    }
    switchPane(chat.hidden)
  }
  function lock(value) {
    busy = value
    for (const button of chat.querySelectorAll('button:not(.stop)')) button.disabled = value
    for (const field of chat.querySelectorAll('textarea')) field.readOnly = value
    send.hidden = !!running
    stop.hidden = !running
    toggle.disabled = value
    track()
  }
  function fail(e) {
    problem.textContent = e instanceof TypeError ? '本机连接中断。请保留文字，重新打开对话核对。' : e.message
  }
  async function show(session) {
    if (!isHere()) return
    list.innerHTML = session.turns.map(turnHtml).join('')
    session.turns.forEach((turn, index) => {
      if (turn.kind !== 'summary') return
      const details = list.children[index].querySelector('.brief-origin')
      if (details) bindBrief(details, turn, key)
    })
    last = session.turns.at(-1)
    if (!session.enabled) {
      $('.composer').innerHTML = '<p>现在离线。可以回看对话，或打开灵感手记继续写。</p>'
      jump()
      return
    }
    const fromChat = last?.kind === 'talk' && !!last.meta?.briefBase
    if (last?.state === 'written' && (fromChat || ['brief','summary'].includes(last.kind))) {
      const target = fromChat ? { ...key, document:'brief' } : last.target
      const saved = await shelf('read',{ target })
      if (!isHere()) return
      const confirmed = saved.receipt?.operation === last.operation
      const brief = target.document === 'brief'
      const output = list.lastElementChild.querySelector('.reply')
      const body = output.textContent
      const panel = document.createElement('section')
      panel.className = 'proposal'
      const author = brief && !confirmed ? session.turns
        .filter(t => (t.kind === 'talk' || t.responded) && !notSent(t))
        .map(t => esc(t.prompt)) : []
      const notebook = brief && !confirmed ? note.querySelector('textarea').value.trim() : ''
      if (notebook) author.unshift('灵感手记　'+esc(notebook))
      const hint = notebook ? '总结按这版简报展开。想保留的手记内容请写进来，没聊到的细节交给编剧。' :
        '确认后，没聊到的细节交给编剧补充。'
      panel.innerHTML = `
        <strong>${brief ? '创作简报' : '灵感总结'} · ${confirmed ? '已保存' : '可直接修改'}</strong>
        ${author.length ? '<details><summary>对照我的原话</summary><p>'+author.join('</p><p>')+'</p></details>' : ''}
        <textarea aria-label="${brief ? '编辑简报' : '编辑总结'}"></textarea>
        ${brief && !confirmed ? '<small>'+hint+'</small>' : ''}
        <button class="button">${brief ? '确认简报，写总结' : confirmed ? '打开灵感总结' : '采用这份总结'}</button>
      `
      const draft = panel.querySelector('textarea')
      const original = last.meta?.offer ? body.trimStart().split('\n').slice(1).join('\n').trimStart() : body
      draft.value = confirmed ? saved.text : original
      draft.disabled = confirmed
      draft.oninput = () => { unsaved = draft.value !== original; track() }
      output.after(panel)
      if (fromChat && !confirmed) {
        const toggleBrief = document.createElement('button')
        toggleBrief.className = 'toggle-brief'
        panel.after(toggleBrief)
        function present(edit) {
          panel.hidden = !edit
          output.hidden = edit
          toggleBrief.textContent = edit ? '继续聊' : '用这段做简报'
        }
        present(last.meta.offer)
        toggleBrief.onclick = () => {
          if (unsaved) {
            problem.textContent = '简报有手改。先确认这版，或把改动放进下方对话。'
            return
          }
          present(panel.hidden)
          jump()
          if (panel.hidden) input.focus()
          else draft.focus()
        }
      } else output.hidden = true
      panel.querySelector('button').onclick = async () => {
        if (busy || !draft.value.trim()) return
        problem.textContent = ''
        lock(true)
        try {
          if (!confirmed) await accept({ ...key, operation:last.operation, asBrief:fromChat, text:draft.value })
          unsaved = false
          if (!isHere()) return
          lock(false)
          if (brief) await ask('summary')
          else open(last.target)
        } catch (e) { fail(e) }
        finally { lock(false) }
      }
    }
    jump()
  }

  async function ask(kind) {
    if (busy || !isHere()) return
    if (unsaved) {
      problem.textContent = '简报或总结有手改。先确认这版，或把改动放进下方对话。'
      return
    }
    const words = kind === 'summary' ? '' : input.value.trim()
    const responded = kind === 'brief' && !!words
    const prompt = responded ? words : [words,requests[kind]].filter(Boolean).join('\n')
    if (!prompt) return input.focus()
    const operation = crypto.randomUUID()
    const request = { ...key, operation, after:last?.operation, kind, prompt, responded }
    problem.textContent = ''
    const controller = new AbortController()
    running = controller
    const signal = controller.signal
    let outcome
    list.insertAdjacentHTML('beforeend',turnHtml({ prompt, body:'', state:'running' }))
    const reply = list.lastElementChild.querySelector('.reply')
    lock(true)
    jump()
    try {
      outcome = await stream(request, delta => {
        if (!isHere()) return
        const follow = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 80
        reply.append(delta)
        if (follow) jump()
      },signal)
    } catch (e) {
      if (!signal.aborted) fail(e)
    } finally {
      running = null
      if (isHere()) {
        let current
        try {
          const session = await room(signal.aborted ? { ...key, operation } : key)
          if (session.turns.some(t => t.operation === operation && !notSent(t)) && words) input.value = ''
          await show(session)
          current = session.turns.at(-1)
        } catch (e) { fail(e) }
        lock(false)
        if (outcome?.state === 'proposed' && outcome.proposal && !outcome.replay && !signal.aborted &&
            isHere() && current?.operation === operation && current.state === 'proposed' &&
            current.meta?.proposal && current.meta.proposal.episode === outcome.proposal.episode &&
            current.meta.proposal.destination === outcome.proposal.destination &&
            current.meta.draftOperation === outcome.proposal.operation) {
          const handed = open({ project:book.project.id, season, episode:outcome.proposal.episode }, {
            proposal: operation,
            operation: outcome.proposal.operation,
            episode: outcome.proposal.episode,
            destination: outcome.proposal.destination,
            prompt,
          })
          if (handed === false) problem.textContent = '这次提议没有自动交给稿纸，请保存手上的文字后再继续。'
        }
      }
    }
  }
  stop.onclick = () => running?.abort()
  input.oninput = track
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      ask('talk')
    }
  }
  $('form').onsubmit = e => { e.preventDefault(); ask('talk') }
  $('[data-kind=ideas]').onclick = () => ask('ideas')
  $('[data-kind=brief]').onclick = () => {
    modal('现在整理成简报吗？', '<p>主角、冲突或结局还没想好也没关系。没聊到的部分可以先交给编剧发挥，简报出来后你还能改。</p><div class="choices"><button id="keep">再聊聊</button><button class="button" id="make">整理简报</button></div>')
    dialog.querySelector('#keep').onclick = () => dialog.close()
    dialog.querySelector('#make').onclick = () => { dialog.close(); ask('brief') }
  }
  await show(initial)
  switchPane(!dirty())
}
