// Manual observations belong to a pair of drafts, never to the manuscript or its prompt.
function field(value='',max=600) {
  if (typeof value!=='string' || value.length>max) throw new RangeError('请把这条观察写短一些。')
  return value.trim()
}

function count(value) {
  if (value==null) return null
  if (!Number.isSafeInteger(value) || value<0) throw new RangeError('数量只填非负整数，不知道的留空。')
  return value
}

function observation(report) {
  const platform=field(report?.platform,60)
  const hours=count(report?.hours)
  if (!platform || !hours) throw new RangeError('请填写来源和发布后观察了几个小时。')
  if (!Array.isArray(report?.variants) || report.variants.length!==2)
    throw new RangeError('请核对 A 与 B 两份试写。')
  const variants=report.variants.map(v=>({
    plays:count(v?.plays),likes:count(v?.likes),comments:count(v?.comments),note:field(v?.note),
  }))
  if (!variants.some(v=>v.plays!=null || v.likes!=null || v.comments!=null || v.note))
    throw new RangeError('请至少填一项观众反应，可以只记其中一稿。')
  return {platform,hours,variants,next:field(report.next)}
}

export function observe(journal,turn,{report,position}) {
  if (turn.state!=='decided') throw new RangeError('先记下自己的选择，再记录观众反应。')
  const list=turn.meta.audience ?? []
  const data=observation(report)
  const existing=list[position]
  if (Number.isSafeInteger(position) && position>=0) {
    if (existing && JSON.stringify({...data,created:existing.created})===JSON.stringify(existing)) return
    if (position===list.length && journal.observe(turn.operation,[...list,{...data,created:Date.now()}])) return
  }
  throw new RangeError('本组已经有新记录，请重新打开查看。')
}
