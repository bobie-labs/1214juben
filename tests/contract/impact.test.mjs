import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMap, serializeMap, entryMeaning, setEntryDependencies } from '../../apps/desktop/planning/story-map-core.mjs'
import {
  addEntryReference, analyzeImpact, decideReference, entryRef, planReferences,
  referenceState, removeEntryReference,
} from '../../apps/desktop/planning/impact-core.mjs'

const project = '11111111-1111-4111-8111-111111111111'
const otherProject = '22222222-2222-4222-8222-222222222222'

function entry(id, layer, kind, overrides = {}) {
  return {
    id, project, layer, kind, body:JSON.stringify({ name:id }),
    parent:null, status:'planned', source:{ kind:'author' }, revision:1, dependencies:[],
    ...overrides,
  }
}

function sample() {
  const s1 = entry('stage-1', 'structure', 'stage', {
    body:JSON.stringify({ name:'失去住处', goal:'先找到住处' }), range:{ start:{season:1,episode:1}, end:{season:1,episode:12} },
  })
  const a1 = entry('arc-1', 'arc', 'arc', { parent:s1.id, body:JSON.stringify({ name:'债务上门' }) })
  const a2 = entry('arc-2', 'arc', 'arc', { parent:s1.id, body:JSON.stringify({ name:'旁支' }) })
  const e6 = entry('ep-6', 'episode', 'episode', {
    parent:a1.id, position:{ season:1, episode:6 },
    body:JSON.stringify({ name:'烧欠条', action:'烧掉欠条', result:'债主失去凭据' }),
  })
  const e7 = entry('ep-7', 'episode', 'episode', {
    parent:a1.id, position:{ season:1, episode:7 },
    body:JSON.stringify({ from:'接第 6 集烧欠条的结果', action:'债主上门要账', result:'债主拿不出欠条' }),
    dependencies:[entryRef(project, 1, e6)],
  })
  const b7 = entry('beat-7-1', 'beat', 'beat', {
    parent:e7.id, body:JSON.stringify({ content:'第 7 集场次：债主翻账本', choice:'决定先保住住处' }),
  })
  const e5 = entry('ep-5', 'episode', 'episode', {
    parent:a2.id, position:{ season:1, episode:5 }, body:JSON.stringify({ action:'旁支先铺人物' }),
  })
  const e9 = entry('ep-9', 'episode', 'episode', {
    parent:a2.id, position:{ season:1, episode:9 }, body:JSON.stringify({ action:'旁支也提到烧欠条但没引用' }),
  })
  const e20 = entry('ep-20', 'episode', 'episode', {
    position:{ season:2, episode:1 }, body:JSON.stringify({ action:'第二季独立开场' }),
  })
  const premise = entry('premise-core', 'premise', 'core', { body:'欠条决定住处。' })
  return { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 }
}

const toDoc = (entries) => parseMap(JSON.stringify({
  format:1, project, entries:entries.map(one => ({ ...one })),
}), project)

function changeEntry(doc, id, patch) {
  return parseMap(serializeMap({
    ...doc,
    entries:doc.entries.map(one => one.id === id ? { ...one, ...patch, revision:one.revision + 1 } : one),
  }, project), project)
}

function freshRef(doc, id) {
  return entryRef(project, 1, doc.entries.find(one => one.id === id))
}

test('改纲只报告明确引用和归属链上的第7集、场次与正式稿，不误报旁支、别季和同名书', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const after = changeEntry(before, e6.id, {
    position:{ season:1, episode:8 }, body:JSON.stringify({ name:'烧欠条', action:'改到第 8 集烧欠条', result:'第 8 集才失去凭据' }),
  })
  const beforeText = serializeMap(before)
  const manuscripts = [
    {
      target:{ project, season:1, episode:7 }, operation:'op-ep7', revision:3,
      references:[freshRef(before, e7.id), freshRef(before, e6.id)],
    },
    {
      target:{ project, season:1, episode:5 }, operation:'op-ep5', revision:2,
      references:[freshRef(before, e5.id)],
    },
    {
      target:{ project, season:2, episode:1 }, operation:'op-s2', revision:1,
      references:[freshRef(before, e20.id)],
    },
    {
      target:{ project:otherProject, season:1, episode:6 }, operation:'op-other', revision:1,
      references:[{ ...freshRef(before, e6.id), target:{ project:otherProject, season:1, document:'map', entry:e6.id } }],
    },
  ]
  const candidates = [
    { operation:'cand-1', kind:'compose', references:[freshRef(before, e6.id)], label:'候选第7集' },
    { operation:'cand-2', kind:'compose', references:[freshRef(before, e5.id)], label:'候选第5集' },
  ]
  const report = analyzeImpact({ project, season:1, beforeText, afterDoc:after, manuscripts, candidates })
  assert.deepEqual(report.changes.map(one => one.id), [e6.id])
  assert.equal(report.changes[0].meaningful, true)
  const affectedIds = report.affected.map(one => one.id)
  assert.ok(affectedIds.includes(e7.id), '第 7 集依赖第 6 集结果')
  assert.ok(affectedIds.includes(b7.id), '第 7 集场次随集纲受影响')
  assert.ok(!affectedIds.includes(e5.id), '旁支第 5 集不误报')
  assert.ok(!affectedIds.includes(e9.id), '未登记的相似内容不靠字面相似推断')
  assert.ok(!affectedIds.includes(e20.id), '别季不误报')
  const ep7 = report.affected.find(one => one.id === e7.id)
  assert.equal(ep7.relation, '明确引用')
  assert.equal(ep7.depth, 1)
  assert.equal(report.scenes.some(one => one.id === b7.id), true)
  assert.equal(report.affectedManuscripts.length, 1)
  assert.equal(report.affectedManuscripts[0].target.episode, 7)
  assert.equal(report.affectedManuscripts[0].matches.some(one => one.entryId === e6.id && one.stale), true)
  assert.equal(report.affectedCandidates.length, 1)
  assert.equal(report.affectedCandidates[0].operation, 'cand-1')
  assert.ok(report.staleManuscripts.some(one => one.target.episode === 7 && one.stale.some(s => s.entryId === e6.id)))
  assert.equal(report.counts.scenes >= 1, true)
  // 取消改纲：草稿回到已保存版本时完全无变化
  const canceled = analyzeImpact({ project, season:1, beforeText, afterDoc:before, manuscripts, candidates })
  assert.equal(canceled.changes.length, 0)
  assert.equal(canceled.affected.length, 0)
  assert.equal(canceled.affectedManuscripts.length, 0)
  assert.equal(canceled.staleManuscripts.length, 0)
  assert.equal(canceled.staleEntries.length, 0)
})

test('只改说明性标题不触发计划或正式稿重算，条目引用仍按内容含义核对', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const after = changeEntry(before, s1.id, { body:JSON.stringify({ name:'换个说明标题', goal:'先找到住处' }) })
  const report = analyzeImpact({
    project, season:1, beforeText:serializeMap(before), afterDoc:after,
    manuscripts:[{
      target:{ project, season:1, episode:7 }, operation:'op-ep7', revision:2,
      references:[freshRef(before, s1.id), freshRef(before, e7.id)],
    }],
  })
  assert.equal(report.changes.length, 1)
  assert.equal(report.changes[0].titleOnly, true)
  assert.equal(report.changes[0].meaningful, false)
  assert.equal(report.affected.length, 0)
  assert.equal(report.affectedManuscripts.length, 0)
  assert.equal(report.staleManuscripts.length, 0)
  assert.equal(report.counts.changed, 0)
  assert.equal(report.counts.titleOnly, 1)
  assert.equal(entryMeaning(before.entries.find(e => e.id === s1.id)),
    entryMeaning(after.entries.find(e => e.id === s1.id)))
})

test('改变阶段边界和移走篇章时列出间接依赖来源与相关场次', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const boundary = changeEntry(before, s1.id, {
    range:{ start:{ season:1, episode:1 }, end:{ season:1, episode:15 } },
    body:JSON.stringify({ name:'失去住处', goal:'先找到住处，延长到第15集' }),
  })
  const report = analyzeImpact({ project, season:1, beforeText:serializeMap(before), afterDoc:boundary })
  const ep = report.affected.find(one => one.id === e7.id)
  assert.ok(ep, '阶段边界变化应沿归属链传到集纲')
  assert.equal(ep.depth >= 2, true, '是间接依赖')
  assert.equal(ep.trace.some(step => step.relation === '属于该阶段/篇章'), true)
  assert.ok(ep.trace.some(step => step.id === a1.id))
  assert.ok(report.scenes.some(one => one.id === b7.id))

  const moved = changeEntry(before, a1.id, { parent:a2.id })
  const movedReport = analyzeImpact({ project, season:1, beforeText:serializeMap(before), afterDoc:moved })
  assert.ok(movedReport.affected.some(one => one.id === e7.id))
  assert.ok(movedReport.affected.find(one => one.id === e7.id).trace.some(step => step.id === a1.id))
})

test('重开、并发和恢复后按版本差异提示；作者保留或改用新依据都留下历史且不改旧稿', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const after = changeEntry(before, e6.id, {
    body:JSON.stringify({ name:'烧欠条', action:'债主当场撕欠条', result:'无人再有凭据' }),
  })
  const original = freshRef(before, e6.id)
  const manuscripts = [{
    target:{ project, season:1, episode:7 }, operation:'op-ep7', revision:2, references:[original],
  }]
  const report = analyzeImpact({ project, season:1, beforeText:serializeMap(before), afterDoc:after, manuscripts })
  const stale = report.staleManuscripts[0].stale[0]
  assert.equal(stale.entryId, e6.id)
  assert.equal(stale.refRevision, 1)
  assert.equal(stale.currentRevision, 2)
  const current = after.entries.find(one => one.id === e6.id)
  const kept = decideReference(stale.reference, 'kept', { entry:current, at:1700000000 })
  assert.equal(referenceState(kept, current).stale, false)
  assert.equal(kept.revision.history.at(-1).choice, 'kept')
  assert.equal(kept.revision.number, 1)
  const afterAgain = changeEntry(after, e6.id, {
    body:JSON.stringify({ name:'烧欠条', action:'又换成另一个新结果' }),
  })
  const currentAgain = afterAgain.entries.find(one => one.id === e6.id)
  assert.equal(referenceState(kept, currentAgain).stale, true, '再次变化后必须重新提示')
  const updated = decideReference(kept, 'updated', { entry:currentAgain, note:'改用新依据', at:1700000100 })
  assert.equal(updated.revision.number, 3)
  assert.equal(updated.revision.meaning, entryMeaning(currentAgain))
  assert.equal(updated.revision.history.length, 2)
  assert.equal(updated.revision.history[0].choice, 'kept')
  assert.equal(updated.revision.history[1].from, 1)
  assert.equal(updated.revision.history[1].to, 3)
  assert.equal(referenceState(updated, currentAgain).stale, false)
  assert.equal(original.revision.number, 1, '决定不修改原引用对象')
  assert.equal(original.revision.history, undefined)
  // 条目被移除后提示缺失，不当作同文覆盖
  const afterRemove = toDoc(before.entries.filter(one => one.id !== e6.id))
  const missing = analyzeImpact({ project, season:1, beforeText:serializeMap(before), afterDoc:afterRemove, manuscripts })
  const gone = missing.staleManuscripts[0]?.stale.find(one => one.entryId === e6.id)
  assert.ok(gone)
  assert.equal(gone.reason, 'missing')
  assert.ok(missing.affected.some(one => one.id === e7.id), '依赖其结果的计划仍被列出')
})

test('生成时记录明确的条目和版本，作者可以补删引用，手写引用也能登记', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const doc = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const refs = planReferences(doc, 1, 7)
  const ids = refs.map(ref => ref.target.entry)
  assert.ok(ids.includes(e7.id))
  assert.ok(ids.includes(b7.id))
  assert.ok(ids.includes(e6.id), '明确承接的前序集纲要进写作依据')
  assert.ok(ids.includes(a1.id))
  assert.ok(ids.includes(s1.id))
  assert.ok(ids.includes(e6.id) && ids.includes(e7.id))
  assert.ok(!ids.includes(e5.id) && !ids.includes(e9.id))
  const ref6 = refs.find(ref => ref.target.entry === e6.id)
  assert.equal(ref6.revision.number, 1)
  assert.equal(ref6.revision.meaning, entryMeaning(e6))
  assert.equal(ref6.target.season, 1)
  assert.equal(ref6.target.document, 'map')

  const linked = addEntryReference(doc, e7.id, e5.id, 1)
  const linkedEntry = linked.entries.find(one => one.id === e7.id)
  assert.equal(linkedEntry.dependencies.length, 2)
  assert.equal(linkedEntry.dependencies.some(dep => dep.target.entry === e5.id), true)
  assert.equal(linkedEntry.revision, e7.revision + 1)
  assert.equal(doc.entries.find(one => one.id === e7.id).dependencies.length, 1, '原稿对象不被就地改写')
  const unlinked = removeEntryReference(linked, e7.id, e5.id)
  assert.equal(unlinked.entries.find(one => one.id === e7.id).dependencies.length, 1)
  const unchanged = setEntryDependencies(unlinked, e7.id, unlinked.entries.find(one => one.id === e7.id).dependencies)
  assert.equal(unchanged.entries.find(one => one.id === e7.id).revision,
    unlinked.entries.find(one => one.id === e7.id).revision, '同一依赖不无故增加修订')
})

test('同一份旧稿引用不同项目的同名条目不会被算入当前作品的影响', () => {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const after = changeEntry(before, e6.id, { body:JSON.stringify({ name:'烧欠条', action:'内容改了' }) })
  const foreign = freshRef(before, e6.id)
  foreign.target.project = otherProject
  foreign.revision.project = otherProject
  const report = analyzeImpact({
    project, season:1, beforeText:serializeMap(before), afterDoc:after,
    manuscripts:[{ target:{ project:otherProject, season:1, episode:6 }, revision:1, references:[foreign] }],
  })
  assert.equal(report.affectedManuscripts.length, 0)
  assert.equal(report.staleManuscripts.length, 0)
})

