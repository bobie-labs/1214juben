import { field, structured } from './charts.mjs'

export function detailURL(id) {
  if (!/^\d{10,24}$/.test(id)) throw new RangeError('红果分季编号不符')
  return 'https://hongguoduanju.com/detail?series_id='+id
}

// WebPage may carry marketing copy. Use only the season actually named by that page.
export function seasonProfile(row, html) {
  const url = detailURL(row.id)
  const graph = structured(html).flatMap(node => node['@graph'] ?? [])
  const pages = graph.filter(n=>n['@type']==='WebPage' && n.url===url)
  const seasons = graph.filter(n=>n['@type']==='TVSeason' && n.url===url)
  const season = seasons[0]
  const series = season?.partOfSeries?.['@id']?.match(/^https:\/\/hongguoduanju\.com\/#series-group-(\d{10,24})$/)?.[1]
  if (pages.length!==1 || seasons.length!==1 || !season['@id'] || !series ||
      pages[0].mainEntity?.['@id']!==season['@id'] || field(season.name)!==row.title ||
      !Number.isSafeInteger(season.numberOfEpisodes) || season.numberOfEpisodes<1)
    throw new Error('分季资料和榜单不一致')
  return { title:row.title, url, series, episodes:season.numberOfEpisodes,
    intro:field(season.description,600) }
}
