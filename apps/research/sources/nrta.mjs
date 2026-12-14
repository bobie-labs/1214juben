import { createHash } from 'node:crypto'

export const homepage='https://www.nrta.gov.cn/'
const article=/^\/(?:art\/\d{4}\/\d{1,2}\/\d{1,2}\/art_\d+_\d+|col\/col\d+\/art\/\d{4}\/art_[a-f0-9]{32})\.html$/
const clean=s=>s.replace(/\s+/g,'').replaceAll('&nbsp;','')

export function headlines(html) {
  const links=new Map()
  let articles=0
  for (const [tag] of html.matchAll(/<a\s[^>]{1,1600}>/gi)) {
    const href=tag.match(/\shref="([^"]+)"/i)?.[1]
    const title=tag.match(/\stitle="([^"<>]{1,180})"/i)?.[1]
    if (!href || !title || !article.test(href)) continue
    articles++
    const subject=clean(title)
    if (/(微短剧|漫剧)/.test(subject) && /治理|规范|监管|办法|管理|条例|备案|整治|审核|通报|惩戒|要求/.test(subject)) {
      const url=new URL(href,homepage).href
      links.set(url,{url,title:subject})
    }
  }
  if (!articles) throw new SyntaxError('没有找到可辨认的总局文章')
  return [...links.values()]
}

// The CMS can republish an old page with a newer PubDate or MakeTime.
export function inspectArticle({url,title},html,day) {
  const path=html.match(/<meta name="Url" content="([^"]+)"/i)?.[1]
  const subject=html.match(/<meta name="ArticleTitle" content="([^"]+)"/i)?.[1]
  const published=html.match(/^\s*(\d{4}-\d\d-\d\d)\s+\d\d:\d\d\s*$/m)?.[1]
  const body=html.match(/<div id="zoom">([\s\S]*?)<\/td>/i)?.[1]
  if (!path || !article.test(path) || new URL(path,homepage).href!==url ||
      !subject || clean(subject)!==clean(title) || !body || !published || published>day ||
      !Number.isFinite(Date.parse(published)) || new Date(published).toISOString().slice(0,10)!==published)
    throw new SyntaxError('公告标题、正文或发布日期未核实')
  const text=clean(body.replace(/<[^>]*>/g,''))
  if (!text) throw new SyntaxError('公告正文为空')
  const version=createHash('sha256').update(text).digest('hex')
  return {url,title,published,version}
}
