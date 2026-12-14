export function download(name,content,type) {
  const file=new Blob([content],{type:type+';charset=utf-8'})
  const url=URL.createObjectURL(file)
  const button=document.createElement('a')
  button.download=name
  button.href=url
  button.click()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}
