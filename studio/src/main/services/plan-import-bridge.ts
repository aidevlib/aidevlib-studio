import { readFile } from 'node:fs/promises'
import type {
  AgentChatEngine,
  PlanRecord,
  SpecPackageStage
} from '@aidevlib/agent-chat-engine'
import type { PlanSyncResult, PmSyncEvent, WorkSyncEvent } from '../../shared/ipc-contract'
import type { PlanFileSyncService } from './plan-file-sync'
import { parsePlanBundle, resolveInRepo } from './plan-importer'

export interface ImportPlanBridgeDeps {
  engine: Pick<
    AgentChatEngine,
    | 'getProject'
    | 'getPlan'
    | 'updatePlan'
    | 'listSpecPackages'
    | 'createSpecPackage'
    | 'updateSpecPackage'
  >
  planSyncService: Pick<
    PlanFileSyncService,
    'importPlanFromFile' | 'importPlanFromMarkdown' | 'watchProjectPlans'
  >
  emitWorkEvent: (event: WorkSyncEvent) => void
  emitPmEvent: (event: PmSyncEvent) => void
}

export interface ImportPlanWithSyncOptions {
  title?: string
  activate?: boolean
  syncSpecPackage?: boolean
  autoImported?: boolean
  parentWorkItemId?: string | null
  planId?: string | null
}

export function deriveSpecPackageStageFromFrontmatter(
  handoffStatus?: string | null,
  implStatus?: string | null
): SpecPackageStage {
  const handoff = handoffStatus?.trim().toLowerCase() ?? ''
  const impl = implStatus?.trim().toLowerCase() ?? ''
  if (handoff === 'done') return 'archived'
  if (impl === 'returned' || handoff === 'accepting') return 'testing'
  if (handoff === 'drafting') return 'spec'
  return 'implementing'
}

