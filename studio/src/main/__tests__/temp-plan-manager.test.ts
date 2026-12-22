import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  allocateTempPlanPaths,
  buildPlanSummaryCardContent,
  cleanupTempPlanFiles,
  countPlanChecklistProgress,
  ensureTempDirGitExcluded,
  isTempPlanPath,
  writeTempPlanFile
} from '../services/temp-plan-manager'

const dirsToClean: string[] = []

async function makeTempRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'studio-temp-plan-'))
  dirsToClean.push(root)
  await mkdir(join(root, '.git', 'info'), { recursive: true })
  await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  return root
}

afterEach(async () => {
  while (dirsToClean.length > 0) {
    const dir = dirsToClean.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('temp-plan-manager', () => {
  it('allocates non-colliding .coding/temp/impl-plan paths and excludes .coding/temp/ idempotently', async () => {
    const root = await makeTempRepo()
    const first = await allocateTempPlanPaths(root, '导出 CSV 功能')
    expect(first.implPath).toBe('.coding/temp/impl-plan/导出-csv-功能.md')
    expect(first.testPath).toBe('.coding/temp/impl-plan/导出-csv-功能.test.md')
    expect(first.contextPath).toBe('.coding/temp/impl-plan/导出-csv-功能.context.md')

    await writeTempPlanFile(root, first.implPath, '- [ ] task 1\n')
    const second = await allocateTempPlanPaths(root, '导出 CSV 功能')
    expect(second.implPath).toBe('.coding/temp/impl-plan/导出-csv-功能-2.md')

    await ensureTempDirGitExcluded(root)
    const exclude = await readFile(join(root, '.git', 'info', 'exclude'), 'utf8')
    const occurrences = exclude.split('\n').filter((line) => line.trim() === '.coding/temp/').length
    expect(occurrences).toBe(1)
  })

  it('cleans up only validated temp paths and prunes empty directories', async () => {
    const root = await makeTempRepo()
    const safeFile = join(root, 'README.md')
    await writeFile(safeFile, 'keep me', 'utf8')

    const paths = await allocateTempPlanPaths(root, 'demo')
    await writeTempPlanFile(root, paths.implPath, '- [x] done\n')
    await writeTempPlanFile(root, paths.contextPath, 'ctx\n')

    expect(isTempPlanPath('.coding/temp/impl-plan/demo.md')).toBe(true)
    expect(isTempPlanPath('.coding/plans/demo.md')).toBe(false)
    expect(isTempPlanPath('README.md')).toBe(false)

    const result = await cleanupTempPlanFiles(root, [
      paths.implPath,
      paths.contextPath,
      paths.testPath,
      'README.md',
      '../outside.md'
    ])
    expect(result.deleted).toEqual([paths.implPath, paths.contextPath])
    expect(existsSync(safeFile)).toBe(true)
    expect(existsSync(join(root, '.coding', 'temp', 'impl-plan'))).toBe(false)
    expect(existsSync(join(root, '.coding', 'temp'))).toBe(false)
  })

  it('counts checklist progress and builds compact summary cards without full plan body', () => {
    const md = '# Plan\n- [x] Step 1\n- [ ] Step 2\n* [X] Step 3\nplain text'
    expect(countPlanChecklistProgress(md)).toEqual({ done: 2, total: 3 })

    const card = buildPlanSummaryCardContent({
      title: '登录修复',
      implPath: '.coding/temp/impl-plan/login.md',
      contextPath: '.coding/temp/impl-plan/login.context.md',
      totalTasks: 3,
      doneTasks: 1,
      summaryLines: ['修复 token 刷新竞态', '补充边界单测', 'l3', 'l4', 'l5']
    })
    expect(card).toContain('登录修复')
    expect(card).toContain('.coding/temp/impl-plan/login.md')
    expect(card).toContain('进度 1/3')
    expect(card).toContain('.coding/temp/impl-plan/login.context.md')
    expect(card).not.toContain('- l5')
  })
})
