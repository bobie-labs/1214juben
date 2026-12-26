import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { startPreview } from '../../ops/preview/host.mjs'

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
