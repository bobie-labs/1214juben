import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'
import { parseWrite, publicReceipt } from '../../apps/gateway/src/http/protocol.mjs'

const polishSource = fileURLToPath(new URL('../../apps/desktop/ui/board/polish.mjs', import.meta.url))

test('真实预览入口允许 UI 登记 handoff 并把记录回传', async t => {
  const calls=[]
  const record={ handoffId:randomUUID(), handoffRevision:1 }
  const agent={
    registerHandoff:async input=>{
      calls.push(input)
      return { ok:true, value:record }
    },
  }
  const host=await startPreview({ agent })
  t.after(()=>host.close())
  const project=randomUUID()
  const response=await fetch(host.origin+'/api/handoff', {
    method:'POST', headers:{ Origin:host.origin, 'Content-Type':'application/json', 'X-Studio-Request':'desktop' },
    body:JSON.stringify({ project, season:1, role:'arc-editor', authority:'arc-merge',
      allowedEpisodeRange:{start:1,end:100}, cardRefs:[], sessionId:'ui-arc',
      commission:'读取真实正文并合并跨集因果。', decisionRef:'ui-decision' }),
  })
  assert.equal(response.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].authority, 'arc-merge')
  assert.deepEqual(await response.json(), record)
})

test('UI 打磨提交登记三层 handoff 并把正式引用交给 goals', async () => {
  const source = await readFile(polishSource, 'utf8')
  assert.equal((source.match(/handoff\(\{/g) ?? []).length, 3)
  assert.match(source, /handoffRefs:Object\.fromEntries\(/)
  assert.match(source, /run\(request\)/)
})

test('真实 studioAgent 通过 handoff 入口持久化并递增交接回执', async t => {
  const shelf = createMemoryShelf()
  const journal = openJournal(':memory:')
  const agent = studioAgent({ shelf, journal, write:null })
  const host = await startPreview({ shelf, agent })
  t.after(async () => { await host.close(); journal.close() })
  const project = randomUUID()
  const handoffId = randomUUID()
  const headers = { origin:host.origin, 'content-type':'application/json', 'x-studio-request':'desktop' }
  const post = body => fetch(host.origin+'/api/handoff', {
    method:'POST', headers, body:JSON.stringify(body),
  })
  const base = { project, season:1, handoffId, role:'arc-editor', authority:'arc-merge',
    allowedEpisodeRange:{start:1,end:100}, cardRefs:[], sessionId:'ui-arc',
    commission:'读取真实正文并合并跨集因果。', decisionRef:'ui-decision-1' }
  const first = await post(base)
  assert.equal(first.status, 200)
  const firstRecord = await first.json()
  assert.equal(firstRecord.handoffId, handoffId)
  assert.equal(firstRecord.handoffRevision, 1)
  const second = await post({ ...base, decisionRef:'ui-decision-2' })
  assert.equal(second.status, 200)
  const latest = await second.json()
  assert.equal(latest.handoffRevision, 2)
  assert.equal((await agent.readHandoff({ project, season:1, handoffId, handoffRevision:1 })).ok, false)
  const current = await agent.readHandoff({ project, season:1, handoffId, handoffRevision:2 })
  assert.equal(current.ok, true)
  const request = parseWrite({ operation:randomUUID(), task:'polish', slot:'primary', direct:true,
    messages:[{role:'user',content:'已登记的改稿请求'}], maxTokens:100,
    authority:current.value.authority,
    inputBoundary:{ source:'handoff-cards', handoffId, handoffRevision:2 },
    outputBoundary:{ scope:'arc', start:1, end:100, kinds:['preview'] } })
  const receipt = publicReceipt({ status:'written', slot:'primary', requested:'offline-fixture',
    reported:'offline-fixture', usage:{input:1,output:1}, authority:request.authority,
    inputBoundary:request.inputBoundary, outputBoundary:request.outputBoundary })
  assert.equal(receipt.authority, 'arc-merge')
  assert.equal(receipt.inputBoundary.handoffRevision, 2)
})
