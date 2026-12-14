export function publishedFor(items, market) {
  return items.filter(item => item.status === 'published' && item.market === market)
}
