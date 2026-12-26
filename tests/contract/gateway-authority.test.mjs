import test from 'node:test'
import assert from 'node:assert/strict'
import { parseWrite, publicReceipt } from '../../apps/gateway/src/http/protocol.mjs'

test('运行时 authority 与输入输出边界贯通网关请求和回执', () => {
  const request = parseWrite({
    operation:'authority-check', task:'goal-check', slot:'primary', direct:true,
    messages:[{ role:'user', content:'测试边界' }], maxTokens:100,
    authority:'arc-merge',
    inputBoundary:{ source:'goal-selected-material', callerPrompt:true },
    outputBoundary:{ scope:'batch', start:1, end:8, kinds:['preview'] },
  })
  assert.equal(request.authority, 'arc-merge')
  assert.deepEqual(request.inputBoundary, { source:'goal-selected-material', callerPrompt:true })
  assert.deepEqual(request.outputBoundary, { scope:'batch', start:1, end:8, kinds:['preview'] })
  const receipt = publicReceipt({
    status:'written', slot:'primary', requested:'deepseek-test', reported:'deepseek-test',
    usage:{ input:1, output:2 }, authority:request.authority,
    inputBoundary:request.inputBoundary, outputBoundary:request.outputBoundary,
  })
  assert.equal(receipt.authority, 'arc-merge')
  assert.deepEqual(receipt.outputBoundary, request.outputBoundary)
})
