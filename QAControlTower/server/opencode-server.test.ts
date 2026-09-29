import { describe, expect, it } from 'vitest'
import { commandsRun, failedToolCalls, textOf } from './opencode-server.js'

describe('commandsRun', () => {
  it('records exit codes from metadata, including a non-zero exit reported as completed', () => {
    const commands = commandsRun([
      {
        parts: [
          {
            type: 'tool',
            tool: 'bash',
            state: {
              status: 'completed',
              input: { command: 'npm test' },
              metadata: { exit: 1, output: '1 failing' },
            },
          },
          {
            type: 'tool',
            tool: 'bash',
            state: { status: 'completed', input: { command: 'npm run lint' }, metadata: { exit: 0 }, output: 'ok' },
          },
        ],
      },
    ])
    expect(commands).toEqual([
      { command: 'npm test', exit: 1, output: '1 failing' },
      { command: 'npm run lint', exit: 0, output: 'ok' },
    ])
  })

  it('excludes denied commands, which never ran, and non-shell tools', () => {
    expect(
      commandsRun([
        {
          parts: [
            { type: 'tool', tool: 'bash', state: { status: 'error', input: { command: 'git push' } } },
            { type: 'tool', tool: 'read', state: { status: 'completed', input: { filePath: 'a' } } },
          ],
        },
      ]),
    ).toEqual([])
  })

  it('reports a missing exit code as unknown rather than success', () => {
    const [command] = commandsRun([
      { parts: [{ type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'npm test' } } }] },
    ])
    expect(command.exit).toBeNull()
  })
})

describe('textOf', () => {
  it('joins only the text parts of an assistant reply', () => {
    expect(
      textOf({
        info: { id: 'msg_1', role: 'assistant' },
        parts: [
          { type: 'text', text: 'first' },
          { type: 'tool', tool: 'read' },
          { type: 'text', text: 'second' },
        ],
      }),
    ).toBe('first\nsecond')
  })
})

describe('failedToolCalls', () => {
  it('captures a denial that OpenCode enforced before the plugin hook ran', () => {
    const failures = failedToolCalls([
      {
        parts: [
          {
            type: 'tool',
            tool: 'write',
            state: {
              status: 'error',
              error: 'Permission denied for edit on src/cart.js',
              input: { filePath: 'src/cart.js' },
            },
          },
        ],
      },
    ])
    expect(failures).toEqual([
      {
        tool: 'write',
        target: 'src/cart.js',
        detail: 'Permission denied for edit on src/cart.js',
      },
    ])
  })

  it('uses the command as the target for a denied shell call', () => {
    const [failure] = failedToolCalls([
      {
        parts: [
          {
            type: 'tool',
            tool: 'bash',
            state: { status: 'error', error: 'denied', input: { command: 'git push' } },
          },
        ],
      },
    ])
    expect(failure.target).toBe('git push')
  })

  it('ignores successful tool calls and plain text', () => {
    expect(
      failedToolCalls([
        {
          parts: [
            { type: 'text', text: 'done' },
            { type: 'tool', tool: 'read', state: { status: 'completed' } },
          ],
        },
      ]),
    ).toEqual([])
  })

  it('summarises the input when a tool uses an unfamiliar argument shape', () => {
    const [failure] = failedToolCalls([
      {
        parts: [
          {
            type: 'tool',
            tool: 'apply_patch',
            state: { status: 'error', error: 'denied', input: { changes: ['src/cart.js'] } },
          },
        ],
      },
    ])
    expect(failure.target).toBe('changes=["src/cart.js"]')
  })

  it('reports the files an apply_patch call targeted rather than raw patch text', () => {
    const [failure] = failedToolCalls([
      {
        parts: [
          {
            type: 'tool',
            tool: 'apply_patch',
            state: {
              status: 'error',
              error: 'denied',
              input: { patchText: '*** Begin Patch\n*** Update File: C:\\repo\\src\\cart.js\n@@\n-a\n+b\n*** End Patch' },
            },
          },
        ],
      },
    ])
    expect(failure.target).toBe('C:\\repo\\src\\cart.js')
  })

  it('never reports a blank target', () => {
    const [failure] = failedToolCalls([
      { parts: [{ type: 'tool', tool: 'apply_patch', state: { status: 'error' } }] },
    ])
    expect(failure.target).toBe('(no input recorded)')
  })
})
