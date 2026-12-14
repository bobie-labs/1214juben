import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, sep } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { workstation } from './workstation.mjs'

function engine() {
  for (const folder of [process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean)) {
    for (const name of ['Microsoft/Edge/Application/msedge.exe','Google/Chrome/Application/chrome.exe']) {
      const exe=join(folder,name)
      if (existsSync(exe)) return exe
    }
  }
  throw new Error('需要 Microsoft Edge 或 Chrome')
}

async function show(origin,profile) {
  const env={}
  for (const key of ['SystemRoot','PATH','WINDIR','LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP',
    'ProgramData','ProgramFiles','ProgramFiles(x86)','SystemDrive','COMSPEC','USERDOMAIN','USERNAME']) {
    if (process.env[key]) env[key]=process.env[key]
  }
  const child=spawn(engine(),['--app='+origin,'--user-data-dir='+profile,'--no-first-run',
    '--disable-background-mode','--no-default-browser-check','--disable-sync','--disable-extensions'],{
    stdio:'ignore',env,
  })
  const [code]=await once(child,'exit')
  if (code!==0) throw new Error('窗口已意外退出')
}

const root=fileURLToPath(new URL('../../',import.meta.url))
const manifest=JSON.parse(await readFile(join(root,'build.json'),'utf8'))
const bin=join(root,'studio-local.exe')
if (!/^[a-f0-9]{40}$/.test(manifest.commit) || !root.endsWith(manifest.commit+sep) ||
    createHash('sha256').update(await readFile(bin)).digest('hex')!==manifest.sha256) {
  throw new Error('本机作品库与受验版本不符')
}
const account=dirname(dirname(root))
const settings=JSON.parse(await readFile(join(account,'workshop.json'),'utf8'))
if (settings.models) process.env.STUDIO_MODELS_FILE=settings.models
else delete process.env.STUDIO_MODELS_FILE
const workshop=await workstation({folder:join(account,'工坊资料'),bin,research:settings.research,show})
if (!workshop.existing) await workshop.finished
