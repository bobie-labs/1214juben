const cn = (id, name, scope) => ({
  id, name, market: 'CN', zone: 'Asia/Shanghai', scope, days: 1,
  url: `https://hongguoduanju.com/rank/${id}-comic-drama`,
})

export const sources = [
  cn('hot', '漫剧热播榜', '红果综合热度，不等于播放量'),
  cn('new', '漫剧新剧榜', '红果近期上架漫剧'),
  cn('hot-search', '漫剧热搜榜', '红果搜索信号，含个性化因素'),
  { id: 'pine', market: 'NA', name: 'PineDrama', scope: '美国单剧榜待核',
    zone: 'America/New_York', url: 'https://shortdrama.tiktok.com/' },
  { id: 'vertical', market: 'EN', name: 'Vertical Charts', days: 7,
    scope: '英语竖屏短剧跨平台参考，含真人剧，不能代表北美排名',
    zone: 'America/New_York', url: 'https://verticalcharts.com/charts/' },
]

export function localDay(zone, instant) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: zone,
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant)
}

export const age = (later, earlier) => (Date.parse(later) - Date.parse(earlier)) / 86400000

// 两个榜都只写月日。仅允许年初回看上年十二月，不能把未来日期顺延到去年。
function edition(today, month, day) {
  let year = +today.slice(0, 4)
  if (month === 12 && today.slice(5, 7) === '01') year--
  const value = new Date(Date.UTC(year, month - 1, day))
  const result = value.toISOString().slice(0, 10)
  if (result > today || value.getUTCMonth() + 1 !== month || value.getUTCDate() !== day)
    throw new Error('榜期不符')
  return result
}

export function field(value, limit = 100) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
    /[\x00-\x1f<>\u202a-\u202e\u2066-\u2069]/.test(value)) throw new Error('榜单字段异常')
  return value.trim().replaceAll('&amp;', '&').replaceAll('&#8217;', '’').replaceAll('&#039;', "'")
}

export function structured(html) {
  return [...html.matchAll(/<script[^>]+type="application\/ld\+json"[^>]*>([^<]+)<\/script>/g)]
    .map(m => JSON.parse(m[1]))
}

function hongguo({ name, url }, html, today) {
  const lists = structured(html).filter(item => item['@type'] === 'ItemList')
  const list = lists[0]
  const stamp = html.match(/(\d{1,2})月(\d{1,2})日已更新/)
  if (lists.length !== 1 || list.url !== url || list.name !== name || !stamp ||
      !Array.isArray(list.itemListElement) || list.numberOfItems !== list.itemListElement.length ||
      !list.numberOfItems || list.numberOfItems > 100) throw new Error('红果榜单标识或条数异常')
  const details = new Map()
  for (const [, id, article] of html.matchAll(/<article\b[^>]*aria-labelledby="rank-title-(\d+)"[^>]*>([\s\S]*?)<\/article>/g)) {
    const label = article.match(/<\/ul>\s*<p\b[^>]*>([^<]+)<\/p>/)?.[1]
    const tags = label?.includes('·') ? label.split('·').slice(0, 5).map(x => field(x, 24)) : []
    const metrics = [...article.matchAll(/>([\d.]+[万亿]?(?:热度|热搜|点赞|收藏|分))</g)].map(m => m[1])
    details.set(id, { tags, metrics })
  }
  const rows = list.itemListElement.map(item => {
    const id = item.url?.match(/^https:\/\/hongguoduanju\.com\/detail\?series_id=(\d{10,24})$/)?.[1]
    if (!details.has(id)) throw new Error('榜单与作品不匹配')
    return { id, rank: item.position, title: field(item.name), ...details.get(id) }
  })
  return { day: edition(today, +stamp[1], +stamp[2]), rows }
}

function english(html, today) {
  const stamp = html.match(/Updated ([A-Z][a-z]{2}) (\d{1,2})\b/)
  if (!stamp) throw new Error('缺少英语榜日期')
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(stamp[1]) + 1
  const rows = []
  for (const [row] of html.matchAll(/<a class="vchart-row[^>]*>[\s\S]*?<\/a>/g)) {
    const id = row.match(/href="https:\/\/verticalcharts\.com\/vertical_charts\/([a-z0-9-]+)\/"/)?.[1]
    const rank = Number(row.match(/class="vchart-rank">#(\d+)</)?.[1])
    const title = field(row.match(/class="vchart-title">([^<]+)</)?.[1])
    const platform = field(row.match(/data-p="([^"]+)"/)?.[1])
    const tags = [...row.matchAll(/class="vis-tag">([^<]+)</g)].map(m => field(m[1]))
    rows.push({ id, rank, title, tags, platform })
    if (rows.length === 10) break
  }
  if (rows.length !== 10) throw new Error('英语榜前十不完整')
  return { day: edition(today, month, +stamp[2]), rows }
}

export function parseChart(source, html, observedAt) {
  if (source.id === 'pine') {
    if (/ItemList/.test(html) || !/<title>PineDrama[^<]*Official Short Drama App<\/title>/i.test(html))
      throw new Error('产品页有变化，需重新核榜')
    return { day: null, rows: [] }
  }
  const today = localDay(source.zone, observedAt)
  const page = source.id === 'vertical' ? english(html, today) : hongguo(source, html, today)
  const seen = new Set()
  for (const [i, row] of page.rows.entries()) {
    if (!row.id || seen.has(row.id) || row.rank !== i + 1) throw new Error('作品重复或名次断裂')
    seen.add(row.id)
  }
  return page
}
