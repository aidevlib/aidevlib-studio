import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getWorkingDiffPatch } from '../services/git-lite-service'
import { TeamCollabStore } from '../services/team-collab-store'
import { TeamOrchestratorService } from '../services/team-orchestrator-service'
import { allocateTempPlanPaths, writeTempPlanFile } from '../services/temp-plan-manager'
import {
  cleanupTempDirs,
  createMockEngine,
  lastTurnOn,
  replyOnThread
} from './helpers/team-orchestrator-harness'

const tempDirs: string[] = []
afterEach(() => {
  cleanupTempDirs(tempDirs)
})
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wb-wf-t10-'))
  tempDirs.push(dir)
  return dir
}

const VALID_PLAN = [
  '# 完整 Diff 评审测试',
  '',
  '## 任务清单',
  '- [ ] T1 新增大型模块 `src/large.ts`',
  '  - 做法：写入完整实现'
].join('\n')

describe('Workflow full diff review & untracked file handling (T10)', () => {
  it('returns full content for untracked files > 40 lines and oversized notice when fullUntracked=true, keeping default unchanged', async () => {
    const repoDir = makeTempDir()
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' })
    await writeFile(join(repoDir, 'README.md'), '# init\n', 'utf8')
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })

    const lines80 = Array.from({ length: 80 }, (_, i) => `export const line_${i + 1} = ${i + 1}`).join('\n')
    await mkdir(join(repoDir, 'src'), { recursive: true })
    await writeFile(join(repoDir, 'src', 'new-module.ts'), lines80, 'utf8')

    // Oversized file (> 512 KB)
    await writeFile(join(repoDir, 'src', 'huge.txt'), 'A'.repeat(600 * 1024), 'utf8')

    // Default behavior: capped at 40 lines, oversized file omitted
    const defaultPatch = await getWorkingDiffPatch(
      repoDir,
      'HEAD',
      ['src/new-module.ts', 'src/huge.txt'],
      Number.MAX_SAFE_INTEGER
    )
    expect(defaultPatch).toContain('export const line_40 = 40')
    expect(defaultPatch).not.toContain('export const line_80 = 80')
    expect(defaultPatch).not.toContain('huge.txt')

    // fullUntracked=true: all 80 lines included + oversized file gets explicit notice
    const fullPatch = await getWorkingDiffPatch(
      repoDir,
      'HEAD',
      ['src/new-module.ts', 'src/huge.txt'],
      Number.MAX_SAFE_INTEGER,
      { fullUntracked: true }
    )
    expect(fullPatch).toContain('export const line_1 = 1')
    expect(fullPatch).toContain('export const line_80 = 80')
    expect(fullPatch).toContain('+++ new file: src/huge.txt（文件过大，未包含内容）')
  })

  it('writes large review diff (>14,000 chars) to diffPath, instructs coordinator to read entire file, and deletes .diff on archive', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    // Verify allocateTempPlanPaths checks .diff collision too
    const p1 = await allocateTempPlanPaths(repoDir, 'collision-check')
    expect(p1.diffPath).toBe('.coding/temp/impl-plan/collision-check.diff')
    await writeTempPlanFile(repoDir, p1.diffPath!, 'diff')
    const p2 = await allocateTempPlanPaths(repoDir, 'collision-check')
    expect(p2.diffPath).toBe('.coding/temp/impl-plan/collision-check-2.diff')

    const largeDiff =
      'diff --git a/src/large.ts b/src/large.ts\n' +
      Array.from({ length: 400 }, (_, i) => `+export const item_${i} = "${'x'.repeat(40)}"`).join('\n')
    expect(largeDiff.length).toBeGreaterThan(14_000)

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    harness.engine.getEffectiveProjectPreference = () => ({
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '大 Diff 评审',
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })

    const getPatchSpy = vi.fn(async () => largeDiff)
    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'base999',
        getWorkingDiffStats: async () => [
          { path: 'src/large.ts', status: 'M', additions: 400, deletions: 0 },
          { path: '.coding/temp/impl-plan/ignored.md', status: 'A', additions: 10, deletions: 0 }
        ],
        getWorkingDiffPatch: getPatchSpy
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '新增大模块'
    })
    await replyOnThread(harness, chatThread.id, VALID_PLAN)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('do_plan_gate')
    })
    const gated = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: gated.id,
      requestId: gated.pendingApproval!.requestId,
      optionId: 'confirm_no_tests'
    })
    const implThreadId = service.getTeamRun(run.id)!.roleThreads!['implementer']!

    await replyOnThread(harness, implThreadId, '[done] 完成大型模块')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_review')
    })

    // Requested full diff with MAX_SAFE_INTEGER and fullUntracked: true, excluding .coding/temp/
    expect(getPatchSpy).toHaveBeenCalledWith(
      repoDir,
      'base999',
      ['src/large.ts'],
      Number.MAX_SAFE_INTEGER,
      { fullUntracked: true }
    )

    const diffPath = service.getTeamRun(run.id)!.tempPlanPaths!.diffPath!
    expect(diffPath).toMatch(/\.diff$/)
    expect(existsSync(join(repoDir, diffPath))).toBe(true)
    const writtenDiff = await readFile(join(repoDir, diffPath), 'utf8')
    expect(writtenDiff).toBe(largeDiff)

    const reviewPrompt = lastTurnOn(harness, chatThread.id)!.text
    expect(reviewPrompt).toContain(diffPath)
    expect(reviewPrompt).toContain('`src/large.ts` (+400 / -0)')
    expect(reviewPrompt).toContain('必须读完整个 diff 文件再下结论')

    // Archive via [done] -> .diff file is deleted along with other temp files
    await replyOnThread(harness, chatThread.id, '[done] 评审通过')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.status).toBe('completed')
    })
    expect(existsSync(join(repoDir, diffPath))).toBe(false)

    service.dispose()
  })

  it('asks coordinator to run git diff <baseCommit> when changed files exist but diff patch is unavailable', async () => {
    const dataDir = makeTempDir()
    const repoDir = makeTempDir()
    await mkdir(join(repoDir, '.git', 'info'), { recursive: true })
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

    const store = new TeamCollabStore(dataDir)
    const harness = createMockEngine(repoDir)
    harness.engine.getEffectiveProjectPreference = () => ({
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })
    const chatThread = harness.engine.createThread({
      projectId: 'proj_1',
      title: '取不到 Diff 提示',
      provider: 'antigravity',
      modelId: 'gemini-helium',
      effort: 'high'
    })

    const service = new TeamOrchestratorService({
      engine: harness.engine,
      store,
      gitService: {
        getHeadCommit: async () => 'deadbeef',
        getWorkingDiffStats: async () => [
          { path: 'src/large.ts', status: 'M', additions: 25, deletions: 3 }
        ],
        getWorkingDiffPatch: async () => ''
      },
      onTeamEvent: () => {},
      onWorkEvent: () => {}
    })

    const run = await service.startWorkflowRun({
      projectId: 'proj_1',
      sourceThreadId: chatThread.id,
      workflowMode: 'do',
      prompt: '修改模块'
    })
    await replyOnThread(harness, chatThread.id, VALID_PLAN)
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.pendingApproval?.kind).toBe('do_plan_gate')
    })
    const gated = service.getTeamRun(run.id)!
    await service.resolveTeamApproval({
      runId: gated.id,
      requestId: gated.pendingApproval!.requestId,
      optionId: 'confirm_no_tests'
    })
    const implThreadId = service.getTeamRun(run.id)!.roleThreads!['implementer']!
    await replyOnThread(harness, implThreadId, '[done] 完成')
    await vi.waitFor(() => {
      expect(service.getTeamRun(run.id)?.wfCheckpoint?.phase).toBe('wf_review')
    })

    const reviewPrompt = lastTurnOn(harness, chatThread.id)!.text
    expect(reviewPrompt).toContain('git diff deadbeef')
    expect(reviewPrompt).not.toContain('当前无未提交 diff')

    service.dispose()
  })
})