test('百万以上集号不会把第一季的阶段误记为第二季开场的依据', () => {
  const { s1 } = sample()
  const doc = toDoc([{ ...s1, range:{
    start:{ season:1, episode:999999 },
    end:{ season:1, episode:1000002 },
  } }])

  assert.deepEqual(planReferences(doc, 1, 1000001).map(ref => ref.target.entry), [s1.id])
  assert.deepEqual(planReferences(doc, 2, 1), [])
})

// 以下界面用例通过真实 impactView / versions 驱动轻量假 DOM 与模拟 fetch，
// 覆核 manuscripts、episodes、room 读取失败时不会把伪空结果当成零影响。
let fakeDocument = null
let boardViews = null
let timersQuiet = false

class FakeEvent {
  constructor(type, bubbles = false) { this.type = type; this.bubbles = bubbles }
}

class FakeNode {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase()
    this.attrs = new Map(Object.entries(attrs).map(([key, value]) => [key.toLowerCase(), value]))
    this.children = []
    this.parent = null
    this.listeners = new Map()
    this._text = ''
    this._html = ''
    this._value = this.attrs.has('value') ? this.attrs.get('value') : undefined
    this._checked = this.attrs.has('checked')
    this._classes = new Set((this.attrs.get('class') ?? '').split(/\s+/).filter(Boolean))
    const syncClasses = () => this.attrs.set('class', [...this._classes].join(' '))
    this.classList = {
      add: (...names) => { names.forEach(name => this._classes.add(name)); syncClasses() },
      remove: (...names) => { names.forEach(name => this._classes.delete(name)); syncClasses() },
      contains: name => this._classes.has(name),
      toggle: (name, force) => {
        const on = force ?? !this._classes.has(name)
        if (on) this._classes.add(name); else this._classes.delete(name)
        syncClasses(); return on
      },
    }
    this.hidden = this.attrs.has('hidden')
    this.disabled = this.attrs.has('disabled')
    this.isConnected = true
  }
  get id() { return this.attrs.get('id') ?? '' }
  get firstElementChild() { return this.children[0] ?? null }
  get className() { return this.attrs.get('class') ?? '' }
  set className(value) { this.attrs.set('class', String(value)) }
  get dataset() {
    return new Proxy({}, {
      get: (_, prop) => this.attrs.get('data-' + String(prop).replace(/[A-Z]/g, c => '-' + c.toLowerCase())),
    })
  }
  get elements() {
    const found = {}
    for (const node of this.querySelectorAll('[name]')) found[node.getAttribute('name')] = node
    return found
  }
  get value() {
    if (this.tagName === 'SELECT' && this._value === undefined) return this.querySelector('option')?.value ?? ''
    return this._value ?? ''
  }
  set value(next) { this._value = String(next) }
  get checked() { return this._checked }
  set checked(next) { this._checked = Boolean(next) }
  get selectedIndex() { return this.tagName === 'SELECT' ? (this._selectedIndex ?? 0) : -1 }
  set selectedIndex(value) { this._selectedIndex = Number(value) }
  focus() {}
  scrollIntoView() {}
  setSelectionRange() {}
  get textContent() { return this._text + this.children.map(child => child.textContent).join('') }
  set textContent(next) { this._text = String(next); this.children = []; this._html = String(next) }
  get innerHTML() { return this._html }
  set innerHTML(html) {
    this._html = String(html)
    this._text = ''
    this.children = []
    parseFakeHtml(this, this._html)
  }
  setAttribute(name, value) { this.attrs.set(name.toLowerCase(), String(value)) }
  getAttribute(name) { return this.attrs.has(name.toLowerCase()) ? this.attrs.get(name.toLowerCase()) : null }
  hasAttribute(name) { return this.attrs.has(name.toLowerCase()) }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node) } }
  before(node) {
    const parent = this.parent
    if (!parent) return
    parent.children.splice(parent.children.indexOf(this), 0, node)
    node.parent = parent
  }
  replaceChildren(...nodes) { this.children = []; this._text = ''; this._html = ''; this.append(...nodes) }
  matches(selector) { return String(selector).split(',').some(part => matchFakeSelector(this, part.trim())) }
  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.matches?.(selector)) return node
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const visit = node => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child)
        visit(child)
      }
    }
    visit(this)
    return found
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }
  dispatchEvent(event) {
    if (!event.target) event.target = this
    for (let node = this; node; node = event.bubbles ? node.parent : null) {
      if (typeof node['on' + event.type] === 'function') node['on' + event.type](event)
      for (const handler of node.listeners.get(event.type) ?? []) handler(event)
    }
    return true
  }
}

function matchFakeSelector(node, selector) {
  if (!selector) return false
  const parts = selector.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean)
  if (!parts.length) return false
  const last = parts.at(-1)
  if (last === '>' || !matchFakeCompound(node, last)) return false
  let current = node
  for (let index = parts.length - 2; index >= 0; index--) {
    if (parts[index] === '>') continue
    if (parts[index + 1] === '>') {
      current = current.parent
      if (!current || !matchFakeCompound(current, parts[index])) return false
      continue
    }
    let ancestor = current.parent
    while (ancestor && !matchFakeCompound(ancestor, parts[index])) ancestor = ancestor.parent
    if (!ancestor) return false
    current = ancestor
  }
  return true
}

function matchFakeCompound(node, selector) {
  const checkedOnly = selector.endsWith(':checked')
  if (checkedOnly) selector = selector.slice(0, -':checked'.length)
  const match = selector.match(/^(?:#([a-z0-9_-]+))?([a-z0-9-]+)?(?:\.([a-z0-9_-]+))?(?:\[([a-z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\])?$/i)
  if (!match) throw new Error('unsupported fake selector: ' + selector)
  const [, id, tag, cls, attr, quoted, single, bare] = match
  if (id && node.getAttribute('id') !== id) return false
  if (tag && node.tagName !== tag.toUpperCase()) return false
  if (cls && !node.className.split(/\s+/).includes(cls)) return false
  if (attr) {
    if (!node.hasAttribute(attr)) return false
    const expected = quoted ?? single ?? bare
    if (expected !== undefined && node.getAttribute(attr) !== expected) return false
  }
  if (checkedOnly && !node.checked) return false
  return true
}

function parseFakeHtml(parent, html) {
  const voidTags = new Set(['input','br','img','meta','link','hr','source','area','base','col','embed','param','track','wbr'])
  const token = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w:-]*)([^>]*)>|([^<]+)/g
  const stack = [parent]
  let match
  while ((match = token.exec(html))) {
    if (match[3] !== undefined) { stack[stack.length - 1]._text += match[3]; continue }
    const full = match[0]
    const tag = match[1]?.toLowerCase()
    if (!tag) continue
    if (full.startsWith('</')) {
      for (let index = stack.length - 1; index > 0; index--) {
        if (stack[index].tagName.toLowerCase() === tag) { stack.length = index; break }
      }
      continue
    }
    const attrs = {}
    const attrPattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
    let attr
    while ((attr = attrPattern.exec(match[2] ?? ''))) {
      if (attr[1] === '/') continue
      attrs[attr[1].toLowerCase()] = attr[2] ?? attr[3] ?? attr[4] ?? ''
    }
    const element = new FakeNode(tag, attrs)
    element.parent = stack[stack.length - 1]
    stack[stack.length - 1].children.push(element)
    if (!voidTags.has(tag) && !full.endsWith('/>')) stack.push(element)
  }
}

function createFakeDocument() {
  const special = {
    app:new FakeNode('div'), dialog:new FakeNode('dialog'), notice:new FakeNode('p'),
  }
  special.dialog.open = false
  special.dialog.showModal = () => { special.dialog.open = true }
  special.dialog.close = () => { special.dialog.open = false }
  return {
    createElement: tag => new FakeNode(tag),
    querySelector: selector => ({
      '#app':special.app, dialog:special.dialog, '#notice':special.notice,
    })[selector] ?? null,
  }
}

async function loadBoardViews() {
  if (!fakeDocument) {
    fakeDocument = createFakeDocument()
    globalThis.document = fakeDocument
  }
  if (!timersQuiet) {
    timersQuiet = true
    const original = globalThis.setTimeout
    globalThis.setTimeout = (handler, delay, ...args) => {
      const timer = original(handler, delay, ...args)
      timer.unref?.()
      return timer
    }
  }
  boardViews ??= Promise.all([
    import('../../apps/desktop/ui/board/impact.mjs'),
    import('../../apps/desktop/ui/board/versions.mjs'),
    import('../../apps/desktop/ui/board/editor.mjs'),
    import('../../apps/desktop/ui/board/arc.mjs'),
    import('../../apps/desktop/ui/board/structure.mjs'),
    import('../../apps/desktop/ui/board/episode-plan.mjs'),
    import('../../apps/desktop/ui/board/story-map.mjs'),
    import('../../apps/desktop/ui/board/map-draft.mjs'),
    import('../../apps/desktop/ui/board/delivery.mjs'),
  ]).then(([impact, versions, editor, arc, structure, episodePlan, storyMap, mapDraft, delivery]) => ({
    impactView:impact.impactView, versions:versions.versions, edit:editor.edit,
    arcView:arc.arcView, structureView:structure.structureView,
    episodePlan:episodePlan.episodePlan, storyMap:storyMap.storyMap, mapDraft:mapDraft.mapDraft,
    deliver:delivery.deliver,
  }))
  return boardViews
}

const jsonResponse = value => ({ ok:true, status:200, json:async () => value })
const errorResponse = (status, message) => ({ ok:false, status, json:async () => ({ code:'storage', message }) })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const flushTurns = async () => {
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve))
}
const clickFake = element => element.dispatchEvent(new FakeEvent('click', true))

function mockFetch(routes) {
  const previous = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {}
    const key = url === '/api/shelf' ? body.action : url === '/api/room' ? 'room' : url
    const handler = routes[key]
    if (!handler) throw new Error('unexpected fetch: ' + url + ' ' + JSON.stringify(body))
    return typeof handler === 'function' ? handler(body) : handler
  }
  return () => { globalThis.fetch = previous }
}

function impactFixture() {
  const { premise, s1, a1, a2, e6, e7, b7, e5, e9, e20 } = sample()
  const before = toDoc([premise, s1, a1, a2, e6, e7, b7, e5, e9, e20])
  const after = changeEntry(before, e6.id, {
    body:JSON.stringify({ name:'烧欠条', action:'改成第 8 集才烧欠条', result:'第 8 集才失去凭据' }),
  })
  const manuscript = {
    target:{ project, season:1, episode:7 }, operation:'op-ep7', base:0, project_version:1,
    references:[freshRef(before, e7.id), freshRef(before, e6.id)],
  }
  return { before, after, manuscript }
}

const impactRoutes = (overrides = {}) => ({
  manuscripts:jsonResponse([]), episodes:jsonResponse([]), room:jsonResponse({ turns:[] }), ...overrides,
})

async function openImpact({ doc, pageText, routes }) {
  const { impactView } = await loadBoardViews()
  const restore = mockFetch(routes)
  const host = new FakeNode('div')
  const page = { text:pageText }
  impactView({
    host, book:{ project:{ id:project } }, season:1, page,
    getDoc: () => doc, setDoc: next => { doc = next },
  })
  return { host, page, restore }
}

const zeroImpactWording = ['没有已保存正式稿引用', '没有候选引用', '没有改动条目', '实质改动 0 项', '没有影响']
function assertNoZeroImpact(host, label) {
  for (const phrase of zeroImpactWording)
    assert.equal(host.textContent.includes(phrase), false, label + ' 不得出现：' + phrase)
}

test('改纲影响：正式稿、剧集或房间读取失败进入既有错误状态，不把失败当成零影响', async () => {
  const { before, after } = impactFixture()
  const pageText = serializeMap(before)
  const cases = [
    { name:'manuscripts 返回非 2xx', override:{ manuscripts:errorResponse(503, '作品库暂时读不到正式稿列表') }, error:'作品库暂时读不到正式稿列表' },
    { name:'episodes 连接中断', override:{ episodes:() => Promise.reject(new Error('socket hang up')) }, error:'本机作品库连接已中断，请保留当前文字，重新打开工作台核对。' },
    { name:'room 返回非 2xx', override:{ room:errorResponse(502, '房间记录暂时读不出来') }, error:'房间记录暂时读不出来' },
    { name:'room 连接中断', override:{ room:() => Promise.reject(new Error('房间服务连接中断')) }, error:'房间服务连接中断' },
  ]
  for (const one of cases) {
    const { host, restore } = await openImpact({ doc:after, pageText, routes:impactRoutes(one.override) })
    try {
      await flushTurns()
      assert.equal(host.querySelector('#impact-error').textContent, one.error, one.name)
      assert.equal(host.querySelector('#impact-summary').textContent, '这次没能核对改纲影响：' + one.error, one.name)
      assert.equal(host.querySelector('#impact-report').innerHTML, '', one.name + ' 清空报告')
      assert.equal(host.querySelector('#impact-report').textContent.trim(), '', one.name + ' 无残留报告文字')
      assert.equal(host.querySelector('#impact-summary').textContent.includes('正在读取'), false, one.name)
      assertNoZeroImpact(host, one.name)
    } finally { restore() }
  }
})

test('改纲影响：先前渲染过非零结论，重新核对失败时清掉旧成功结论和计数', async () => {
  const { before, after, manuscript } = impactFixture()
  const routes = impactRoutes({ manuscripts:jsonResponse([manuscript]) })
  const { host, restore } = await openImpact({ doc:after, pageText:serializeMap(before), routes })
  try {
    await flushTurns()
    const summary = host.querySelector('#impact-summary')
    const report = host.querySelector('#impact-report')
    assert.match(summary.textContent, /实质改动 1 项/)
    assert.match(summary.textContent, /正式稿 1 份/)
    assert.match(report.textContent, /第 1 季第 7 集正式稿/)
    assert.equal(host.querySelector('#impact-error').textContent, '')

    const gate = deferred()
    routes.manuscripts = () => gate.promise
    clickFake(host.querySelector('#impact-refresh'))
    assert.equal(summary.textContent, '正在读取正式稿和候选…')
    assert.equal(report.innerHTML, '')
    assert.equal(host.querySelector('#impact-error').textContent, '')
    assert.doesNotMatch(host.textContent, /实质改动 1 项/)

    gate.resolve(errorResponse(503, '重新核对时作品库断开'))
    await flushTurns()
    assert.equal(host.querySelector('#impact-error').textContent, '重新核对时作品库断开')
    assert.equal(summary.textContent, '这次没能核对改纲影响：重新核对时作品库断开')
    assert.equal(report.innerHTML, '')
    assert.doesNotMatch(summary.textContent, /实质改动|正式稿 1 份/)
    assertNoZeroImpact(host, '先成功后失败')
  } finally { restore() }
})

