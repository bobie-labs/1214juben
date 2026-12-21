// Test-only failure diagnostics for the two terminal waits in inspirationJourney.
// Output is assembled from fixed fields, enums, booleans, counts and revision numbers.
// No request bodies, prompt/manuscript text, environment values or stacks enter the log.

const HTTP_PATHS = {
  'single-episode-save': ['/api/write', '/api/room', '/api/accept'],
  'goal-delivery': ['/api/goal'],
}

const TURN_KINDS = new Set(['compose', 'preview', 'discuss', 'review', 'retake'])
const TURN_STATES = new Set(['running', 'written', 'stopped', 'interrupted', 'truncated', 'proposed', 'unverified', 'decided', 'incomplete'])
const GOAL_STATES = new Set(['idle', 'running', 'stopping', 'paused', 'interrupted', 'done', 'ended'])
const GOAL_PHASES = new Set(['write', 'complete'])

const positive = value => Number.isSafeInteger(value) && value > 0 ? value : null
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
const pick = (value, allowed) => typeof value === 'string' && allowed.has(value) ? value : 'other'

const unreadableJournal = () => ({ read:false, turns:null, last:null })
const unreadableShelf = () => ({ status:'unavailable', revision:null })
const unreadableGoal = () => ({
  state:'unavailable', phase:null, cursor:null, start:null, end:null,
  saved:null, skipped:null, last:null, hasMessage:null,
})

function journalState(journal, key, episode) {
  try {
    const turns = journal.page(key, episode)
    const turn = turns.at(-1)
    return {
      read: true,
      turns: turns.length,
      last: turn ? {
        kind: pick(turn.kind, TURN_KINDS),
        state: pick(turn.state, TURN_STATES),
        hasBody: typeof turn.body === 'string' && turn.body.length > 0,
        hasUsage: Boolean(turn.meta?.usage),
      } : null,
    }
  } catch {
    return unreadableJournal()
  }
}

async function shelfState(shelf, target) {
  try {
    const result = await shelf({ action:'read', target })
    if (!result?.ok) return unreadableShelf()
    if (result.value?.status === 'saved')
      return { status:'saved', revision: count(result.value.revision?.number) }
    if (result.value?.status === 'empty') return { status:'empty', revision:null }
    return unreadableShelf()
  } catch {
    return unreadableShelf()
  }
}

function goalState(plan) {
  if (!plan || typeof plan !== 'object') return unreadableGoal()
  if (plan.state === 'idle')
    return { state:'idle', phase:null, cursor:null, start:null, end:null,
      saved:null, skipped:null, last:null, hasMessage:null }
  return {
    state: pick(plan.state, GOAL_STATES),
    phase: plan.phase === undefined ? null : pick(plan.phase, GOAL_PHASES),
    cursor: positive(plan.cursor),
    start: positive(plan.start),
    end: positive(plan.end),
    saved: count(plan.saved),
    skipped: count(plan.skipped),
    last: positive(plan.last),
    hasMessage: typeof plan.message === 'string' && plan.message.length > 0,
  }
}

async function readSingleUi(page) {
  try {
    const view = await page.evaluate(() => {
      const text = node => node?.textContent?.trim() ?? ''
      const stateNode = document.querySelector('#state')
      let state = 'absent'
      let version = null
      if (stateNode) {
        const value = text(stateNode)
        const saved = /^已保存 · 第 (\d+) 版$/.exec(value)
        if (saved) { state = 'saved'; version = Number(saved[1]) }
        else if (value === '正在处理…') state = 'processing'
        else if (value === '保存待核对') state = 'pending-verify'
        else if (value === '未保存') state = 'unsaved'
        else if (value === '尚无内容') state = 'empty'
        else state = 'other'
      }
      return {
        editor: {
          state,
          version: Number.isSafeInteger(version) ? version : null,
          error: Boolean(text(document.querySelector('#problem'))),
        },
        writer: {
          present: Boolean(document.querySelector('.writer')),
          error: Boolean(text(document.querySelector('.writer .desk-input [role=alert]'))),
        },
      }
    })
    if (!view || typeof view !== 'object') {
      return { available:false, editor:null, writer:null }
    }
    return { available:true, editor:view.editor, writer:view.writer }
  } catch {
    return { available:false, editor:null, writer:null }
  }
}

async function readGoalUi(page) {
  try {
    const view = await page.evaluate(() => {
      const text = node => node?.textContent?.trim() ?? ''
      const dialog = document.querySelector('dialog')
      const root = dialog?.open ? dialog.querySelector('.goal') : null
      const progress = root?.querySelector('.goal-progress') ?? null
      let title = 'absent'
      let cursor = null
      if (progress) {
        const value = text(progress.querySelector('div > strong'))
        const running = /^正在写第 (\d+) 集$/.exec(value)
        if (value === '已交稿') title = 'done'
        else if (value === '已结束') title = 'ended'
        else if (value === '已暂停') title = 'paused'
        else if (value === '已中断') title = 'interrupted'
        else if (value === '正在停止…') title = 'stopping'
        else if (running) { title = 'running'; cursor = Number(running[1]) }
        else title = 'other'
      }
      return {
        goal: {
          title,
          cursor: Number.isSafeInteger(cursor) ? cursor : null,
          error: Boolean(text(root?.querySelector('[role=alert]'))),
        },
      }
    })
    if (!view || typeof view !== 'object') return { available:false, goal:null }
    return { available:true, goal:view.goal }
  } catch {
    return { available:false, goal:null }
  }
}

