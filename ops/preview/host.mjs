import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { serveAssistant } from './assistant.mjs'
import { serveCredits } from './credits.mjs'
import { GatewayRejection, GatewayUnavailable } from './gateway-client.mjs'
import { openAuthorFlow } from '../../apps/desktop/agent/author-flow.mjs'

const creditsOffline = '积分服务暂时无法响应，本机稿件仍可读写。请稍后再试。'

const ui = fileURLToPath(new URL('../../apps/desktop/ui/', import.meta.url))
const types = { '.mjs':'text/javascript', '.css':'text/css', '.html':'text/html' }

function reply(res, status, data, type = 'application/json') {
  if (res.destroyed) return
  res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' })
  res.end(type === 'application/json' ? JSON.stringify(data) : data)
}

async function asset(req, res, roots) {
  const path = req.url === '/' ? '/index.html' : req.url
  const shared = path.startsWith('/planning/')
  if (shared && !/^\/planning\/[a-z-]+-core\.mjs$/.test(path)) return reply(res, 404, {})
  const root = shared ? roots.planning : roots.ui
  const type = types[extname(path)]
  if (type && /^\/(?:[a-z-]+\/)*[a-z-]+\.(html|mjs|css)$/.test(path)) {
    try {
      const file = await realpath(join(root, shared ? path.slice('/planning/'.length) : path))
      if (file.startsWith(root + sep)) return reply(res, 200, await readFile(file), type)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  reply(res, 404, {})
}

async function receive(req) {
  const parts = []
  // A full archive plus the new title travels only between this device and its shelf.
  const limit = (req.url==='/api/shelf' ? 65 : 4) * 1024 ** 2
  let size = 0
  for await (const part of req) {
    size += part.length
    if (size > limit) throw new RangeError()
    parts.push(part)
  }
  const value = JSON.parse(Buffer.concat(parts))
  if (size > 4 * 1024 ** 2 && !['inspect_backup','import_copy','import_drafts'].includes(value?.action)) throw new RangeError()
  return value
}

export async function startPreview({ shelf, agent, credits }) {
  const root = await realpath(ui)
  const roots = { ui:root, planning:join(root, '..', 'planning') }
  const offlineSave = agent ? null : openAuthorFlow({ shelf }).save
  let host
  async function route(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
    if (req.headers.host !== host) return reply(res, 403, {})
    if (req.method === 'GET') return asset(req, res, roots)
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + host ||
        req.headers['x-studio-request'] !== 'desktop' ||
        req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(res, 403, {})
    if (!['/api/shelf','/api/save','/api/room','/api/write','/api/accept','/api/credits','/api/memory','/api/goal','/api/handoff','/api/linked','/api/comparison','/api/research'].includes(req.url)) return reply(res, 404, {})
    let request
    try {
      request = await receive(req)
    } catch (e) {
      return reply(res, e instanceof RangeError ? 413 : 400, { message:'无法读取提交内容，当前文字已留在页面。' })
    }
    if (req.url === '/api/credits') {
      try { return reply(res,200,await serveCredits(credits,request)) }
      catch (error) {
        if (error instanceof RangeError || error instanceof GatewayRejection) {
          return reply(res,409,{ message:error.message })
        }
        console.error('Credits request failed', error.code ?? error.name)
        return reply(res,503,{ message:creditsOffline })
      }
    }
    if (req.url !== '/api/shelf') return serveAssistant(req.url, request, agent, res, reply, offlineSave)
    if (request?.action==='revise') return reply(res,403,{message:'请从相应的提议里确认改动。'})
    if (['save','restore'].includes(request?.action)) return reply(res,403,{message:'正式保存或恢复请从保存入口核对。'})
    const { ok, value } = await shelf(request)
    reply(res, ok ? 200 : 409, value)
  }
  const active = new Set()
  const server = createServer((req, res) => {
    const job = route(req, res).catch(error => {
      if (error instanceof GatewayUnavailable) {
        console.error('Gateway request failed', error.code ?? error.name)
        if (!res.headersSent) reply(res, 503, { message:creditsOffline })
        else res.destroy()
        return
      }
      console.error('Preview request failed', error.code ?? error.name)
      if (!res.headersSent) reply(res, 503, { message:'作品库暂时无法响应。请保留文字，重新连接后核对。' })
      else res.destroy()
    }).finally(()=>active.delete(job))
    active.add(job)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  host = '127.0.0.1:' + server.address().port
  return {
    origin: 'http://' + host,
    async close() {
      await new Promise(resolve => {
        server.close(resolve)
        server.closeAllConnections()
      })
      // A disconnected writer can still be recording its partial response and usage.
      await Promise.all(active)
    },
  }
}