test('改纲影响：报告计算抛出错误时清掉上一次成功报告', async () => {
  const { before, after, manuscript } = impactFixture()
  const routes = impactRoutes({ manuscripts:jsonResponse([manuscript]) })
  const { host, page, restore } = await openImpact({ doc:after, pageText:serializeMap(before), routes })
  try {
    await flushTurns()
    const summary = host.querySelector('#impact-summary')
    const report = host.querySelector('#impact-report')
    assert.match(summary.textContent, /实质改动 1 项/)
    page.text = '不是有效的故事地图'
    clickFake(host.querySelector('#impact-refresh'))
    await flushTurns()
    const errorText = host.querySelector('#impact-error').textContent
    assert.match(errorText, /故事地图格式无法核对/)
    assert.equal(summary.textContent, '这次没能核对改纲影响：' + errorText)
    assert.equal(report.innerHTML, '')
    assert.doesNotMatch(host.textContent, /实质改动 1 项|正式稿 1 份/)
    assertNoZeroImpact(host, '报告计算失败')
  } finally { restore() }
})

test('改纲影响：三个读取都成功但为空时照常显示真实零影响', async () => {
  const { before, after } = impactFixture()
  const clean = await openImpact({ doc:before, pageText:serializeMap(before), routes:impactRoutes() })
  try {
    await flushTurns()
    const summary = clean.host.querySelector('#impact-summary')
    const report = clean.host.querySelector('#impact-report')
    assert.match(summary.textContent, /实质改动 0 项/)
    assert.match(report.textContent, /没有改动条目/)
    assert.match(report.textContent, /没有已保存正式稿引用这些改动/)
    assert.equal(clean.host.querySelector('#impact-error').textContent, '')
    assert.doesNotMatch(clean.host.textContent, /没能核对/)
  } finally { clean.restore() }

  const changed = await openImpact({ doc:after, pageText:serializeMap(before), routes:impactRoutes() })
  try {
    await flushTurns()
    const summary = changed.host.querySelector('#impact-summary')
    const report = changed.host.querySelector('#impact-report')
    assert.match(summary.textContent, /实质改动 1 项/)
    assert.match(summary.textContent, /正式稿 0 份/)
    assert.match(report.textContent, /没有已保存正式稿引用这些改动/)
    assert.match(report.textContent, /没有候选引用这些改动/)
    assert.equal(changed.host.querySelector('#impact-error').textContent, '')
    assert.doesNotMatch(changed.host.textContent, /没能核对/)
  } finally { changed.restore() }
})

test('改纲影响：失败后重新核对恢复成功，旧错误清掉并重新算出正确计数与清单', async () => {
  const { before, after, manuscript } = impactFixture()
  const routes = impactRoutes({ manuscripts:errorResponse(503, '作品库暂时读不到正式稿列表') })
  const { host, restore } = await openImpact({ doc:after, pageText:serializeMap(before), routes })
  try {
    await flushTurns()
    assert.equal(host.querySelector('#impact-error').textContent, '作品库暂时读不到正式稿列表')
    assert.equal(host.querySelector('#impact-report').innerHTML, '')

    routes.manuscripts = jsonResponse([manuscript])
    clickFake(host.querySelector('#impact-refresh'))
    assert.equal(host.querySelector('#impact-error').textContent, '')
    assert.equal(host.querySelector('#impact-summary').textContent, '正在读取正式稿和候选…')
    await flushTurns()
    const summary = host.querySelector('#impact-summary')
    const report = host.querySelector('#impact-report')
    assert.equal(host.querySelector('#impact-error').textContent, '')
    assert.doesNotMatch(summary.textContent, /没能核对/)
    assert.match(summary.textContent, /实质改动 1 项/)
    assert.match(summary.textContent, /正式稿 1 份/)
    assert.match(report.textContent, /第 1 季第 7 集正式稿/)
    assert.match(report.textContent, /第 1 季第 7 集集纲/)
  } finally { restore() }
})

test('改纲影响：刷新乱序时迟到的空集不覆盖已渲染的新结果', async () => {
  const { before, after, manuscript } = impactFixture()
  const routes = impactRoutes()
  const slow = deferred()
  routes.manuscripts = () => slow.promise
  const { host, restore } = await openImpact({ doc:after, pageText:serializeMap(before), routes })
  try {
    await flushTurns()
    const summary = host.querySelector('#impact-summary')
    const report = host.querySelector('#impact-report')
    assert.equal(summary.textContent, '正在读取正式稿和候选…')

    routes.manuscripts = jsonResponse([manuscript])
    clickFake(host.querySelector('#impact-refresh'))
    await flushTurns()
    assert.match(summary.textContent, /实质改动 1 项/)
    assert.match(summary.textContent, /正式稿 1 份/)
    assert.match(report.textContent, /第 1 季第 7 集正式稿/)

    slow.resolve(jsonResponse([]))
    await flushTurns()
    assert.match(summary.textContent, /实质改动 1 项/)
    assert.match(summary.textContent, /正式稿 1 份/)
    assert.match(report.textContent, /第 1 季第 7 集正式稿/)
    assert.doesNotMatch(host.textContent, /正式稿 0 份/)
    assert.doesNotMatch(host.textContent, /没有已保存正式稿引用/)
    assert.equal(host.querySelector('#impact-error').textContent, '')
  } finally { restore() }
})

test('改纲影响：刷新乱序时迟到的旧请求失败不覆盖已渲染的新结果', async () => {
  const { before, after, manuscript } = impactFixture()
  const routes = impactRoutes()
  const slow = deferred()
  routes.manuscripts = () => slow.promise
  const { host, restore } = await openImpact({ doc:after, pageText:serializeMap(before), routes })
  try {
    await flushTurns()
    const summary = host.querySelector('#impact-summary')
    const report = host.querySelector('#impact-report')
    assert.equal(summary.textContent, '正在读取正式稿和候选…')

    routes.manuscripts = jsonResponse([manuscript])
    clickFake(host.querySelector('#impact-refresh'))
    await flushTurns()
    assert.match(summary.textContent, /实质改动 1 项/)
    assert.match(summary.textContent, /正式稿 1 份/)
    assert.match(report.textContent, /第 1 季第 7 集正式稿/)

    slow.resolve(errorResponse(503, '迟到的旧请求失败，作品库暂时读不到正式稿列表'))
    await flushTurns()
    assert.equal(host.querySelector('#impact-error').textContent, '')
    assert.doesNotMatch(host.textContent, /这次没能核对/)
    assert.match(summary.textContent, /实质改动 1 项/)
    assert.match(summary.textContent, /正式稿 1 份/)
    assert.match(report.textContent, /第 1 季第 7 集正式稿/)
  } finally { restore() }
})

test('改纲影响：刷新乱序时新请求失败后旧成功不覆盖错误状态', async () => {
  const { before, after, manuscript } = impactFixture()
  const routes = impactRoutes()
  const slow = deferred()
  routes.manuscripts = () => slow.promise
  const { host, restore } = await openImpact({ doc:after, pageText:serializeMap(before), routes })
  try {
    await flushTurns()
    const summary = host.querySelector('#impact-summary')
    const report = host.querySelector('#impact-report')
    assert.equal(summary.textContent, '正在读取正式稿和候选…')

    routes.manuscripts = errorResponse(503, '重新核对时作品库断开')
    clickFake(host.querySelector('#impact-refresh'))
    await flushTurns()
    assert.equal(host.querySelector('#impact-error').textContent, '重新核对时作品库断开')
    assert.equal(summary.textContent, '这次没能核对改纲影响：重新核对时作品库断开')
    assert.equal(report.innerHTML, '')

    slow.resolve(jsonResponse([manuscript]))
    await flushTurns()
    assert.equal(host.querySelector('#impact-error').textContent, '重新核对时作品库断开')
    assert.equal(summary.textContent, '这次没能核对改纲影响：重新核对时作品库断开')
    assert.equal(report.innerHTML, '')
    assert.doesNotMatch(host.textContent, /实质改动 1 项|正式稿 1 份/)
  } finally { restore() }
})

test('改纲影响：新失败后再次刷新仍在读取时，更早的旧成功不提前渲染旧报告', async () => {
  const { before, after, manuscript } = impactFixture()
  const routes = impactRoutes()
  const first = deferred()
  routes.manuscripts = () => first.promise
  const { host, restore } = await openImpact({ doc:after, pageText:serializeMap(before), routes })
  try {
    await flushTurns()
    routes.manuscripts = errorResponse(503, '重新核对时作品库断开')
    clickFake(host.querySelector('#impact-refresh'))
    await flushTurns()
    assert.equal(host.querySelector('#impact-error').textContent, '重新核对时作品库断开')

    const latest = deferred()
    routes.manuscripts = () => latest.promise
    clickFake(host.querySelector('#impact-refresh'))
    await flushTurns()
    const summary = host.querySelector('#impact-summary')
    const report = host.querySelector('#impact-report')
    assert.equal(summary.textContent, '正在读取正式稿和候选…')
    assert.equal(report.innerHTML, '')

    first.resolve(jsonResponse([manuscript]))
    await flushTurns()
    assert.equal(summary.textContent, '正在读取正式稿和候选…')
    assert.equal(report.innerHTML, '')
    assert.doesNotMatch(host.textContent, /实质改动 1 项|正式稿 1 份/)

    latest.resolve(jsonResponse([manuscript]))
    await flushTurns()
    assert.match(summary.textContent, /实质改动 1 项/)
    assert.match(summary.textContent, /正式稿 1 份/)
    assert.match(report.textContent, /第 1 季第 7 集正式稿/)
    assert.equal(host.querySelector('#impact-error').textContent, '')
  } finally { restore() }
})

function versionsFixture() {
  const { before, after, manuscript } = impactFixture()
  const target = { project, season:1, document:'map' }
  const history = [{ base:0, operation:'map-v1' }, { base:1, operation:'map-v2' }]
  const pages = {
    'map-v1': {
      status:'saved', text:serializeMap(before),
      revision:{ project, season:'s1', entry:'map', number:1 }, receipt:{ operation:'map-v1' },
    },
    'map-v2': {
      status:'saved', text:serializeMap(after),
      revision:{ project, season:'s1', entry:'map', number:2 }, receipt:{ operation:'map-v2' },
    },
  }
  return { manuscript, target, history, pages, currentRevision:{ number:2 }, currentText:pages['map-v2'].text }
}

const versionsRoutes = (fixture, overrides = {}) => ({
  history:jsonResponse(fixture.history),
  lookup:body => jsonResponse(fixture.pages[body.operation]),
  manuscripts:jsonResponse([]),
  episodes:jsonResponse([]),
  ...overrides,
})

test('历史版本恢复提示：正式稿或剧集读取失败显示未核实提示，旧版恢复按钮仍可用', async () => {
  const fixture = versionsFixture()
  for (const one of [
    { name:'manuscripts 失败', override:{ manuscripts:errorResponse(503, '作品库暂时读不到正式稿列表') } },
    { name:'episodes 失败', override:{ episodes:() => Promise.reject(new Error('socket hang up')) } },
  ]) {
    const restore = mockFetch(versionsRoutes(fixture, one.override))
    try {
      const { versions } = await loadBoardViews()
      const applied = []
      await versions(fixture.target, fixture.currentRevision, value => applied.push(value), null, fixture.currentText)
      const dialog = fakeDocument.querySelector('dialog')
      const form = dialog.querySelector('form')
      const impact = form.querySelector('[data-restore-impact]')
      const confirm = form.querySelector('button')
      const select = form.elements.version
      assert.equal(impact.textContent, '暂时没能核对这一版的明确引用影响；仍可恢复，原稿会保留。', one.name)
      assert.equal(confirm.disabled, true, one.name + ' 当前版不可恢复')

      select.value = '1'
      select.dispatchEvent(new FakeEvent('change', true))
      assert.equal(impact.textContent, '正在核对恢复这一版会影响哪些明确引用…', one.name + ' 切换时先清旧结论')
      await flushTurns()
      assert.equal(impact.textContent, '暂时没能核对这一版的明确引用影响；仍可恢复，原稿会保留。', one.name)
      assert.doesNotMatch(dialog.textContent, /没有触发/)
      assert.equal(confirm.disabled, false, one.name + ' 选旧版恢复按钮仍可用')
      form.onsubmit({ preventDefault() {} })
      assert.deepEqual(applied, [1], one.name + ' 旧版仍可提交恢复')
      assert.equal(dialog.open, false)
    } finally { restore() }
  }
})

test('历史版本恢复提示：读取成功且都是空集时显示真实零影响', async () => {
  const fixture = versionsFixture()
  fixture.currentText = fixture.pages['map-v1'].text
  const restore = mockFetch(versionsRoutes(fixture))
  try {
    const { versions } = await loadBoardViews()
    await versions(fixture.target, fixture.currentRevision, () => {}, null, fixture.currentText)
    const form = fakeDocument.querySelector('dialog').querySelector('form')
    const impact = form.querySelector('[data-restore-impact]')
    const select = form.elements.version
    select.value = '1'
    select.dispatchEvent(new FakeEvent('change', true))
    await flushTurns()
    assert.equal(impact.textContent, '恢复这一版没有触发已登记的明确引用或依赖计划。恢复会新存一个版本，当前稿仍可找回。')
    assert.doesNotMatch(impact.textContent, /没能核对/)
    assert.equal(form.querySelector('button').disabled, false)
  } finally { restore() }
})

