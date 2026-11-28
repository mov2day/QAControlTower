/** Runs jobs that share a key one after another, so two of them never overlap. A failed job does not block the next. */
export function createSerializer() {
  const chains = new Map<string, Promise<unknown>>()
  return function serialize<T>(key: string, job: () => Promise<T>): Promise<T> {
    const run = (chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(job)
    chains.set(key, run)
    void run
      .catch(() => undefined)
      .then(() => {
        if (chains.get(key) === run) chains.delete(key)
      })
    return run
  }
}
