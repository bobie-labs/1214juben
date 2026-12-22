const labels = {
  premise:'故事前提',
  structure:'阶段',
  arc:'篇章',
  'episode-plan':'集纲',
}

export function planningLabel(kind) {
  return Object.hasOwn(labels, kind) ? labels[kind] : null
}

export function summaryDependency(turn, project, season) {
  return (turn?.dependencies ?? []).find(dep => dep?.target?.project === project &&
    dep.target.season === season && dep.target.document === 'summary')
}

export function candidateStatus(turn, { project, season, summaryRevision, mapRevision, mapOperation }) {
  if (!planningLabel(turn?.kind)) return null
  if (turn.state === 'running')
    return { adoptable:false, adopted:false, code:'not_written', reason:'正在构思候选。' }
  if (turn.state !== 'written')
    return { adoptable:false, adopted:false, code:'not_written',
      reason:turn.state === 'stopped' ? '已停止 · 保留片段' : '上次没有收全 · 保留片段' }
  if (mapOperation && turn.operation === mapOperation)
    return { adoptable:false, adopted:true, code:'adopted', reason:'已采用' }
  if (turn.base?.number !== mapRevision)
    return { adoptable:false, adopted:false, code:'edited', reason:'故事地图已有更新，这版候选仅供回看。' }
  const dep = summaryDependency(turn, project, season)
  if (dep && dep.revision?.number !== summaryRevision)
    return { adoptable:false, adopted:false, code:'stale_inputs', reason:'本季灵感总结已有更新，这版候选仅供回看。' }
  return { adoptable:true, adopted:false, reason:'' }
}
