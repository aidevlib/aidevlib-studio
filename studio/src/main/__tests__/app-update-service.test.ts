import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  compareSemver,
  mergeReleaseNotes,
  normalizeReleaseNotesBody,
  parseChangelogMarkdown
} from '../../shared/changelog-utils'
import { AppUpdateService } from '../services/app-update-service'

const SAMPLE_CHANGELOG = `# 更新日志

## [0.2.0] - 2026-12-15

### 新增
- 支持应用内增量热更新与版本日志查看

## [0.1.0] - 2026-12-07

### 新增
- 首次开源发布 AiDevLib Studio
`

describe('changelog-utils & AppUpdateService', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'aidevlib-updater-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('compares SemVer versions accurately including prereleases', () => {
    expect(compareSemver('0.2.0', '0.1.0')).toBeGreaterThan(0)
    expect(compareSemver('v1.0.0', '0.9.9')).toBeGreaterThan(0)
    expect(compareSemver('0.2.0', '0.2.0-beta.1')).toBeGreaterThan(0)
    expect(compareSemver('0.2.0-beta.2', '0.2.0-beta.1')).toBeGreaterThan(0)
    expect(compareSemver('v0.1.0', '0.1.0')).toBe(0)
  })

  it('parses Keep-a-Changelog Markdown and merges GitHub releases cleanly', () => {
    const bundled = parseChangelogMarkdown(SAMPLE_CHANGELOG)
    expect(bundled).toHaveLength(2)
    expect(bundled[0].version).toBe('0.2.0')
    expect(bundled[0].publishedAt).toBe('2026-12-15')
    expect(bundled[0].notesMarkdown).toContain('增量热更新')

    const merged = mergeReleaseNotes(
      [
        {
          version: '0.2.0',
          tagName: 'v0.2.0',
          title: 'AiDevLib v0.2.0',
          publishedAt: '2026-12-16',
          notesMarkdown: '',
          releaseUrl: 'https://github.com/aidevlib/aidevlib-studio/releases/tag/v0.2.0',
          prerelease: false,
          source: 'github'
        },
        {
          version: '0.3.0',
          tagName: 'v0.3.0',
          title: 'AiDevLib v0.3.0',
          publishedAt: '2026-12-20',
          notesMarkdown: '### 新增\n- 云同步',
          releaseUrl: 'https://github.com/aidevlib/aidevlib-studio/releases/tag/v0.3.0',
          prerelease: false,
          source: 'github'
        }
      ],
      bundled
    )

    expect(merged.map((e) => e.version)).toEqual(['0.3.0', '0.2.0', '0.1.0'])
    // Empty GitHub body should fall back to bundled CHANGELOG markdown
    expect(merged[1].notesMarkdown).toContain('增量热更新')
    expect(merged[1].publishedAt).toBe('2026-12-16')
  })

  it('normalizes array and string releaseNotes formats', () => {
    expect(normalizeReleaseNotesBody('  ### Fix\n- bug  ')).toBe('### Fix\n- bug')
    expect(
      normalizeReleaseNotesBody([
        { version: '0.2.0', note: 'Added updater' },
        { version: '0.1.5', note: 'Fixed crash' }
      ])
    ).toContain('### v0.2.0\nAdded updater')
  })

  it('detects newer GitHub Releases, merges bundled changelog, and persists preferences', async () => {
    const changelogPath = join(tempDir, 'CHANGELOG.md')
    await writeFile(changelogPath, SAMPLE_CHANGELOG, 'utf8')

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify([
          {
            tag_name: 'v0.2.5',
            name: 'AiDevLib v0.2.5',
            body: '### 新增\n- 自动更新与日志面板上线',
            draft: false,
            prerelease: false,
            published_at: '2026-12-18T10:00:00Z',
            html_url: 'https://github.com/aidevlib/aidevlib-studio/releases/tag/v0.2.5'
          }
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    const states: string[] = []
    const service = new AppUpdateService({
      dataDir: tempDir,
      currentVersion: '0.1.0',
      isPackaged: false,
      platform: 'darwin',
      changelogPath,
      fetchImpl: mockFetch,
      onStateChanged: (s) => states.push(s.status)
    })

    const checked = await service.checkForUpdates()
    expect(checked.status).toBe('available')
    expect(checked.latestVersion).toBe('0.2.5')
    expect(checked.latestReleaseNotes).toContain('自动更新与日志面板上线')
    expect(states).toContain('checking')
    expect(states).toContain('available')

    const notes = await service.listReleaseNotes()
    expect(notes.map((n) => n.version)).toEqual(['0.2.5', '0.2.0', '0.1.0'])

    await service.updatePreferences({ autoCheckEnabled: false, ignoredVersion: '0.2.5' })

    // Verify preferences persist across restarts
    const serviceReloaded = new AppUpdateService({
      dataDir: tempDir,
      currentVersion: '0.1.0',
      isPackaged: false,
      platform: 'darwin',
      changelogPath,
      fetchImpl: mockFetch
    })
    expect(serviceReloaded.getState().autoCheckEnabled).toBe(false)
    expect(serviceReloaded.getState().ignoredVersion).toBe('0.2.5')

    service.dispose()
    serviceReloaded.dispose()
  })
})
