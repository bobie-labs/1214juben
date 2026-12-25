import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { emptyMap, serializeMap } from '../../apps/desktop/planning/story-map-core.mjs'
import { resolveEpisodeDependencies, setEpisodePlan } from '../../apps/desktop/planning/episode-plan-core.mjs'
import { materialPlan } from '../../apps/desktop/planning/material-plan-core.mjs'

const project = '11111111-1111-4111-8111-111111111111'
const otherProject = '22222222-2222-4222-8222-222222222222'

function freeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const child of Object.values(value)) freeze(child)
  return value
}

function page(target, text, number = 1) {
  return { target, revision: { number }, text }
}

function mapDocument(season, episode, upstream) {
  let doc = emptyMap(project)
  doc = setEpisodePlan(doc, { season, episode: upstream, fields: { action: '第' + upstream + '集行动' } })
  doc = setEpisodePlan(doc, {
    season, episode, fields: { action: '第' + episode + '集行动' },
    dependencies: resolveEpisodeDependencies(doc, season, [upstream], episode),
  })
  return serializeMap(doc, project)
}

function ordinaryCapability() {
  const season = 2, part = 5, revision = 5
  const targets = {
    map: { project, document: 'map' },
    summary: { project, season, document: 'summary' },
    inspiration: { project, season, document: 'inspiration' },
    world: { project, document: 'world' },
    characters: { project, document: 'characters' },
    outline: { project, season, document: 'outline' },
    prior: { project, season: season - 1, document: 'summary' },
    current: { project, season, episode: part },
    upstream: { project, season, episode: 1 },
    recent2: { project, season, episode: 2 },
    recent3: { project, season, episode: 3 },
    recent4: { project, season, episode: 4 },
    future: { project, season, episode: part + 1 },
    far: { project, season, episode: 30 },
    handoff: { project, season, document: 'handoff' },
    otherSeason: { project, season: season + 1, document: 'summary' },
    otherProject: { project: otherProject, season, document: 'summary' },
  }
  const pages = [
    page(targets.map, mapDocument(season, part, 1), 1),
    page(targets.summary, '本季约定。', 4),
    page(targets.inspiration, 'NOTE_EXCLUDED_BY_SUMMARY', 2),
    page(targets.world, 'WORLD_TEXT', 2),
    page(targets.characters, 'CHARACTERS_TEXT', 3),
    page(targets.outline, 'OUTLINE_TEXT', 4),
    page(targets.prior, 'PRIOR_SUMMARY', 7),
    page(targets.upstream, 'UPSTREAM_TEXT', 9),
    page(targets.recent2, 'EP2_TEXT', 2),
    page(targets.recent3, 'EP3_TEXT', 3),
    page(targets.recent4, 'EP4_TEXT', 4),
    page(targets.future, 'FUTURE_SECRET', 1),
    page(targets.far, 'FAR_SECRET', 1),
    page(targets.handoff, 'HANDOFF_SECRET', 1),
    page(targets.otherSeason, 'OTHER_SEASON_SECRET', 1),
    page(targets.otherProject, 'OTHER_PROJECT_SECRET', 1),
  ]
  const current = page(targets.current, 'CURRENT_TEXT', revision)
  const summaryRevision = pages[1].revision
  const task = {
    project, season, part, kind: 'compose', prompt: '写第五集', revision,
    history: [
      { operation: 'disc-ok', kind: 'discuss', state: 'written', base: { number: revision },
        target: targets.current, prompt: '问一', body: '答一',
        dependencies: [{ target: targets.summary, revision: summaryRevision }] },
      { operation: 'disc-stale', kind: 'discuss', state: 'written', base: { number: revision },
        target: targets.current, prompt: '问旧', body: 'STALE_DISCUSSION_SECRET',
        dependencies: [{ target: targets.far, revision: { number: 99 } }] },
      { operation: 'disc-old', kind: 'discuss', state: 'written', base: { number: revision - 1 },
        target: targets.current, prompt: '问旧版', body: 'OLD_BASE_SECRET', dependencies: [] },
      { operation: 'disc-not-sent', kind: 'discuss', state: 'written', base: { number: revision },
        target: targets.current, meta: { notSent: true }, prompt: '问未发', body: 'NOT_SENT_SECRET', dependencies: [] },
      { operation: 'disc-other-page', kind: 'discuss', state: 'written', base: { number: revision },
        target: targets.recent4, prompt: '问别页', body: 'OTHER_PAGE_SECRET', dependencies: [] },
    ],
  }
  const snapshot = { current, pages, memory: { available: false } }
  return { season, part, revision, targets, pages, current, task, snapshot }
}

