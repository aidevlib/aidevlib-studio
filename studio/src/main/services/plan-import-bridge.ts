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
  planSyncService: Pick<PlanFileSyncService, 'importPlanFromFile' | 'watchProjectPlans'>
  emitWorkEvent: (event: WorkSyncEvent) => void
  emitPmEvent: (event: PmSyncEvent) => void
}

export interface ImportPlanWithSyncOptions {
  title?: string
  activate?: boolean
  syncSpecPackage?: boolean
  autoImported?: boolean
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
  const rawResult = await planSyncService.importPlanFromFile(
    projectId,
    relPath,
    options?.title ? { title: options.title } : {}
  )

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
          const stage: SpecPackageStage =
            bundleDoc.bundle.handoffStatus === 'done'
              ? 'archived'
              : bundleDoc.bundle.implStatus === 'returned' ||
                  bundleDoc.bundle.handoffStatus === 'accepting'
                ? 'testing'
                : bundleDoc.bundle.handoffStatus === 'drafting'
                  ? 'spec'
                  : 'implementing'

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
