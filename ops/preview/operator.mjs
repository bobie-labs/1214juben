import { join } from 'node:path'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'

const [action,id,input,output,model] = process.argv.slice(2)
const dir = process.env.STUDIO_CREDITS_DIR
if (!dir || !process.stdout.isTTY) throw new Error('仅在本机交互终端设置积分目录后使用。')
const ledger = openLedger(join(dir,'gateway.sqlite'))
try {
  if (action==='issue') console.log(ledger.issue())
  else if (action==='pending') console.table(ledger.pending())
  else if (action==='settle' && id && /^\d+$/.test(input) && /^\d+$/.test(output) && model) {
    ledger.reconcile(id,{input:Number(input),output:Number(output)},model)
    console.log('已核对这笔调用。')
  } else throw new Error('选用 issue、pending 或 settle 原调用编号 输入量 输出量 供应商型号。')
} finally { ledger.close() }
