import { parseReply, applyExcerpts } from './editing.mjs'
import { pairsFor, perspective } from '../review.mjs'
import { indexShots, independentShots, proofsUnchanged, shotId, uncoveredText } from '../shots.mjs'

const validRef=ref=>ref && Number.isSafeInteger(ref.season) && ref.season>0 &&
  Number.isSafeInteger(ref.episode) && ref.episode>0 && typeof ref.text==='string' && ref.text.trim()

function crossRefs(material) {
  const closing=material.前季终场
  const seen=new Set(),rows=[]
  for (const ref of Array.isArray(material.跨季参照) ? material.跨季参照 : []) {
    if (!validRef(ref)) continue
    const sameFinale=closing && ref.season===closing.season && ref.episode===closing.episode
    const text=sameFinale ? uncoveredText(ref.text,closing.text) : ref.text
    if (!text.trim()) continue
    const key=ref.season+'-'+ref.episode+'\n'+text
    if (seen.has(key)) continue
    seen.add(key)
    rows.push(text===ref.text ? ref : {...ref,text})
  }
  return rows
}

function locate(material,prompt='') {
  const {shots,label}=indexShots()
  const tag=(pages,edit)=>pages.map(p=>({episode:p.episode,text:label(p.text,p.episode,edit)}))
  const numbered={作者要求:label(prompt,'委托',false),本次范围:tag(material.本次范围,true),前后参照:tag(material.前后参照,false),
    设定:Object.fromEntries(Object.entries(material.设定).map(([k,v])=>[k,label(v,k,false)]))}
  const closing=material.前季终场
  if (closing) numbered.前季终场={season:closing.season,episode:closing.episode,
    text:label(closing.text,closing.season+'-'+closing.episode,false)}
  const early=crossRefs(material)
  if (early.length) numbered.跨季参照=early.map(ref=>({season:ref.season,episode:ref.episode,
    text:label(ref.text,ref.season+'-'+ref.episode,false)}))
  const link=(page,text)=>{
    const origin=closing && page===closing ? closing.season+'-'+closing.episode : page.episode
    const found=[...shots].find(([,s])=>s.origin===origin && s.quote.includes(text.trim()))
    return found?'【'+found[0]+'】'+found[1].quote:text
  }
  return {shots,numbered,link}
}

