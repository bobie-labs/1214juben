export function preview(state, event) {
  if (!state.project || !state.operation || event.operation !== state.operation || event.project !== state.project) return state
  if (event.kind !== 'text' || typeof event.delta !== 'string') return state
  return { ...state, preview: state.preview + event.delta }
}
