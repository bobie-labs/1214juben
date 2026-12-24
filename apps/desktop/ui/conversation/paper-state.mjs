import { writingCandidateStatus } from '../../planning/author-flow-core.mjs'

export function candidateView(turn, page) {
  const body = typeof turn?.body === 'string' ? turn.body : ''
  const applied = Boolean(turn?.operation && turn.operation === page?.receipt?.operation)
  const ready = Boolean(turn && turn.kind !== 'discuss' && body && !applied)
  const findings = turn?.meta?.findings?.length ?? 0
  const tail = turn?.state === 'unverified' ? '建议没有对上原文，保留原稿'
    : turn?.kind === 'review' && turn?.state === 'truncated' ? '审稿回复被截断，保留原稿'
    : turn?.state === 'written' && turn?.kind === 'review' && !body
      ? (findings ? '已对照原文，有 ' + findings + ' 处待你看' : '这次没有可核实的改动建议')
    : turn?.state === 'written' ? applied ? '已保存' : turn.kind === 'discuss' ? '讨论' : '候选稿'
    : turn?.state === 'stopped' ? '已停止 · 保留片段'
    : turn?.state === 'running' ? '正在写' : '未写完 · 未替换原稿'
  const state = turn?.state === 'unverified' ? 'unverified'
    : turn?.kind === 'review' && (turn.state !== 'written' || !body) ? 'review'
    : turn?.state === 'written' ? applied ? 'saved' : turn.kind === 'discuss' ? 'discussion' : 'candidate'
    : turn?.state === 'running' ? 'running' : 'partial'
  const adoptable = writingCandidateStatus(turn, page)?.adoptable === true
  const title = turn?.state === 'written'
    ? applied ? '已保存' : turn.kind === 'discuss' ? '讨论' : '草稿 · 未采用'
    : '保留的片段 · 未保存'
  return { state, tail, ready, adoptable, title }
}
