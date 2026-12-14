import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const [repo,root,commit,...paths]=process.argv.slice(2)
const list=execFileSync('git',['-C',repo,'ls-tree','-rz',commit,'--',...paths],{encoding:'utf8',windowsHide:true})
const pending=new Map(list.split('\0').filter(Boolean).map(line=>{
  const [,sha,name]=/^100(?:644|755) blob (\w+)\t(.+)$/.exec(line)
  return [name,sha]
}))

function check(dir,base='') {
  if (!lstatSync(dir).isDirectory()) throw new Error('缺少目录')
  for (const item of readdirSync(dir,{withFileTypes:true})) {
    const key=base+item.name
    const file=join(dir,item.name)
    if (item.isDirectory()) check(file,key+'/')
    else if (!item.isFile()) throw new Error('版本中出现链接')
    else if (key!=='build.json' && key!=='studio-local.exe') {
      const bytes=readFileSync(file)
      const hash=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')
      if (pending.get(key)!==hash) throw new Error('版本中的文件有变化')
      pending.delete(key)
    }
  }
}

check(root)
if (pending.size) throw new Error('版本未完整取出')
