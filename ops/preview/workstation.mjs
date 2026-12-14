import { createServer, createConnection } from 'node:net'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { openShelf } from './shelf.mjs'
import { startPreview } from './host.mjs'
import { openAssistant } from './assistant.mjs'

// The second launch can only ask the first to open its own window.
// Neither paths nor an HTTP address pass through this channel.
async function claim(base, wake) {
  const key = createHash('sha256').update(base.toLowerCase()).digest('hex').slice(0,32)
  const pipe = process.platform==='win32' ? '\\\\.\\pipe\\studio-'+key : join(base,'studio.sock')
  const server = createServer(peer=>{
    peer.on('error',()=>peer.destroy())
    peer.end('ok')
    wake()
  })
  try {
    server.listen(pipe)
    await once(server,'listening')
    return server
  } catch (e) {
    if(e.code!=='EADDRINUSE') throw e
    const peer = createConnection(pipe)
    peer.setTimeout(4000,()=>peer.destroy(new Error('原有窗口未响应')))
    try {
      const [data]=await once(peer,'data')
      if (data.toString()!=='ok') throw new Error('未能确认现有窗口')
    } finally { peer.destroy() }
  }
}

export async function workstation({folder, bin, research, show}) {
  await mkdir(folder,{recursive:true})
  const base=await realpath(folder)
  const screen=join(base,'窗口')
  const books=join(base,'作品')
  const identity=join(base,'设备')
  let preview, assistant, lock
  let open=0, closed=false
  const exit=Promise.withResolvers()
  async function stop(error) {
    if (closed) return
    closed=true
    try {
      await preview?.close()
      await assistant?.close()
    } catch (closeError) {
      error ??= closeError
    } finally {
      lock?.close()
    }
    if (error) exit.reject(error)
    else exit.resolve()
  }
  async function display() {
    if (!preview || closed) return
    open++
    try {
      await show(preview.origin,screen)
      await assistant.agent.goals.wait()
    } catch (e) {
      if (open===1) await stop(e)
      else console.warn('无法再打开窗口，保留现有会话。',e.code ?? e.name)
    } finally {
      open--
      if (open===0) await stop()
    }
  }
  lock=await claim(base,display)
  if (!lock) return {existing:true}
  try {
    for(const path of [screen,books,identity]) await mkdir(path,{recursive:true})
    const shelf=await openShelf(bin,books)
    assistant=await openAssistant(shelf,books,research,identity)
    preview=await startPreview({shelf,agent:assistant.agent,credits:assistant.credits})
    display()
    return {existing:false,finished:exit.promise,stop}
  } catch (e) {
    await stop()
    await exit.promise
    throw e
  }
}