test('普通作者取材计划：必要材料保留、理由和版本依赖可读、无关/未来/未授权材料不进计划', () => {
  const { targets, task, snapshot, pages } = ordinaryCapability()
  const before = JSON.stringify({ task, snapshot })
  freeze(snapshot)
  freeze(task)
  const plan = materialPlan({ task, snapshot })
  assert.equal(JSON.stringify({ task, snapshot }), before, '纯规则不得改写任务规格或已读快照')

  assert.deepEqual(plan.target, targets.current)
  assert.deepEqual(plan.base, { number: 5 })
  assert.deepEqual(plan.cards.map(card => card.name),
    ['summary', 'world', 'characters', 'outline', 2, 3, 4, '前季灵感总结'])
  assert.deepEqual(plan.cards.map(card => card.text),
    ['本季约定。', 'WORLD_TEXT', 'CHARACTERS_TEXT', 'OUTLINE_TEXT', 'EP2_TEXT', 'EP3_TEXT', 'EP4_TEXT', 'PRIOR_SUMMARY'])
  assert.deepEqual(plan.cards.map(card => card.reason), [
    'season-summary', 'canon:world', 'canon:characters', 'canon:outline',
    'recent-episode', 'recent-episode', 'recent-episode', 'prior-season-summary',
  ])
  for (const card of plan.cards) {
    assert.ok(card.source?.target && Number.isSafeInteger(card.source?.revision?.number), '每张卡须标出来源和修订')
    const source = pages.find(entry => JSON.stringify(entry.target) === JSON.stringify(card.source.target))
    assert.ok(source, '卡片来源须来自已读快照')
    assert.deepEqual(card.source.revision, source.revision)
  }

  const targetsOf = dep => dep.target.document === 'summary'
    ? (dep.target.season === 1 ? 'prior' : 'summary')
    : (dep.target.document ?? ('ep' + dep.target.episode))
  assert.deepEqual(plan.dependencies.map(targetsOf),
    ['map', 'summary', 'world', 'characters', 'outline', 'ep2', 'ep3', 'ep4', 'prior', 'ep1'])
  assert.deepEqual(plan.dependencies.map(dep => dep.revision.number), [1, 4, 2, 3, 4, 2, 3, 4, 7, 9])
  assert.equal(plan.reasons.length, plan.dependencies.length)
  for (const [index, dep] of plan.dependencies.entries()) {
    const reason = plan.reasons[index]
    assert.deepEqual(reason.target, dep.target)
    assert.deepEqual(reason.revision, dep.revision)
    assert.ok(typeof reason.reason === 'string' && reason.reason.length > 0)
  }
  assert.equal(plan.reasons[0].reason, 'episode-plan')
  assert.equal(plan.reasons[1].reason, 'season-summary')
  assert.equal(plan.reasons[5].reason, 'recent-episode')
  assert.equal(plan.reasons[8].reason, 'prior-season-summary')
  assert.equal(plan.reasons[9].reason, 'plan-upstream')

  assert.equal(plan.plan.episode.action, '第5集行动')
  assert.deepEqual(plan.plan.fromText, [{ season: 2, episode: 1, revision: 9, text: 'UPSTREAM_TEXT' }])
  assert.ok(Array.isArray(plan.planReferences))
  assert.deepEqual(plan.discussion.map(turn => turn.operation), ['disc-ok'])

  const visible = JSON.stringify({ cards: plan.cards, dependencies: plan.dependencies, plan: plan.plan, discussion: plan.discussion })
  for (const secret of ['NOTE_EXCLUDED_BY_SUMMARY', 'FUTURE_SECRET', 'FAR_SECRET', 'HANDOFF_SECRET', 'OTHER_SEASON_SECRET',
    'OTHER_PROJECT_SECRET', 'STALE_DISCUSSION_SECRET', 'OLD_BASE_SECRET', 'NOT_SENT_SECRET', 'OTHER_PAGE_SECRET', 'CURRENT_TEXT']) {
    assert.equal(visible.includes(secret), false, '不得进入普通计划: ' + secret)
  }
  assert.equal(plan.dependencies.some(dep => dep.target?.document === 'handoff'), false)
  assert.equal(plan.plan.fromText.some(row => row.text === 'FUTURE_SECRET'), false)
})

test('普通作者取材计划：总结为空才回退灵感，空页仍保留版本依赖但不生成材料卡', () => {
  const season = 1, part = 1, revision = 1
  const summaryTarget = { project, season, document: 'summary' }
  const noteTarget = { project, season, document: 'inspiration' }
  const targets = {
    map: { project, document: 'map' },
    world: { project, document: 'world' },
    characters: { project, document: 'characters' },
    outline: { project, season, document: 'outline' },
    current: { project, season, episode: part },
  }
  const snapshot = {
    current: page(targets.current, 'CURRENT', revision),
    pages: [
      page(targets.map, '', 0),
      page(summaryTarget, '', 0),
      page(noteTarget, 'INSPIRATION_TEXT', 2),
      page(targets.world, '', 0),
      page(targets.characters, 'CHARACTERS_TEXT', 1),
      page(targets.outline, '', 0),
    ],
    memory: { available: false },
  }
  const plan = materialPlan({
    task: { project, season, part, kind: 'compose', prompt: '写第一集', revision, history: [] },
    snapshot,
  })
  assert.deepEqual(plan.cards.map(card => card.name), ['inspiration', 'characters'])
  assert.deepEqual(plan.cards.map(card => card.reason), ['inspiration-fallback', 'canon:characters'])
  assert.deepEqual(plan.dependencies.map(dep => dep.target.document ?? dep.target.episode),
    ['summary', 'inspiration', 'world', 'characters', 'outline'])
  assert.equal(plan.dependencies.every(dep => dep.revision.number >= 0), true)
  assert.deepEqual(plan.reasons.map(row => row.reason),
    ['season-summary', 'inspiration-fallback', 'canon:world', 'canon:characters', 'canon:outline'])
  assert.equal(plan.plan, null)
})

