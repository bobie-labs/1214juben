// AG-UI events. SSE id is the local frame number, not a document revision.
export function eventsFor({ operation, project, season, kind }, send) {
  let sequence = 0
  let opened = false
  const run = { threadId:project + '/' + season, runId:operation }
  let messageId = operation
  const emit = (type, fields) => send({ type, ...fields }, ++sequence)
  return {
    start: () => emit('RUN_STARTED', run),
    append(delta) {
      if (!delta) return
      if (!opened) {
        emit('TEXT_MESSAGE_START', { messageId, role:'assistant' })
        opened = true
      }
      emit('TEXT_MESSAGE_CONTENT', { messageId, delta })
    },
    second() {
      if (!opened || messageId!==operation) throw new RangeError('第一版还未写完。')
      emit('TEXT_MESSAGE_END',{messageId})
      opened=false
      messageId=operation+'/2'
    },
    end(state, outcome = {}) {
      if (opened) emit('TEXT_MESSAGE_END', { messageId })
      if (state === 'written' || state === 'proposed') {
        if (state === 'proposed') {
          if (!outcome.proposal || !outcome.draftOperation) {
            emit('RUN_ERROR', { code:'incomplete', message:'本次没有完整写完，请回看已保存的片段。' })
            return
          }
          emit('RUN_FINISHED', { ...run, proposal:{ episode:outcome.proposal.episode,
            destination:outcome.proposal.destination }, draftOperation:outcome.draftOperation,
          ...(outcome.replay === true ? { replay:true } : {}) })
          return
        }
        emit('RUN_FINISHED',
          kind === 'review' && !opened ? { ...run, result:{ changed:false } } : run)
      }
      else emit('RUN_ERROR', { code:state, message:'本次没有完整写完，请回看已保存的片段。' })
    },
  }
}
