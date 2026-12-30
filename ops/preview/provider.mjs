// The writing preview uses the configured provider directly.
// Product usage is returned by the provider adapter, without a local ledger.
export function connectProvider(provider) {
  if (!provider) return {}
  return {
    write: provider,
    taskUsage: async () => null,
    close() {},
  }
}
