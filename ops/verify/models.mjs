import { openModels } from '../../apps/gateway/src/providers/chat.mjs'

const [slot, ...extra] = process.argv.slice(2)
if (process.env.CI || !['primary', 'backup'].includes(slot) || extra.length) {
  throw new Error('仅在获准的网关环境指定一条线路 primary 或 backup，实际请求一次')
}

const write = await openModels()
let text = ''
let chunks = 0
const result = await write({
  slot, maxTokens: 896, direct: true,
  messages: [{ role: 'user', content: '只写一句原创悬疑对白，必须逐字包含“71号”，内容是一张末班车票。25字以内，直接输出对白。' }],
}, delta => {
  chunks++
  text += delta
})

const matches = text.includes('71号')
console.log({
  slot, status: result.status, http: result.http,
  sameName: result.requested === result.reported,
  chunks, characters: [...text].length, matches, usage: result.usage,
})
if (result.status !== 'written' || !result.usage || !matches || chunks < 2) process.exitCode = 1
