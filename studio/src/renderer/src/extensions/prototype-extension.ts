import '@aidevlib/prototype-agent/renderer.css'
import { createPrototypeAgentExtension } from '@aidevlib/prototype-agent/renderer'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { ModelPickerPopover } from '@/components/composer/ModelPickerPopover'
import { EffortSlider, STANDARD_EFFORT_OPTIONS } from '@/components/composer/EffortSlider'
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown'
import {
  ApprovalInlineCard,
  ThinkingItemView,
  ToolClusterView
} from '@/components/chat/ActivityItems'
import { turnItemStore, useWorkbenchStore } from '@/store/workbench-store'
import { useKeyedEntities } from '@/store/keyed-entity-store'
import { registerPrototypeExtension } from './studio-extension-registry'

/**
 * Single registration seam for the external closed-source `@aidevlib/prototype-agent` extension.
 *
 * When building the open-source edition (`AIDEVLIB_EDITION=oss`) or when the private
 * extension package is absent, `electron.vite.config.ts` aliases this module to
 * `prototype-extension.noop.ts`, tree-shaking the extension completely out of the bundle.
 */
export function registerBuiltinStudioExtensions(): void {
  if (!__AIDEVLIB_ENABLE_PROTOTYPE_EXTENSION__) {
    registerPrototypeExtension(null)
    return
  }

  const extension = createPrototypeAgentExtension({
    ui: {
      Button,
      Dialog,
      DialogContent,
      DropdownMenu,
      DropdownMenuTrigger,
      DropdownMenuContent,
      DropdownMenuItem,
      DropdownMenuLabel,
      DropdownMenuSeparator,
      DropdownMenuSub,
      DropdownMenuSubTrigger,
      DropdownMenuSubContent,
      Popover,
      PopoverTrigger,
      PopoverContent,
      Tabs,
      TabsList,
      TabsTab,
      Tooltip,
      showToast
    },
    widgets: {
      ModelPickerPopover,
      EffortSlider,
      STANDARD_EFFORT_OPTIONS,
      StreamingMarkdown,
      ThinkingItemView,
      ToolClusterView,
      ApprovalInlineCard
    },
    store: {
      useWorkbenchStore,
      turnItemStore,
      useKeyedEntities
    }
  })

  registerPrototypeExtension(extension)
}
