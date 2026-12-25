export function bindDevice(ledger, owner, provider) {
  function balance() {
    return ledger.status(owner)
  }
  function redeem(code) {
    return ledger.redeem(owner, code)
  }
  async function write(request, onText) {
    const { operation, slot = 'primary', task, signal } = request
    if (signal?.aborted) return { status:'stopped' }
    const attempt = ledger.begin(owner, operation, slot, task)
    if (!attempt.send) return { status:attempt.state==='inactive' || attempt.state==='exhausted' || attempt.state==='rejected'
      ? attempt.state : 'locked', notSent:true }
    let result
    try {
      result = await provider(request, onText)
    } finally {
      if (result?.billable===false)
        ledger.reject(owner,operation,result?.reported ?? result?.requested)
      else
        ledger.finish(owner,operation,result?.usage,result?.reported ?? result?.requested)
    }
    return result
  }
  return { balance, redeem, taskUsage:task=>ledger.taskUsage(owner,task), write:provider ? write : undefined }
}
