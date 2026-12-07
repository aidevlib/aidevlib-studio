import { describe, expect, it } from 'vitest'
import { PassThrough } from 'node:stream'
import { AcpJsonRpcPeer } from '../adapters/acp/acp-json-rpc-peer.js'

describe('AcpJsonRpcPeer', () => {
  it('handles fragmented JSONL frames, notifications, and bidirectional permission requests', async () => {
    const clientIn = new PassThrough()
    const clientOut = new PassThrough()
    const notifications: Array<{ method: string; params: unknown }> = []
    const writtenLines: string[] = []

    clientOut.setEncoding('utf8')
    clientOut.on('data', (chunk: string) => {
      for (const line of chunk.split('\n').filter(Boolean)) {
        writtenLines.push(line)
        const parsed = JSON.parse(line) as { id?: number; method?: string }
        if (parsed.method === 'initialize' && parsed.id !== undefined) {
          // Reply in two split chunks to test line reassembly
          const reply = JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { protocolVersion: 1 } }) + '\n'
          clientIn.write(reply.slice(0, 14))
          clientIn.write(reply.slice(14))
        }
      }
    })

    const peer = new AcpJsonRpcPeer(clientIn, clientOut, {
      onNotification: (method, params) => notifications.push({ method, params }),
      onRequest: async (method) => {
        if (method === 'session/request_permission') {
          return { outcome: { outcome: 'selected', optionId: 'allow_once' } }
        }
        return null
      }
    })

    const init = await peer.request<{ protocolVersion: number }>('initialize', { protocolVersion: 1 })
    expect(init.protocolVersion).toBe(1)

    // Server pushes notification + incoming permission request
    clientIn.write(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } } }
      }) + '\n'
    )
    clientIn.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'perm-1',
        method: 'session/request_permission',
        params: { toolCall: { title: 'Run test' } }
      }) + '\n'
    )

    await new Promise((r) => setTimeout(r, 20))
    expect(notifications).toHaveLength(1)
    expect(notifications[0]?.method).toBe('session/update')

    const permReply = writtenLines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((m) => m.id === 'perm-1')
    expect(permReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_once' } })

    peer.close()
  })
})
