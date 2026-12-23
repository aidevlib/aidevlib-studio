import { describe, expect, it } from 'vitest'
import { formatIpcError } from '../ipc-error'

describe('formatIpcError', () => {
  it('strips Electron IPC wrapper prefix', () => {
    const err = new Error(
      "Error invoking remote method 'team:startWorkflowRun': Error: 找不到计划文件：.coding/plans/a.md"
    )
    expect(formatIpcError(err, 'fallback')).toBe('找不到计划文件：.coding/plans/a.md')
  })

  it('keeps plain Error messages untouched', () => {
    expect(formatIpcError(new Error('当前对话已有任务未结束'), 'fallback')).toBe(
      '当前对话已有任务未结束'
    )
  })

  it('returns fallback for empty or non-Error inputs', () => {
    expect(formatIpcError(null, '启动失败')).toBe('启动失败')
    expect(formatIpcError(42, '启动失败')).toBe('启动失败')
    expect(formatIpcError(new Error('   '), '启动失败')).toBe('启动失败')
  })
})
