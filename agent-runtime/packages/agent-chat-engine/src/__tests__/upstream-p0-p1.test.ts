import { describe, expect, it } from 'vitest'
import {
  buildAugmentedPath,
  buildSpawnEnv,
  getAugmentedExtraDirs,
  mergePathLists,
  parseShellEnvOutput,
  PROVIDER_METADATA,
  resetUserShellEnvCacheForTest,
  sampleUserShellEnv
} from '../adapters/adapter-contract.js'
import {
  enrichAcpPermissionToolInfo,
  resolveAcpLaunchArgs
} from '../adapters/acp/acp-adapter.js'
import { parseCodexModelListResult } from '../adapters/codex/codex-app-server-adapter.js'
import { buildCrossAgentHandoffPrompt } from '../handoff.js'
import type { TurnItemRecord, TurnRecord } from '../types.js'

function makeUserTurn(seq: number, userText: string): TurnRecord & { items: TurnItemRecord[] } {
  return {
    id: `turn-u-${seq}`,
    threadId: 'thread-1',
    seq,
    role: 'user',
    provider: null,
    modelId: null,
    effort: null,
    status: 'completed',
    userText,
    attachments: [],
    durationMs: null,
    usage: null,
    createdAt: 1000 + seq,
    completedAt: 1001 + seq,
    items: []
  }
}

function makeAssistantTurn(
  seq: number,
  provider: TurnRecord['provider'],
  items: TurnItemRecord[]
): TurnRecord & { items: TurnItemRecord[] } {
  return {
    id: `turn-a-${seq}`,
    threadId: 'thread-1',
    seq,
    role: 'assistant',
    provider,
    modelId: null,
    effort: null,
    status: 'completed',
    userText: null,
    attachments: [],
    durationMs: 100,
    usage: null,
    createdAt: 1000 + seq,
    completedAt: 1100 + seq,
    items
  }
}

