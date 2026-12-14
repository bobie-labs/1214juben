import { esc } from '../shell/common.mjs'

const label=p=>'第 '+p.season+' 季 · 第 '+p.episode+' 集'
const pointer=p=>'s'+p.season+'e'+p.episode
const version=p=>label(p)+'　·　第 '+p.version+' 版'
const printStyle=`
* {box-sizing:border-box}
body {margin:0;color:#191a1e;background:#eeefef;font:17px/1.9 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
main {max-width:860px;margin:auto;padding:clamp(10px,3vw,32px)}
header,article {border-radius:24px;background:white;padding:clamp(20px,5vw,58px);margin-bottom:20px}
header {background:radial-gradient(circle at 86% 0%,#ffd991,transparent 65%),#fafafa}
h1 {margin:.4em 0;font-size:clamp(28px,6vw,46px);line-height:1.3}
h2 {font-size:1.2em;margin:0 0 1.3em 0}
small,summary {font-size:14px;color:#4e5054}
nav {margin-top:20px;display:flex;flex-wrap:wrap;gap:7px;max-height:38vh;overflow:auto}
a {color:inherit;font-size:14px;text-underline-offset:3px}
nav a {background:#ffffffd9;border-radius:40px;padding:5px 13px;text-decoration:none}
nav a:hover,nav a:focus-visible {background:#191a1e;color:white}
article div {white-space:pre-wrap;line-height:2}
footer {display:flex;justify-content:space-between;margin-top:32px;gap:20px}
details {font-size:13px;max-width:75%}
summary {cursor:pointer}
@media print {
  body {background:white;font-size:12pt}
  main,article,header {padding:0;border:0}
  nav,footer {display:none}
  header {background:none}
  article+article {break-before:page}
  h2 {break-after:avoid}
}`

export function readingCopy(title,pages,skips) {
  const heading=esc(title)
  const note=skips.length?`<p>本次未收录　${skips.join('、')}</p>`:''
  return `<!doctype html><html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${heading} · 分集剧本</title><style>${printStyle}</style></head>
<body><main>
<header id="contents"><small>分集剧本　/　共 ${pages.length} 集</small>
<h1>${heading}</h1>${note}
<nav aria-label="分集目录">${pages.map(p=>`<a href="#${pointer(p)}">${label(p)}</a>`).join('')}</nav></header>
${pages.map(p=>`<article id="${pointer(p)}"><h2>${version(p)}</h2>
<div>${esc(p.text)}</div><footer><details><summary>核对原稿</summary>原始正文 SHA-256　${p.hash}</details><a href="#contents">回目录 ↑</a></footer></article>`).join('\n')}
</main></body></html>`
}

export function plainCopy(title,pages,skips) {
  const heading='《'+title+'》　'+pages.length+' 集'
  const body=pages.map(p=>version(p)+'\n\n'+p.text)
  const proof=pages.map(p=>label(p)+'　'+p.hash).join('\n')
  return ['\ufeff'+heading,...(skips.length?['本次未收录　'+skips.join('、')]:[]),
    ...body,'原始正文 SHA-256\n'+proof].join('\n\n')
}
