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
    if (!attempt.send) {
      if (attempt.receipt) return { ...attempt.receipt, replayed: true }
      return { status:attempt.state==='inactive' || attempt.state==='exhausted' || attempt.state==='rejected'
        ? attempt.state : 'locked', notSent:true }
    }
    let result
    try {
      result = await provider(request, onText)
    } finally {
      const details = result ? { status:result.status, requested:result.requested,
        reported:result.reported, http:result.http, proposal:result.proposal } : null
      if (result?.billable===false)
        ledger.reject(owner,operation,result?.reported ?? result?.requested,details)
      else
        ledger.finish(owner,operation,result?.usage,result?.reported ?? result?.requested,details)
    }
    return result
  }
  return { balance, redeem, taskUsage:task=>ledger.taskUsage(owner,task), write:provider ? write : undefined }
}