describe('Upstream P0 + P1 integration helpers', () => {
  it('supports cursor CLI fallback binary and search path', () => {
    expect(PROVIDER_METADATA.cursor.altCommands).toContain('cursor')
    expect(getAugmentedExtraDirs('/Users/test', 'darwin')).toContain(
      '/Applications/Cursor.app/Contents/Resources/app/bin'
    )
    expect(getAugmentedExtraDirs('/Users/test', 'darwin')).toContain('/Users/test/.cursor/bin')
    expect(getAugmentedExtraDirs('C:\\Users\\test', 'win32').join(';')).toContain('cursor')
    expect(buildAugmentedPath({ PATH: '/usr/bin' })).toContain('/usr/bin')
  })

  it('resolves ACP launch args cleanly for cursor vs cursor-agent/agent vs antigravity', () => {
    expect(
      resolveAcpLaunchArgs('cursor', '/Applications/Cursor.app/Contents/Resources/app/bin/cursor')
    ).toEqual(['agent', 'acp'])
    expect(
      resolveAcpLaunchArgs('cursor', 'C:\\Program Files\\Cursor\\resources\\app\\bin\\cursor.exe')
    ).toEqual(['agent', 'acp'])
    expect(resolveAcpLaunchArgs('cursor', '/usr/local/bin/cursor-agent')).toEqual(['acp'])
    expect(resolveAcpLaunchArgs('cursor', '/usr/local/bin/agent')).toEqual(['acp'])
    expect(resolveAcpLaunchArgs('antigravity', '/usr/local/bin/agy')).toEqual(['acp'])
  })

  it('enriches ACP permission tool info from cached session tool calls', () => {
    const info = enrichAcpPermissionToolInfo(
      { toolCallId: 'call_42' },
      {
        toolCallId: 'call_42',
        toolName: 'Bash',
        title: 'Run pnpm test',
        command: 'pnpm test',
        cwd: '/repo',
        inputSummary: 'pnpm test'
      }
    )
    expect(info).toEqual({
      toolName: 'Bash',
      title: 'Run pnpm test',
      command: 'pnpm test',
      cwd: '/repo',
      inputSummary: 'pnpm test'
    })

    const inlineOnly = enrichAcpPermissionToolInfo(
      {
        toolCallId: 'call_99',
        title: 'Write file',
        rawInput: { command: 'echo ok', cwd: '/tmp' }
      },
      undefined
    )
    expect(inlineOnly.title).toBe('Write file')
    expect(inlineOnly.toolName).toBe('Write file')
    expect(inlineOnly.command).toBe('echo ok')
    expect(inlineOnly.cwd).toBe('/tmp')
  })

  it('parses live codex model/list payload and skips hidden models', () => {
    const models = parseCodexModelListResult({
      data: [
        {
          id: 'gpt-5.4-codex',
          displayName: 'GPT-5.4 Codex',
          supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'high' }],
          defaultReasoningEffort: 'high',
          contextWindow: 400_000
        },
        {
          id: 'internal-hidden',
          hidden: true
        }
      ]
    })
    expect(models).toEqual([
      {
        id: 'gpt-5.4-codex',
        label: 'GPT-5.4 Codex',
        provider: 'codex',
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' }
        ],
        defaultEffort: 'high',
        contextWindow: 400_000
      }
    ])
  })

  it('builds bounded cross-agent handoff prompt and keeps most recent turns', () => {
    expect(
      buildCrossAgentHandoffPrompt({
        priorTurns: [],
        currentUserText: 'Hello'
      })
    ).toBe('Hello')

    const turns = [
      makeUserTurn(1, 'First question ' + 'A'.repeat(260)),
      makeAssistantTurn(2, 'claude', [
        {
          id: 'item-1',
          turnId: 'turn-a-2',
          seq: 1,
          kind: 'tool_call',
          status: 'completed',
          text: '',
          meta: { toolName: 'Bash', title: 'git status' },
          updatedAt: 100
        },
        {
          id: 'item-2',
          turnId: 'turn-a-2',
          seq: 2,
          kind: 'text',
          status: 'completed',
          text: 'All clean ' + 'B'.repeat(260),
          meta: null,
          updatedAt: 101
        }
      ]),
      makeUserTurn(3, 'Latest follow-up question'),
      makeAssistantTurn(4, 'claude', [
        {
          id: 'item-3',
          turnId: 'turn-a-4',
          seq: 1,
          kind: 'text',
          status: 'completed',
          text: 'Latest answer summary',
          meta: null,
          updatedAt: 102
        }
      ])
    ]

    const fullPrompt = buildCrossAgentHandoffPrompt({
      priorTurns: turns,
      currentUserText: 'Continue with step 2'
    })
    expect(fullPrompt).toContain('<conversation_handoff>')
    expect(fullPrompt).toContain('- [Tool: git status (completed)]')
    expect(fullPrompt).toContain('Continue with step 2')

    const truncatedPrompt = buildCrossAgentHandoffPrompt({
      priorTurns: turns,
      currentUserText: 'Next question',
      maxChars: 260
    })
    expect(truncatedPrompt).toContain('Latest answer summary')
    expect(truncatedPrompt).toContain('omitted')
    expect(truncatedPrompt).not.toContain('First question')
  })

  it('parses user interactive shell env between markers and merges allowlisted vars safely', () => {
    resetUserShellEnvCacheForTest()
    const rawStdout =
      'Welcome to zsh!\n__AIDEVLIB_ENV_START__\n' +
      'JAVA_HOME=/Users/test/jdk\0MAVEN_HOME=/Users/test/maven\0PATH=/Users/test/maven/bin:/usr/bin\0SECRET_NOISE=ignore_me\0' +
      '__AIDEVLIB_ENV_END__\nbye\n'

    expect(parseShellEnvOutput(rawStdout)).toEqual({
      JAVA_HOME: '/Users/test/jdk',
      MAVEN_HOME: '/Users/test/maven',
      PATH: '/Users/test/maven/bin:/usr/bin',
      SECRET_NOISE: 'ignore_me'
    })

    const sampled = sampleUserShellEnv({
      platform: 'darwin',
      shell: '/bin/zsh',
      execFileSyncFn: (() => rawStdout) as unknown as typeof import('node:child_process').execFileSync
    })
    expect(sampled.JAVA_HOME).toBe('/Users/test/jdk')
    expect(sampled.MAVEN_HOME).toBe('/Users/test/maven')

    const fallback = sampleUserShellEnv({
      platform: 'darwin',
      shell: '/bin/zsh',
      execFileSyncFn: (() => {
        throw new Error('ETIMEDOUT')
      }) as unknown as typeof import('node:child_process').execFileSync
    })
    expect(fallback).toEqual({})

    expect(mergePathLists('/a:/b', '/b:/c', 'darwin')).toBe('/a:/b:/c')

    const merged = buildSpawnEnv(
      { CUSTOM_FLAG: '1' },
      { JAVA_HOME: '/already/set/jdk', PATH: '/usr/bin' },
      sampled
    )
    expect(merged.JAVA_HOME).toBe('/already/set/jdk')
    expect(merged.MAVEN_HOME).toBe('/Users/test/maven')
    expect(merged.SECRET_NOISE).toBeUndefined()
    expect(merged.CUSTOM_FLAG).toBe('1')
    expect(merged.PATH).toContain('/Users/test/maven/bin')
    expect(merged.PATH).toContain('/usr/bin')
  })
})
