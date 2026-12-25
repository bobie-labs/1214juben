import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareWriting } from '../../apps/desktop/agent/writing.mjs'
import { emptyMap, serializeMap } from '../../apps/desktop/planning/story-map-core.mjs'
import { setEpisodePlan } from '../../apps/desktop/planning/episode-plan-core.mjs'

// 离线材料契约反例：全部内存替身，不调真实模型、网关或作品库。
const project = '11111111-1111-4111-8111-111111111111'
const projectArg = { id: project, title: '材料契约合成剧', market: 'CN' }
const key = { project, season: 1 }

function pageOf(target, text, number = 1) {
  return { target, revision: { number }, text }
}

function targetKey(target) {
  return [target.project, target.season ?? '', target.episode ?? '', target.document ?? ''].join('|')
}

function documentTarget(document, season) {
  return season === undefined ? { project, document } : { project, season, document }
}

function episodeTarget(episode, season = 1) {
  return { project, season, episode }
}

function readDouble(pages, log) {
  const index = new Map(pages.map(page => [targetKey(page.target), page]))
  return async command => {
    if (command.action !== 'read') throw new RangeError('测试替身只支持 read: ' + command.action)
    log.push(command.target)
    const page = index.get(targetKey(command.target))
    if (!page) throw new RangeError('未准备的读取目标: ' + JSON.stringify(command.target))
    return page
  }
}

function mapPlanText(season, episode) {
  let doc = emptyMap(project)
  doc = setEpisodePlan(doc, { season, episode, fields: { action: '第' + episode + '集行动' } })
  return serializeMap(doc, project)
}

function episodePages({
  part = 1,
  revision = 1,
  mapText = '',
  summary = '本季约定。',
  world = '世界观正文。',
  characters = '人物正文。',
  outline = '大纲正文。',
  recent = {},
  currentText = '目标集旧稿。',
} = {}) {
  const pages = [
    pageOf(documentTarget('map'), mapText, mapText ? 1 : 0),
    pageOf(documentTarget('summary', 1), summary, 2),
    pageOf(documentTarget('world'), world, 1),
    pageOf(documentTarget('characters'), characters, 1),
    pageOf(documentTarget('outline', 1), outline, 1),
  ]
  for (let number = Math.max(1, part - 3); number < part; number++)
    pages.push(pageOf(episodeTarget(number), recent[number] ?? ('近集' + number + '正文。'), 1))
  pages.push(pageOf(episodeTarget(part), currentText, revision))
  return pages
}

const METHOD_TECHNIQUE = 'METHOD-TECHNIQUE-267-X'

function methodDouble(counter, technique = METHOD_TECHNIQUE) {
  return () => {
    if (counter) counter.calls += 1
    return [{ id: 'm1', version: 1, title: '合成手法', source: '合成', technique, avoid: '不适用就舍弃', check: '动作是否讲得通' }]
  }
}

function delegatedHandoff(overrides = {}) {
  return {
    handoffId: 'handoff-267-same',
    handoffRevision: 1,
    commission: '按上级授权卡写目标集。',
    cards: [
      { kind: 'page', target: documentTarget('summary', 1), revision: { number: 2 }, name: 'summary', text: '本季约定。' },
      { kind: 'page', target: episodeTarget(4), revision: { number: 1 }, name: '合法回忆', text: '授权回忆正文。' },
    ],
    dependencies: [],
    planReferences: [],
    plan: null,
    ...overrides,
  }
}

function userMaterialJson(messages) {
  const user = messages.find(message => message.role === 'user')
  return JSON.parse(user.content.slice(user.content.indexOf('\n') + 1))
}

