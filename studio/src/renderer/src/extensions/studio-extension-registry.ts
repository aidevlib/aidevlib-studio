import type * as React from 'react'
import type { PrototypeRecord } from '@aidevlib/agent-chat-engine'

export interface CreatePrototypeDialogProps {
  open: boolean
  targetProjectId: string | null
  onOpenChange: (open: boolean) => void
  onCreated: (mode: 'ai' | 'starter', prototypeId: string, projectId: string) => void
}

export interface PrototypeSidebarSnapshot {
  activePrototypeId: string | null
  aiStreamingActive: boolean
  sessionThreadIdsByProto: Record<string, string[]>
  screenThreadByProto: Record<string, Record<string, string>>
}

const EMPTY_SIDEBAR_SNAPSHOT: PrototypeSidebarSnapshot = {
  activePrototypeId: null,
  aiStreamingActive: false,
  sessionThreadIdsByProto: {},
  screenThreadByProto: {}
}

function useEmptySidebarSnapshot(): PrototypeSidebarSnapshot {
  return EMPTY_SIDEBAR_SNAPSHOT
}

/**
 * Adapter contract implemented by the closed-source Prototype Studio extension.
 * Open-source host files communicate strictly through this registry — zero direct
 * imports of `@/modules/prototype/*` or `@/store/prototype-store`.
 */
export interface PrototypeStudioExtension {
  readonly id: 'prototype-studio'
  readonly displayName: string
  readonly StudioView: React.LazyExoticComponent<React.ComponentType>
  readonly CreateDialog: React.LazyExoticComponent<React.ComponentType<CreatePrototypeDialogProps>>
  useSidebarRunningSnapshot: () => PrototypeSidebarSnapshot
  openPrototypeByThreadId: (
    projectId: string,
    threadId: string,
    projectName: string
  ) => Promise<string | null>
  syncRenamedPrototype: (projectId: string, updated: PrototypeRecord) => void
  deletePrototypeIfLoaded: (projectId: string, prototypeId: string) => Promise<boolean>
}

let registeredPrototypeExtension: PrototypeStudioExtension | null = null
let activeUseSidebarSnapshot: () => PrototypeSidebarSnapshot = useEmptySidebarSnapshot

export function registerPrototypeExtension(extension: PrototypeStudioExtension | null): void {
  registeredPrototypeExtension = extension
  activeUseSidebarSnapshot = extension ? extension.useSidebarRunningSnapshot : useEmptySidebarSnapshot
}

export function getPrototypeExtension(): PrototypeStudioExtension | null {
  return registeredPrototypeExtension
}

export function hasPrototypeExtension(): boolean {
  return registeredPrototypeExtension !== null
}

export function usePrototypeSidebarSnapshot(): PrototypeSidebarSnapshot {
  return activeUseSidebarSnapshot()
}
