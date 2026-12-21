// Test-only, failure-path observation for the two terminal waits in inspirationJourney.
// The log may contain only allowlisted enum tokens, booleans, revision/count numbers and durations.
const WRITE_KINDS = new Map([
  ['compose','compose'], ['preview','preview'], ['discuss','discuss'], ['review','review'], ['retake','retake'],
  ['compare','compare'], ['talk','talk'], ['ideas','ideas'], ['brief','brief'], ['summary','summary'],
  ['premise','premise'], ['structure','structure'], ['arc','arc'], ['episode-plan','episode-plan'],
])
const GOAL_ACTIONS = new Map([
  ['start','start'], ['status','status'], ['writingStatus','writing-status'], ['progress','progress'],
  ['stop','stop'], ['resume','resume'], ['end','end'], ['compare','compare'], ['restore','restore'],
  ['restoreOne','restore-one'], ['polishStatus','polish-status'],
])
const SHELF_CODES = new Map([
  ['edited','edited'], ['stale_inputs','stale-inputs'], ['different_entry','different-entry'],
  ['unknown','unknown'], ['verify','verify'], ['format','format'], ['integrity','integrity'],
  ['empty','empty'], ['drafts','drafts'], ['title','title'], ['backup','backup'],
])
const TRACKED = new Map([
  ['/api/write', body => ({ action: WRITE_KINDS.get(body?.kind) ?? 'other', part: positive(body?.part) })],
  ['/api/room', body => ({ action: 'room', part: positive(body?.part) })],
  ['/api/accept', () => ({ action: 'accept', part: null })],
  ['/api/goal', body => ({ action: GOAL_ACTIONS.get(body?.action) ?? 'other', part: null })],
])

const GOAL_STATES = new Set(['idle','running','stopping','done','paused','interrupted','ended','absent'])
const GOAL_PHASES = new Set(['write','prepare','outline','edit','audit','publish','restoring','restored','complete'])
const TURN_KINDS = new Set(WRITE_KINDS.values())
const TURN_STATES = new Set(['running','written','stopped','interrupted','proposed','incomplete','unverified','decided'])
const SAFE_TEXT = new Set([
  'single-episode-save', 'goal-delivery',
  'timeout', 'assertion', 'error', 'other', 'ok',
  'saved', 'processing', 'pending-verify', 'unsaved', 'empty', 'absent',
  'running', 'stopping', 'done', 'paused', 'interrupted', 'ended', 'polishing', 'idle',
  'written', 'stopped', 'proposed', 'incomplete', 'unverified', 'decided',
  'write', 'prepare', 'outline', 'edit', 'audit', 'publish', 'restoring', 'restored', 'complete', 'unspecified',
  'preparing', 'streaming', 'candidate', 'discuss', 'unwritten', 'truncated',
  'not-sent-inactive', 'not-sent-exhausted', 'not-sent-pending',
  'room', 'accept', 'start', 'status', 'writing-status', 'progress', 'stop', 'resume', 'end', 'compare',
  'restore', 'restore-one', 'polish-status',
  ...WRITE_KINDS.values(),
  'none', 'edited', 'stale-inputs', 'different-entry', 'unknown', 'verify', 'format', 'integrity',
  'drafts', 'title', 'backup', 'exception', 'aborted',
  ...TRACKED.keys(),
])
const DENIED_KEY = /^(?:text|body|prompt|token|secret|env|environment|password|authorization|cookie|headers|request|response|message|stack|content|manuscript|draft|reply|url)$/i
const PROBE_TIMEOUT_MS = 2000
const PROBE_TIMEOUT = new Error('probe-timeout')

function positive(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}
function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}
function enumOf(value, allowed, fallback = 'other') {
  return typeof value === 'string' && allowed.has(value) ? value : fallback
}

export function safeTurn(turn) {
  if (!turn || typeof turn !== 'object') {
    return { present:false, kind:'absent', state:'absent', hasBody:false, hasUsage:false, elapsedMs:null }
  }
  return {
    present: true,
    kind: enumOf(turn.kind, TURN_KINDS),
    state: enumOf(turn.state, TURN_STATES),
    hasBody: typeof turn.body === 'string' && turn.body.length > 0,
    hasUsage: Boolean(turn.meta?.usage),
    elapsedMs: count(turn.meta?.elapsed),
  }
}

export function safeReadResult(result, turn) {
  if (!result || typeof result !== 'object' || result.ok !== true) {
    const code = typeof result?.value?.code === 'string' ? result.value.code : null
    return { ok:false, code: code ? SHELF_CODES.get(code) ?? 'other' : 'none' }
  }
  const value = result.value && typeof result.value === 'object' ? result.value : {}
  const hasText = typeof value.text === 'string' && value.text.length > 0
  return {
    ok: true,
    status: value.status === 'saved' || value.status === 'empty' ? value.status : 'other',
    revision: count(value.revision?.number),
    hasReceipt: typeof value.receipt?.operation === 'string' && value.receipt.operation.length > 0,
    receiptMatchesTurn: Boolean(turn?.operation && value.receipt?.operation === turn.operation),
    hasText,
    bodyMatchesTurn: Boolean(hasText && typeof turn?.body === 'string' && value.text === turn.body),
  }
}

