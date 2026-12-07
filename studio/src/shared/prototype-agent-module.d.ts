declare module '@aidevlib/prototype-agent/renderer.css' {}

declare module '@aidevlib/prototype-agent/renderer' {
  import type * as React from 'react'
  import type { PrototypeStudioExtension } from '../renderer/src/extensions/studio-extension-registry'

  export interface HostKeyedEntityStore<T> {
    get(key: string): T | undefined
    set(key: string, value: T): void
    setMany(entries: ReadonlyArray<[string, T]>): void
    delete(key: string): void
    clear(): void
    subscribe(key: string, listener: () => void): () => void
  }

  export type ToastKind = 'success' | 'error' | 'info'

  export interface PrototypeHostBridge {
    ui: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Button: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Dialog: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DialogContent: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DropdownMenu: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DropdownMenuTrigger: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DropdownMenuContent: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DropdownMenuItem: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DropdownMenuLabel: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DropdownMenuSeparator: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DropdownMenuSub: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DropdownMenuSubTrigger: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      DropdownMenuSubContent: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Popover: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      PopoverTrigger: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      PopoverContent: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Tabs: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      TabsList: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      TabsTab: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Tooltip: React.ComponentType<any>
      showToast: (message: string, kind?: ToastKind) => void
    }
    widgets: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ModelPickerPopover: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      EffortSlider: React.ComponentType<any>
      STANDARD_EFFORT_OPTIONS?: readonly { value: string; label: string }[]
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      StreamingMarkdown: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ThinkingItemView: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ToolClusterView: React.ComponentType<any>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ApprovalInlineCard: React.ComponentType<any>
    }
    store: {
      useWorkbenchStore: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        <T>(selector: (state: any) => T): T
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        getState: () => any
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        subscribe: (listener: (state: any, prevState: any) => void) => () => void
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      turnItemStore: HostKeyedEntityStore<any>
      useKeyedEntities: <T>(store: HostKeyedEntityStore<T>, keys: readonly string[]) => T[]
    }
  }

  export function createPrototypeAgentExtension(
    host: PrototypeHostBridge
  ): PrototypeStudioExtension
}

declare module '@aidevlib/prototype-agent/main' {
  import type { PrototypeRecord } from '@aidevlib/agent-chat-engine'
  import type { PrototypeSharePort } from './studio-extension-contract'

  export function sanitizeExportFileName(title: string): string
  export function getBundledPlayerTemplatePath(): string
  export function createPrototypeShareExtension(
    repo: { getPrototype(prototypeId: string): PrototypeRecord | null },
    options?: { templatePath?: string }
  ): PrototypeSharePort
}
