// Fixed declaration measured in #125. Callers may opt in, never supply their own tools.
export const EPISODE_DRAFT_TOOL = {
  type: 'function',
  function: {
    name: 'draft_episode',
    description: '本季单集动笔委托。稿纸会收到作者本次的原话。',
    parameters: {
      type: 'object',
      properties: {
        episode: {
          anyOf: [{ type: 'integer' }, { type: 'string', enum: ['next'] }],
          description: '作者指定第几集就填本季集号。明确要写下一集就填 next，由稿纸确定集号。',
        },
        destination: {
          type: 'string',
          enum: ['sample', 'paper'],
          description: 'sample 先给作者看，等作者决定采用。paper 按明确委托直接填进空白稿纸。',
        },
      },
      required: ['episode', 'destination'],
      additionalProperties: false,
    },
  },
}

const episodeMax = 4294967295

// Accept only the ticket's exact {episode, destination} shape; never pass extra fields through.
export function readEpisodeProposal(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== 2 || !Object.hasOwn(value, 'episode') || !Object.hasOwn(value, 'destination')) return null
  const { episode, destination } = value
  if (episode !== 'next' && (!Number.isInteger(episode) || episode < 1 || episode > episodeMax)) return null
  if (destination !== 'sample' && destination !== 'paper') return null
  return { episode, destination }
}