test('历史版本恢复提示：读取恢复成功后重新计算，先成功后失败不残留旧结论', async () => {
  const fixture = versionsFixture()
  const routes = versionsRoutes(fixture, { manuscripts:errorResponse(503, '作品库暂时读不到正式稿列表') })
  const restore = mockFetch(routes)
  try {
    const { versions } = await loadBoardViews()
    await versions(fixture.target, fixture.currentRevision, () => {}, null, fixture.currentText)
    const form = fakeDocument.querySelector('dialog').querySelector('form')
    const impact = form.querySelector('[data-restore-impact]')
    const confirm = form.querySelector('button')
    const select = form.elements.version
    assert.equal(impact.textContent, '暂时没能核对这一版的明确引用影响；仍可恢复，原稿会保留。')

    routes.manuscripts = jsonResponse([fixture.manuscript])
    select.value = '1'
    select.dispatchEvent(new FakeEvent('change', true))
    assert.equal(impact.textContent, '正在核对恢复这一版会影响哪些明确引用…')
    await flushTurns()
    assert.equal(impact.textContent, '恢复这一版会影响 2 项依赖计划（改动 1 项条目），涉及 1 份正式稿；有 0 条依据版本差异待处理。旧稿和其他篇章不会自动改写。')
    assert.equal(confirm.disabled, false)

    select.value = '0'
    select.dispatchEvent(new FakeEvent('change', true))
    await flushTurns()
    assert.equal(impact.textContent, '恢复这一版没有触发已登记的明确引用或依赖计划。恢复会新存一个版本，当前稿仍可找回。')
    assert.equal(confirm.disabled, true)

    routes.manuscripts = errorResponse(503, '作品库暂时读不到正式稿列表')
    select.value = '1'
    select.dispatchEvent(new FakeEvent('change', true))
    assert.equal(impact.textContent, '正在核对恢复这一版会影响哪些明确引用…')
    await flushTurns()
    assert.equal(impact.textContent, '暂时没能核对这一版的明确引用影响；仍可恢复，原稿会保留。')
    assert.doesNotMatch(form.textContent, /没有触发|恢复这一版会影响/)
    assert.equal(confirm.disabled, false)
  } finally { restore() }
})

// 编辑器保存失败常驻：通过真实 edit() 驱动假 DOM 与模拟 fetch，
// 断言作者可见的状态区文本；3.8 秒短通知计时用捕获到的原计时回调推进。
function captureTimers() {
  const timers = []
  const previous = globalThis.setTimeout
  globalThis.setTimeout = (fn, delay, ...args) => {
    const handle = previous(fn, delay, ...args)
    timers.push({ fn, delay, fired:false })
    return handle
  }
  return {
    tick(ms) {
      for (const timer of timers) {
        if (!timer.fired && timer.delay <= ms) { timer.fired = true; timer.fn() }
      }
    },
    restore() { globalThis.setTimeout = previous },
  }
}

async function openEditor(options = {}) {
  const { edit } = await loadBoardViews()
  const app = fakeDocument.querySelector('#app')
  const dialog = fakeDocument.querySelector('dialog')
  const notice = fakeDocument.querySelector('#notice')
  app.innerHTML = ''
  dialog.innerHTML = ''
  dialog.open = false
  notice.textContent = ''
  const page = options.page ?? {
    status:'saved', text:'第一版已保存的正文。',
    revision:{ project, season:1, entry:'ep1', number:1 }, receipt:{ operation:'op-1' },
  }
  const book = { project:{ id:project, title:'渡口', market:'CN' }, entries:[{ project, season:1, episode:1 }] }
  const target = options.target ?? { project, season:1, episode:1 }
  const saves = []
  let saveReply = saveError('storage', '保存失败：磁盘不可写')
  const routes = {
    read: jsonResponse(page),
    room: jsonResponse({ enabled:false, turns:[] }),
    history: jsonResponse([{ base:0, operation:'op-1' }]),
    lookup: jsonResponse(page),
    '/api/save': body => { saves.push(body); return saveReply },
    ...options.routes,
  }
  const previousWindow = globalThis.window
  globalThis.window = { addEventListener() {}, scrollTo() {} }
  const restoreFetch = mockFetch(routes)
  try {
    await edit(book, target, () => {})
    await flushTurns()
  } catch (error) {
    restoreFetch()
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    throw error
  }
  return {
    app, routes, saves,
    dialog: () => dialog,
    notice: () => notice,
    problem: () => app.querySelector('#problem'),
    state: () => app.querySelector('#state'),
    save: () => app.querySelector('#save'),
    accept(response) { saveReply = response },
    type(text) { const input = app.querySelector('#text'); input.value = text; input.oninput?.() },
    close() {
      restoreFetch()
      if (previousWindow === undefined) delete globalThis.window
      else globalThis.window = previousWindow
      dialog.open = false
      notice.textContent = ''
      app.innerHTML = ''
    },
  }
}

const savedReply = (text, number) => jsonResponse({
  status:'saved', text,
  revision:{ project, season:1, entry:'ep1', number },
  receipt:{ operation:'op-' + number }, readback:{ state:'confirmed' },
})
// 主链给出的两段结论：界面只投影它，不按错误码名单自己推断。
// 下面是作者主链公开契约的固定样本，不随主链实现现算；主链改契约字段时同步更新本夹具。
// 样本抄的是主链公开契约的全字段：界面以后开始读取 disposition/outcome 的新字段时，
// 必须同步补进本样本，抄漏会读到 undefined。
// legacyCount 是主链在保存失败时发布的旧作转入笔数：笔数大于 0 时 disposition 带 legacyCount，
// stale_inputs 的 disposition.notice 换成主链的旧作转入指引原文；缺省或 0 都不带笔数键。
// noticeFromError 表示主链通用兜底把原错误文案放进 outcome.notice；
// dispositionNoticeFromError 表示原错误文案落在 disposition.notice 上（主链只给 stale_inputs 这样放）。
// 主链的旧作转入指引原文，逐字抄自 planning/author-flow-core.mjs 与 spec/产品行为.md。
const LEGACY_TRANSFER_NOTICE = '可在旧作转入页重新预览同一段并显式确认当前版本，' +
  '或删掉、替换对应旧稿文字后保存，保留草稿，磁盘地图、历史与正文不被改写'
const mainChainConclusionSamples = {
  storage: {
    disposition:{ pending:false, keepPendingEntry:false, lockEditor:false, needsConflictCompare:false, keepDraft:true },
    outcome:{ landed:'not_written', reread:'none' }, noticeFromError:true,
  },
  stale_inputs: {
    disposition:{ pending:false, keepPendingEntry:false, lockEditor:false, needsConflictCompare:false, keepDraft:true },
    outcome:{ landed:'not_written', reread:'list' }, dispositionNoticeFromError:true,
    legacyTransferNotice:true,
  },
  edited: {
    disposition:{ pending:false, keepPendingEntry:false, lockEditor:false, needsConflictCompare:true, keepDraft:true },
    outcome:{ landed:'not_written', reread:'current_page' },
  },
  verify: {
    disposition:{ pending:true, keepPendingEntry:true, lockEditor:true, needsConflictCompare:false, keepDraft:true },
    outcome:{ landed:'unknown', reread:'none',
      notice:'保存结果待核对，凭操作编号查现存结果，禁止再次写稿或再扣款。' },
  },
  readback_mismatch: {
    disposition:{ pending:true, keepPendingEntry:true, lockEditor:true, needsConflictCompare:false, keepDraft:true },
    outcome:{ landed:'unknown', reread:'none',
      notice:'保存结果待核对，凭操作编号查现存结果，禁止再次写稿或再扣款。' },
  },
  selection_conflict: {
    disposition:{ pending:false, keepPendingEntry:false, lockEditor:false, needsConflictCompare:false, keepDraft:true },
    outcome:{ landed:'not_written', reread:'none' },
  },
  operation_conflict: {
    disposition:{ pending:false, keepPendingEntry:false, lockEditor:false, needsConflictCompare:false, keepDraft:true },
    outcome:{ landed:'not_written', reread:'none' }, noticeFromError:true,
  },
}
// 主链通用兜底：不在逐码表里的错误码按「没写入、不重读」处理。
const genericConclusionSample = {
  disposition:{ pending:false, keepPendingEntry:false, lockEditor:false, needsConflictCompare:false, keepDraft:true },
  outcome:{ landed:'not_written', reread:'none' }, noticeFromError:true,
}
const mainChainConclusion = (code, message, legacyCount = 0) => {
  const sample = mainChainConclusionSamples[code] ?? genericConclusionSample
  const disposition = { ...sample.disposition }
  const count = Number.isSafeInteger(legacyCount) && legacyCount > 0 ? legacyCount : 0
  if (count > 0) {
    disposition.legacyCount = count
    if (sample.legacyTransferNotice) disposition.notice = LEGACY_TRANSFER_NOTICE
  } else if (sample.dispositionNoticeFromError && message) disposition.notice = message
  const outcome = { ...sample.outcome }
  if (sample.noticeFromError && message) outcome.notice = message
  return { disposition, outcome }
}
// 主链的保存失败：有错误码就带两段结论；没有错误码（例如 bridge 本地错误）就没有结论。
const saveError = (code, message, legacyCount = 0) => ({ ok:false, status:409, json:async () => ({
  code, message, ...(code ? mainChainConclusion(code, message, legacyCount) : {}),
}) })
// 有错误码却没有主链结论：界面没有结论就不推断，不能按码清掉待核对入口。
const saveErrorWithoutConclusion = (code, message) => ({ ok:false, status:409, json:async () => ({ code, message }) })

test('编辑器保存失败：错误留在既有状态区，跨过 3.8 秒短通知计时仍在，正式稿投影不变', async () => {
  const editor = await openEditor()
  const clock = captureTimers()
  try {
    editor.type('还没保存上的新文字。')
    assert.equal(editor.state().textContent, '未保存')
    editor.save().onclick()
    await flushTurns()
    assert.match(editor.problem().textContent, /保存失败：磁盘不可写/)
    assert.equal(editor.state().textContent, '未保存')
    assert.doesNotMatch(editor.state().textContent, /已保存/)
    assert.equal(editor.notice().textContent, '')
    assert.equal(editor.saves.length, 1)

    clock.tick(3800)
    assert.match(editor.problem().textContent, /保存失败：磁盘不可写/, '跨过 3.8 秒短通知计时后错误仍在状态区')
    assert.equal(editor.state().textContent, '未保存', '失败不把正式稿投影成已保存')
    assert.doesNotMatch(editor.state().textContent, /已保存|第 2 版/)
    assert.equal(editor.saves.length, 1, '保存失败不自动重发')
  } finally { clock.restore(); editor.close() }
})

test('编辑器保存失败：作者可关闭错误提示，再次失败换成新错误，再次成功后旧错误清掉', async () => {
  const editor = await openEditor()
  const clock = captureTimers()
  try {
    editor.type('还没保存上的新文字。')
    editor.save().onclick()
    await flushTurns()
    assert.match(editor.problem().textContent, /保存失败：磁盘不可写/)

    const close = editor.problem().querySelector('button')
    assert.ok(close, '错误提示旁有最小的关闭动作')
    assert.equal(close.textContent, '关闭')
    clickFake(close)
    assert.equal(editor.problem().textContent, '')
    assert.equal(editor.state().textContent, '未保存', '关闭错误提示不改变未保存状态')

    editor.accept(saveError('storage', '保存失败：没有写入权限'))
    editor.save().onclick()
    await flushTurns()
    assert.match(editor.problem().textContent, /保存失败：没有写入权限/)
    assert.doesNotMatch(editor.problem().textContent, /磁盘不可写/)
    assert.equal(editor.state().textContent, '未保存')

    editor.accept(savedReply('还没保存上的新文字。', 2))
    editor.save().onclick()
    await flushTurns()
    assert.equal(editor.problem().textContent, '', '再次保存成功后旧错误清掉')
    assert.equal(editor.state().textContent, '已保存 · 第 2 版')
    assert.equal(editor.notice().textContent, '已保存到这台电脑')
    clock.tick(3800)
    assert.equal(editor.notice().textContent, '', '成功短提示仍按原计时收起')
    assert.equal(editor.state().textContent, '已保存 · 第 2 版')
    assert.equal(editor.problem().textContent, '')
    assert.equal(editor.saves.length, 3, '只在三次点击时保存，失败不自动重发')
  } finally { clock.restore(); editor.close() }
})

test('编辑器保存失败：查看历史版本等与保存无关的操作不清掉状态区错误', async () => {
  const editor = await openEditor()
  try {
    editor.type('还没保存上的新文字。')
    editor.save().onclick()
    await flushTurns()
    assert.match(editor.problem().textContent, /保存失败：磁盘不可写/)

    editor.type('第一版已保存的正文。')
    assert.equal(editor.state().textContent, '已保存 · 第 1 版')
    clickFake(editor.app.querySelector('[data-move="versions"]'))
    await flushTurns()
    const dialog = editor.dialog()
    assert.equal(dialog.open, true, '历史版本对话框照常打开')
    assert.match(dialog.textContent, /历史版本/)
    assert.match(dialog.textContent, /第 1 版/)
    assert.match(editor.problem().textContent, /保存失败：磁盘不可写/, '与保存无关的操作不清掉失败提示')
    assert.equal(editor.state().textContent, '已保存 · 第 1 版')
    dialog.close()
    assert.match(editor.problem().textContent, /保存失败：磁盘不可写/)
  } finally { editor.close() }
})

test('编辑器保存：原稿有更新时照旧打开比较弹窗，状态区换成本次 edited 说明且不残留旧错误', async () => {
  const editor = await openEditor()
  try {
    editor.type('还没保存上的新文字。')
    editor.save().onclick()
    await flushTurns()
    assert.match(editor.problem().textContent, /保存失败：磁盘不可写/)

    editor.routes.read = jsonResponse({
      status:'saved', text:'另一处刚保存的新版本。',
      revision:{ project, season:1, entry:'ep1', number:2 }, receipt:{ operation:'op-2' },
    })
    editor.accept(saveError('edited', '原稿已经更新。本次文字另存为待对照副本，当前正式稿未被覆盖。'))
    editor.save().onclick()
    await flushTurns()
    const dialog = editor.dialog()
    assert.equal(dialog.open, true)
    assert.match(dialog.textContent, /原稿有更新/)
    assert.match(dialog.textContent, /当前已保存/)
    assert.match(editor.problem().textContent, /原稿已经更新。本次文字另存为待对照副本，当前正式稿未被覆盖。/)
    assert.doesNotMatch(editor.problem().textContent, /磁盘不可写/, '旧错误不残留')
  } finally { editor.close() }
})

