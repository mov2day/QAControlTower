import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RulesEditor } from '../components/RulesEditor'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import type { PatternPolicy } from '../types'

afterEach(cleanup)

describe('ConfirmDialog', () => {
  it('goes ahead only when the exact word is typed, ignoring case and spaces', async () => {
    const onConfirm = vi.fn()
    render(
      <ConfirmDialog
        title="Allow all?"
        confirmLabel="Allow everything"
        phrase="EVERYTHING"
        onConfirm={onConfirm}
        onClose={() => undefined}
      />,
    )
    const button = screen.getByRole('button', { name: 'Allow everything' })
    const field = screen.getByLabelText(/Type EVERYTHING to confirm/)
    await userEvent.type(field, 'yes')
    expect(button).toBeDisabled()
    await userEvent.clear(field)
    await userEvent.type(field, ' everything ')
    await userEvent.click(button)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('names what is wrong with a supplied value and passes a valid one on', async () => {
    const onConfirm = vi.fn()
    render(
      <ConfirmDialog
        title="Fork skill"
        confirmLabel="Fork skill"
        value={{
          label: 'Skill id',
          initial: 'Bad Id',
          problem: (id) => (/^[a-z-]+$/.test(id) ? null : 'Lowercase only.'),
        }}
        onConfirm={onConfirm}
        onClose={() => undefined}
      />,
    )
    expect(screen.getByText('Lowercase only.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Fork skill' })).toBeDisabled()
    await userEvent.clear(screen.getByLabelText('Skill id'))
    await userEvent.type(screen.getByLabelText('Skill id'), 'my-skill')
    await userEvent.click(screen.getByRole('button', { name: 'Fork skill' }))
    expect(onConfirm).toHaveBeenCalledWith('my-skill')
  })
})

describe('RulesEditor', () => {
  const policy: PatternPolicy = { default: 'deny', allow: ['tests/**'], deny: [] }

  it('holds a catch-all allow rule until EVERYTHING is typed', async () => {
    const onChange = vi.fn()
    render(
      <RulesEditor
        kind="edit"
        label="Edit"
        hint=""
        agentId="a"
        bindingId="b"
        policy={policy}
        check={null}
        onChange={onChange}
      />,
    )
    const add = screen.getAllByRole('textbox')[0]
    await userEvent.type(add, '**{Enter}')
    expect(onChange).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog', { name: 'Allow "**"?' })
    expect(dialog).toHaveTextContent(/change everything that is not denied/)
    await userEvent.type(screen.getByLabelText(/Type EVERYTHING/), 'EVERYTHING')
    await userEvent.click(screen.getByRole('button', { name: 'Allow everything' }))
    expect(onChange).toHaveBeenCalledWith({ ...policy, allow: ['tests/**', '**'] })
  })
})