export async function observeShelfRead(shelf, target, turn) {
  try {
    return safeReadResult(await shelf({ action:'read', target }), turn)
  } catch {
    return { ok:false, code:'exception' }
  }
}

export function safeGoal(plan) {
  if (!plan || typeof plan !== 'object') {
    return { present:false, state:'absent', phase:'absent', cursor:null, start:null, end:null, saved:null,
      skipped:null, last:null, version:null, onlyPolish:false, hasMessage:false, hasReview:false,
      usageKnown:false, usagePending:false }
  }
  const idle = plan.state === 'idle'
  return {
    present: !idle,
    state: enumOf(plan.state, GOAL_STATES),
    phase: idle || plan.phase === undefined ? 'absent' : enumOf(plan.phase, GOAL_PHASES),
    cursor: positive(plan.cursor),
    start: positive(plan.start),
    end: positive(plan.end),
    saved: count(plan.saved),
    skipped: count(plan.skipped),
    last: positive(plan.last),
    version: count(plan.version),
    onlyPolish: plan.onlyPolish === true,
    hasMessage: typeof plan.message === 'string' && plan.message.length > 0,
    hasReview: Array.isArray(plan.review) && plan.review.length > 0,
    usageKnown: Boolean(plan.usage && typeof plan.usage === 'object'),
    usagePending: Boolean(plan.usage?.pending),
  }
}

export function sanitizeObservation(value, depth = 0) {
  if (depth > 8) return null
  if (value === null || value === undefined || typeof value === 'boolean') return value ?? null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') return SAFE_TEXT.has(value) ? value : 'other'
  if (Array.isArray(value)) return value.slice(0, 32).map(item => sanitizeObservation(item, depth + 1))
  if (typeof value === 'object') {
    const clean = {}
    for (const [key, item] of Object.entries(value).slice(0, 32)) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,31}$/.test(key) || DENIED_KEY.test(key)) continue
      clean[key] = sanitizeObservation(item, depth + 1)
    }
    return clean
  }
  return null
}

function errorKind(error) {
  if (error?.name === 'TimeoutError') return 'timeout'
  if (error?.name === 'AssertionError') return 'assertion'
  if (error instanceof Error) return 'error'
  return 'other'
}

function summarizeHttp(entries, now) {
  const groups = new Map()
  for (const entry of entries) {
    const key = entry.endpoint + ' ' + entry.action + ' ' + (entry.part ?? '-')
    let group = groups.get(key)
    if (!group) {
      group = {
        endpoint: entry.endpoint, action: entry.action, part: entry.part,
        count: 0, pending: 0, aborted: 0, failed: 0, statuses: new Map(),
        bodyDone: 0, bodyOpen: 0, bodyFailed: 0,
        minMs: null, maxMs: null, firstAtMs: entry.atMs, lastAtMs: entry.atMs,
      }
      groups.set(key, group)
    }
    group.count++
    group.firstAtMs = Math.min(group.firstAtMs, entry.atMs)
    group.lastAtMs = Math.max(group.lastAtMs, entry.atMs)
    const ms = Math.max(0, Math.round(entry.ms ?? (now - entry.startedAt)))
    group.minMs = group.minMs === null ? ms : Math.min(group.minMs, ms)
    group.maxMs = group.maxMs === null ? ms : Math.max(group.maxMs, ms)
    if (entry.phase === 'pending') group.pending++
    else if (entry.phase === 'failed') {
      if (entry.failureKind === 'aborted') group.aborted++
      else group.failed++
    } else if (entry.phase === 'response') {
      if (Number.isInteger(entry.status)) group.statuses.set(entry.status, (group.statuses.get(entry.status) ?? 0) + 1)
      if (entry.finished === true) group.bodyDone++
      else if (entry.finished === false) group.bodyFailed++
      else group.bodyOpen++
    }
  }
  return [...groups.values()].map(group => ({
    endpoint: group.endpoint, action: group.action, part: group.part,
    count: group.count, pending: group.pending, aborted: group.aborted, failed: group.failed,
    statuses: [...group.statuses.entries()].sort((a, b) => a[0] - b[0])
      .map(([status, amount]) => ({ status, count: amount })),
    bodyDone: group.bodyDone, bodyOpen: group.bodyOpen, bodyFailed: group.bodyFailed,
    minMs: Math.round(group.minMs), maxMs: Math.round(group.maxMs),
    firstAtMs: Math.round(group.firstAtMs), lastAtMs: Math.round(group.lastAtMs),
  }))
}

