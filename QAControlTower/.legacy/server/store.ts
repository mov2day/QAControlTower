import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { State } from '../src/types.js'

export class Store {
  constructor(private readonly file: string, private state: State) {}

  async load(): Promise<State> {
    try { this.state = JSON.parse(await readFile(this.file, 'utf8')) as State } catch { await this.save() }
    return this.state
  }
  get(): State { return structuredClone(this.state) }
  async replace(state: State): Promise<State> { this.state = state; await this.save(); return this.get() }
  async update(mutator: (state: State) => void): Promise<State> { mutator(this.state); await this.save(); return this.get() }
  private async save() {
    await mkdir(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.tmp`
    await writeFile(temporary, JSON.stringify(this.state, null, 2), 'utf8')
    await rename(temporary, this.file)
  }
}
