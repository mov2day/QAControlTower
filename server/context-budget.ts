import type { ContextStats, Stage } from '../src/types.js'

/**
 * What each stage is sent from the stages before it. Sending every earlier output in full to every later
 * stage made prompts grow with the pipeline: Verify was handed the whole Research report it never needs.
 * `full` inputs are the ones a stage acts on; `digest` inputs are background, kept short.
 */
export interface ContextInput {
  stage: Stage
  mode: 'full' | 'digest'
  /** Character cap for this input before the total budget is applied. */
  cap: number
}

export const CONTEXT_INPUTS: Record<Stage, ContextInput[]> = {
  research: [],
  plan: [{ stage: 'research', mode: 'full', cap: 16_000 }],
  implement: [
    { stage: 'plan', mode: 'full', cap: 16_000 },
    { stage: 'research', mode: 'digest', cap: 3_000 },
  ],
  execute: [
    { stage: 'plan', mode: 'digest', cap: 6_000 },
    { stage: 'implement', mode: 'digest', cap: 3_000 },
  ],
  verify: [
    { stage: 'plan', mode: 'full', cap: 16_000 },
    { stage: 'implement', mode: 'digest', cap: 4_000 },
    { stage: 'execute', mode: 'full', cap: 6_000 },
  ],
}

export const DEFAULT_CONTEXT_CHARS = 48_000
const MIN_DIGEST = 1_000

/** Keeps the start and the end of long text, which is where a draft states its scope and its conclusions. */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.7)
  const tail = max - head
  return `${text.slice(0, head)}\n…[${text.length - max} characters omitted]…\n${text.slice(text.length - tail)}`
}

/** Rough size of text in model tokens. It is an estimate, and is labelled as one wherever it is shown. */
export const estimateTokens = (chars: number) => Math.ceil(chars / 4)

export interface Section {
  name: string
  text: string
  /** Sections that must reach the stage whole: the task, repair failures, rework feedback. */
  core?: boolean
  /** Characters this section may keep when the total is over budget, never below the digest floor. */
  cap?: number
  clipped?: boolean
}

/**
 * Fits sections into a character budget. Core sections are never clipped; optional ones shrink, largest
 * first, down to a floor, before the budget is declared unreachable (then they are kept at the floor).
 */
export function fitSections(sections: Section[], maxChars: number): { text: string; stats: ContextStats } {
  const working = sections.map((section) => ({ ...section }))
  const sizeOf = () => working.reduce((total, section) => total + section.text.length + 7, 0)
  const clip = (section: Section, cap: number) => {
    if (section.text.length <= cap) return
    section.text = clipText(section.text, cap)
    section.clipped = true
  }
  for (const section of working) if (!section.core && section.cap) clip(section, section.cap)
  while (sizeOf() > maxChars) {
    const shrinkable = working
      .filter((section) => !section.core && section.text.length > MIN_DIGEST * 2)
      .sort((a, b) => b.text.length - a.text.length)
    if (shrinkable.length === 0) break
    clip(shrinkable[0], Math.max(MIN_DIGEST, Math.floor(shrinkable[0].text.length * 0.6)))
  }
  const text = working.map((section) => section.text).join('\n\n---\n\n')
  return {
    text,
    stats: {
      chars: text.length,
      estimatedTokens: estimateTokens(text.length),
      sections: working.map((section) => ({
        name: section.name,
        chars: section.text.length,
        clipped: Boolean(section.clipped),
      })),
    },
  }
}