export function watchTerminal(page, { label, probe }) {
  const began = Date.now()
  const entries = []
  const byRequest = new Map()
  let listening = false

  function onRequest(request) {
    try {
      if (typeof request?.method === 'function' && request.method() !== 'POST') return
      const pathname = new URL(request.url()).pathname
      const describe = TRACKED.get(pathname)
      if (!describe) return
      let fields = describe()
      if (pathname !== '/api/accept') {
        let body
        try { body = request.postDataJSON() } catch {}
        fields = describe(body)
      }
      const startedAt = Date.now()
      const entry = {
        endpoint: pathname, action: fields.action, part: fields.part,
        phase: 'pending', status: null, finished: null, failureKind: null,
        atMs: Math.max(0, startedAt - began), startedAt, ms: null,
      }
      entries.push(entry)
      byRequest.set(request, entry)
    } catch {}
  }
  function onResponse(response) {
    try {
      const entry = byRequest.get(response?.request?.())
      if (!entry) return
      entry.phase = 'response'
      entry.status = typeof response.status === 'function' ? response.status() : null
      entry.ms = Math.max(0, Date.now() - entry.startedAt)
      if (typeof response.finished === 'function') {
        response.finished().then(() => { entry.finished = true }, () => { entry.finished = false })
      } else entry.finished = true
    } catch {}
  }
  function onRequestFailed(request) {
    try {
      const entry = byRequest.get(request)
      if (!entry) return
      entry.phase = 'failed'
      entry.ms = Math.max(0, Date.now() - entry.startedAt)
      const failure = typeof request.failure === 'function' ? request.failure() : null
      entry.failureKind = /abort/i.test(failure?.errorText ?? '') ? 'aborted' : 'other'
    } catch {}
  }

  if (typeof page?.on === 'function') {
    page.on('request', onRequest)
    page.on('response', onResponse)
    page.on('requestfailed', onRequestFailed)
    listening = true
  }
  return {
    async failed(error) {
      try {
        let probeStatus = 'ok'
        let result = null
        try {
          result = await withTimeout(Promise.resolve().then(() => probe?.()), PROBE_TIMEOUT_MS)
          if (result === undefined) result = null
        } catch (failure) {
          probeStatus = failure === PROBE_TIMEOUT ? 'timeout' : 'error'
        }
        const record = sanitizeObservation({
          label,
          error: errorKind(error),
          elapsedMs: Math.max(0, Math.round(Date.now() - began)),
          http: summarizeHttp(entries, Date.now()),
          probeStatus,
          probe: result,
        })
        console.error('[journey-observation] ' + JSON.stringify(record))
      } catch {
        try { console.error('[journey-observation] {"label":"other","error":"other","probeStatus":"error"}') } catch {}
      }
    },
    stop() {
      if (!listening) return
      listening = false
      if (typeof page?.off === 'function') {
        page.off('request', onRequest)
        page.off('response', onResponse)
        page.off('requestfailed', onRequestFailed)
      }
      entries.length = 0
      byRequest.clear()
    },
  }
}

function withTimeout(promise, ms) {
  let timer
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(PROBE_TIMEOUT), ms)
  })
  return Promise.race([Promise.resolve(promise).finally(() => clearTimeout(timer)), expiry])
}

export async function observeTerminal(page, options, action) {
  const watcher = watchTerminal(page, options)
  try {
    await action()
  } catch (error) {
    try { await watcher.failed(error) } catch {}
    throw error
  } finally {
    watcher.stop()
  }
}

