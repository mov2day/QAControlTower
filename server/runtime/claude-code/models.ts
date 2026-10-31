/**
 * Which Claude model a stage runs on. Aliases (`sonnet`, `opus`, ...) are resolved by Claude Code from the
 * person's environment and settings, which once moved a stage to another vendor's model (adapters-scoping.md
 * §14.1), so Tower-driven runs take full model ids only and check the model that answered.
 */

/** Full ids offered for Claude Code bindings. A binding may name another full id; aliases are refused. */
export const CLAUDE_MODELS: { id: string; name: string }[] = [
  { id: 'claude-fable-5-1', name: 'Claude Fable 5.1' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
]

/** `claude-` followed by a family and at least one version number, e.g. `claude-sonnet-5-5`. */
export function isFullModelId(id: string): boolean {
  return /^claude-[a-z]+(?:-[a-z0-9.]+)*-\d[a-z0-9.-]*$/.test(id) && !id.includes('[')
}

export function modelProblem(model: string | null | undefined, who: string): string | null {
  if (!model) {
    return `${who} has no model. Claude Code stages need a full model id (for example claude-sonnet-5-5), so the model that runs cannot be changed by the machine's settings.`
  }
  if (!isFullModelId(model)) {
    return `${who} names "${model}", which is not a full Claude model id. Aliases are resolved from the machine's settings and can point at another model; name a full id such as claude-sonnet-5-5.`
  }
  return null
}

/** Null when every main-thread reply came from the bound model; otherwise why the stage must fail. */
export function effectiveModelProblem(bound: string, ran: string[]): string | null {
  const others = [...new Set(ran)].filter((model) => model !== bound)
  if (others.length === 0) return null
  return `The stage was bound to ${bound} but ran on ${others.join(', ')}.`
}