test('编辑器保存 edited：关掉比较弹窗后说明仍留在持久问题槽，点核对保存重开对照选我的修改保留草稿', async () => {
  const editor = await openEditor()
  try {
    const draft = '还没保存上的新文字。'
    editor.type(draft)
    editor.routes.read = jsonResponse({
      status:'saved', text:'另一处刚保存的新版本。',
      revision:{ project, season:1, entry:'ep1', number:2 }, receipt:{ operation:'op-2' },
    })
    editor.routes.lookup = jsonResponse({ text:draft })
    editor.accept(saveError('edited', '原稿已经更新。本次文字另存为待对照副本，当前正式稿未被覆盖。'))
    editor.save().onclick()
    await flushTurns()
    const dialog = editor.dialog()
    assert.equal(dialog.open, true)
    assert.match(dialog.textContent, /当前已保存/)
    assert.match(dialog.textContent, /另一处刚保存的新版本。/)
    assert.match(dialog.textContent, /这次的修改/)
    assert.match(dialog.textContent, /还没保存上的新文字。/)
    assert.match(editor.problem().textContent, /原稿已经更新。本次文字另存为待对照副本，当前正式稿未被覆盖。/)

    dialog.close()
    assert.match(editor.problem().textContent, /原稿已经更新。本次文字另存为待对照副本，当前正式稿未被覆盖。/, '关掉对照弹窗后说明仍在持久问题槽')
    assert.ok(editor.problem().querySelector('button'), '错误提示可关闭')
    assert.equal(editor.state().textContent, '保存待核对')
    assert.equal(editor.save().textContent, '核对保存')

    editor.save().onclick()
    await flushTurns()
    assert.equal(editor.dialog().open, true, '点核对保存重新打开对照')
    clickFake(editor.dialog().querySelector('#mine'))
    assert.equal(editor.app.querySelector('#text').value, draft, '选我的修改后草稿回到编辑区')
    assert.equal(editor.state().textContent, '未保存')
    assert.equal(editor.problem().textContent, '')
  } finally { editor.close() }
})

test('编辑器保存 edited：对照选回到已保存版本后编辑区是当前正式稿并标已保存', async () => {
  const editor = await openEditor()
  try {
    const draft = '还没保存上的新文字。'
    editor.type(draft)
    editor.routes.read = jsonResponse({
      status:'saved', text:'另一处刚保存的新版本。',
      revision:{ project, season:1, entry:'ep1', number:2 }, receipt:{ operation:'op-2' },
    })
    editor.routes.lookup = jsonResponse({ text:draft })
    editor.accept(saveError('edited', '原稿已经更新。本次文字另存为待对照副本，当前正式稿未被覆盖。'))
    editor.save().onclick()
    await flushTurns()
    clickFake(editor.dialog().querySelector('#saved'))
    await flushTurns()
    assert.equal(editor.app.querySelector('#text').value, '另一处刚保存的新版本。')
    assert.equal(editor.state().textContent, '已保存 · 第 2 版')
    assert.equal(editor.problem().textContent, '')
  } finally { editor.close() }
})

test('编辑器保存失败：stale_inputs 留持久可关闭说明，草稿保留，状态未保存，换新操作号重试成功', async () => {
  const editor = await openEditor()
  try {
    const draft = '还没保存上的新文字。'
    editor.type(draft)
    editor.accept(saveError('stale_inputs', '写作时用到的前文已有修改。保留了这版草稿，尚未替换正文。'))
    editor.save().onclick()
    await flushTurns()
    assert.match(editor.problem().textContent, /写作时用到的前文已有修改。保留了这版草稿，尚未替换正文。/)
    assert.ok(editor.problem().querySelector('button'), '错误提示可关闭')
    assert.equal(editor.state().textContent, '未保存')
    assert.equal(editor.app.querySelector('#text').value, draft, '草稿保留在编辑区')
    assert.equal(editor.save().textContent, '保存')

    editor.accept(savedReply(draft, 2))
    editor.save().onclick()
    await flushTurns()
    assert.notEqual(editor.saves[1].operation, editor.saves[0].operation, '已明确未保存后重试换新操作号')
    assert.equal(editor.problem().textContent, '')
    assert.equal(editor.state().textContent, '已保存 · 第 2 版')
  } finally { editor.close() }
})

test('编辑器保存失败：operation_conflict 留持久可关闭说明，草稿保留，状态未保存', async () => {
  const editor = await openEditor()
  try {
    const draft = '还没保存上的新文字。'
    editor.type(draft)
    editor.accept(saveError('operation_conflict', '同一操作号已保存了不同正文或基准，不能冒充本次采用；请重开核对。'))
    editor.save().onclick()
    await flushTurns()
    assert.match(editor.problem().textContent, /同一操作号已保存了不同正文或基准，不能冒充本次采用；请重开核对。/)
    assert.ok(editor.problem().querySelector('button'), '错误提示可关闭')
    assert.equal(editor.state().textContent, '未保存')
    assert.doesNotMatch(editor.state().textContent, /已保存/)
    assert.equal(editor.app.querySelector('#text').value, draft, '草稿保留在编辑区')
    assert.equal(editor.save().textContent, '保存')
  } finally { editor.close() }
})

test('编辑器保存待核对：verify 与 readback_mismatch 保留待核对、同操作号核对成功后才标已保存', async () => {
  const cases = [
    { code:'verify', message:'还不能确认保存结果，请保留文字，再次保存会核对同一次操作。' },
    { code:'readback_mismatch', message:'保存后的读回结果与提交内容不一致，不能确认已保存。' },
  ]
  for (const one of cases) {
    const editor = await openEditor()
    try {
      const draft = '还没保存上的新文字。'
      editor.type(draft)
      editor.accept(saveError(one.code, one.message))
      editor.save().onclick()
      await flushTurns()
      assert.ok(editor.problem().textContent.includes(one.message), one.code + ' 公开说明原样留在问题槽')
      assert.ok(editor.problem().querySelector('button'), one.code + ' 错误提示可关闭')
      assert.equal(editor.state().textContent, '保存待核对', one.code + ' 不冒充已保存')
      assert.equal(editor.save().textContent, '核对保存', one.code)
      assert.equal(editor.save().disabled, false, one.code + ' 核对保存入口可用')
      assert.equal(editor.app.querySelector('#text').value, draft, one.code + ' 草稿保留在编辑区')
      assert.equal(editor.app.querySelector('#text').readOnly, true, one.code + ' 待核对期间编辑区锁定，不会写出第二份草稿')

      clickFake(editor.problem().querySelector('button'))
      assert.equal(editor.problem().textContent, '', one.code + ' 关闭只收起说明文字')
      assert.equal(editor.state().textContent, '保存待核对', one.code + ' 关闭说明不改变待核对状态')

      editor.accept(savedReply(draft, 2))
      editor.save().onclick()
      await flushTurns()
      assert.equal(editor.saves[1].operation, editor.saves[0].operation, one.code + ' 核对重试复用同一次操作')
      assert.equal(editor.problem().textContent, '')
      assert.equal(editor.state().textContent, '已保存 · 第 2 版')
      assert.equal(editor.save().textContent, '保存')
    } finally { editor.close() }
  }
})

test('编辑器保存：无错误码的通用失败按结果未确认处理，不冒充已保存，草稿与核对入口保留', async () => {
  const editor = await openEditor()
  try {
    const draft = '还没保存上的新文字。'
    editor.type(draft)
    editor.accept(saveError(undefined, '本机作品库连接已中断，请保留当前文字，重新打开工作台核对。'))
    editor.save().onclick()
    await flushTurns()
    assert.match(editor.problem().textContent, /本机作品库连接已中断，请保留当前文字，重新打开工作台核对。/)
    assert.equal(editor.state().textContent, '保存待核对')
    assert.doesNotMatch(editor.state().textContent, /已保存 · 第 2 版/)
    assert.equal(editor.app.querySelector('#text').value, draft, '草稿保留在编辑区')
    assert.equal(editor.save().textContent, '核对保存')

    editor.accept(savedReply(draft, 2))
    editor.save().onclick()
    await flushTurns()
    assert.equal(editor.saves[1].operation, editor.saves[0].operation, '核对重试复用同一次操作')
    assert.equal(editor.state().textContent, '已保存 · 第 2 版')
    assert.equal(editor.problem().textContent, '')
  } finally { editor.close() }
})

test('编辑器正常保存成功：状态与成功短提示不变，无错误残留', async () => {
  const editor = await openEditor()
  const clock = captureTimers()
  try {
    assert.equal(editor.state().textContent, '已保存 · 第 1 版')
    assert.equal(editor.problem().textContent, '')
    editor.type('正常保存的新文字。')
    assert.equal(editor.state().textContent, '未保存')
    editor.accept(savedReply('正常保存的新文字。', 2))
    editor.save().onclick()
    await flushTurns()
    assert.equal(editor.problem().textContent, '')
    assert.equal(editor.state().textContent, '已保存 · 第 2 版')
    assert.equal(editor.notice().textContent, '已保存到这台电脑')
    assert.equal(editor.saves.length, 1)
    assert.equal(editor.saves[0].action, 'save')
    assert.equal(editor.saves[0].base.number, 1)
    clock.tick(3800)
    assert.equal(editor.notice().textContent, '')
    assert.equal(editor.state().textContent, '已保存 · 第 2 版')
    assert.equal(editor.problem().textContent, '')
  } finally { clock.restore(); editor.close() }
})

// 板块总结读取失败：四个地图板块在 refreshRemote 中读本季灵感总结；
// 失败不得以零版或未保存冒充当前依据，权威空总结仍照常显示为未保存。
const summaryDep = number => ({ target:{ project, season:1, document:'summary' }, revision:{ number } })
const boardPage = doc => ({
  status:'saved', text:serializeMap(doc), revision:{ number:1 }, receipt:{ operation:'map-op-1' },
})
const boardTurns = {
  arc: [{
    kind:'arc', state:'written', operation:'op-arc-1', prompt:'展开选中阶段', stageId:'stage-1',
    body:JSON.stringify({ arcs:[{ name:'第一篇：住处', start:{ season:1, episode:1 }, end:{ season:1, episode:10 }, goal:'解决今晚住处。' }] }),
    base:{ number:1 }, dependencies:[summaryDep(2)], meta:{},
  }],
  structure: [{
    kind:'structure', state:'written', operation:'op-str-1', prompt:'构思阶段候选',
    body:JSON.stringify({ stages:[{ name:'第一篇', start:{ season:1, episode:1 }, end:{ season:1, episode:50 }, goal:'保住住处。' }] }),
    base:{ number:1 }, dependencies:[summaryDep(2)], meta:{},
  }],
  episode: [{
    kind:'episode-plan', state:'written', operation:'op-ep-1', prompt:'排第5集集纲', episodes:[5],
    body:JSON.stringify({ episodes:[{ episode:5, action:'交欠条', dependsOn:[], scenes:[] }] }),
    base:{ number:1 }, dependencies:[summaryDep(2)], meta:{},
  }],
  premise: [{
    kind:'premise', state:'written', operation:'op-pre-1', prompt:'整理故事前提',
    body:JSON.stringify({ directions:[{ choice:'先藏住借条', premise:'一家人靠一张借条暂住', world:'借条到期就得搬走', characters:'姐姐想保住住处，妹妹想查清来历', conflict:'房东拿借条逼姐妹明天做选择' }] }),
    base:{ number:1 }, dependencies:[summaryDep(2)], meta:{},
  }],
}
const boardCases = [
  { board:'arc', basis:'#arc-basis', problem:'#arc-problem', adopt:'[data-arc-adopt]', emptyWording:'未保存（只读补充）' },
  { board:'structure', basis:'#str-basis', problem:'#str-problem', adopt:'[data-str-adopt]', emptyWording:'本季还没有已保存的灵感总结' },
  { board:'episode', basis:'#plan-basis', problem:'#plan-problem', adopt:'[data-plan-adopt-turn]', emptyWording:'本季还没有已保存的灵感总结' },
  { board:'premise', basis:'#map-basis', problem:'#map-problem', adopt:'[data-map-adopt]', emptyWording:'本季还没有已保存的灵感总结' },
]

async function openBoardPanel(board, doc, summaryReply, options = {}) {
  const views = await loadBoardViews()
  if (board === 'episode')
    doc = parseMap(serializeMap({ ...doc, entries:doc.entries.filter(one => one.layer !== 'beat') }, project), project)
  const restore = mockFetch({
    room:jsonResponse({ turns:boardTurns[board] }),
    read:body => body.target?.document === 'summary'
      ? (typeof summaryReply === 'function' ? summaryReply(body) : summaryReply)
      : jsonResponse(boardPage(doc)),
    ...options.routes,
  })
  const page = boardPage(doc)
  if (options.pageText !== undefined) page.text = options.pageText
  const common = {
    book:{ project:{ id:project } }, season:1, page,
    dirty:() => false, getDoc:() => doc, setDoc: options.setDoc ?? (() => {}),
    perform:fn => fn(), update:() => {},
  }
  let root = new FakeNode('div')
  if (board === 'arc') views.arcView({ ...common, host:root })
  else if (board === 'structure') views.structureView({ ...common, host:root })
  else if (board === 'episode') views.episodePlan({ ...common, host:root })
  else {
    root.innerHTML = '<div id="story-map-root"></div>'
    await views.storyMap({ ...common, root, draft:views.mapDraft(project, page), locked:() => false, changed:() => {} })
  }
  await flushTurns()
  return { host:root, restore }
}

test('板块总结读取失败：依据行明说暂时没能读取，不冒充零版或未保存，候选不可采用', async () => {
  const { before } = impactFixture()
  for (const one of boardCases) {
    const { host, restore } = await openBoardPanel(one.board, before, errorResponse(503, '作品库暂时读不到灵感总结'))
    try {
      const basis = host.querySelector(one.basis)
      assert.match(basis.textContent, /暂时没能读取/, one.board)
      assert.doesNotMatch(basis.textContent, /当前第 \d+ 版|还没有已保存的灵感总结|未保存（只读补充）/, one.board)
      assert.match(host.querySelector(one.problem).textContent, /灵感总结暂时没能读取/, one.board)
      assert.match(host.textContent, /当前版本暂时没能读取/, one.board + ' 候选依据行明说未知')
      assert.doesNotMatch(host.textContent, /当前第 0 版/, one.board)
      assert.equal(host.querySelector(one.adopt), null, one.board + ' 总结未核实时不给采用入口')
    } finally { restore() }
  }
})

