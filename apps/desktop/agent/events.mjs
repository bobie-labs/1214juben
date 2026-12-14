// AG-UI events. SSE id is the local frame number, not a document revision.
export function eventsFor({ operation, project, season, kind }, send) {
  let sequence = 0
  let opened = false
  const run = { threadId:project + '/' + season, runId:operation }
  const messageId = operation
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
    end(state) {
      if (opened) emit('TEXT_MESSAGE_END', { messageId })
      if (state === 'written') emit('RUN_FINISHED',
        kind === 'review' && !opened ? { ...run, result:{ changed:false } } : run)
      else emit('RUN_ERROR', { code:state, message:'本次没有完整写完，请回看已保存的片段。' })
    },
  }
}