test('普通作者取材计划：提议只带选定且仍有效的讨论，未选/未发/无依据讨论不进入', () => {
  const season = 1, part = 2, revision = 3
  const summaryTarget = { project, season, document: 'summary' }
  const otherTarget = { project, season, episode: 1 }
  const current = page({ project, season, episode: part }, 'CURRENT', revision)
  const snapshot = {
    current,
    pages: [
      page({ project, document: 'map' }, '', 0),
      page(summaryTarget, '本季约定。', 2),
      page({ project, document: 'world' }, '', 0),
      page({ project, document: 'characters' }, '', 0),
      page({ project, season, document: 'outline' }, '', 0),
      page(otherTarget, 'EP1', 1),
      page({ project, season, episode: 9 }, 'UNAUTHORIZED_SECRET', 1),
    ],
    memory: { available: false },
  }
  const proposal = {
    dependencies: [{ target: summaryTarget, revision: { number: 2 } }],
    meta: { discussion: ['talk-selected', 'talk-not-sent'] },
  }
  const task = {
    project, season, part, kind: 'preview', prompt: '按选定聊法写', revision,
    proposal,
    conversation: [
      { operation: 'talk-selected', kind: 'talk', state: 'written', prompt: '只写场一', body: '选定回答', meta: {} },
      { operation: 'talk-not-sent', kind: 'talk', state: 'written', prompt: '未发', body: 'NOT_SENT_SECRET', meta: { notSent: true } },
      { operation: 'talk-unselected', kind: 'talk', state: 'written', prompt: '未选', body: 'UNSELECTED_SECRET', meta: {} },
      { operation: 'ideas-wrong-kind', kind: 'brief', state: 'written', prompt: '简报', body: 'WRONG_KIND_SECRET', meta: {} },
    ],
    history: [],
  }
  const plan = materialPlan({ task, snapshot })
  assert.deepEqual(plan.discussion.map(turn => turn.operation), ['talk-selected'])
  const visible = JSON.stringify(plan.discussion)
  assert.equal(visible.includes('NOT_SENT_SECRET') || visible.includes('UNSELECTED_SECRET') ||
    visible.includes('WRONG_KIND_SECRET') || visible.includes('UNAUTHORIZED_SECRET'), false)
  assert.equal(plan.dependencies.some(dep => dep.target.episode === 9), false)
})

test('普通作者取材计划不完整快照只请求需要读取的页，不猜版次', () => {
  const season = 1, part = 1, revision = 0
  const current = page({ project, season, episode: part }, '', revision)
  const result = materialPlan({
    task: { project, season, part, kind: 'compose', prompt: '写第一集', revision, history: [] },
    snapshot: { current, pages: [], memory: { available: false } },
  })
  assert.equal(Array.isArray(result.needs), true)
  assert.equal(result.needs[0].kind, 'page')
  assert.deepEqual(result.needs[0].target, { project, document: 'map' })
})

test('边界：材料计划纯规则模块只 import planning、不依赖 Shelf/session/journal 且可直接脱离存储调用', async () => {
  const source = readFileSync(fileURLToPath(new URL('../../apps/desktop/planning/material-plan-core.mjs', import.meta.url)), 'utf8')
  const specifiers = [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(match => match[1])
  assert.ok(specifiers.length > 0)
  for (const spec of specifiers) {
    assert.ok(spec.startsWith('./') && spec.endsWith('.mjs'), '只准 import planning 内模块: ' + spec)
    assert.ok(!/(?:shelf|session|journal|writing\.mjs|handoff)/i.test(spec), '不得导入存储/会话/委派依赖: ' + spec)
  }
  assert.doesNotMatch(source, /\bDate\b|randomUUID|Math\.random|\.read\(|shelf|journal|session/i)
  assert.doesNotMatch(source, /from\s+['"]\.\.\/(?:agent|ui)/)
  const module = await import(new URL('../../apps/desktop/planning/material-plan-core.mjs?boundary=1', import.meta.url).href)
  assert.equal(typeof module.materialPlan, 'function')
  assert.equal(typeof module.delegatedMaterialPlan, 'function')
  assert.equal(typeof module.manuscript, 'function')
  assert.equal(typeof module.citesSource, 'function')
  assert.equal(typeof module.basisCheck, 'function')
  assert.equal(typeof module.retained, 'function')
})