test('板块总结权威为空：照常显示未保存与第 0 版已过期，和读取失败区分', async () => {
  const { before } = impactFixture()
  const empty = { status:'empty', text:'', revision:{ number:0 } }
  for (const one of boardCases) {
    const { host, restore } = await openBoardPanel(one.board, before, jsonResponse(empty))
    try {
      assert.ok(host.querySelector(one.basis).textContent.includes(one.emptyWording), one.board)
      assert.match(host.textContent, /第 0 版/, one.board)
      assert.match(host.textContent, /已过期/, one.board)
      assert.equal(host.querySelector(one.problem).textContent, '', one.board + ' 权威为空不是错误')
      assert.equal(host.querySelector(one.adopt), null, one.board + ' 已过期候选不可采用')
    } finally { restore() }
  }
})

test('板块总结读取成功且版本一致：候选采用入口照常出现', async () => {
  const { before } = impactFixture()
  const saved = { status:'saved', text:'本季灵感总结：欠条决定住处。', revision:{ number:2 } }
  const { host, restore } = await openBoardPanel('structure', before, jsonResponse(saved))
  try {
    assert.match(host.querySelector('#str-basis').textContent, /第 2 版/)
    assert.ok(host.querySelector('[data-str-adopt]'), '版本一致时采用入口出现')
    assert.doesNotMatch(host.textContent, /暂时没能读取/)
  } finally { restore() }
})

test('故事地图候选提示条：无修改候选时隐藏清空，载入候选后出现，取消后再次隐藏清空', async () => {
  const { before } = impactFixture()
  const saved = { status:'saved', text:'本季灵感总结：欠条决定住处。', revision:{ number:2 } }
  const { host, restore } = await openBoardPanel('premise', before, jsonResponse(saved))
  try {
    await flushTurns()
    const readBar = () => host.querySelector('#map-draft')
    assert.ok(readBar(), '应有候选提示条')
    assert.equal(readBar().hidden, true, '未载入候选时提示条隐藏')
    assert.equal(readBar().innerHTML, '', '未载入候选时提示条内容为空')
    assert.equal(readBar().textContent.trim(), '')

    const edit = host.querySelector('[data-map-edit="0"]')
    assert.ok(edit, '版本一致时应有改一改入口')
    clickFake(edit)
    await flushTurns()
    assert.equal(readBar().hidden, false, '载入候选后提示条出现')
    assert.match(readBar().textContent, /正在修改候选：整理故事前提/)

    clickFake(host.querySelector('[data-map-cancel-draft]'))
    await flushTurns()
    assert.equal(readBar().hidden, true, '取消候选后提示条隐藏')
    assert.equal(readBar().innerHTML, '', '取消后提示条清空，不留旧文案')
    assert.equal(readBar().textContent.trim(), '')
    assert.doesNotMatch(readBar().textContent, /整理故事前提/)
  } finally { fakeDocument.querySelector('#notice').textContent = ''; restore() }
})

test('改纲影响：正式稿依据保存未确认读回时不冒充成功，确认后照常记入', async () => {
  const { before, after, manuscript } = impactFixture()
  const e6 = before.entries.find(one => one.id === 'ep-6')
  const routes = impactRoutes({ manuscripts:jsonResponse([manuscript]) })
  let saveReply = jsonResponse({ status:'saved', readback:{ state:'unconfirmed' } })
  routes.read = jsonResponse({
    status:'saved', text:'第7集正式稿。', revision:{ number:1 },
    receipt:{ operation:'op-ep7', references:[freshRef(before, e6.id)] },
  })
  routes['/api/save'] = () => saveReply
  const { host, restore } = await openImpact({ doc:after, pageText:serializeMap(before), routes })
  try {
    await flushTurns()
    const keptButton = () => host.querySelectorAll('[data-impact-manuscript]')
      .find(node => node.dataset.impactEntry === e6.id && node.dataset.impactChoice === 'kept')
    assert.ok(keptButton(), '有待处理依据行可点')
    clickFake(keptButton())
    await flushTurns()
    assert.equal(host.querySelector('#impact-error').textContent, '还不能确认保存结果，请再核对一次。')
    assert.equal(fakeDocument.querySelector('#notice').textContent, '', '未确认前不冒充已记入')
    assert.equal(keptButton(), undefined, '失败后旧报告清掉，不留可点旧行')

    saveReply = jsonResponse({ status:'saved', readback:{ state:'confirmed' } })
    clickFake(host.querySelector('#impact-refresh'))
    await flushTurns()
    assert.ok(keptButton(), '重新核对后依据行回来')
    clickFake(keptButton())
    await flushTurns()
    assert.equal(fakeDocument.querySelector('#notice').textContent, '已保留原依据并记入版本记录，旧稿出处不变。')
    assert.equal(host.querySelector('#impact-error').textContent, '')
  } finally { restore() }
})

// 采用失败保留原错误：失败后板块会立刻重读候选与总结再重画，问题槽不能因此丢掉原错误，
// 也不能把没写成的候选标成已采用或弹出成功短提示。
// expectRoomReads 是固定预期：storage 主链说不重读（只读 1 次），stale_inputs 主链说要重读候选列表（读 2 次）。
const adoptSummarySaved = number => ({ status:'saved', text:'本季灵感总结：欠条决定住处。', revision:{ number } })
const adoptFailureTargets = [
  { board:'arc', pick:'[data-arc-adopt]', basis:'#arc-basis', problem:'#arc-problem', operation:'op-arc-1',
    generic:'采用失败：篇章安排暂时写不进去（唯一错误·arc通用）', stale:'采用失败：灵感总结已有更新（唯一错误·arc过期依据）' },
  { board:'structure', pick:'[data-str-adopt]', basis:'#str-basis', problem:'#str-problem', operation:'op-str-1',
    generic:'采用失败：全剧结构暂时写不进去（唯一错误·structure通用）', stale:'采用失败：灵感总结已有更新（唯一错误·structure过期依据）' },
  { board:'premise', pick:'[data-map-adopt]', basis:'#map-basis', problem:'#map-problem', operation:'op-pre-1',
    stale:'采用失败：灵感总结已有更新（唯一错误·story-map过期依据）' },
]
const adoptFailureScenarios = adoptFailureTargets.flatMap(one => [
  ...(one.generic ? [
    { ...one, name:one.board + ' 通用错误·刷新读取成功', code:'storage', message:one.generic, refresh:'ok', expectRoomReads:1 },
    { ...one, name:one.board + ' 通用错误·刷新时房间读取失败', code:'storage', message:one.generic, refresh:'room-fails', expectRoomReads:1 },
    { ...one, name:one.board + ' 通用错误·刷新时总结读取失败', code:'storage', message:one.generic, refresh:'summary-fails', expectRoomReads:1 },
  ] : []),
  { ...one, name:one.board + ' 过期依据·刷新读取成功', code:'stale_inputs', message:one.stale, refresh:'ok', expectRoomReads:2 },
  { ...one, name:one.board + ' 过期依据·刷新时房间读取失败', code:'stale_inputs', message:one.stale, refresh:'room-fails', expectRoomReads:2 },
  { ...one, name:one.board + ' 过期依据·刷新时总结读取失败', code:'stale_inputs', message:one.stale, refresh:'summary-fails', expectRoomReads:2 },
])

test('板块采用失败保留原错误：刷新读到新版本后问题槽仍是原错误，不标已采用、无成功短提示', async () => {
  const { before } = impactFixture()
  for (const one of adoptFailureScenarios) {
    let summaryReads = 0
    let roomReads = 0
    const accepts = []
    const { host, restore } = await openBoardPanel(one.board, before, () => {
      summaryReads += 1
      if (summaryReads > 1 && one.refresh === 'summary-fails') return errorResponse(503, '刷新时读不到灵感总结')
      return jsonResponse(adoptSummarySaved(summaryReads === 1 ? 2 : 3))
    }, {
      routes: {
        room: () => {
          roomReads += 1
          return roomReads === 1 || one.refresh !== 'room-fails'
            ? jsonResponse({ turns:boardTurns[one.board] })
            : errorResponse(503, '刷新时房间暂时读不到候选')
        },
        '/api/accept': body => {
          accepts.push(body)
          return { ok:false, status:409, json:async () => ({
            code:one.code, message:one.message, ...mainChainConclusion(one.code, one.message),
          }) }
        },
      },
    })
    try {
      const basis = () => host.querySelector(one.basis).textContent
      const problem = () => host.querySelector(one.problem).textContent
      assert.match(basis(), /第 2 版/, one.name + ' 采用前依据与候选依赖一致')
      assert.ok(host.querySelector(one.pick), one.name + ' 采用入口先出现')
      assert.equal(problem(), '', one.name + ' 采用前问题槽为空')
      fakeDocument.querySelector('#notice').textContent = ''

      clickFake(host.querySelector(one.pick))
      await flushTurns()
      assert.equal(accepts.length, 1, one.name + ' 只发出一次采用请求')
      assert.equal(accepts[0].operation, one.operation, one.name + ' 采用请求对应这版候选')
      // 主链结论说不用重读就不重读；说要重读列表才重读候选与总结（读场景表里的固定预期）。
      assert.equal(roomReads, one.expectRoomReads, one.name + ' 按主链结论的固定预期决定要不要重读候选列表')
      if (one.expectRoomReads === 1)
        assert.match(basis(), /第 2 版/, one.name + ' 主链说不用重读时依据保持原版本')
      else if (one.refresh === 'summary-fails')
        assert.match(basis(), /暂时没能读取/, one.name + ' 刷新时总结读取失败已显示在界面')
      else
        assert.match(basis(), /第 3 版/, one.name + ' 刷新读到的新版本已显示在界面')
      assert.equal(problem(), one.message, one.name + ' 刷新后问题槽完整保留原错误')
      assert.equal(host.textContent.includes('已采用'), false, one.name + ' 候选没有被标为已采用')
      assert.equal(fakeDocument.querySelector('#notice').textContent, '', one.name + ' 没有成功短提示冒充采用成功')
    } finally { restore() }
  }
})

test('集纲恢复已保存版本：已保存地图无法核对时明说不能恢复，不冒充恢复，原稿与请求不变', async () => {
  const { before } = impactFixture()
  const writes = []
  let saves = 0
  const { host, restore } = await openBoardPanel('episode', before, jsonResponse(adoptSummarySaved(2)), {
    pageText:'这份已保存的故事地图文本无法核对',
    setDoc:next => writes.push(next),
    routes:{ '/api/save': () => { saves += 1; return jsonResponse({}) } },
  })
  try {
    const undo = host.querySelector('[data-plan-undo="6"]')
    assert.ok(undo, '存在可点的恢复按钮')
    const problem = () => host.querySelector('#plan-problem').textContent
    const episodeText = () => host.querySelector('[data-plan-episode="6"]').textContent
    assert.equal(problem(), '', '打开时没有错误')
    const beforeText = episodeText()
    fakeDocument.querySelector('#notice').textContent = ''
    writes.length = 0

    clickFake(undo)
    await flushTurns()
    assert.equal(problem(), '已保存的故事地图无法核对，无法恢复到已保存版本；原文件仍保留。')
    assert.equal(writes.length, 0, '没有把恢复写回文档')
    assert.equal(saves, 0, '没有发出保存请求')
    assert.equal(episodeText(), beforeText, '当前文档条目保持不变')
    assert.equal(fakeDocument.querySelector('#notice').textContent, '', '没有成功短提示冒充恢复')
  } finally { restore() }
})

test('集纲恢复已保存版本：已保存地图可核对时照旧恢复为已保存条目', async () => {
  const { before } = impactFixture()
  const savedDoc = parseMap(serializeMap({ ...before, entries:before.entries.filter(one => one.layer !== 'beat') }, project), project)
  const changed = parseMap(serializeMap({
    ...savedDoc,
    entries:savedDoc.entries.map(one => one.id === 'ep-6'
      ? { ...one, body:JSON.stringify({ name:'烧欠条', action:'草稿里改过的第6集任务', result:'草稿结果' }), revision:one.revision + 1 }
      : one),
  }, project), project)
  const writes = []
  const { host, restore } = await openBoardPanel('episode', changed, jsonResponse(adoptSummarySaved(2)), {
    pageText:serializeMap(savedDoc),
    setDoc:next => writes.push(next),
  })
  try {
    assert.match(host.querySelector('[data-plan-episode="6"]').textContent, /草稿里改过的第6集任务/)
    fakeDocument.querySelector('#notice').textContent = ''

    clickFake(host.querySelector('[data-plan-undo="6"]'))
    await flushTurns()
    assert.equal(writes.length, 1, '恢复把文档写回一次')
    const restored = writes[0].entries.find(one => one.id === 'ep-6')
    assert.deepEqual(restored, savedDoc.entries.find(one => one.id === 'ep-6'), '第6集回到已保存条目')
    assert.equal(host.querySelector('#plan-problem').textContent, '', '恢复成功不报不能恢复')
    assert.equal(fakeDocument.querySelector('#notice').textContent, '', '恢复成功不靠短暂提示冒充')
  } finally { restore() }
})

// 编辑器面板挂载失败：灵感与正文两个面板在挂载期读对话列表失败，拒绝要进持久问题槽，
// 不能只靠 3.8 秒就收起的短通知。
const editorMountFailures = [
  { name:'灵感', target:{ project, season:1, document:'inspiration' },
    page:{ status:'saved', text:'想写一个关于借条的故事。',
      revision:{ project, season:1, document:'inspiration', number:1 }, receipt:{ operation:'op-idea-1' } },
    message:'暂时没能打开对话。可以先把灵感记在这里。' },
  { name:'正文', target:{ project, season:1, episode:1 },
    message:'暂时没能连接编剧。已保存的正文仍可阅读和修改。' },
]