function parseFrontmatterField(markdown: string, key: string): string | undefined {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)
  if (!fmMatch?.[1]) return undefined
  const re = new RegExp(`^\\s*${key}\\s*:\\s*(.+?)\\s*$`, 'im')
  const m = re.exec(fmMatch[1])
  return m?.[1]?.replace(/^["']|["']$/g, '').trim()
}

/**
 * Imports a repository Markdown plan (or Triad Bundle), optionally activates it,
 * synchronizes its companion SpecPackage, arms file watchers, and emits board/PM events.
 */
export async function importPlanFileWithSync(
  deps: ImportPlanBridgeDeps,
  projectId: string,
  relPath: string,
  options?: ImportPlanWithSyncOptions
): Promise<PlanSyncResult> {
  const { engine, planSyncService, emitWorkEvent, emitPmEvent } = deps
  const rawResult = await planSyncService.importPlanFromFile(projectId, relPath, {
    ...(options?.title ? { title: options.title } : {}),
    ...(options?.parentWorkItemId !== undefined
      ? { parentWorkItemId: options.parentWorkItemId }
      : {}),
    ...(options?.planId !== undefined ? { planId: options.planId } : {})
  })

  if (options?.activate && rawResult.plan.status !== 'active') {
    engine.updatePlan(rawResult.plan.id, { status: 'active' })
  }

  const fullPlan: PlanRecord =
    engine.getPlan(rawResult.plan.id) ??
    ({
      ...rawResult.plan,
      sortOrder: rawResult.plan.sortOrder ?? 0,
      createdAt: rawResult.plan.createdAt ?? Date.now(),
      updatedAt: rawResult.plan.updatedAt ?? Date.now()
    } satisfies PlanRecord)

  // Link & sync Triad Bundle (spec + impl + accept) or standalone plan with SpecPackage automatically
  if (options?.syncSpecPackage !== false && fullPlan.sourcePath) {
    const project = engine.getProject(projectId)
    if (project) {
      try {
        const bundleDoc = await parsePlanBundle(project.rootPath, fullPlan.sourcePath)
        const existingSpecs = engine.listSpecPackages(projectId)
        const matchedSpec = existingSpecs.find(
          (sp) => sp.planId === fullPlan.id || sp.code === fullPlan.code
        )

        if (bundleDoc.tier === 'triad' && bundleDoc.bundle) {
          const implRaw = bundleDoc.bundle.implPath
            ? await readFile(
                resolveInRepo(project.rootPath, bundleDoc.bundle.implPath),
                'utf8'
              ).catch(() => '')
            : ''
          const acceptRaw = bundleDoc.bundle.acceptPath
            ? await readFile(
                resolveInRepo(project.rootPath, bundleDoc.bundle.acceptPath),
                'utf8'
              ).catch(() => '')
            : ''
          const specMd = bundleDoc.specMarkdown ?? ''
          const stage: SpecPackageStage = deriveSpecPackageStageFromFrontmatter(
            bundleDoc.bundle.handoffStatus,
            bundleDoc.bundle.implStatus
          )

          const specPackage = matchedSpec
            ? engine.updateSpecPackage(matchedSpec.id, {
                planId: fullPlan.id,
                title: fullPlan.title,
                summary: fullPlan.goal,
                stage,
                ...(specMd ? { specMd } : {}),
                ...(implRaw ? { planMd: implRaw } : {}),
                ...(acceptRaw ? { testMd: acceptRaw } : {})
              })
            : engine.createSpecPackage({
                projectId,
                planId: fullPlan.id,
                code: fullPlan.code,
                title: fullPlan.title,
                summary: fullPlan.goal,
                stage,
                specMd,
                planMd: implRaw,
                testMd: acceptRaw
              })
          if (specPackage) {
            emitPmEvent({ type: 'spec.updated', projectId, specPackage })
          }
        } else {
          const planRaw = await readFile(
            resolveInRepo(project.rootPath, fullPlan.sourcePath),
            'utf8'
          ).catch(() => '')
          const stage: SpecPackageStage = fullPlan.status === 'done' ? 'archived' : 'plan'
          const specPackage = matchedSpec
            ? engine.updateSpecPackage(matchedSpec.id, {
                planId: fullPlan.id,
                title: fullPlan.title,
                summary: fullPlan.goal,
                stage,
                ...(planRaw ? { planMd: planRaw } : {})
              })
            : engine.createSpecPackage({
                projectId,
                planId: fullPlan.id,
                code: fullPlan.code,
                title: fullPlan.title,
                summary: fullPlan.goal,
                stage,
                specMd: fullPlan.goal ? `# ${fullPlan.title}\n\n${fullPlan.goal}\n` : `# ${fullPlan.title}\n`,
                planMd: planRaw,
                testMd: ''
              })
          if (specPackage) {
            emitPmEvent({ type: 'spec.updated', projectId, specPackage })
          }
        }
      } catch {
        // SpecPackage sync is best-effort and must never fail plan import
      }
    }
  }

  await planSyncService.watchProjectPlans(projectId)
  emitWorkEvent({ type: 'plan.updated', projectId, plan: fullPlan })

  if (options?.autoImported === true) {
    emitWorkEvent({
      type: 'plan.auto_imported',
      projectId,
      plan: fullPlan,
      addedTasks: rawResult.addedTasks,
      updatedTasks: rawResult.updatedTasks,
      sourcePath: fullPlan.sourcePath ?? relPath
    })
  }

  return {
    ...rawResult,
    plan: fullPlan
  }
}

/**
 * In-memory equivalent of `importPlanFileWithSync` for `db_only` storage mode:
 * imports tasks/steps via `importPlanFromMarkdown`, syncs `SpecPackage` stage from
 * `specMd` frontmatter (`handoff_status` / `impl_status`), and writes NO repository files.
 */
export async function importPlanMarkdownWithSync(
  deps: ImportPlanBridgeDeps,
  projectId: string,
  bundle: {
    specMd: string
    implMd: string
    acceptMd?: string | null
    title?: string
  },
  options?: ImportPlanWithSyncOptions
): Promise<PlanSyncResult> {
  const { engine, planSyncService, emitWorkEvent, emitPmEvent } = deps
  const rawResult = await planSyncService.importPlanFromMarkdown(projectId, bundle, {
    ...(options?.title || bundle.title ? { title: options?.title ?? bundle.title } : {}),
    ...(options?.parentWorkItemId !== undefined
      ? { parentWorkItemId: options.parentWorkItemId }
      : {}),
    ...(options?.planId !== undefined ? { planId: options.planId } : {})
  })

  if (options?.activate && rawResult.plan.status !== 'active') {
    engine.updatePlan(rawResult.plan.id, { status: 'active' })
  }

  const fullPlan: PlanRecord =
    engine.getPlan(rawResult.plan.id) ??
    ({
      ...rawResult.plan,
      sortOrder: rawResult.plan.sortOrder ?? 0,
      createdAt: rawResult.plan.createdAt ?? Date.now(),
      updatedAt: rawResult.plan.updatedAt ?? Date.now()
    } satisfies PlanRecord)

  if (options?.syncSpecPackage !== false) {
    try {
      const handoffStatus = parseFrontmatterField(bundle.specMd, 'handoff_status')
      const implStatus = parseFrontmatterField(bundle.specMd, 'impl_status')
      const stage = deriveSpecPackageStageFromFrontmatter(handoffStatus, implStatus)
      const existingSpecs = engine.listSpecPackages(projectId)
      const matchedSpec = existingSpecs.find(
        (sp) => sp.planId === fullPlan.id || sp.code === fullPlan.code
      )
      const specPackage = matchedSpec
        ? engine.updateSpecPackage(matchedSpec.id, {
            planId: fullPlan.id,
            title: fullPlan.title,
            summary: fullPlan.goal,
            stage,
            ...(bundle.specMd ? { specMd: bundle.specMd } : {}),
            ...(bundle.implMd ? { planMd: bundle.implMd } : {}),
            ...(bundle.acceptMd !== undefined && bundle.acceptMd !== null
              ? { testMd: bundle.acceptMd }
              : {})
          })
        : engine.createSpecPackage({
            projectId,
            planId: fullPlan.id,
            code: fullPlan.code,
            title: fullPlan.title,
            summary: fullPlan.goal,
            stage,
            specMd: bundle.specMd,
            planMd: bundle.implMd,
            testMd: bundle.acceptMd ?? ''
          })
      if (specPackage) {
        emitPmEvent({ type: 'spec.updated', projectId, specPackage })
      }
    } catch {
      // Best-effort SpecPackage sync
    }
  }

  emitWorkEvent({ type: 'plan.updated', projectId, plan: fullPlan })
  return {
    ...rawResult,
    plan: fullPlan
  }
}
