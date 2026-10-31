// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { FakeCodexServer } from '../../testing/fake-codex-app-server.js'
import { AppServerClient, AppServerError, spawnAppServer } from './app-server.js'

describe('AppServerClient', () => {
  it('initializes with the experimental API and then says initialized', async () => {
    const server = new FakeCodexServer()
    const client = new AppServerClient(server.transport)
    await client.initialize()
    expect(server.received.map((entry) => entry.method)).toEqual(['initialize', 'initialized'])
    expect(server.received[0].params.capabilities.experimentalApi).toBe(true)
  })

  it('matches responses to their requests', async () => {
    const server = new FakeCodexServer()
      .on('a', async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        return 'slow'
      })
      .on('b', () => 'fast')
    const client = new AppServerClient(server.transport)
    expect(await Promise.all([client.call('a', {}), client.call('b', {})])).toEqual(['slow', 'fast'])
  })

  it('rejects with the method and message of a JSON-RPC error', async () => {
    const server = new FakeCodexServer().on('thread/start', () => {
      throw new Error('bad profile')
    })
    const client = new AppServerClient(server.transport)
    const call = client.call('thread/start', {})
    await expect(call).rejects.toBeInstanceOf(AppServerError)
    await expect(call).rejects.toThrow('thread/start: bad profile')
  })

  it("answers the server's requests with the handler's result, and an error when it throws", async () => {
    const server = new FakeCodexServer()
    new AppServerClient(server.transport, {
      onRequest: (method) => {
        if (method === 'boom') throw new Error('handler failed')
        return { decision: 'decline' }
      },
    })
    expect(await server.request('item/fileChange/requestApproval', {})).toEqual({ decision: 'decline' })
    await expect(server.request('boom', {})).rejects.toThrow('handler failed')
  })

  it('delivers notifications', async () => {
    const server = new FakeCodexServer()
    const seen = vi.fn()
    new AppServerClient(server.transport, { onNotification: seen })
    server.notify('turn/started', { threadId: 't' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(seen).toHaveBeenCalledWith('turn/started', { threadId: 't' })
  })

  it('rejects pending and later calls when the server goes away', async () => {
    const server = new FakeCodexServer().on('never', () => new Promise(() => undefined))
    const onClose = vi.fn()
    const client = new AppServerClient(server.transport, { onClose })
    const pending = client.call('never', {})
    server.close('crashed')
    await expect(pending).rejects.toThrow('never: crashed')
    await expect(client.call('x', {})).rejects.toThrow('crashed')
    expect(onClose).toHaveBeenCalledWith('crashed')
  })

  it('reports a missing binary as a closed connection, not a hang', async () => {
    const transport = spawnAppServer({
      binary: '/nonexistent/codex',
      codexHome: '/tmp',
      cwd: '/',
      env: { PATH: '/usr/bin:/bin' },
    })
    const client = new AppServerClient(transport)
    await expect(client.initialize()).rejects.toThrow(/could not start/)
  })
})