test('编辑器面板挂载失败进持久问题槽：灵感与正文入口保留精确文案，跨过 3.8 秒仍在，可关闭', async () => {
  for (const one of editorMountFailures) {
    const editor = await openEditor({ target:one.target, ...(one.page ? { page:one.page } : {}),
      routes:{ room:errorResponse(503, '对话服务暂时连不上') } })
    const clock = captureTimers()
    try {
      const problem = editor.problem()
      assert.equal(problem.querySelector('span')?.textContent, one.message, one.name + ' 精确文案进问题槽')
      assert.ok(problem.querySelector('button'), one.name + ' 带既有「关闭」按钮')
      assert.equal(problem.querySelector('button').textContent, '关闭', one.name)
      assert.equal(editor.notice().textContent, '', one.name + ' 不走 3.8 秒短通知')
      clock.tick(3800)
      assert.equal(problem.querySelector('span')?.textContent, one.message, one.name + ' 跨过 3.8 秒计时错误仍在')
      assert.equal(editor.notice().textContent, '', one.name + ' 计时后也没有短通知残留')
      clickFake(problem.querySelector('button'))
      assert.equal(editor.problem().textContent, '', one.name + ' 点击关闭后问题槽清空')
    } finally { clock.restore(); editor.close() }
  }
})

// 地图面板挂载期响应畸形：故事地图内部会自行接住路由失败（room 503、总结 503、turns 为空都只写它自己的 #map-problem），
// 只有挂载期意外抛错才会进 edit() 的兜底 catch。这里让 room 路由返回畸形载荷 { enabled:false, turns:5 }（turns 应为数组却是数字），
// 使 renderCandidates 在挂载期抛 TypeError，错误确实进入 edit() 的 catch，而不是路由失败注入。
test('编辑器地图面板挂载期响应畸形：edit() 兜底 catch 把精确文案写进持久问题槽，跨过 3.8 秒仍在，可关闭', async () => {
  const { before } = impactFixture()
  const page = {
    status:'saved', text:serializeMap(before),
    revision:{ project, season:1, document:'map', number:1 }, receipt:{ operation:'map-op-1' },
  }
  const editor = await openEditor({ target:{ project, document:'map' }, page,
    routes:{
      room:jsonResponse({ enabled:false, turns:5 }),
      read:body => body.target?.document === 'summary'
        ? jsonResponse(adoptSummarySaved(2))
        : jsonResponse(page),
    } })
  const clock = captureTimers()
  try {
    const problem = editor.problem()
    assert.equal(problem.querySelector('span')?.textContent, '暂时没能连接编剧。故事地图仍可手写保存。', '响应畸形时精确文案进问题槽')
    assert.ok(problem.querySelector('button'), '带既有「关闭」按钮')
    assert.equal(problem.querySelector('button').textContent, '关闭')
    assert.equal(editor.notice().textContent, '', '不走 3.8 秒短通知')
    clock.tick(3800)
    assert.equal(problem.querySelector('span')?.textContent, '暂时没能连接编剧。故事地图仍可手写保存。', '跨过 3.8 秒计时错误仍在')
    assert.equal(editor.notice().textContent, '', '计时后也没有短通知残留')
    clickFake(problem.querySelector('button'))
    assert.equal(editor.problem().textContent, '', '点击关闭后问题槽清空')
  } finally { clock.restore(); editor.close() }
})

// 正文页依据区：地图读不到时依据区必须常驻明说读不到，作者不该以为本集本来就没有集纲；
// 读到了但本集没有计划时不报错，读到了计划时照常显示本集集纲与篇章边界。
const basisPage = () => ({
  status:'saved', text:'第一版已保存的正文。',
  revision:{ project, season:1, entry:'ep1', number:1 }, receipt:{ operation:'op-1' },
})

function plannedBasisMap() {
  const stage = entry('basis-stage', 'structure', 'stage', {
    body:JSON.stringify({ name:'失去住处', goal:'先找到住处' }),
    range:{ start:{season:1,episode:1}, end:{season:1,episode:12} },
  })
  const arc = entry('basis-arc', 'arc', 'arc', {
    parent:stage.id, body:JSON.stringify({ name:'债务上门', goal:'把欠条烧掉' }),
    range:{ start:{season:1,episode:1}, end:{season:1,episode:12} },
  })
  const episode = entry('basis-ep-1', 'episode', 'episode', {
    parent:arc.id, position:{ season:1, episode:1 },
    body:JSON.stringify({ action:'烧掉欠条', result:'债主失去凭据' }),
  })
  const beat = entry('basis-beat-1', 'beat', 'beat', {
    parent:episode.id, body:JSON.stringify({ content:'第 1 集场次：债主翻账本', choice:'决定先保住住处' }),
  })
  return toDoc([stage, arc, episode, beat])
}

function emptyBasisMap() {
  const premise = entry('basis-premise', 'premise', 'core', { body:JSON.stringify({ name:'欠条决定住处。' }) })
  const stage = entry('basis-empty-stage', 'structure', 'stage', {
    body:JSON.stringify({ name:'失去住处' }),
    range:{ start:{season:1,episode:1}, end:{season:1,episode:12} },
  })
  return toDoc([premise, stage])
}

async function openBasisEditor(mapReply) {
  return openEditor({
    page:basisPage(),
    routes:{
      room:jsonResponse({ enabled:true, turns:[], techniques:[], archiveOnly:false }),
      read:body => body.target?.document === 'map' ? mapReply : jsonResponse(basisPage()),
    },
  })
}

test('正文页依据区：地图读取失败常驻明说读不到，不呈现成本集没有集纲', async () => {
  await loadBoardViews()
  const clock = captureTimers()
  let editor
  try {
    editor = await openBasisEditor(errorResponse(503, '故事地图暂时读不出来'))
    await flushTurns()
    const basis = editor.app.querySelector('.episode-basis')
    assert.ok(basis, '正文页挂了依据区')
    assert.equal(basis.hidden, false, '读取失败时依据区常驻可见')
    assert.match(basis.textContent, /没能读取本集集纲/, '读取失败要明说读不到')
    assert.doesNotMatch(basis.textContent, /本集没有集纲|没有集纲|没有依据/, '不得呈现成本集没有集纲')
    assert.equal(editor.notice().textContent, '', '不走 3.8 秒短通知')
    clock.tick(3800)
    assert.match(basis.textContent, /没能读取本集集纲/, '跨过 3.8 秒计时提示仍在')
    assert.equal(editor.notice().textContent, '', '计时后也没有短通知残留')
  } finally { clock.restore(); editor?.close() }
})

test('正文页依据区：地图解析失败也常驻明说读不到，不呈现成本集没有集纲', async () => {
  await loadBoardViews()
  const clock = captureTimers()
  let editor
  try {
    editor = await openBasisEditor(jsonResponse({ status:'saved', text:'{ 这不是合法的故事地图' }))
    await flushTurns()
    const basis = editor.app.querySelector('.episode-basis')
    assert.equal(basis.hidden, false, '解析失败时依据区常驻可见')
    assert.match(basis.textContent, /没能读取本集集纲/, '解析失败也要明说读不到')
    assert.doesNotMatch(basis.textContent, /本集没有集纲|没有集纲|没有依据/, '不得呈现成本集没有集纲')
    assert.equal(editor.notice().textContent, '', '不走 3.8 秒短通知')
    clock.tick(3800)
    assert.match(basis.textContent, /没能读取本集集纲/, '跨过 3.8 秒计时提示仍在')
    assert.equal(editor.notice().textContent, '', '计时后也没有短通知残留')
  } finally { clock.restore(); editor?.close() }
})

// 依据区渲染出错不是「读不到」：只让依据区第一次 innerHTML 写入抛错（只抛一次，
// 后面再写不抛），看渲染错误是不是进了本面板既有的错误区，而不是被冒充成
// 「暂时没能读取本集集纲」。只抛一次，旧写法才会在 catch 里写下「读不到」文案，
// 反例才能直接落在用户可见的呈现上。
function hijackBasisRender() {
  const descriptor = Object.getOwnPropertyDescriptor(FakeNode.prototype, 'innerHTML')
  let armed = true
  Object.defineProperty(FakeNode.prototype, 'innerHTML', {
    get: descriptor.get,
    set(html) {
      if (armed && this.getAttribute('class') === 'episode-basis') {
        armed = false
        throw new Error('依据区渲染失败')
      }
      descriptor.set.call(this, html)
    },
    configurable: true,
  })
  return () => Object.defineProperty(FakeNode.prototype, 'innerHTML', descriptor)
}

test('正文页依据区：渲染出错不冒充读不到，错误进本面板既有错误区', async () => {
  await loadBoardViews()
  const restore = hijackBasisRender()
  let editor
  try {
    editor = await openBasisEditor(jsonResponse({ status:'saved', text:serializeMap(plannedBasisMap()) }))
    await flushTurns()
    const panel = editor.app.querySelector('.writer')
    const basis = editor.app.querySelector('.episode-basis')
    assert.doesNotMatch(basis.textContent, /没能读取本集集纲/, '渲染出错不得冒充读不到')
    assert.doesNotMatch(panel.textContent, /没能读取本集集纲/, '整个编剧面板不得出现读不到文案')
    assert.equal(panel.querySelector('[role=alert]').textContent, '依据区渲染失败', '渲染出错进本面板既有错误区')
    assert.equal(editor.notice().textContent, '', '不走 3.8 秒短通知')
  } finally { restore(); editor?.close() }
})

test('正文页依据区：读到但本集没有计划不报错，读到计划照常显示集纲与篇章边界', async () => {
  await loadBoardViews()
  let empty
  let planned
  try {
    empty = await openBasisEditor(jsonResponse({ status:'saved', text:serializeMap(emptyBasisMap()) }))
    await flushTurns()
    const emptyBasis = empty.app.querySelector('.episode-basis')
    assert.equal(emptyBasis.hidden, true, '本集没有计划时依据区不出现')
    assert.equal(emptyBasis.textContent.trim(), '', '本集没有计划时依据区不显示错误提示')

    planned = await openBasisEditor(jsonResponse({ status:'saved', text:serializeMap(plannedBasisMap()) }))
    await flushTurns()
    const plannedBasis = planned.app.querySelector('.episode-basis')
    assert.equal(plannedBasis.hidden, false, '有计划时依据区可见')
    assert.match(plannedBasis.textContent, /本集集纲 · 第 1 集/, '显示本集集纲')
    assert.match(plannedBasis.textContent, /烧掉欠条/, '显示本集行动')
    assert.match(plannedBasis.textContent, /当前篇章边界/, '显示篇章边界')
    assert.match(plannedBasis.textContent, /债务上门/, '显示篇章名')
    assert.doesNotMatch(plannedBasis.textContent, /没能读取/, '读到了就不报读取失败')
  } finally { planned?.close(); empty?.close() }
})

// ── 处置结论投影 ────────────────────────────────────────────────
// 界面只投影主链给出的两段结论：disposition 决定编辑器留不留「核对保存」入口，
// outcome 决定板块要不要重读、重读哪一层。界面不再按错误码名单自己推断。

test('处置结论·编辑器：主链说这次要核对，待核对入口仍在、编辑区锁定、不出现已保存', async () => {
  const editor = await openEditor()
  try {
    const draft = '还没保存上的新文字。'
    editor.type(draft)
    editor.accept(saveError('verify', '还不能确认保存结果，请保留文字，再次保存会核对同一次操作。'))
    editor.save().onclick()
    await flushTurns()
    assert.equal(editor.state().textContent, '保存待核对', '待核对入口仍在')
    assert.equal(editor.save().textContent, '核对保存')
    assert.equal(editor.save().disabled, false, '核对保存入口可点')
    assert.equal(editor.app.querySelector('#text').readOnly, true, '编辑区锁定，不会写出第二份草稿')
    assert.doesNotMatch(editor.state().textContent, /已保存/, '不冒充已保存')
    assert.equal(editor.app.querySelector('#text').value, draft, '草稿保留在编辑区')
    assert.ok(editor.problem().textContent.includes('还不能确认保存结果'), '主链原文留在问题槽')
  } finally { editor.close() }
})

test('处置结论·编辑器：主链说这次没写入，待核对入口清掉、草稿保留、不冒充已保存', async () => {
  const editor = await openEditor()
  try {
    const draft = '还没保存上的新文字。'
    editor.type(draft)
    editor.accept(saveError('storage', '作品库暂时写不进去，请保留文字。'))
    editor.save().onclick()
    await flushTurns()
    assert.equal(editor.state().textContent, '未保存', '主链说没写入就不留待核对入口')
    assert.equal(editor.save().textContent, '保存', '入口回到普通保存')
    assert.doesNotMatch(editor.state().textContent, /已保存/, '不冒充已保存')
    assert.equal(editor.app.querySelector('#text').value, draft, '草稿保留在编辑区')
    assert.ok(editor.problem().textContent.includes('作品库暂时写不进去'), '失败原因留在问题槽')
  } finally { editor.close() }
})

test('处置结论·编辑器：没有主链结论就不推断，待核对入口不被误清', async () => {
  const cases = [
    { name:'bridge 本地错误（网络中断，没有错误码也没有结论）',
      routes:{ '/api/save': () => { throw new Error('连接断了') } },
      message:'本机作品库连接已中断，请保留当前文字，重新打开工作台核对。' },
    { name:'有错误码但没有主链结论',
      reply:saveErrorWithoutConclusion('storage', '作品库暂时写不进去，这次可能已经写入，请核对。'),
      message:'作品库暂时写不进去，这次可能已经写入，请核对。' },
  ]
  for (const one of cases) {
    const editor = await openEditor(one.routes ? { routes:one.routes } : {})
    try {
      const draft = '还没保存上的新文字。'
      editor.type(draft)
      if (one.reply) editor.accept(one.reply)
      editor.save().onclick()
      await flushTurns()
      assert.equal(editor.state().textContent, '保存待核对', one.name + ' 保留待核对入口')
      assert.equal(editor.save().textContent, '核对保存', one.name + ' 入口文案不变')
      assert.equal(editor.app.querySelector('#text').readOnly, true, one.name + ' 编辑区锁定')
      assert.equal(editor.app.querySelector('#text').value, draft, one.name + ' 草稿保留')
      assert.ok(editor.problem().textContent.includes(one.message), one.name + ' 错误原文留在问题槽')
    } finally { editor.close() }
  }
})

