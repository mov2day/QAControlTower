import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface ManagedProcess {
  pid: number
  port: number
  repositoryPath: string
  startedAt: string
}

/** Finds the process listening on a port: the real server, not the shell that launched it. */
export async function listenerPid(port: number): Promise<number | null> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true })
      for (const line of stdout.split(/\r?\n/)) {
        const [, local, foreign, , pid] = line.trim().split(/\s+/)
        // The state column is localised; a wildcard foreign address marks a listener in any locale.
        const listening = foreign === '0.0.0.0:0' || foreign === '[::]:0'
        if (listening && local?.endsWith(`:${port}`)) return Number(pid)
      }
      return null
    }
    const { stdout } = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])
    const pid = Number(stdout.trim().split(/\s+/)[0])
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

/** Guards against PID reuse: only a live process whose image is OpenCode is ever killed. */
export async function isOpenCode(pid: number): Promise<boolean> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        windowsHide: true,
      })
      return /^"opencode(\.exe)?"/i.test(stdout.trim())
    }
    const { stdout } = await run('ps', ['-p', String(pid), '-o', 'comm='])
    return /opencode/i.test(stdout)
  } catch {
    return false
  }
}

async function kill(pid: number) {
  if (process.platform === 'win32') {
    await run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }).catch(() => undefined)
    return
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // already gone
  }
}

/**
 * Persists the OpenCode servers this Tower started, so a Tower that was killed without
 * running its shutdown handlers can reap them on its next start.
 */
export class ProcessRegistry {
  private entries: ManagedProcess[] = []
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string) {}

  private persist() {
    const snapshot = JSON.stringify(this.entries, null, 2)
    this.queue = this.queue
      .then(async () => {
        await mkdir(dirname(this.file), { recursive: true })
        await writeFile(this.file, snapshot, 'utf8')
      })
      .catch((error) => console.error('[registry] could not persist:', error))
    return this.queue
  }

  add(entry: ManagedProcess) {
    this.entries = [...this.entries.filter((item) => item.pid !== entry.pid), entry]
    return this.persist()
  }

  remove(pid: number) {
    this.entries = this.entries.filter((item) => item.pid !== pid)
    return this.persist()
  }

  /** Kills servers left behind by a previous Tower process. Returns what was reaped. */
  async reapStale(): Promise<ManagedProcess[]> {
    let recorded: ManagedProcess[] = []
    try {
      recorded = JSON.parse(await readFile(this.file, 'utf8')) as ManagedProcess[]
    } catch {
      return []
    }
    const reaped: ManagedProcess[] = []
    for (const entry of recorded) {
      if (!Number.isInteger(entry.pid) || entry.pid <= 0) continue
      if (!(await isOpenCode(entry.pid))) continue
      await kill(entry.pid)
      reaped.push(entry)
    }
    this.entries = []
    await this.persist()
    return reaped
  }
}
