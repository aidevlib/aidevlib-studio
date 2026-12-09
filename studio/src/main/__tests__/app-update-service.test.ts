import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  compareSemver,
  mergeReleaseNotes,
  normalizeReleaseNotesBody,
  parseChangelogMarkdown
} from '../../shared/changelog-utils'
import { AppUpdateService } from '../services/app-update-service'
import {
  canReplaceMacAppBundle,
  parseLatestMacYml,
  pickMacZipAsset,
  resolveMacAppBundlePath
} from '../services/mac-direct-updater'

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

  it('converts GitHub/electron-updater HTML release notes to clean Markdown while preserving native Markdown', () => {
    const htmlNotes = [
      '<h3>新增</h3>',
      '<ul>',
      '<li><strong>交互式 Agent 提问</strong>：在 <code>agent-chat-engine</code> 中新增 <code>QuestionInlineCard</code>，支持 <em>多选</em> &amp; 自定义。</li>',
      '<li>支持 <a href="https://github.com/aidevlib/aidevlib-studio">查看仓库</a> &lt;br&gt; 自动换行</li>',
      '</ul>',
      '<hr />',
      '<ol><li>第一步</li><li>第二步</li></ol>',
      '<blockquote><p>注意事项：<code>v0.2.0</code></p></blockquote>',
      '<pre><code>xattr -cr /Applications/AiDevLib.app</code></pre>'
    ].join('\n')

    const converted = normalizeReleaseNotesBody(htmlNotes)
    expect(converted).not.toMatch(/<\/?(?:h3|ul|ol|li|strong|code|blockquote|pre|a|em)\b/i)
    expect(converted).toContain('### 新增')
    expect(converted).toContain(
      '- **交互式 Agent 提问**：在 `agent-chat-engine` 中新增 `QuestionInlineCard`，支持 *多选* & 自定义。'
    )
    expect(converted).toContain('- 支持 [查看仓库](https://github.com/aidevlib/aidevlib-studio) <br> 自动换行')
    expect(converted).toContain('1. 第一步\n2. 第二步')
    expect(converted).toContain('> 注意事项：`v0.2.0`')
    expect(converted).toContain('```\nxattr -cr /Applications/AiDevLib.app\n```')

    const arrayHtml = normalizeReleaseNotesBody([
      { version: 'v0.2.0', note: '<h3>优化与修复</h3><ul><li>修复 <code>&lt;br&gt;</code> 外露</li></ul>' }
    ])
    expect(arrayHtml).toBe('### v0.2.0\n### 优化与修复\n\n- 修复 `<br>` 外露')

    const nativeMarkdown = '### 新增\n- 修复 `<br>` 与 `<div>` 原样外露问题'
    expect(normalizeReleaseNotesBody(nativeMarkdown)).toBe(nativeMarkdown)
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

  it('parses latest-mac.yml, picks matching arch zip, and resolves macOS .app bundle path', () => {
    const sampleYml = `version: 0.2.3
files:
  - url: AiDevLib-0.2.3-arm64.zip
    sha512: ABC123==
    size: 314490097
  - url: AiDevLib-0.2.3-arm64.dmg
    sha512: DEF456==
    size: 324186547
path: AiDevLib-0.2.3-arm64.zip
sha512: ABC123==
releaseDate: '2026-12-09T07:48:11.406Z'
`
    const parsed = parseLatestMacYml(sampleYml)
    expect(parsed.version).toBe('0.2.3')
    expect(parsed.path).toBe('AiDevLib-0.2.3-arm64.zip')
    expect(parsed.sha512).toBe('ABC123==')
    expect(parsed.releaseDate).toBe('2026-12-09T07:48:11.406Z')
    expect(parsed.files).toEqual([
      { url: 'AiDevLib-0.2.3-arm64.zip', sha512: 'ABC123==', size: 314490097 },
      { url: 'AiDevLib-0.2.3-arm64.dmg', sha512: 'DEF456==', size: 324186547 }
    ])

    const pickedArm64 = pickMacZipAsset(
      [
        { name: 'latest-mac.yml', downloadUrl: 'https://example.com/latest-mac.yml', size: 300 },
        { name: 'AiDevLib-0.2.3-x64.zip', downloadUrl: 'https://example.com/x64.zip', size: 100 },
        { name: 'AiDevLib-0.2.3-arm64.zip', downloadUrl: 'https://example.com/arm64.zip', size: 200 }
      ],
      'arm64'
    )
    expect(pickedArm64.zipAsset?.name).toBe('AiDevLib-0.2.3-arm64.zip')
    expect(pickedArm64.latestMacYmlUrl).toBe('https://example.com/latest-mac.yml')

    const pickedX64 = pickMacZipAsset(
      [
        { name: 'AiDevLib-0.2.3-x64.zip', downloadUrl: 'https://example.com/x64.zip', size: 100 },
        { name: 'AiDevLib-0.2.3-arm64.zip', downloadUrl: 'https://example.com/arm64.zip', size: 200 }
      ],
      'x64'
    )
    expect(pickedX64.zipAsset?.name).toBe('AiDevLib-0.2.3-x64.zip')

    expect(resolveMacAppBundlePath('/Applications/AiDevLib.app/Contents/MacOS/AiDevLib')).toBe(
      '/Applications/AiDevLib.app'
    )
    expect(resolveMacAppBundlePath('C:\\Temp\\AiDevLib.app\\Contents\\MacOS\\AiDevLib')).toBe(
      'C:\\Temp\\AiDevLib.app'
    )
    expect(resolveMacAppBundlePath('/usr/local/bin/node')).toBeNull()
    expect(canReplaceMacAppBundle('/Volumes/AiDevLib/AiDevLib.app').writable).toBe(false)
    expect(
      canReplaceMacAppBundle('/private/var/folders/xx/AppTranslocation/abc/d/AiDevLib.app').writable
    ).toBe(false)
  })

  it('completes packaged macOS direct download, verifies SHA-512, transitions to downloaded, and swaps app', async () => {
    const zipBytes = Buffer.from('mock-macos-zip-archive-payload')
    const validSha512 = createHash('sha512').update(zipBytes).digest('base64')
    const ymlBody = `version: 0.2.4
files:
  - url: AiDevLib-0.2.4-arm64.zip
    sha512: ${validSha512}
    size: ${zipBytes.length}
path: AiDevLib-0.2.4-arm64.zip
sha512: ${validSha512}
`
    const targetAppDir = join(tempDir, 'Applications', 'AiDevLib.app')
    await mkdir(join(targetAppDir, 'Contents', 'MacOS'), { recursive: true })
    const fakeExecPath = join(targetAppDir, 'Contents', 'MacOS', 'AiDevLib')
    await writeFile(fakeExecPath, 'binary', 'utf8')

    let serveCorruptedZip = false
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/releases')) {
        return new Response(
          JSON.stringify([
            {
              tag_name: 'v0.2.4',
              name: 'AiDevLib v0.2.4',
              body: '### 新增\n- macOS 免公证直连更新',
              draft: false,
              prerelease: false,
              published_at: '2026-12-09T08:00:00Z',
              html_url: 'https://github.com/aidevlib/aidevlib-studio/releases/tag/v0.2.4',
              assets: [
                {
                  name: 'latest-mac.yml',
                  browser_download_url: 'https://downloads.example.com/latest-mac.yml',
                  size: ymlBody.length
                },
                {
                  name: 'AiDevLib-0.2.4-arm64.zip',
                  browser_download_url: 'https://downloads.example.com/AiDevLib-0.2.4-arm64.zip',
                  size: zipBytes.length
                }
              ]
            }
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.endsWith('latest-mac.yml')) {
        return new Response(ymlBody, { status: 200 })
      }
      if (url.endsWith('.zip')) {
        const body = serveCorruptedZip ? Buffer.from('corrupted-zip') : zipBytes
        return new Response(body, {
          status: 200,
          headers: { 'Content-Length': String(body.length) }
        })
      }
      return new Response('not found', { status: 404 })
    }

    const extractCalls: Array<{ zipPath: string; extractDir: string }> = []
    const swapCalls: Array<{ targetAppPath: string; newAppPath: string }> = []
    const quitApp = vi.fn()
    const revealPath = vi.fn()

    const service = new AppUpdateService({
      dataDir: tempDir,
      currentVersion: '0.2.3',
      isPackaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: fakeExecPath,
      fetchImpl: mockFetch,
      quitApp,
      revealPath,
      extractMacZipImpl: async (zipPath, extractDir) => {
        extractCalls.push({ zipPath, extractDir })
        const appPath = join(extractDir, 'AiDevLib.app')
        await mkdir(join(appPath, 'Contents'), { recursive: true })
        await writeFile(join(appPath, 'Contents', 'Info.plist'), '<plist/>', 'utf8')
        return appPath
      },
      launchMacSwapperImpl: async (args) => {
        swapCalls.push({ targetAppPath: args.targetAppPath, newAppPath: args.newAppPath })
      }
    })

    const checked = await service.checkForUpdates()
    expect(checked.status).toBe('available')
    expect(checked.canAutoInstall).toBe(true)
    expect(checked.latestVersion).toBe('0.2.4')

    // 1. Corrupted download must fail SHA-512 check and never enter 'downloaded'
    serveCorruptedZip = true
    const failedDownload = await service.downloadUpdate()
    expect(failedDownload.status).toBe('error')
    expect(failedDownload.errorMessage).toContain('SHA-512')

    // 2. Valid download reaches 'downloaded' at 100% and swaps cleanly on quitAndInstall
    serveCorruptedZip = false
    const downloaded = await service.downloadUpdate()
    expect(downloaded.status).toBe('downloaded')
    expect(downloaded.progress?.percent).toBe(100)
    expect(extractCalls).toHaveLength(1)

    const installResult = await service.quitAndInstall()
    expect(installResult).toEqual({ ok: true })
    expect(swapCalls).toHaveLength(1)
    expect(swapCalls[0]?.targetAppPath).toBe(targetAppDir)
    await new Promise((r) => setTimeout(r, 160))
    expect(quitApp).toHaveBeenCalledTimes(1)
    expect(revealPath).not.toHaveBeenCalled()

    service.dispose()
  })

  it('reveals extracted app in Finder when running macOS build from read-only DMG volume', async () => {
    const zipBytes = Buffer.from('dmg-run-zip')
    const validSha512 = createHash('sha512').update(zipBytes).digest('base64')
    const revealPath = vi.fn()
    const launchSwapper = vi.fn()

    const service = new AppUpdateService({
      dataDir: tempDir,
      currentVersion: '0.2.3',
      isPackaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: '/Volumes/AiDevLib 0.2.3/AiDevLib.app/Contents/MacOS/AiDevLib',
      revealPath,
      launchMacSwapperImpl: launchSwapper,
      extractMacZipImpl: async (_zipPath, extractDir) => {
        const appPath = join(extractDir, 'AiDevLib.app')
        await mkdir(join(appPath, 'Contents'), { recursive: true })
        await writeFile(join(appPath, 'Contents', 'Info.plist'), '<plist/>', 'utf8')
        return appPath
      },
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.includes('/releases')) {
          return new Response(
            JSON.stringify([
              {
                tag_name: 'v0.2.4',
                draft: false,
                prerelease: false,
                assets: [
                  {
                    name: 'AiDevLib-0.2.4-arm64.zip',
                    browser_download_url: 'https://downloads.example.com/app.zip',
                    size: zipBytes.length
                  },
                  {
                    name: 'latest-mac.yml',
                    browser_download_url: 'https://downloads.example.com/latest-mac.yml',
                    size: 100
                  }
                ]
              }
            ]),
            { status: 200 }
          )
        }
        if (url.endsWith('latest-mac.yml')) {
          return new Response(
            `version: 0.2.4\npath: AiDevLib-0.2.4-arm64.zip\nsha512: ${validSha512}\n`,
            { status: 200 }
          )
        }
        return new Response(zipBytes, { status: 200 })
      }
    })

    await service.checkForUpdates()
    const downloaded = await service.downloadUpdate()
    expect(downloaded.status).toBe('downloaded')

    const res = await service.quitAndInstall()
    expect(res.ok).toBe(false)
    expect(res.error).toContain('应用程序')
    expect(revealPath).toHaveBeenCalledTimes(1)
    expect(launchSwapper).not.toHaveBeenCalled()
    service.dispose()
  })
})