test('反例1 同形：普通 compose 与委派 compose 共用顶层键、角色序列、context 键集合与无方法素材', async () => {
  // 第 1 集没有近集数字序号卡；普通路径既有数字序号文案不在本票改动范围。
  const part = 1
  const revision = 2
  const pages = episodePages({ part, revision, mapText: mapPlanText(1, part) })
  const ordinaryReads = []
  const ordinary = await prepareWriting({
    key,
    project: projectArg,
    request: { part, kind: 'compose', prompt: '按作者委托写第1集', revision, method: { id: 'm1', version: 1 } },
    read: readDouble(pages, ordinaryReads),
    history: [],
    methods: methodDouble(null),
    memory: null,
  })
  const handoff = delegatedHandoff({
    handoffId: 'handoff-267-same',
    handoffRevision: 1,
    plan: { status: 'planned', season: 1, episode: part },
  })
  const delegatedReads = []
  const delegated = await prepareWriting({
    key,
    project: projectArg,
    request: { part, kind: 'compose', prompt: '写第1集', revision, method: { id: 'm1', version: 1 } },
    read: readDouble(pages, delegatedReads),
    history: [],
    methods: methodDouble(null),
    memory: null,
    handoff,
  })

  assert.deepEqual(Object.keys(ordinary).sort(), Object.keys(delegated).sort(), '顶层键集合应一致')

  const ordinaryRoles = ordinary.messages.map(message => message.role)
  const delegatedRoles = delegated.messages.map(message => message.role)
  assert.deepEqual(ordinaryRoles, ['system', 'user', 'user'])
  assert.deepEqual(delegatedRoles, ordinaryRoles, '无 discussion 时 messages role 序列应相同')

  for (const [name, result] of [['ordinary', ordinary], ['delegated', delegated]]) {
    assert.ok(Array.isArray(result.context.material) && result.context.material.length > 0, name + ' material 不应为空')
    for (const row of result.context.material) {
      assert.equal(typeof row.name, 'string', name + ' material.name 应为字符串')
      assert.equal(typeof row.text, 'string', name + ' material.text 应为字符串')
    }
    const noMethod = result.withoutMethod()
    assert.deepEqual(userMaterialJson(noMethod).optional, [], name + ' withoutMethod 的 optional 应为空数组')
    assert.equal(JSON.stringify(noMethod).includes(METHOD_TECHNIQUE), false, name + ' withoutMethod 不得含方法 technique 标记')
  }
  assert.ok(JSON.stringify(ordinary.messages).includes(METHOD_TECHNIQUE), '普通路径带方法时方法卡应可见')

  const ordinaryContextKeys = Object.keys(ordinary.context).sort()
  const delegatedContextKeys = Object.keys(delegated.context).filter(name => name !== 'handoff').sort()
  assert.deepEqual(ordinaryContextKeys, delegatedContextKeys, '除委派 handoff 元信息键外 context 键集合应一致')
  assert.deepEqual(delegated.context.handoff, { id: handoff.handoffId, revision: handoff.handoffRevision })
})

