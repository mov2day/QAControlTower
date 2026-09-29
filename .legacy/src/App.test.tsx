import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { seededState } from '../server/seed'

describe('Control Tower UI', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({ ok: true, json: async () => url.includes('repositories') ? [{ name: 'QA-Agent-Sol', path: 'C:\\GitHub\\QA-Agent-Sol' }] : seededState() })))
  })
  it('renders a runtime repository selector and deploy action', async () => {
    render(<App />)
    expect(await screen.findByText(/select a repository/i)).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /QA-Agent-Sol/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /compile & deploy to opencode/i })).toBeInTheDocument()
  })
})
