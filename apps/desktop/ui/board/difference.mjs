// A single replacement span is exact even for several edits. Keep the unchanged context.
export function difference(before, after) {
  const old = [...before], next = [...after]
  const limit = Math.min(old.length, next.length)
  let head = 0
  while (head < limit && old[head] === next[head]) head++
  let tail = 0
  while (tail < limit-head && old.at(-1-tail) === next.at(-1-tail)) tail++
  const digit = c => /^[0-9]$/.test(c)
  if (head !== old.length || head !== next.length) {
    // Keep a number intact. A red 7 and a green 8 after a shared 1 look like 178.
    while (head && digit(old[head-1]) && (digit(old[head]) || digit(next[head]))) head--
    while (tail && digit(old.at(-tail)) && (digit(old.at(-tail-1)) || digit(next.at(-tail-1)))) tail--
  }
  const change = chars => chars.slice(head,chars.length-tail).join('')
  return { common:old.slice(0,head).join(''), removed:change(old), added:change(next), end:old.slice(old.length-tail).join('') }
}

export function highlight(element,before,after) {
  const { common, removed, added, end } = difference(before,after)
  element.replaceChildren(common)
  for (const [tag,body,description] of [['del',removed,'原文'],['ins',added,'建议']]) {
    if (!body) continue
    if (tag === 'ins' && removed) element.append(' → ')
    const span = document.createElement(tag)
    span.textContent = body
    span.title = description
    element.append(span)
  }
  element.append(end)
}
