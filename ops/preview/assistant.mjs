import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { linkDesk } from '../../apps/desktop/agent/goals/linked.mjs'
import { openModels } from '../../apps/gateway/src/providers/chat.mjs'
import { RouteConfigError } from '../../apps/gateway/src/providers/routes.mjs'
import { testModeFromEnvironment } from '../../apps/gateway/src/usage/test-mode.mjs'
import { openArchive } from '../../apps/research/adapters/archive.mjs'
import { dailyDesk } from '../../apps/research/analysis/desk.mjs'
import { selectMethods } from '../../apps/research/knowledge/select.mjs'
import { connectCredits, connectGateway } from './credits.mjs'
import { assertIndependentDirectories } from './options.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'

// Development only. The browser receives neither key material nor the operator's paths.
export async function openAssistant(shelf, root, researchDir, creditDir, gateway) {
  let provider, offline, credits
  if (gateway) {
    if (creditDir || process.env.STUDIO_MODELS_FILE || process.env.STUDIO_CREDITS_DIR) {
      throw new Error('独立网关不能与进程内模型或积分目录同时配置。')
    }
    assertIndependentDirectories(gateway.device, root)
    await mkdir(gateway.device, { recursive: true })
    credits = connectGateway(gateway)
  } else {
    if (creditDir === undefined) creditDir = process.env.STUDIO_CREDITS_DIR
    const testMode = testModeFromEnvironment()
    if (testMode && process.env.STUDIO_MODELS_FILE) throw new Error('测试模式不读取真实模型配置。')
    if (process.env.STUDIO_MODELS_FILE) {
      try { provider = await openModels() }
      catch (error) {
        if (!(error instanceof RouteConfigError)) throw error
        offline = '模型配置不可用。你可以先手写，核对配置后重开工坊。'
        console.warn(offline)
      }
    }
    credits = connectCredits(creditDir, provider)
  }
  let archive
  if (researchDir) {
    try { archive=openArchive(researchDir) }
    catch (error) {
      if (!['ERR_SQLITE_ERROR','EACCES','ENOTDIR','EPERM','EROFS'].includes(error.code)) throw error
      console.warn('市场资料库暂时打不开，保留本机创作。',error.code)
    }
  }
  const journal = openJournal(join(root, 'conversation.sqlite'))
  const index = openIndex(join(root,'story-index.sqlite'),shelf)
  const memory = storyMemory(index,credits.write)
  const desk=archive && dailyDesk(archive)
  const agent = studioAgent({ shelf, journal, write:credits.write, memory, methods:selectMethods,
    research:desk?.sample, taskUsage:credits.taskUsage })
  agent.desk=desk
  agent.linked=linkDesk({shelf,journal,credits})
  agent.goals = openGoals({file:join(root,'writing-plans.sqlite'), journal, agent, shelf, credits, memory})
  agent.offline = offline
  return { agent, credits, async close() {
    await agent.goals.close()
    journal.close()
    index.close()
    await desk?.close()
    archive?.close()
    credits.close?.()
  } }
}

export async function serveAssistant(path, request, agent, res, reply, offlineSave = null) {
  try {
    if (path === '/api/research') {
      if (!agent?.desk) return reply(res,200,{ problem:'市场资料未连接。仍可继续创作。' })
      if (request?.refresh===true) agent.desk.update(true)
      return reply(res,200,agent.desk.view())
    }
    if (path === '/api/room') {
      if (!agent) return reply(res,200,{ enabled:false, turns:[] })
      return reply(res,200,{ ...(await agent.room(request)), offline:agent.offline })
    }
    if (path === '/api/save') {
      const save = agent?.save ?? offlineSave
      if (typeof save !== 'function') return reply(res,409,{ message:'当前没有连接作品保存入口，请重新打开作品核对。' })
      const result = await save(request)
      return reply(res,result.ok ? 200 : 409,result.value)
    }
    if (path === '/api/handoff') {
      if (typeof agent?.registerHandoff !== 'function') return reply(res,409,{message:'当前没有连接交接入口。'})
      const result = await agent.registerHandoff(request)
      return reply(res,result.ok ? 200 : 409,result.ok ? result.value : result)
    }
    // Home progress is read-only; an offline preview has no plans and must not enable goal commands.
    if (path === '/api/goal' && request?.action === 'progress' && !agent?.goals) return reply(res,200,[])
    if (!agent) return reply(res,409,{ message:'当前可以手写，暂未连接编剧。' })
    if (path === '/api/comparison') return reply(res,200,await agent.comparison(request))
    if (path === '/api/goal') {
      if (!agent.goals) return reply(res,409,{message:'这次未连接连续写作。'})
      return reply(res,200,await agent.goals.execute(request))
    }
    if (path === '/api/accept') {
      const result = await agent.accept(request)
      return reply(res,result.ok ? 200 : 409,result.value)
    }
    const stop = new AbortController()
    res.once('close', () => { if (!res.writableEnded) stop.abort() })
    if (path === '/api/linked') {
      if (!agent.linked) return reply(res,409,{message:'联动改稿未连接。'})
      return reply(res,200,await agent.linked(request,stop.signal))
    }
    if (path === '/api/memory') return reply(res,200,await agent.remember(request,stop.signal))
    await agent.run(request,(event,sequence) => {
      if (!res.headersSent) res.writeHead(200, { 'Content-Type':'text/event-stream; charset=utf-8' })
      res.write(`id: ${sequence}\ndata: ${JSON.stringify(event)}\n\n`)
    },stop.signal)
    res.end()
  } catch (error) {
    if (res.headersSent) return res.end()
    if (!(error instanceof RangeError)) throw error
    reply(res,409,{ message:['/api/goal','/api/linked','/api/comparison','/api/memory','/api/save'].includes(path) ? error.message : '这部作品有新的内容。请重新打开，核对后再继续。' })
  }
}