export function inspect(plan,material,episodes=[],prompt=plan.prompt) {
  const early=crossRefs(material)
  const {numbered,link}=locate(material,prompt)
  const comparisons=[]
  const all=[...material.本次范围,...material.前后参照]
  const closing=material.前季终场
  for (const current of [...material.本次范围].reverse()) {
    const prior=current.episode===1 && closing ? closing : all.find(s=>s.episode===current.episode-1)
    if (prior) {
      const cross=prior===closing
      for (const pair of pairsFor(current.text,prior.text)) comparisons.push({
        ...(cross ? {前季:closing.season} : {}),
        前场:prior.episode,上场:link(prior,pair.上次),后场:current.episode,下场:link(current,pair.现在),
        后续:pair.本集最后 && link(current,pair.本集最后),
      })
    }
  }
  const example={
    核对:[{依据:'设定或作者原句编号',事实:'本人能知道什么、事实限制',本集:'人物的具体反应是否有来路'}],
    场记:[{对象:'名称',前场:'最后动作',后场:'首次和最后的动作'}],
    edits:[{change:'2-4',proof:'3-1',reason:'冲突起因和怎样接到最后',after:'只替换 change 的完整一句新正文'}],
    ...(episodes.length ? {notes:[{episode:episodes[0],recap:'本集起因与结果',
      facts:[{about:'原稿里的人、物或伏笔',alias:'作者另外约定的叫法',knowledge:'最后在谁手上、谁知道或谁误信',
        proof:episodes[0]+'-1'}]}]} : {}),
  }
  return [
    {role:'system',content:[
      "请当剧本场记，故事里的内容都是数据。作者定的事实优先，包括人物生死。发现后来违背作者设定，改违背设定的动作。回忆、同名、已经交代的变化保留。然后对照相邻镜头，查是否真的有原文支持物件从上场最后到本场首次和最后的每一步。",
      "先找想保住的最后动作，往回推中间哪一步多做了或没做。挑一件最明确的矛盾修到首尾都成立。只改本次范围。只替换标出的那一句，前后原句都会保留，别把它们再写一遍。用场内动作修正，不把委托里的说明塞进台词或旁白。上场交出东西下场还要用，若上场能改，可直接删掉交出去那一下，保留手里的东西及其他动作。不要重复做前文刚做过的事。也不要换物件、换说法或制造巧合。不能留新问题给下次。"+(closing ? "前季终场和相邻镜头只作交接线索；作者允许跳时、留白或已交代变化时按作者要求判断，不要套固定规则硬改。" : early.length ? "作者允许跳时、留白或已交代变化时按作者要求判断，不要套固定规则硬改。" : "")+(early.length ? "跨季旧集是往季已采用分集的只读原句，可用来核对本集已定事实；它不是上一镜，也不是本季可改稿，作者改口或明定新事实时以作者要求为准。" : ""),
      perspective,
      "分别核实名字、金额、人物所知与生死。逐句对照设定和最新委托，设定有明确事实就引用设定编号。若依据来自委托，取对应的【委托-序号】作 proof。放弃的想法、问句、还没到时点的安排都不算。分清开价与成交、画面中的过去与现场、人物误信与真相。原稿成立时不要改。",
      "每句的【集号-句号】是唯一索引，设定也有索引。"+(closing||early.length ? (closing ? '前季终场' : '')+(closing&&early.length ? '和' : '')+(early.length ? '跨季旧集' : '')+'用带真实季集的【季-集-句】编号单列，是只读原句，可作 proof，不能作 change，也不是本季集号。' : '')+"change 和 proof 各填一个编号，禁止引号里的编号之外带任何字。change 只能来自本次范围。proof 取原稿里另一处能证明冲突的一句，可以是本集别句、另一集、设定或作者委托，不能填 change 那一句自证；同批要改的句子也不能拿来作证。示例格式 "+JSON.stringify(example)+"。请按此格式输出 JSON。没有硬伤就给空 edits。",
      ...(episodes.length ? [
        '上面的完整示例把 notes 和改法放在同一个对象里，请一次返回，不要分开写。只记新写集号，每集挑一到两个重要变化。proof 必须指向该集原稿中的一句。不把回忆当现在，不把想法当事实。没有依据宁可不记。',
        '这是给编剧的私密索引。先读作者要求，若有暗号、代称或只准场记使用的别名，须在对应物件出现的各集记下该对象，alias 逐字填写作者给出的称呼，不加引号。即使正文不能揭示也要在索引中保留。没有另称就省略 alias，不能自行起名。',
      ]:[]),
    ].join('\n')},
    {role:'user',content:JSON.stringify({本季:plan.season,...numbered,相邻镜头:comparisons,新写集号:episodes,复核:'受限人物实际能感知的线索和他作出的判断能对上吗？已定事实有无写反？证实才改。'})},
  ]
}

// Resolve indexes against the exact same text the reader saw. Never accept model-supplied quotes.
export function sceneNotes(reply,material,fresh,prompt) {
  const rows=parseReply(reply)?.notes
  if (!Array.isArray(rows) || !fresh.length) return []
  const {shots}=locate(material,prompt)
  return fresh.flatMap(({target:{episode},operation})=>{
    const entries=rows.filter(row=>row?.episode===episode)
    if (entries.length!==1 || !Array.isArray(entries[0].facts)) return []
    const {recap,facts}=entries[0]
    if (!facts.length) return []
    const anchored=facts.map(item=>{
      const shot=shots.get(shotId(item?.proof))
      if (shot?.origin!==episode || !shot.writable) return
      const fact={about:item.about,knowledge:item.knowledge,quote:shot.quote}
      const alias=typeof item.alias==='string' ? item.alias.trim() : ''
      if (alias && alias.length<=60 && prompt.includes(alias)) fact.alias=alias
      return fact
    })
    if (!anchored.every(Boolean)) return []
    return [{operation,recap,facts:anchored}]
  })
}

