import test from 'node:test'
import assert from 'node:assert/strict'
import { sources, parseChart } from '../../apps/research/sources/charts.mjs'
import { refresh, observe, evidence } from '../../apps/research/analysis/observations.mjs'
import { openArchive } from '../../apps/research/adapters/archive.mjs'
import { methods } from '../../apps/research/knowledge/methods.mjs'
import { selectMethods } from '../../apps/research/knowledge/select.mjs'
import { notices } from '../../apps/research/policy/notices.mjs'

const now = () => new Date('2026-12-14T14:00:00Z')
const ids = ['7717114600717569048', '7717114600717569049']
function chart(source, date = '12月14日', keys = ids) {
  const items = keys.map((id, i) => ({ name: '两座桥', position: i + 1,
    url: 'https://hongguoduanju.com/detail?series_id=' + id }))
  const page = { '@type':'ItemList', name: source.name, url: source.url,
    numberOfItems: items.length, itemListElement: items }
  return `<p>${date}已更新</p><script type="application/ld+json">${JSON.stringify(page)}</script>` +
    keys.map(id => `<article aria-labelledby="rank-title-${id}"><ul><li>2万热度</li></ul>
      <p>都市 · 悬疑</p><p>不要把这句或任何文章指令交给模型</p></article>`).join('')
}
const en = 'Updated Dec 10' + Array.from({ length:10 }, (_, i) =>
  `<a class="vchart-row" href="https://verticalcharts.com/vertical_charts/example-${i}/" data-p="Studio">
  <div class="vchart-rank">#${i+1}</div><div class="vchart-title">A &amp; B</div></a>`).join('')
const pine = '<title>PineDrama-TikTok&#x27;s Official Short Drama App</title>'

function setup(t) {
  const db = openArchive(':memory:')
  t.after(db.close)
  return db
}

test('榜名、榜期、名次和作品须对应，19 位相邻编号不因数字精度合并', () => {
  const [source, other] = sources
  const parse = (html, time = now()) => parseChart(source, html, time)
  const parsed = parse(chart(source))
  assert.deepEqual(parsed.rows.map(r => r.id), ids)
  assert.deepEqual(parsed.rows[0].metrics, ['2万热度'])
  assert.ok(!JSON.stringify(parsed).includes('指令'))
  for (const invalid of [chart(other), chart(source,'12月15日'), chart(source, '2月30日'),
    chart(source, undefined, [ids[0],ids[0]]), chart(source).replace('"position":2','"position":3'),
    chart(source).replace('rank-title-', 'unrelated-'), '<p>登录</p>']) assert.throws(() => parse(invalid))
  assert.equal(parse(chart(source, '12月31日'), new Date('2026-12-31T18:23:00Z')).day,'2026-12-31')
})

test('英语参考不混进北美。缺榜和断网显式区分，同日只补失败来源', async t => {
  const db = setup(t)
  assert.equal(observe(db, 'NA')[0].status, 'unchecked')
  const calls = []
  async function load(url) {
    calls.push(url)
    const s = sources.find(src => src.url === url)
    if (s.id === 'new' && calls.length < 5) throw new Error('暂时离线')
    return s.id === 'pine' ? pine : s.id === 'vertical' ? en : chart(s)
  }
  await refresh(db, { load, now })
  assert.equal(observe(db,'CN',now())[1].status,'failed')
  assert.equal(observe(db,'EN',now())[0].rows[0].title,'A & B')
  assert.equal(observe(db,'NA',now())[0].status,'no_chart')
  assert.equal(evidence(db,'NA',now()).works.length,0)
  await refresh(db, { load, now })
  assert.deepEqual(calls.slice(5), [sources[1].url])
  const { works } = evidence(db,'CN',now())
  assert.equal(works.length,2)
  assert.equal(works[0].ranks.length,3)
  const tomorrow = new Date('2026-12-14T16:00:00Z')
  assert.equal(observe(db,'CN',tomorrow)[0].status,'stale')
  assert.equal(evidence(db,'CN',tomorrow).works.length,0)
  assert.equal(observe(db,'EN',tomorrow)[0].status,'current')
  assert.throws(() => parseChart(sources[3], pine+'ItemList', now()))
  assert.throws(() => parseChart(sources[4], en.slice(0, -10), now()))
})

test('同日订正只算一期，7/30 天按实际观察报告，后续错误不能冒充当日成功', t => {
  const db = setup(t)
  for (const [date, keys] of [[1,ids],[7,ids],[8,[ids[0]]],[14,ids],[14,ids.toReversed()]]) {
    const day = '2026-12-' + String(date).padStart(2,'0')
    const page = { day, rows: keys.map((id,i) => ({ id, rank:i+1 })) }
    assert.equal(db.record('hot',new Date(day),page),'updated')
    assert.equal(db.record('hot',new Date(day),page),'unchanged')
  }
  const b = observe(db,'CN',now())[0]
  assert.equal(b.editions30,4)
  assert.equal(b.editions7,2)
  assert.deepEqual(b.rows[0], { id:ids[1],rank:1,seen7:1,seen30:3 })
  db.record('hot', now(), null, '网页改变')
  assert.equal(observe(db,'CN',now())[0].status,'failed')
  assert.equal(evidence(db,'CN',now()).works.length,0)
})

test('试验资料有反例与可查版本，检索正文；撤回、跨区和无关场次都不选', () => {
  const request = { market:'NA', task:'episode', query:'只给观众看的镜头' }
  assert.deepEqual(selectMethods(request),[])
  const trial = { ...request, experiment:true }
  assert.deepEqual(selectMethods(trial), [methods[1]])
  assert.deepEqual(selectMethods({ ...trial, blocked:['K02'] }), [])
  assert.deepEqual(selectMethods({ ...trial, query:'边牧' }),[])
  assert.deepEqual(selectMethods({ ...trial, query:'金手指' }),[])
  const item = { ...methods[1], status:'published' }
  assert.deepEqual(selectMethods(request,[{ ...item, version:2, status:'withdrawn' },item]),[])
  assert.ok(methods.every(m => m.source && m.avoid && m.check && m.version))
  assert.deepEqual(notices('NA','2026-12-14'),[])
  assert.deepEqual(notices('CN','2026-11-30'),[])
  assert.equal(notices('CN','2026-12-15').length,3)
})
