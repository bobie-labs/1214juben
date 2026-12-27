// The model configuration is read once when a workstation host starts, so every
// host in a journey needs its own scope. The previous value is restored even
// when the host finishes with an error, otherwise the next host inherits a
// stale path and shows the wrong author-visible state.
export function modelsScope(file) {
  const previous = process.env.STUDIO_MODELS_FILE
  process.env.STUDIO_MODELS_FILE = file
  const restore = () => {
    if (previous === undefined) delete process.env.STUDIO_MODELS_FILE
    else process.env.STUDIO_MODELS_FILE = previous
  }
  return {
    restore,
    async finish(host) {
      try {
        if (host?.finished) await host.finished
      } finally {
        restore()
      }
    },
  }
}
