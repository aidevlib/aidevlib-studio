import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import {
  needsWindowsCmdShell,
  pickPreferredExecutable,
  resolveSafeSpawnCwd
} from '../adapter-contract.js'

describe('Windows CLI executable resolution & .cmd shell guard', () => {
  it('prefers .exe > .cmd > .bat over extensionless shims on win32', () => {
    const winMatches = [
      'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex',
      'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd',
      'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.ps1'
    ]
    expect(pickPreferredExecutable(winMatches, 'win32')).toBe(
      'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd'
    )

    const exeMatches = [
      'C:\\Users\\demo\\AppData\\Roaming\\npm\\claude.cmd',
      'C:\\Users\\demo\\.local\\bin\\claude.exe'
    ]
    expect(pickPreferredExecutable(exeMatches, 'win32')).toBe(
      'C:\\Users\\demo\\.local\\bin\\claude.exe'
    )

    expect(pickPreferredExecutable(['/usr/local/bin/codex', '/opt/bin/codex'], 'darwin')).toBe(
      '/usr/local/bin/codex'
    )
  })

  it('enables shell only for .cmd / .bat targets on win32', () => {
    expect(needsWindowsCmdShell('C:\\npm\\claude.cmd', 'win32')).toBe(true)
    expect(needsWindowsCmdShell('C:\\npm\\codex.BAT', 'win32')).toBe(true)
    expect(needsWindowsCmdShell('C:\\bin\\claude.exe', 'win32')).toBe(false)
    expect(needsWindowsCmdShell('/usr/local/bin/claude.cmd', 'darwin')).toBe(false)
  })

  it('falls back to homedir when spawn cwd is missing or deleted on disk', () => {
    expect(resolveSafeSpawnCwd('/nonexistent/path/that/was/deleted-12345')).toBe(homedir())
    expect(resolveSafeSpawnCwd('')).toBe(homedir())
    expect(resolveSafeSpawnCwd(homedir())).toBe(homedir())
  })
})
