import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  appendContextPackEntry,
  buildContextPackHandoffInstruction,
  buildInitialTaskContextPack,
  extractRuntimeContextNotes,
  redactPotentialSecrets
} from '../services/task-context-pack'
import { allocateTempPlanPaths, writeTempPlanFile } from '../services/temp-plan-manager'

const dirsToClean: string[] = []

afterEach(async () => {
  while (dirsToClean.length > 0) {
    const dir = dirsToClean.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('task-context-pack', () => {
  it('redacts inline secrets while preserving env var names and config paths', () => {
    const raw =
      'API_KEY=sk-1234567890abcdefghijklmnop 使用 process.env.OPENAI_API_KEY，口令：supersecret99，路径 ~/.env'
    const redacted = redactPotentialSecrets(raw)
    expect(redacted).not.toContain('sk-1234567890abcdefghijklmnop')
    expect(redacted).not.toContain('supersecret99')
    expect(redacted).toContain('process.env.OPENAI_API_KEY')
    expect(redacted).toContain('~/.env')
  })

  it('builds a 5-section context pack and appends runtime notes safely', async () => {
    const root = await mkdtemp(join(tmpdir(), 'studio-ctx-pack-'))
    dirsToClean.push(root)
    const paths = await allocateTempPlanPaths(root, 'ctx-demo')

    const pack = buildInitialTaskContextPack({
      title: '重构支付回调',
      existingPlanPath: paths.implPath,
      conversationDigest: [
        '本地测试端口 9608，使用 Node 24',
        '凭证引用：process.env.STRIPE_WEBHOOK_SECRET（见 ~/.env.local）',
        '已拍板：统一走 /team 自动闭环',
        '禁止修改公共网关超时配置'
      ].join('\n'),
      extraDecisions: ['用户确认需新增测试用例']
    })

    expect(pack).toContain('## 环境与配置')
    expect(pack).toContain('## 口令与凭证引用（仅引用，禁明文）')
    expect(pack).toContain('## 已拍板决策')
    expect(pack).toContain('## 硬性约束与边界')
    expect(pack).toContain('## 运行中追加记录')
    expect(pack).toContain('9608')
    expect(pack).toContain('process.env.STRIPE_WEBHOOK_SECRET')
    expect(pack).toContain('禁止修改公共网关超时配置')
    expect(pack).toContain('用户确认需新增测试用例')

    await writeTempPlanFile(root, paths.contextPath, pack)
    const notes = extractRuntimeContextNotes(
      '已完成修复\n- [context-note] 测试需先启动 mock-server 端口 9700\n[context-note] API_KEY=sk-abcdefghijklmnopqrstuvwx'
    )
    expect(notes).toHaveLength(2)
    expect(notes[1]).not.toContain('sk-abcdefghijklmnopqrstuvwx')

    const appended = await appendContextPackEntry(root, paths.contextPath, {
      source: 'implementer',
      bullets: notes,
      timestamp: Date.UTC(2026, 11, 22, 9, 30, 0)
    })
    expect(appended).toBe(true)

    const updated = await readFile(join(root, paths.contextPath), 'utf8')
    expect(updated).toContain('09:30:00 · implementer')
    expect(updated).toContain('mock-server 端口 9700')
    expect(buildContextPackHandoffInstruction(paths.contextPath)).toContain(paths.contextPath)
  })
})
