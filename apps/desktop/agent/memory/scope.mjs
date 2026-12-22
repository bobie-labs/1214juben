export function recentEpisodeStart(episode = 1) {
  return Math.max(1, episode - 3)
}
