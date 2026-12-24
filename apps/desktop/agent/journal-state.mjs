const runTransitions = {
  running: new Set(['running', 'written', 'stopped', 'interrupted', 'proposed',
    'incomplete', 'unverified', 'unfinished', 'truncated', 'empty', 'rejected',
    'inactive', 'exhausted', 'locked', 'provider_error', 'timeout']),
  written: new Set(['decided']),
}

function requireThat(valid) {
  if (!valid) throw new RangeError('会话记录与当前状态不一致')
}

export function runRecordTransition(from, to) {
  if (from === null || from === undefined) requireThat(to === 'running')
  else requireThat(Boolean(runTransitions[from]?.has(to)))
  return to
}

export function runRecordOutcome({ status, aborted = false, hasProposal = false, assembled = true } = {}) {
  let state = aborted ? 'stopped' : status
  if (state === 'proposed') {
    if (!hasProposal) state = 'incomplete'
  } else if (state === 'written' && assembled === false) {
    state = 'unverified'
  }
  return runRecordTransition('running', state)
}

export function recoveredRunState(state, { live = false } = {}) {
  requireThat(state === 'decided' || runTransitions.running.has(state))
  return state === 'running' && !live ? runRecordTransition('running', 'interrupted') : state
}