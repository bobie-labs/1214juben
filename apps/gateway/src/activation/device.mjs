// 设备会话：服务端视角。未激活或已停用时，付费动作在出站前拒绝，不发模型调用。
export function bindDevice(ledger, owner, provider) {
  function balance() {
    return ledger.balance(owner)
  }
  function activation() {
    return { activation: ledger.activation(owner), balance: ledger.balance(owner) }
  }
  function redeem(code, request) {
    return ledger.redeem(owner, code, request)
  }
  function challenge(scope) {
    return ledger.issueChallenge(owner, scope)
  }
  async function write(request, onText) {
    const { operation, slot = 'primary', task, signal } = request
    if (signal?.aborted) return { status:'stopped' }
    if (ledger.activation(owner).state !== 'active') return { status:'inactive', notSent:true }
    ledger.verifyChallenge(owner, request.challenge, operation, ledger.deviceKey(owner))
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
        reported:result.reported, http:result.http, proposal:result.proposal,
        authority:result.authority, inputBoundary:result.inputBoundary, outputBoundary:result.outputBoundary } : null
      if (result?.billable===false)
        ledger.reject(owner,operation,result?.reported ?? result?.requested,details)
      else
        ledger.finish(owner,operation,result?.usage,result?.reported ?? result?.requested,details)
    }
    return countedUsage(result)
  }
  return {
    balance,
    activation,
    redeem,
    challenge,
    taskUsage:task=>ledger.taskUsage(owner,task),
    write:provider ? write : undefined,
  }
}

// 回执里的用量按计费口径呈现：缓存命中不计费，只给未命中输入与输出。
function countedUsage(result) {
  const usage = result?.usage
  if (!usage || !Number.isSafeInteger(usage.input)) return result
  const cache = Number.isSafeInteger(usage.cache) ? usage.cache : 0
  return { ...result, usage: { input: usage.input - cache, output: usage.output } }
}