function uiSnapshot() {
  const clean = value => (value ?? '').replace(/\s+/g, ' ').trim()
  const visible = node => {
    if (!node) return false
    const style = getComputedStyle(node)
    return !node.hidden && style.display !== 'none' && style.visibility !== 'hidden'
  }
  const nonEmpty = node => Boolean(node && clean(node.textContent))
  const stateNode = document.querySelector('#state')
  let editorKind = 'absent'
  let editorVersion = null
  if (stateNode) {
    const value = clean(stateNode.textContent)
    const saved = /^已保存 · 第 (\d+) 版$/.exec(value)
    if (saved) { editorKind = 'saved'; editorVersion = Number(saved[1]) }
    else if (value === '正在处理…') editorKind = 'processing'
    else if (value === '保存待核对') editorKind = 'pending-verify'
    else if (value === '未保存') editorKind = 'unsaved'
    else if (value === '尚无内容') editorKind = 'empty'
    else editorKind = 'other'
  }
  const writer = document.querySelector('.writer')
  const exchanges = writer ? [...writer.querySelectorAll('.exchange')] : []
  const lastExchange = exchanges.at(-1)
  let lastTurn = 'absent'
  if (lastExchange) {
    const small = clean(lastExchange.querySelector(':scope > small')?.textContent)
    if (!small) lastTurn = 'empty'
    else if (small.startsWith('正在准备')) lastTurn = 'preparing'
    else if (small.startsWith('正在写稿') || small.startsWith('正在回答')) lastTurn = 'streaming'
    else if (small.startsWith('正在写')) lastTurn = 'running'
    else if (small.startsWith('已保存')) lastTurn = 'saved'
    else if (small.startsWith('候选稿')) lastTurn = 'candidate'
    else if (small.startsWith('讨论')) lastTurn = 'discuss'
    else if (small.startsWith('已停止')) lastTurn = 'stopped'
    else if (small.startsWith('未写完')) lastTurn = 'unwritten'
    else if (small.startsWith('建议没有对上')) lastTurn = 'unverified'
    else if (small.startsWith('审稿回复被截断')) lastTurn = 'truncated'
    else if (small.startsWith('请先绑定')) lastTurn = 'not-sent-inactive'
    else if (small.startsWith('积分已用完')) lastTurn = 'not-sent-exhausted'
    else if (small.startsWith('上一次用量')) lastTurn = 'not-sent-pending'
    else lastTurn = 'other'
  }
  const writerInput = writer?.querySelector('textarea')
  const preview = writer?.querySelector('.preview')
  const buttonVisible = selector => {
    const node = writer?.querySelector(selector)
    return Boolean(node && visible(node))
  }
  const dialog = document.querySelector('dialog')
  const goalRoot = dialog?.open ? dialog.querySelector('.goal') : null
  const goalProgress = goalRoot?.querySelector('.goal-progress') ?? null
  let goalTitle = 'absent'
  let goalTitleCursor = null
  let countDone = null
  let countTotal = null
  if (goalProgress) {
    const value = clean(goalProgress.querySelector('div > strong')?.textContent)
    const writing = /^正在写第 (\d+) 集$/.exec(value)
    if (value === '已交稿') goalTitle = 'done'
    else if (value === '已结束') goalTitle = 'ended'
    else if (value === '已暂停') goalTitle = 'paused'
    else if (value === '已中断') goalTitle = 'interrupted'
    else if (value === '正在停止…') goalTitle = 'stopping'
    else if (value === '正在恢复') goalTitle = 'restoring'
    else if (value === '正在打磨') goalTitle = 'polishing'
    else if (writing) { goalTitle = 'running'; goalTitleCursor = Number(writing[1]) }
    else goalTitle = 'other'
    const amount = /^([\d,]+) \/ ([\d,]+) 集$/.exec(clean(goalProgress.querySelector('div > span')?.textContent))
    if (amount) {
      countDone = Number(amount[1].replaceAll(',', ''))
      countTotal = Number(amount[2].replaceAll(',', ''))
    }
  }
  const progressNode = goalProgress?.querySelector('progress')
  const goalButton = selector => Boolean(goalRoot?.querySelector(selector))
  return {
    editor: { kind: editorKind, version: editorVersion },
    editorProblem: nonEmpty(document.querySelector('#problem')),
    editorReadOnly: Boolean(document.querySelector('#text')?.readOnly),
    modalOpen: Boolean(dialog?.open),
    writer: {
      present: Boolean(writer),
      alert: nonEmpty(writer?.querySelector('.desk-input [role=alert]')),
      inputLocked: Boolean(writerInput && (writerInput.readOnly || writerInput.disabled)),
      startVisible: buttonVisible('.start'),
      pauseVisible: buttonVisible('.pause'),
      showVisible: buttonVisible('[data-show]'),
      useVisible: buttonVisible('[data-use]'),
      previewVisible: Boolean(preview && visible(preview)),
    },
    lastTurn,
    goal: {
      open: Boolean(goalRoot),
      form: Boolean(goalRoot?.querySelector('form')),
      inert: Boolean(goalRoot?.querySelector('section')?.inert),
      progress: Boolean(goalProgress),
      title: goalProgress ? goalTitle : 'absent',
      titleCursor: goalTitleCursor,
      countDone,
      countTotal,
      progressValue: progressNode && Number.isFinite(progressNode.value) ? progressNode.value : null,
      progressMax: progressNode && Number.isFinite(progressNode.max) ? progressNode.max : null,
      alert: nonEmpty(goalRoot?.querySelector('[role=alert]')),
      pauseButton: goalButton('[data-action="stop"]'),
      resumeButton: goalButton('[data-action="resume"]'),
      nextButton: goalButton('[data-next]'),
      deliverButton: goalButton('[data-deliver]'),
    },
  }
}

export async function readTerminalUi(page) {
  try {
    const value = await page.evaluate(uiSnapshot)
    return value && typeof value === 'object' ? { available:true, ...value } : { available:false }
  } catch {
    return { available:false }
  }
}