export async function snapshotSingleSave({ page, journal, shelf, projectId, episode, calls, callsBefore }) {
  const modelCalls = { started: count(calls.length - callsBefore), expected: 1 }
  const key = { project: projectId, season: 1 }
  const journalEntry = journalState(journal, key, episode)
  const ui = await readSingleUi(page)
  const shelfEntry = await shelfState(shelf, { ...key, episode })
  return {
    modelCalls,
    episodes: [{ episode, journal: journalEntry, shelf: shelfEntry }],
    ui,
  }
}

export async function snapshotGoalDelivery({ page, journal, shelf, goals, title, calls, callsBefore }) {
  const modelCalls = { started: count(calls.length - callsBefore), expected: 2 }
  const ui = await readGoalUi(page)
  let projectId = null
  try {
    const listed = await shelf({ action:'list' })
    if (listed?.ok && Array.isArray(listed.value)) {
      const found = listed.value.find(entry => entry?.title === title)
      if (typeof found?.id === 'string') projectId = found.id
    }
  } catch {}
  if (!projectId) {
    return {
      modelCalls,
      goal: unreadableGoal(),
      episodes: [1, 2].map(episode => ({
        episode, journal: unreadableJournal(), shelf: unreadableShelf(),
      })),
      ui,
    }
  }
  const key = { project: projectId, season: 1 }
  let goal = unreadableGoal()
  try { goal = goalState(await goals.execute({ ...key, action:'writingStatus' })) } catch {}
  const episodes = []
  for (const episode of [1, 2]) {
    const journalEntry = journalState(journal, key, episode)
    const shelfEntry = await shelfState(shelf, { ...key, episode })
    episodes.push({ episode, journal: journalEntry, shelf: shelfEntry })
  }
  return { modelCalls, goal, episodes, ui }
}

// Track only request pathnames and HTTP status for fixed test endpoints. HTTP response status
// means the transport answered (an SSE 200 starts when headers are sent); it does not mean
// RUN_FINISHED, a saved revision or business success. Those come from journal, shelf and UI.
function trackHttp(page, paths) {
  const stats = new Map(paths.map(path => [path, { started:0, failed:0, statuses:[] }]))
  const byRequest = new WeakMap()
  const onRequest = request => {
    try {
      if (typeof request?.url !== 'function' || request.method?.() !== 'POST') return
      const entry = stats.get(new URL(request.url()).pathname)
      if (!entry) return
      entry.started++
      byRequest.set(request, entry)
    } catch {}
  }
  const onResponse = response => {
    try {
      const entry = byRequest.get(response?.request?.())
      if (!entry) return
      const status = response.status?.()
      if (Number.isInteger(status) && !entry.statuses.includes(status)) entry.statuses.push(status)
    } catch {}
  }
  const onFailed = request => {
    try {
      const entry = byRequest.get(request)
      if (entry) entry.failed++
    } catch {}
  }
  const handlers = [['request', onRequest], ['response', onResponse], ['requestfailed', onFailed]]
  const attached = []
  if (typeof page?.on === 'function') {
    for (const [event, handler] of handlers) {
      try { page.on(event, handler); attached.push([event, handler]) } catch {}
    }
  }
  return {
    summary() {
      const output = {}
      for (const path of paths) {
        const entry = stats.get(path)
        output[path] = {
          started: entry.started,
          failed: entry.failed,
          statuses: [...entry.statuses].sort((left, right) => left - right),
        }
      }
      return output
    },
    stop() {
      if (typeof page?.off !== 'function') return
      for (const [event, handler] of attached.splice(0)) {
        try { page.off(event, handler) } catch {}
      }
    },
  }
}

function errorKind(error) {
  if (error?.name === 'TimeoutError') return 'timeout'
  if (error?.name === 'AssertionError') return 'assertion'
  if (error instanceof Error) return 'error'
  return 'other'
}

export async function observeTerminal(page, label, action, snapshot) {
  const paths = HTTP_PATHS[label]
  if (!paths) throw new Error('unknown terminal observation label')
  const started = Date.now()
  const http = trackHttp(page, paths)
  try {
    await action()
  } catch (error) {
    const elapsedMs = Math.max(0, Math.round(Date.now() - started))
    try {
      const httpRecord = http.summary()
      http.stop()
      let evidence = null
      try { evidence = await snapshot() } catch {}
      const record = {
        label,
        error: errorKind(error),
        elapsedMs,
        modelCalls: evidence?.modelCalls ?? null,
        ...(label === 'goal-delivery' ? { goal: evidence?.goal ?? unreadableGoal() } : {}),
        episodes: evidence?.episodes ?? [],
        ui: evidence?.ui ?? null,
        http: httpRecord,
      }
      console.error('[journey-observation] ' + JSON.stringify(record))
    } catch {}
    throw error
  } finally {
    http.stop()
  }
}