test('处置结论·编辑器：主链说要对照，仍打开「原稿有更新」对照弹窗', async () => {
  const editor = await openEditor()
  try {
    const draft = '还没保存上的新文字。'
    editor.type(draft)
    editor.routes.read = jsonResponse({
      status:'saved', text:'另一处刚保存的新版本。',
      revision:{ project, season:1, entry:'ep1', number:2 }, receipt:{ operation:'op-2' },
    })
    editor.routes.lookup = jsonResponse({ text:draft })
    editor.accept(saveError('edited', '原稿已经更新。本次文字另存为待对照副本，当前正式稿未被覆盖。'))
    editor.save().onclick()
    await flushTurns()
    assert.equal(editor.dialog().open, true, '对照弹窗打开')
    assert.match(editor.dialog().textContent, /当前已保存/)
    assert.match(editor.dialog().textContent, /这次的修改/)
    assert.ok(editor.problem().textContent.includes('原稿已经更新。'), '主链原文留在问题槽')
  } finally { editor.close() }
})

// 旧作转入被拒：主链给笔数与旧作转入指引，桌面只投影这两项，不再按错误码自拼旧文案。
const legacyOutlineText = '第一段：第 1 集交出欠条。'
const legacyOutlinePage = () => ({
  status:'saved', text:legacyOutlineText,
  revision:{ project, season:'s1', entry:'outline', number:1 },
  receipt:{ operation:'outline-op-1' },
})

// 故事地图页：在旧作转入页采用一段旧稿，地图草稿待保存，这次保存才带得上旧作转入笔数。
async function openLegacyMapEditor() {
  const mapPage = {
    status:'saved', text:serializeMap(toDoc([])),
    revision:{ project, season:'series', entry:'map', number:1 }, receipt:{ operation:'map-op-1' },
  }
  return openEditor({
    target:{ project, document:'map' }, page:mapPage,
    routes:{
      room: jsonResponse({ enabled:false, turns:[] }),
      read: body => {
        if (body.target?.document === 'outline') return jsonResponse(legacyOutlinePage())
        if (body.target?.document === 'summary') return jsonResponse({
          status:'saved', text:'旧总结：欠条还没有被烧掉。',
          revision:{ project, season:'s1', entry:'summary', number:1 },
          receipt:{ operation:'summary-op-1' },
        })
        return jsonResponse(mapPage)
      },
    },
  })
}

async function adoptLegacyQuote(editor) {
  clickFake(editor.app.querySelector('[data-map-tab="legacy"]'))
  await flushTurns()
  const text = editor.app.querySelector('[data-legacy-text]')
  assert.ok(text, '旧作转入面板已挂载')
  text.selectionStart = 0
  text.selectionEnd = legacyOutlineText.length
  clickFake(editor.app.querySelector('[data-legacy-preview]'))
  await flushTurns()
  const adopt = editor.app.querySelector('[data-legacy-adopt]')
  assert.ok(adopt, '预览后有采用按钮')
  assert.equal(adopt.disabled, false, '预览通过后可以采用')
  clickFake(adopt)
  await flushTurns()
}

test('处置结论·编辑器：旧作转入被拒，保存请求带笔数，问题槽显示主链给的旧作转入指引', async () => {
  const editor = await openLegacyMapEditor()
  try {
    await adoptLegacyQuote(editor)
    editor.accept(saveError('stale_inputs', '写作时用到的前文已有修改。保留了这版草稿，尚未替换正文。', 1))
    editor.save().onclick()
    await flushTurns()
    assert.equal(editor.saves.length, 1, '只发了一次保存')
    assert.equal(editor.saves[0].legacyCount, 1, '保存请求带上旧作转入笔数')
    assert.ok(editor.saves[0].text.includes(legacyOutlineText), '草稿还在地图里')
    const shown = editor.problem().textContent
    assert.ok(shown.includes(LEGACY_TRANSFER_NOTICE), '主链的旧作转入指引原文进问题槽')
    assert.ok(shown.includes('1 笔'), '问题槽带笔数')
    assert.ok(shown.includes('写作时用到的前文已有修改'), '作品库原始原因留在问题槽')
    assert.doesNotMatch(shown, /未保存的旧作转入需要核对|在故事地图里删除\/替换/, '界面不再自造旧作转入文案')
    assert.doesNotMatch(editor.state().textContent, /已保存/, '不冒充已保存')
    assert.equal(editor.state().textContent, '未保存', '主链说这次没写入')
    assert.equal(editor.save().textContent, '保存', '主链说这次没写入，待核对入口不保留')
  } finally { editor.close() }
})

test('处置结论·编辑器：主链没给旧作转入笔数，就不显示旧作转入指引', async () => {
  const editor = await openEditor()
  try {
    editor.type('还没保存上的新文字。')
    editor.accept(saveError('stale_inputs', '写作时用到的前文已有修改。保留了这版草稿，尚未替换正文。'))
    editor.save().onclick()
    await flushTurns()
    const shown = editor.problem().textContent
    assert.ok(shown.includes('写作时用到的前文已有修改'), '只显示失败原因')
    assert.doesNotMatch(shown, /旧作转入页|旧作转入/, '没有笔数就不出现旧作转入指引')
    assert.equal(editor.state().textContent, '未保存')
  } finally { editor.close() }
})

// 旧作转入笔数与待核对结论同时出现时，待核对入口必须留下：
// 主链说这次可能已经写入，界面就不能给「再存一次」的机会，否则会重复写稿、重复扣款。
// 清待核对入口只有一个判断点：主链的 disposition.pending；笔数不参与这个判断。
// 走故事地图路径：旧作转入笔数只随地图草稿的保存请求走，正文页没有笔数可谈。
const pendingWithLegacyCases = [
  { code:'verify', message:'还不能确认保存结果，请保留文字，再次保存会核对同一次操作。' },
  { code:'readback_mismatch', message:'保存后的读回结果与提交内容不一致，不能确认已保存。' },
]
test('处置结论·编辑器：主链同时给旧作转入笔数与待核对结论，待核对入口与地图锁都留下，不会重复写稿', async () => {
  for (const one of pendingWithLegacyCases) {
    const editor = await openLegacyMapEditor()
    try {
      await adoptLegacyQuote(editor)
      editor.accept(saveError(one.code, one.message, 1))
      editor.save().onclick()
      await flushTurns()
      assert.equal(editor.saves.length, 1, one.code + ' 这次失败只发了一次写请求')
      assert.equal(editor.saves[0].legacyCount, 1, one.code + ' 写请求带着旧作转入笔数')
      assert.equal(editor.state().textContent, '保存待核对', one.code + ' 有笔数也不清待核对，不冒充已保存')
      assert.doesNotMatch(editor.state().textContent, /已保存/, one.code + ' 不出现已保存')
      assert.equal(editor.save().textContent, '核对保存', one.code + ' 仍是核对保存')
      assert.equal(editor.save().disabled, false, one.code + ' 核对保存入口可用')
      assert.equal(editor.app.querySelector('#story-map-root').inert, true,
        one.code + ' 地图区锁住，作者写不出第二份稿')
      const shown = editor.problem().textContent
      assert.ok(shown.includes(one.message), one.code + ' 作品库给的原始原因原样留在问题槽')
      assert.doesNotMatch(shown, /未保存的旧作转入需要核对|在故事地图里删除\/替换/,
        one.code + ' 界面不自造旧作转入文案')
      // 核对入口重试复用同一次操作：主链按操作号去重，不会再写一次稿、再扣一次款。
      editor.save().onclick()
      await flushTurns()
      assert.equal(editor.saves.length, 2, one.code + ' 点核对保存才再发一次')
      assert.equal(editor.saves[1].operation, editor.saves[0].operation,
        one.code + ' 核对重试复用同一次操作，不会再写一次稿')
      assert.equal(editor.state().textContent, '保存待核对', one.code + ' 重试仍是待核对')
      assert.equal(editor.save().textContent, '核对保存', one.code + ' 重试仍是核对保存')
    } finally { editor.close() }
  }
})

// 板块采用失败：主链结论决定重读哪一层，这里数清候选列表与地图页各读了几次。
const boardAdoptButton = {
  arc:'[data-arc-adopt]', structure:'[data-str-adopt]',
  episode:'[data-plan-adopt-turn]', premise:'[data-map-adopt]',
}
async function adoptWithConclusion(board, doc, failure) {
  const view = board === 'episode'
    ? parseMap(serializeMap({ ...doc, entries:doc.entries.filter(one => one.layer !== 'beat') }), project)
    : doc
  let roomReads = 0
  let mapReads = 0
  const { host, restore } = await openBoardPanel(board, doc, adoptSummarySaved(2), {
    routes: {
      room: () => { roomReads += 1; return jsonResponse({ turns:boardTurns[board] }) },
      read: body => {
        if (body.target?.document === 'map') mapReads += 1
        return jsonResponse(body.target?.document === 'summary' ? adoptSummarySaved(2) : boardPage(view))
      },
      '/api/accept': () => failure,
    },
  })
  try {
    fakeDocument.querySelector('#notice').textContent = ''
    const button = host.querySelector(boardAdoptButton[board])
    assert.ok(button, board + ' 有采用入口')
    clickFake(button)
    await flushTurns()
  } catch (error) { restore(); throw error }
  return { host, roomReads, mapReads, restore }
}

test('处置结论·篇章与结构：主链说要重读当前页，刷新当前地图页', async () => {
  const { before } = impactFixture()
  const message = '原操作只查到未正式入库的冲突副本，当前地图没有被覆盖；候选可回看，请核对最新版本。'
  for (const board of ['arc','structure']) {
    const { host, roomReads, mapReads, restore } = await adoptWithConclusion(board, before, saveError('edited', message))
    try {
      assert.equal(mapReads, 1, board + ' 重读了当前地图页')
      assert.equal(roomReads, 1, board + ' 重读地图页不重读候选列表')
      assert.ok(host.querySelector(board === 'arc' ? '#arc-problem' : '#str-problem').textContent
        .includes(message), board + ' 主链原文留在问题槽')
    } finally { restore() }
  }
})

test('处置结论·篇章与结构：主链说不用重读，不刷新远端，只显示错误', async () => {
  const { before } = impactFixture()
  const message = '采用失败：暂时写不进去。'
  for (const board of ['arc','structure']) {
    const { host, roomReads, mapReads, restore } = await adoptWithConclusion(board, before, saveError('storage', message))
    try {
      assert.equal(roomReads, 1, board + ' 没有重读候选列表')
      assert.equal(mapReads, 0, board + ' 没有重读地图页')
      assert.ok(host.querySelector(board === 'arc' ? '#arc-problem' : '#str-problem').textContent
        .includes(message), board + ' 错误留在问题槽')
      assert.equal(fakeDocument.querySelector('#notice').textContent, '', board + ' 没有成功短提示')
      assert.equal(host.textContent.includes('已采用'), false, board + ' 不把候选标成已采用')
    } finally { restore() }
  }
})

test('处置结论·集纲：主链说要重读列表，刷新列表，不再刷新地图页', async () => {
  const { before } = impactFixture()
  const message = '写作时用到的前文已有修改。保留了这版草稿，尚未替换正文。'
  const { host, roomReads, mapReads, restore } = await adoptWithConclusion('episode', before, saveError('stale_inputs', message))
  try {
    assert.equal(roomReads, 2, '重读了候选列表')
    assert.equal(mapReads, 0, '不再重读地图页')
    assert.ok(host.querySelector('#plan-problem').textContent.includes(message), '主链原文留在问题槽')
  } finally { restore() }
})

test('处置结论·集纲：主链说不用重读，不刷新（verify / selection_conflict）', async () => {
  const { before } = impactFixture()
  const cases = [
    { code:'verify', message:'还不能确认这版集纲是否已保存，候选已保留；请稍后重新打开核对，不要重复提交。' },
    { code:'selection_conflict', message:'同一候选只能按一次选择提交；换选择不能冒充同一次成功，请重新生成候选。' },
  ]
  for (const one of cases) {
    const { host, roomReads, mapReads, restore } = await adoptWithConclusion('episode', before, saveError(one.code, one.message))
    try {
      assert.equal(roomReads, 1, one.code + ' 没有重读候选列表')
      assert.equal(mapReads, 0, one.code + ' 没有重读地图页')
      assert.ok(host.querySelector('#plan-problem').textContent.includes(one.message), one.code + ' 主链原文留在问题槽')
    } finally { restore() }
  }
})

test('处置结论·故事地图：主链说要重读列表，刷新远端', async () => {
  const { before } = impactFixture()
  const message = '写作时用到的前文已有修改。保留了这版草稿，尚未替换正文。'
  const { host, roomReads, restore } = await adoptWithConclusion('premise', before, saveError('stale_inputs', message))
  try {
    assert.equal(roomReads, 2, '重读了候选列表')
    assert.ok(host.querySelector('#map-problem').textContent.includes(message), '主链原文留在问题槽')
  } finally { restore() }
})

test('处置结论·导出：作品库原文直接显示，界面不再自造「有新稿保存，请重新打开导出。」', async () => {
  const { deliver } = await loadBoardViews()
  const message = '写作时用到的前文已有修改。保留了这版草稿，尚未替换正文。'
  const restore = mockFetch({
    episodes: jsonResponse([{ target:{ project, season:1, episode:1 }, operation:'op-ep-1' }]),
    sources: { ok:false, status:409, json:async () => ({ code:'stale_inputs', message }) },
  })
  const dialog = fakeDocument.querySelector('dialog')
  try {
    await deliver({ id:project, title:'渡口' }, 1)
    await flushTurns()
    const box = dialog.querySelector('.delivery')
    assert.ok(box, '导出面板已打开')
    const status = box.querySelector('[role=status]')
    clickFake(box.querySelector('[data-format="txt"]'))
    await flushTurns()
    assert.equal(status.textContent, message, '作品库原文直接显示')
    assert.doesNotMatch(status.textContent, /有新稿保存，请重新打开导出。/, '界面不再自造第二口径文案')
  } finally { restore() }
})