test('反例2 合法回忆保留：普通路径带入记忆与边界原句，委派路径不调用 memory 且不产生 memory 材料', async () => {
  const part = 9
  const revision = 3
  const pages = episodePages({ part, revision })
  const recallTarget = episodeTarget(30)
  const recallRevision = { number: 7 }
  const recallResult = {
    dependencies: [{ target: recallTarget, revision: recallRevision }],
    memory: {
      sources: [{ season: 1, episode: 30, revision: 7, text: 'RECALL-TEXT-267' }],
    },
  }
  let ordinaryMemoryCalls = 0
  const ordinary = await prepareWriting({
    key,
    project: projectArg,
    request: { part, kind: 'compose', prompt: '写第9集', revision },
    read: readDouble(pages, []),
    history: [],
    methods: () => [],
    memory: { context: () => { ordinaryMemoryCalls += 1; return recallResult } },
  })
  assert.equal(ordinaryMemoryCalls, 1)
  assert.ok(ordinary.context.memory, '普通路径 context.memory 应为真')
  assert.ok(
    ordinary.dependencies.some(dep => targetKey(dep.target) === targetKey(recallTarget) && dep.revision?.number === recallRevision.number),
    'dependencies 应含回忆依赖的 target 与 revision',
  )
  const system = ordinary.messages[0].content
  assert.ok(system.includes('facts.audience 只属于观众看见或知道的边界，角色是否知道只看该角色的 facts.knows（没列就是未知），不能把观众知道的事泄露给人物。'))
  assert.ok(system.includes('facts.kind 为 character_claim 只是 speaker 的人物主张、为 pending_evidence 只是待核证据、为 audience 只是观众所见，均未证实；只有 kind 为 fact 或经作者确认纠正的才是客观事实。'))

  let delegatedMemoryCalls = 0
  const delegated = await prepareWriting({
    key,
    project: projectArg,
    request: { part, kind: 'compose', prompt: '写第9集', revision },
    read: readDouble(pages, []),
    history: [],
    methods: () => [],
    memory: { context: () => { delegatedMemoryCalls += 1; return recallResult } },
    handoff: delegatedHandoff({ cards: [{ kind: 'page', target: documentTarget('summary', 1), revision: { number: 2 }, name: 'summary', text: '本季约定。' }] }),
  })
  assert.equal(delegatedMemoryCalls, 0, '委派路径不得调用 memory.context')
  assert.equal(Object.hasOwn(delegated.context, 'memory'), false, '委派 context 不得带 memory 材料')
  assert.equal(JSON.stringify(delegated.messages).includes('RECALL-TEXT-267'), false, '委派 messages 不得含回忆文本')
  assert.equal(delegated.dependencies.some(dep => targetKey(dep.target) === targetKey(recallTarget)), false, '委派依赖不得含未授权回忆')
  assert.deepEqual(delegated.context.material.map(row => row.name), ['summary'])
})