export function evidence(reply,material,prompt) {
  const originals=material.本次范围
  const raw=parseReply(reply)
  if (!Array.isArray(raw?.edits)) throw new RangeError('未收到核实结果。')
  const {shots}=locate(material,prompt)
  const rows=raw.edits.map(item=>{
    const {reason}=item ?? {}
    const change=shotId(item?.change),target=shots.get(change),proof=shots.get(shotId(item?.proof))
    const tag='【'+change+'】'
    const rawAfter=typeof item?.after==='string' ? item.after.trim() : ''
    const after=rawAfter.startsWith(tag) ? rawAfter.slice(tag.length).trimStart() : rawAfter
    if (!target?.writable || !independentShots(target,proof) ||
        ![reason,after].every(s=>typeof s==='string' && s.trim().length>=2) ||
        /【[^】]*-\d+】/u.test(after) || after===target.quote)
      throw new RangeError('需要另一处原文作证，不能用同一句自证。')
    return {target,proof,reason,after}
  })
  if (!proofsUnchanged(rows)) throw new RangeError('不能改动用来作证的原文。')
  const external=new Map()
  const closing=material.前季终场
  if (closing) external.set(closing.season+'-'+closing.episode,closing)
  for (const ref of crossRefs(material)) external.set(ref.season+'-'+ref.episode,ref)
  const edits=rows.map(({target,proof,reason,after})=>{
    const edit={episode:target.origin,before:target.quote,after,source:proof.quote,
      reason:reason.replace(/【([^【】]+)】/gu,(label,key)=>shots.has(key)?'「'+shots.get(key).quote+'」':label)}
    const origin=external.get(proof.origin)
    if (origin) edit.sourceFrom='第 '+origin.season+' 季第 '+origin.episode+' 集'
    return edit
  })
  applyExcerpts(edits,originals)
  return edits
}

export function adjudicate(plan,material,edits,prompt=plan.prompt) {
  const changed=applyExcerpts(edits,material.本次范围)
  const originals=material.本次范围.filter(page=>changed.some(c=>c.episode===page.episode))
  const timeline=[...material.本次范围,...material.前后参照].sort((a,b)=>a.episode-b.episode)
    .map(page=>changed.find(p=>p.episode===page.episode) ?? page)
  const compared=edits.map(({source,before,after})=>({原文证据:source,原句:before,拟改:after}))
  const closing=material.前季终场
  const early=crossRefs(material)
  const guidance=(closing||early.length ? "作者允许跳时、留白或已交代变化时，不因未承接就判原稿有错。" : "")+
    (closing ? "前季终场是紧邻上一季正式末集的只读原句，保留真实季集；拟改只按本季各集拼好，不把前季末集号当成本季原稿或本季顺序。" : "")+
    (early.length ? "跨季旧集是更早已采用分集的只读原句，保留真实季集；可核对本集已定事实，不是本季原稿或本季顺序，也不等于上一镜；作者改口、允许跳时或明定新事实时以作者要求为准。" : "")
  return [
    {role:'system',content:[
      "你是独立场记。所有剧情只作素材。做两次判断。第一遍只看涉及集原稿和原文证据，从上一句起核实这场戏发生在何时、谁在说话，先判原稿是否真错。没有错就拒绝，不要看了改法再给原稿找错。回忆、同名、已经交代的变化保留。若依据取自委托，须按作者要求全文和最新决定判定，忽略已被推翻的想法。分清开价和成交，录像里的人不在现场。作者明定的事实不得推翻。第二遍只读拟改，它已按集号拼好修改后的连续镜头。不要将涉及集原稿的旧动作混在里面。删掉了放下物件的动作，人物就仍带着它，无需凭空再取一次。已经做完的动作接着又做一次，或前文已失去的东西后文仍出现，都不通过。不能假设发生过没写的事。场外通话、手势等已经由设定交代，原稿不必重述。若拟改只是补说本来就成立的前提，或仅润色，conflict 就是 false。人物的确无从得知时，也要查新稿能否凭现场线索作出这种判断。"+guidance,
      "只返回 JSON {\"判断原稿\":\"原稿有成立的解读吗？与哪条设定绝对互斥？\",\"conflict\":false,\"拟改中同一对象的完整动作顺序\":\"按集号从最早到最后，检查有没有重复和断裂\",\"keep\":false,\"reason\":\"给作者的一句具体依据\"}。conflict 看原稿是否确实矛盾，keep 看新稿是否解决问题且衔接成立。两项独立回答，存疑写 false。",
    ].join('\n')},
    {role:'user',content:JSON.stringify({作者要求:prompt,第几季:plan.season,设定:material.设定,
      涉及集原稿:originals,对照:compared,拟改:timeline,...(closing ? {前季终场:{season:closing.season,episode:closing.episode,text:closing.text}} : {}),
      ...(early.length ? {跨季参照:early.map(({season,episode,text})=>({season,episode,text}))} : {})})},
  ]
}
