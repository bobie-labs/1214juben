// Saved text keeps its line endings. A textarea counts a CRLF pair as one character.
export const paperText = text => text.replace(/\r\n?/g,'\n')

export function markedRange(source,{at,before}) {
  if (!Number.isInteger(at) || at<0 || !before || !source.startsWith(before,at)) return null
  const start=paperText(source.slice(0,at)).length
  return {start,end:start+paperText(before).length}
}

export function paperRange(field,source) {
  const offset=position=>{
    let raw=0
    for (let i=0;i<position;i++,raw++) if (source.startsWith('\r\n',raw)) raw++
    return raw
  }
  return {start:offset(field.selectionStart),end:offset(field.selectionEnd)}
}