test('反例3 非授权不泄露：委派只读当前目标页，秘密/方法/未选中卡不外泄，缺元数据地图卡仍拒绝', async () => {
  const part = 9
  const revision = 3
  const secrets = {
    world: 'SECRET-WORLD-267-A',
    characters: 'SECRET-CHARACTERS-267-B',
    outline: 'SECRET-OUTLINE-267-C',
    recent: ['SECRET-RECENT6-267-D1', 'SECRET-RECENT7-267-D2', 'SECRET-RECENT8-267-D3'],
    basis: 'SECRET-DISCUSSION-BASIS-267-E',
    method: 'SECRET-METHOD-TECH-267-F',
    unselected: 'SECRET-UNSELECTED-CARD-267-G',
    map: 'SECRET-MAP-PLAN-267-I',
  }
  const basisTarget = episodeTarget(30)
  const pages = [
    ...episodePages({
      part, revision, mapText: secrets.map, world: secrets.world, characters: secrets.characters,
      outline: secrets.outline, recent: { 6: secrets.recent[0], 7: secrets.recent[1], 8: secrets.recent[2] },
    }),
    pageOf(basisTarget, secrets.basis, 5),
  ]
  const history = [{
    operation: 'disc-267', kind: 'discuss', state: 'written', base: { number: revision },
    target: episodeTarget(part), prompt: '问一个拍摄问题', body: '这次讨论的回答',
    dependencies: [{ target: basisTarget, revision: { number: 5 } }],
  }]
  const authorizedCards = [
    {
      kind: 'map-entry', entryId: 'ep-9', entryRevision: 1, quoteHash: 'b'.repeat(64),
      name: 'episode', text: '【承接】授权卡正文-267', layer: 'episode', entryKind: 'episode',
      position: { season: 1, episode: part }, range: null,
    },
    { kind: 'page', target: episodeTarget(4), revision: { number: 2 }, name: '合法回忆', text: '授权回忆正文-267' },
  ]

  const delegatedReads = []
  const delegatedMethods = { calls: 0 }
  const delegatedMemory = { calls: 0 }
  const delegated = await prepareWriting({
    key,
    project: projectArg,
    request: { part, kind: 'compose', prompt: '写第9集', revision, method: { id: 'm1', version: 1 } },
    read: readDouble(pages, delegatedReads),
    history,
    methods: methodDouble(delegatedMethods, secrets.method),
    memory: { context: () => { delegatedMemory.calls += 1; return recallResult() } },
    handoff: delegatedHandoff({
      cards: authorizedCards,
      unselectedCards: [{ kind: 'page', name: '未选中卡', text: secrets.unselected }],
    }),
  })

  assert.deepEqual(delegatedReads.map(targetKey), [targetKey(episodeTarget(part))], '委派只准读当前目标页')
  assert.equal(delegatedMethods.calls, 0, '委派不得读取方法卡')
  assert.equal(delegatedMemory.calls, 0, '委派不得读取记忆召回')
  assert.ok(JSON.stringify(delegated.messages).includes('授权卡正文-267'), '授权地图卡正文应进入出站')
  assert.ok(JSON.stringify(delegated.messages).includes('授权回忆正文-267'), '授权页卡正文应进入出站')

  const delegatedBlob = JSON.stringify({
    messages: delegated.messages,
    withoutMethod: delegated.withoutMethod(),
    context: delegated.context,
    references: delegated.references,
  })
  for (const [name, secret] of Object.entries(secrets)) {
    const values = Array.isArray(secret) ? secret : [secret]
    for (const value of values)
      assert.equal(delegatedBlob.includes(value), false, '委派出站不得包含未授权串 ' + name)
  }

  const badEpisodeCard = {
    kind: 'map-entry', entryId: 'bad-ep-267', entryRevision: 1, quoteHash: 'd'.repeat(64),
    name: 'episode', text: '缺位置集纲', layer: 'episode', entryKind: 'episode', position: null, range: null,
  }
  const badArcCard = {
    kind: 'map-entry', entryId: 'bad-arc-267', entryRevision: 1, quoteHash: 'd'.repeat(64),
    name: 'arc', text: '缺区间篇章', layer: 'arc', entryKind: 'arc', position: null, range: null,
  }
  for (const bad of [badEpisodeCard, badArcCard]) {
    await assert.rejects(
      prepareWriting({
        key,
        project: projectArg,
        request: { part, kind: 'compose', prompt: '写第9集', revision },
        read: readDouble(pages, []),
        history: [],
        methods: null,
        memory: null,
        handoff: delegatedHandoff({ cards: [bad] }),
      }),
      error => {
        assert.ok(error instanceof RangeError)
        assert.ok(error.message.startsWith('MAP_CARD_METADATA_MISSING'), error.message)
        return true
      },
    )
  }

  // 普通路径读取纪律不变：同一批替身秘密仍按既有规则进入普通取材，证明替身确实能泄露。
  const ordinaryReads = []
  const ordinaryMethods = { calls: 0 }
  const ordinary = await prepareWriting({
    key,
    project: projectArg,
    request: { part, kind: 'compose', prompt: '普通作者写第9集', revision, method: { id: 'm1', version: 1 } },
    read: readDouble(pages, ordinaryReads),
    history,
    methods: methodDouble(ordinaryMethods, secrets.method),
    memory: null,
  })
  const ordinaryReadKeys = ordinaryReads.map(targetKey)
  for (const target of [
    episodeTarget(6), episodeTarget(7), episodeTarget(8), basisTarget,
    documentTarget('world'), documentTarget('characters'), documentTarget('outline', 1),
  ]) assert.ok(ordinaryReadKeys.includes(targetKey(target)), '普通路径仍读取: ' + JSON.stringify(target))
  const ordinaryBlob = JSON.stringify(ordinary.messages)
  for (const secret of [secrets.world, secrets.characters, secrets.outline, ...secrets.recent, secrets.method])
    assert.ok(ordinaryBlob.includes(secret), '普通路径既有取材入口仍有效: ' + secret)
  assert.deepEqual(ordinary.discussion, ['disc-267'])
})

function recallResult() {
  return {
    dependencies: [{ target: episodeTarget(30), revision: { number: 7 } }],
    memory: { sources: [{ season: 1, episode: 30, revision: 7, text: 'RECALL-TEXT-267' }] },
  }
}