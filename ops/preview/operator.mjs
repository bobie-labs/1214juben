import { join } from 'node:path'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { testModeFromEnvironment } from '../../apps/gateway/src/usage/test-mode.mjs'

const [action,id,input,output,model] = process.argv.slice(2)
const dir = process.env.STUDIO_CREDITS_DIR
if (!dir || !process.stdout.isTTY) throw new Error('仅在本机交互终端设置积分目录后使用。')
const testMode = testModeFromEnvironment()
const ledger = openLedger(join(dir,'gateway.sqlite'), { testMode })
try {
  if (action==='issue') {
    console.log(ledger.issue(Number(id)||1,'operator'))
  } else if (action==='issue-test') {
    console.log(ledger.issueTest(Number(id),'operator'))
  } else if (action==='vouchers') console.table(ledger.vouchers())
  else if (action==='revoke' && id) console.log(ledger.revokeVoucher(id,'operator',input||'操作员撤销'))
  else if (action==='expire' && id) console.log(ledger.expireVoucher(id,'operator',input||'操作员失效'))
  else if (action==='adjust' && id && /^-?\d+$/.test(input||'')) {
    console.log(ledger.adjust(id,Number(input),'operator',output||'操作员调整'))
  }
  else if (action==='pending') console.table(ledger.pending())
  else if (action==='settle' && id && /^\d+$/.test(input) && /^\d+$/.test(output) && model) {
    ledger.reconcile(id,{input:Number(input),output:Number(output)},model)
    console.log('已核对这笔调用。')
  } else throw new Error(
    '选用 issue 档位、issue-test 额度、vouchers、revoke 兑换码编号、expire 兑换码编号、adjust 设备编号 增减量、'
    + 'pending 或 settle 原调用编号 输入量 输出量 供应商型号。')
} finally { ledger.close() }
