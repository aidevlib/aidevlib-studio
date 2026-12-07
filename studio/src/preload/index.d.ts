import type { WorkbenchApi } from '../shared/ipc-contract'

declare global {
  interface Window {
    workbenchApi: WorkbenchApi
  }
}

export {}
