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
    end(state, result) {
      if (opened) emit('TEXT_MESSAGE_END', { messageId })
      if (state === 'written' || state === 'proposed') {
        const fields = result !== undefined ? { ...run, result }
          : kind === 'review' && !opened ? { ...run, result:{ changed:false } } : run
        emit('RUN_FINISHED', fields)
      }
      else emit('RUN_ERROR', { code:state, message:'本次没有完整写完，请回看已保存的片段。' })
    },
  }
}
