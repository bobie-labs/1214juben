import { conversation } from './conversation.mjs'
import { eventsFor } from './events.mjs'

function requireThat(valid) {
  if (!valid) throw new RangeError('操作与当前作品不一致')
}

function scope({ project, season }) {
  requireThat(typeof project === 'string' && /^[a-f0-9-]{36}$/.test(project))
  requireThat(Number.isInteger(season) && season > 0 && season <= 4294967295)
  return { project, season }
}

function operation(id) {
  requireThat(typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
  return id
}

function authorText(text) {
  requireThat(typeof text === 'string' && text.trim() && text.length <= 48_000)
  return text
}

function references(sample) {
  if (!sample) return
  // Give each board a voice. Do not let the first list monopolize the selection.
  const boards = sample.boards.map(({ name, scope, day, status, url, version }) =>
    ({ name, scope, day, status, url, version }))
  const works = sample.works.filter(w => w.ranks.some(r => r.rank <= 3))
  const signals = sample.boards.map(({ id, name, day, scope, status }) => ({
    name, day, scope, status,
    works: works.flatMap(({ title, tags, ranks }) =>
      ranks.filter(r => r.board === id && r.rank <= 3).map(({ rank }) => ({ title, tags, rank }))),
  }))
  return { boards, signals }
}

export function studioAgent({ shelf, journal, write, research }) {
  const active = new Set()
  const running = session => session.project + '/' + session.season

  async function read(data) {
    const result = await shelf(data)
    if (!result.ok) throw new Error('作品库读取失败')
    return result.value
  }

  function room(input) {
    const key = scope(input)
    const turns = journal.recent(key)
    return { enabled:Boolean(write), turns:turns.map(t => t.state === 'running' && !active.has(running(key))
      ? { ...t, state:'interrupted' } : t) }
  }

  async function run(input, send, signal) {
    const key = scope(input)
    const { kind } = input
    requireThat(['talk','ideas','brief','summary'].includes(kind))
    const request = { ...key, operation:operation(input.operation), kind, prompt:authorText(input.prompt),
      after:input.after == null ? null : operation(input.after) }
    const events = eventsFor(request, send)
    const previous = journal.find(request.operation)
    if (previous) {
      requireThat(previous.input === JSON.stringify(request))
      events.start()
      events.append(previous.turn.body)
      events.end(previous.turn.state)
      return
    }
    const channel = running(key)
    requireThat(write && !active.has(channel))
    active.add(channel)
    try {
      const history = journal.recent(key)
      const last = history.at(-1)
      requireThat((last?.operation ?? null) === request.after)
      const project = (await read({ action:'list' })).find(p => p.id === key.project)
      requireThat(project)
      const entry = document => ({ ...key, document })
      const page = document => read({ action:'read', target:entry(document) })
      const note = await page('inspiration')
      const dependencies = [note.revision]
      const target = entry(kind === 'summary' || kind === 'brief' ? kind : 'inspiration')
      const base = kind === 'talk' || kind === 'ideas' ? note.revision : (await page(kind)).revision
      let brief
      if (kind === 'summary') {
        const approved = await page('brief')
        requireThat(approved.status === 'saved' && approved.receipt.operation === request.after &&
          last?.kind === 'brief' && last.dependencies[0].number === note.revision.number)
        brief = approved.text
        dependencies.push(approved.revision)
      }
      // A reply that the author never reacted to cannot be an agreement.
      // Summaries start from the approved brief, never from discarded suggestions.
      const discussion = history.filter(t => ['talk','ideas'].includes(t.kind))
      const prior = kind === 'summary' ? [] : discussion.flatMap((t, i) => [
        { role:'user', content:t.prompt },
        ...(t.state === 'written' && (kind !== 'brief' || i < discussion.length - 1)
          ? [{ role:'assistant', content:t.body }] : []),
      ])
      const market = ['talk','ideas'].includes(kind) ? references(research?.(project.market)) : null
      const messages = conversation({ ...request, project, note:note.text, prior, brief, signals:market?.signals })
      const exists = journal.begin({ ...request, target, base, dependencies, input:JSON.stringify(request) })
      requireThat(!exists)
      events.start()
      let body = ''
      let stored = 0
      const boards = market?.boards ?? []
      let result
      try {
        result = await write({ messages, direct:true, maxTokens:kind === 'summary' ? 4500 : 1600, signal }, delta => {
          signal?.throwIfAborted()
          body += delta
          if (body.length - stored >= 64) {
            journal.record(request.operation,'running',body,{ boards })
            stored = body.length
          }
          events.append(delta)
        })
      } catch (error) {
        journal.record(request.operation,signal?.aborted ? 'stopped' : 'interrupted',body,{ boards })
        throw error
      }
      const state = signal?.aborted ? 'stopped' : result.status
      journal.record(request.operation,state,body,{ boards, usage:result.usage, model:result.reported })
      events.end(state)
    } finally {
      active.delete(channel)
    }
  }

  async function accept(input) {
    const key = scope(input)
    const turn = journal.recent(key).at(-1)
    requireThat(turn?.operation === operation(input.operation) && !active.has(running(key)))
    requireThat(turn.state === 'written' && ['brief','summary'].includes(turn.kind))
    const { target, operation:id, base, dependencies } = turn
    const text = authorText(input.text)
    for (const revision of dependencies) {
      const page = await read({ action:'read', target:{ ...key, document:revision.entry } })
      requireThat(revision.number === page.revision.number)
    }
    const result = await shelf({ action:'save', target, operation:id, base, text })
    if (!result.ok) return result
    const saved = await read({ action:'read', target })
    requireThat(saved.status === 'saved' && saved.receipt.operation === id && saved.text === text)
    return { ok:true, value:saved }
  }
  return { room, run, accept }
}
