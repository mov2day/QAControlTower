import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { trimAuditWindow } from './audit.js'

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** What the orchestrator needs from persistence; implemented by the JSON and SQLite stores. */
export interface StateStore<T> {
  load(): Promise<T>
  get(): T
  /**
   * Runs a selector on the live state without copying it, for hot read paths. The selector must not
   * change the state or keep a reference to it; copy whatever outlives the call.
   */
  read<R>(selector: (state: Readonly<T>) => R): R
  /** Applies a mutation. A failed write is logged and the in-memory state stays authoritative. */
  update<R>(mutator: (state: T) => R): Promise<R>
  /**
   * Applies a mutation and resolves only once it is durably stored. If the mutator or the write
   * fails, the in-memory state is restored and the call rejects, so callers can refuse to act.
   * `alongside` writes to other tables in the same transaction (SQLite only); if it throws,
   * nothing is stored.
   */
  commit<R>(mutator: (state: T) => R, alongside?: () => void): Promise<R>
  /** Storage health, surfaced to operators; a degraded store has failed a recent write. */
  health(): StorageHealth
}

export interface StorageHealth {
  durable: boolean
  degraded: boolean
  lastError: string | null
  lastErrorAt: string | null
}

/** Thrown when a mutation could not be made durable; nothing was applied. */
export class StorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StorageError'
  }
}

/** Atomic JSON file store with a serialised write queue. */
export class Store<T> implements StateStore<T> {
  private state: T
  private queue: Promise<unknown> = Promise.resolve()
  private lastError: { message: string; at: string } | null = null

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

  read<R>(selector: (state: Readonly<T>) => R): R {
    return selector(this.state)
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

  commit<R>(mutator: (state: T) => R, alongside?: () => void): Promise<R> {
    if (alongside) {
      return Promise.reject(
        new StorageError('This operation needs the SQLite store; run `pnpm migrate:sqlite`.'),
      )
    }
    const next = this.queue.then(async () => {
      const before = structuredClone(this.state)
      let result: R
      try {
        result = mutator(this.state)
      } catch (error) {
        this.state = before
        throw error
      }
      try {
        await this.save(true)
      } catch (error) {
        this.state = before
        const message = error instanceof Error ? error.message : String(error)
        this.lastError = { message, at: new Date().toISOString() }
        throw new StorageError(`State could not be saved: ${message}`)
      }
      this.lastError = null
      return result
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  health(): StorageHealth {
    return {
      durable: true,
      degraded: this.lastError !== null,
      lastError: this.lastError?.message ?? null,
      lastErrorAt: this.lastError?.at ?? null,
    }
  }

  /**
   * Persists state, tolerating the transient EPERM/EBUSY that Windows returns when a
   * file watcher or scanner briefly holds the destination. In-memory state is the
   * source of truth for a live run, so a failed persist is logged, never fatal.
   */
  private async save(strict = false) {
    await this.write(strict)
    // Only the recent window stays in memory (JSON mode keeps no older audit history).
    const candidate = this.state as unknown as { audit?: unknown[] }
    if (Array.isArray(candidate.audit)) trimAuditWindow(candidate as Parameters<typeof trimAuditWindow>[0])
  }

  private async write(strict = false) {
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
      if (strict) throw error
      console.error('[store] could not persist state:', error)
    }
  }
}
