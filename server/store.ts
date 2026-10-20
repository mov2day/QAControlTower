import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** What the orchestrator needs from persistence; implemented by the JSON and SQLite stores. */
export interface StateStore<T> {
  load(): Promise<T>
  get(): T
  update<R>(mutator: (state: T) => R): Promise<R>
}

/** Atomic JSON file store with a serialised write queue. */
export class Store<T> implements StateStore<T> {
  private state: T
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly seed: () => T,
  ) {
    this.state = seed()
  }

  async load(): Promise<T> {
    try {
      this.state = JSON.parse(await readFile(this.file, 'utf8')) as T
    } catch {
      this.state = this.seed()
      await this.save()
    }
    return this.get()
  }

  get(): T {
    return structuredClone(this.state)
  }

  /** Mutations are serialised so concurrent run events cannot interleave a save. */
  update<R>(mutator: (state: T) => R): Promise<R> {
    const next = this.queue.then(async () => {
      const result = mutator(this.state)
      await this.save()
      return result
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  /**
   * Persists state, tolerating the transient EPERM/EBUSY that Windows returns when a
   * file watcher or scanner briefly holds the destination. In-memory state is the
   * source of truth for a live run, so a failed persist is logged, never fatal.
   */
  private async save() {
    await mkdir(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.tmp`
    const payload = JSON.stringify(this.state, null, 2)

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await writeFile(temporary, payload, 'utf8')
        await rename(temporary, this.file)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error
        await delay(25 * 2 ** attempt)
      }
    }

    try {
      await writeFile(this.file, payload, 'utf8')
    } catch (error) {
      console.error('[store] could not persist state:', error)
    }
  }
}
