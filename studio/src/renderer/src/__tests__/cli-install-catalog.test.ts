import { describe, expect, it } from 'vitest'
import { CORE_PROVIDER_IDS } from '@shared/ipc-contract'
import {
  CLI_INSTALL_CATALOG,
  getCliInstallGuide,
  getPlatformInstallCommand
} from '@shared/cli-install-catalog'
import {
  isOnboardingCompleted,
  markOnboardingCompleted,
  useWorkbenchStore
} from '../store/workbench-store'

describe('CLI_INSTALL_CATALOG', () => {
  it('defines complete install guide metadata for every core provider', () => {
    for (const id of CORE_PROVIDER_IDS) {
      const guide = getCliInstallGuide(id)
      expect(guide).toBe(CLI_INSTALL_CATALOG[id])
      expect(guide.providerId).toBe(id)
      expect(guide.displayName.length).toBeGreaterThan(0)
      expect(guide.binaryName.length).toBeGreaterThan(0)
      expect(guide.docsUrl).toMatch(/^https:\/\//)
      expect(guide.installNote.length).toBeGreaterThan(0)
    }
  })

  it('resolves platform-specific install commands for macOS/Linux and Windows', () => {
    expect(getPlatformInstallCommand('claude', 'darwin')).toContain('@anthropic-ai/claude-code')
    expect(getPlatformInstallCommand('codex', 'darwin')).toContain('@openai/codex')
    expect(getPlatformInstallCommand('cursor', 'darwin')).toContain('cursor.com/install')
    expect(getPlatformInstallCommand('cursor', 'win32')).toContain('win32=true')
    expect(getPlatformInstallCommand('opencode', 'darwin')).toContain('opencode.ai/install')
    expect(getPlatformInstallCommand('opencode', 'win32')).toContain('opencode-ai')
    expect(getPlatformInstallCommand('kimi', 'darwin')).toContain('code.kimi.com')
    expect(getPlatformInstallCommand('kimi', 'win32')).toContain('install.ps1')
    expect(getPlatformInstallCommand('antigravity', 'darwin')).toBeNull()
  })
})

describe('useWorkbenchStore settings deep-linking', () => {
  it('opens settings directly on providers tab with focused CLI and clears focus on close', () => {
    useWorkbenchStore.getState().openSettings('providers', 'codex')
    expect(useWorkbenchStore.getState().settingsOpen).toBe(true)
    expect(useWorkbenchStore.getState().settingsSection).toBe('providers')
    expect(useWorkbenchStore.getState().settingsFocusProvider).toBe('codex')

    useWorkbenchStore.getState().setSettingsOpen(false)
    expect(useWorkbenchStore.getState().settingsOpen).toBe(false)
    expect(useWorkbenchStore.getState().settingsFocusProvider).toBeNull()
  })

  it('tracks onboarding completion and supports reopening from settings', () => {
    markOnboardingCompleted(false)
    expect(isOnboardingCompleted()).toBe(false)

    useWorkbenchStore.getState().reopenOnboarding()
    expect(useWorkbenchStore.getState().onboardingOpen).toBe(true)
    expect(useWorkbenchStore.getState().settingsOpen).toBe(false)

    useWorkbenchStore.getState().completeOnboarding()
    expect(useWorkbenchStore.getState().onboardingOpen).toBe(false)
  })
})
