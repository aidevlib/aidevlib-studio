import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import {
  listDirectory,
  parseChatFileReference,
  readFilePreview,
  readLocalFilePreview,
  resolveChatFilePath
} from '../services/file-browser-service'

describe('file-browser-service', () => {
  it('lists directories first, hides ignored entries by default, detects file kinds, and blocks traversal', () => {
    const root = mkdtempSync(join(tmpdir(), 'wb-fs-test-'))
    try {
      mkdirSync(join(root, 'src'))
      mkdirSync(join(root, 'node_modules'))
      writeFileSync(join(root, 'README.md'), '# Hello\n\nWorld', 'utf8')
      writeFileSync(join(root, 'data.csv'), 'name,score\nAlice,95\nBob,88\n', 'utf8')
      writeFileSync(join(root, 'bin.dat'), Buffer.from([0x89, 0x50, 0x00, 0x01]))
      writeFileSync(join(root, 'src', 'index.ts'), 'export const answer = 42\n', 'utf8')
      writeFileSync(join(root, 'index.html'), '<!doctype html>\n<h1>Hello</h1>\n', 'utf8')
      writeFileSync(join(root, 'legacy.htm'), '<p>Legacy</p>', 'utf8')

      const entries = listDirectory(root, '', false)
      expect(entries[0]?.name).toBe('src')
      expect(entries[0]?.kind).toBe('dir')
      expect(entries.some((e) => e.name === 'node_modules')).toBe(false)

      const withHidden = listDirectory(root, '', true)
      expect(withHidden.some((e) => e.name === 'node_modules')).toBe(true)

      const md = readFilePreview(root, 'README.md')
      expect(md.kind).toBe('markdown')
      expect(md.lineCount).toBe(3)

      const html = readFilePreview(root, 'index.html')
      expect(html.kind).toBe('html')
      expect(html.language).toBe('html')
      expect(html.mimeType).toBe('text/html')
      expect(html.content).toBe('<!doctype html>\n<h1>Hello</h1>\n')
      expect(html.lineCount).toBe(3)

      const htm = readFilePreview(root, 'legacy.htm')
      expect(htm.kind).toBe('html')
      expect(htm.language).toBe('html')
      expect(htm.content).toBe('<p>Legacy</p>')

      const csv = readFilePreview(root, 'data.csv')
      expect(csv.kind).toBe('csv')
      expect(csv.csvRows).toEqual([
        ['name', 'score'],
        ['Alice', '95'],
        ['Bob', '88']
      ])

      const ts = readFilePreview(root, 'src/index.ts')
      expect(ts.kind).toBe('code')
      expect(ts.language).toBe('typescript')

      const bin = readFilePreview(root, 'bin.dat')
      expect(bin.kind).toBe('binary')

      expect(() => readFilePreview(root, '../etc/passwd')).toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('parses file:// URLs with URI-encoded spaces, #L anchors, :line:col suffixes, and leading ./', () => {
    expect(
      parseChatFileReference('file:///Users/dev/my%20workspace/docs/foo%20bar.md#L10-L20')
    ).toEqual({
      cleanPath: '/Users/dev/my workspace/docs/foo bar.md',
      startLine: 10,
      endLine: 20
    })

    expect(parseChatFileReference('file:///Users/dev/notes.md#L42')).toEqual({
      cleanPath: '/Users/dev/notes.md',
      startLine: 42
    })

    expect(parseChatFileReference('file://localhost/Users/dev/100%done.md#L7')).toEqual({
      cleanPath: '/Users/dev/100%done.md',
      startLine: 7
    })

    expect(parseChatFileReference('file:///C:/Users/dev/my%20app.ts#L5-L12')).toEqual({
      cleanPath: 'C:/Users/dev/my app.ts',
      startLine: 5,
      endLine: 12
    })

    expect(parseChatFileReference('./src/main/index.ts:42:8')).toEqual({
      cleanPath: 'src/main/index.ts',
      startLine: 42
    })

    expect(parseChatFileReference('./src/main/index.ts:42')).toEqual({
      cleanPath: 'src/main/index.ts',
      startLine: 42
    })

    expect(parseChatFileReference('src/main/index.ts:10-20')).toEqual({
      cleanPath: 'src/main/index.ts',
      startLine: 10,
      endLine: 20
    })

    expect(parseChatFileReference('./README.md#L3-L9')).toEqual({
      cleanPath: 'README.md',
      startLine: 3,
      endLine: 9
    })

    expect(parseChatFileReference('./docs/guide.md#getting-started')).toEqual({
      cleanPath: 'docs/guide.md'
    })

    expect(parseChatFileReference('   ')).toEqual({ cleanPath: '' })
  })

  it('resolves file:// URLs, relative paths, bare filenames inside subdirs, external files, and missing paths gracefully', async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), 'wb-chat-proj-'))
    const externalDir = mkdtempSync(join(tmpdir(), 'wb-chat-ext-'))
    try {
      mkdirSync(join(projectRoot, 'docs', 'my notes'), { recursive: true })
      mkdirSync(join(projectRoot, 'assets', 'diagrams'), { recursive: true })
      mkdirSync(join(projectRoot, 'node_modules', 'pkg'), { recursive: true })
      mkdirSync(join(projectRoot, 'dist'), { recursive: true })
      mkdirSync(join(projectRoot, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'), { recursive: true })

      const spacedFile = join(projectRoot, 'docs', 'my notes', 'design doc.md')
      writeFileSync(spacedFile, '# Design\nline2\n', 'utf8')

      const svgFile = join(projectRoot, 'assets', 'diagrams', 'pelicans-xiangqi.svg')
      writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')

      // Hidden/ignored dirs should not be matched by bare-filename BFS
      writeFileSync(join(projectRoot, 'node_modules', 'pkg', 'only-in-nm.ts'), 'export {}\n', 'utf8')
      writeFileSync(join(projectRoot, 'dist', 'only-in-dist.js'), 'console.log(1)\n', 'utf8')
      // Beyond max depth 8 (9 subdirs deep) should not be matched
      writeFileSync(join(projectRoot, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'too-deep.txt'), 'deep\n', 'utf8')

      const externalHtml = join(externalDir, 'preview page.html')
      writeFileSync(externalHtml, '<html><body><h1>Preview</h1></body></html>', 'utf8')

      // 1. file:// URL with spaces & line range inside project
      const fileUrl = `${pathToFileURL(spacedFile).href}#L10-L20`
      const resolvedUrl = await resolveChatFilePath(fileUrl, projectRoot)
      expect(resolvedUrl.exists).toBe(true)
      expect(resolvedUrl.isDirectory).toBe(false)
      expect(resolvedUrl.inProject).toBe(true)
      expect(resolvedUrl.relativePath).toBe('docs/my notes/design doc.md')
      expect(resolvedUrl.startLine).toBe(10)
      expect(resolvedUrl.endLine).toBe(20)

      // 2. Relative path with ./ and :line:col
      const resolvedRel = await resolveChatFilePath('./docs/my notes/design doc.md:2:5', projectRoot)
      expect(resolvedRel.exists).toBe(true)
      expect(resolvedRel.inProject).toBe(true)
      expect(resolvedRel.relativePath).toBe('docs/my notes/design doc.md')
      expect(resolvedRel.startLine).toBe(2)
      expect(resolvedRel.endLine).toBeUndefined()

      // 3. Bare filename BFS inside project subdirs
      const resolvedBare = await resolveChatFilePath('pelicans-xiangqi.svg', projectRoot)
      expect(resolvedBare.exists).toBe(true)
      expect(resolvedBare.isDirectory).toBe(false)
      expect(resolvedBare.inProject).toBe(true)
      expect(resolvedBare.relativePath).toBe('assets/diagrams/pelicans-xiangqi.svg')
      expect(resolvedBare.absolutePath).toBe(resolve(svgFile))

      // 4. Bare filename skips node_modules, dist, and files deeper than max depth 8
      const skippedNm = await resolveChatFilePath('only-in-nm.ts', projectRoot)
      expect(skippedNm.exists).toBe(false)

      const skippedDist = await resolveChatFilePath('only-in-dist.js', projectRoot)
      expect(skippedDist.exists).toBe(false)

      const tooDeep = await resolveChatFilePath('too-deep.txt', projectRoot)
      expect(tooDeep.exists).toBe(false)

      // 5. External absolute path & directory check
      const resolvedExt = await resolveChatFilePath(externalHtml, projectRoot)
      expect(resolvedExt.exists).toBe(true)
      expect(resolvedExt.isDirectory).toBe(false)
      expect(resolvedExt.inProject).toBe(false)
      expect(resolvedExt.relativePath).toBeNull()
      expect(resolvedExt.absolutePath).toBe(resolve(externalHtml))

      const resolvedDir = await resolveChatFilePath(externalDir, projectRoot)
      expect(resolvedDir.exists).toBe(true)
      expect(resolvedDir.isDirectory).toBe(true)
      expect(resolvedDir.inProject).toBe(false)

      // 6. Missing paths & traversal return exists: false without throwing
      const missingAbs = await resolveChatFilePath(join(externalDir, 'does-not-exist.md#L8'), projectRoot)
      expect(missingAbs.exists).toBe(false)
      expect(missingAbs.isDirectory).toBe(false)
      expect(missingAbs.inProject).toBe(false)
      expect(missingAbs.relativePath).toBeNull()
      expect(missingAbs.startLine).toBe(8)

      const missingRel = await resolveChatFilePath('../outside-secret.txt', projectRoot)
      expect(missingRel.exists).toBe(false)
      expect(missingRel.inProject).toBe(false)
      expect(missingRel.relativePath).toBeNull()

      // 7. readLocalFilePreview for external HTML file & internal project file
      const extPreview = await readLocalFilePreview(externalHtml, projectRoot)
      expect(extPreview.kind).toBe('html')
      expect(extPreview.language).toBe('html')
      expect(extPreview.mimeType).toBe('text/html')
      expect(extPreview.name).toBe('preview page.html')
      expect(extPreview.content).toBe('<html><body><h1>Preview</h1></body></html>')
      expect(extPreview.relativePath).toBe(resolve(externalHtml).replace(/\\/g, '/'))

      const inProjPreview = await readLocalFilePreview(svgFile, projectRoot)
      expect(inProjPreview.kind).toBe('svg')
      expect(inProjPreview.relativePath).toBe('assets/diagrams/pelicans-xiangqi.svg')
      expect(inProjPreview.dataUrl).toContain('data:image/svg+xml;base64,')

      await expect(readLocalFilePreview(externalDir, projectRoot)).rejects.toThrow()
      await expect(readLocalFilePreview(join(externalDir, 'nope.html'), projectRoot)).rejects.toThrow()
    } finally {
      rmSync(projectRoot, { recursive: true, force: true })
      rmSync(externalDir, { recursive: true, force: true })
    }
  })

  it('resolves bare names / sub-repo relative paths via message hints, thread paths and bounded search', async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'wb-chat-ws-'))
    try {
      // Mirrors the reported layout: project root = workspace, file lives in a nested sub-repo.
      const plansDir = join(workspaceRoot, 'aidevlib-studio', '.coding', 'plans')
      mkdirSync(plansDir, { recursive: true })
      const planFile = join(plansDir, 'triad-role-autoloop.md')
      writeFileSync(planFile, '# Plan\n', 'utf8')
      // Push the target well past the old 600-entry BFS budget.
      const noiseDir = join(workspaceRoot, 'aaa-noise')
      mkdirSync(noiseDir)
      for (let i = 0; i < 900; i += 1) {
        writeFileSync(join(noiseDir, `n-${i}.txt`), '', 'utf8')
      }
      // Ignored build outputs must never match.
      for (const ignored of ['release', 'target', 'out']) {
        mkdirSync(join(workspaceRoot, ignored), { recursive: true })
        writeFileSync(join(workspaceRoot, ignored, 'ignored-only.md'), '', 'utf8')
      }

      // (d) bare filename -> bounded BFS
      const bare = await resolveChatFilePath('triad-role-autoloop.md', workspaceRoot)
      expect(bare.exists).toBe(true)
      expect(bare.absolutePath).toBe(planFile)
      expect(bare.relativePath).toBe('aidevlib-studio/.coding/plans/triad-role-autoloop.md')

      // Paths relative to a nested sub-repo, with :line / #L suffixes
      const subRepoRel = await resolveChatFilePath('.coding/plans/triad-role-autoloop.md:12', workspaceRoot)
      expect(subRepoRel.exists).toBe(true)
      expect(subRepoRel.absolutePath).toBe(planFile)
      expect(subRepoRel.startLine).toBe(12)
      const hashRange = await resolveChatFilePath('plans/triad-role-autoloop.md#L3-L9', workspaceRoot)
      expect(hashRange.absolutePath).toBe(planFile)
      expect(hashRange).toMatchObject({ startLine: 3, endLine: 9 })

      // Suffix match must be exact per segment
      const wrongSuffix = await resolveChatFilePath('other/triad-role-autoloop.md', workspaceRoot)
      expect(wrongSuffix.exists).toBe(false)
      const ignoredOnly = await resolveChatFilePath('ignored-only.md', workspaceRoot)
      expect(ignoredOnly.exists).toBe(false)

      // (c) directory hint from the message wins over BFS
      const viaHint = await resolveChatFilePath('triad-role-autoloop.md', workspaceRoot, {
        directoryHints: ['aidevlib-studio/.coding/plans/']
      })
      expect(viaHint.absolutePath).toBe(planFile)

      // (c) known absolute path from tool calls works even without a project root
      const viaKnown = await resolveChatFilePath('triad-role-autoloop.md', null, {
        knownPaths: [planFile]
      })
      expect(viaKnown.exists).toBe(true)
      expect(viaKnown.absolutePath).toBe(planFile)
      expect(viaKnown.inProject).toBe(false)

      // Hints may not escape the project root via `..`
      const escaped = await resolveChatFilePath('x.md', workspaceRoot, { directoryHints: ['../..'] })
      expect(escaped.exists).toBe(false)

      // Duplicates: message directory hint first, otherwise most recently modified
      const dupA = join(workspaceRoot, 'pkg-a', 'docs')
      const dupB = join(workspaceRoot, 'pkg-b', 'docs')
      mkdirSync(dupA, { recursive: true })
      mkdirSync(dupB, { recursive: true })
      writeFileSync(join(dupA, 'notes.md'), 'a', 'utf8')
      writeFileSync(join(dupB, 'notes.md'), 'b', 'utf8')
      utimesSync(join(dupA, 'notes.md'), new Date(1_000_000), new Date(1_000_000))
      utimesSync(join(dupB, 'notes.md'), new Date(2_000_000), new Date(2_000_000))
      const newest = await resolveChatFilePath('notes.md', workspaceRoot)
      expect(newest.absolutePath).toBe(join(dupB, 'notes.md'))
      // A hint naming a directory that only partially exists still ranks BFS matches
      const hinted = await resolveChatFilePath('notes.md', workspaceRoot, {
        directoryHints: ['pkg-a/']
      })
      expect(hinted.absolutePath).toBe(join(dupA, 'notes.md'))

      // Chinese characters + spaces, URL-encoded (as Markdown link hrefs arrive)
      const cnDir = join(workspaceRoot, 'aidevlib-studio', '文档 目录')
      mkdirSync(cnDir, { recursive: true })
      const cnFile = join(cnDir, '设计 说明.md')
      writeFileSync(cnFile, '# 设计\n', 'utf8')
      const encodedRel = await resolveChatFilePath(
        `${encodeURI('aidevlib-studio/文档 目录/设计 说明.md')}#L2`,
        workspaceRoot
      )
      expect(encodedRel.absolutePath).toBe(cnFile)
      expect(encodedRel.startLine).toBe(2)
      const encodedBare = await resolveChatFilePath(encodeURIComponent('设计 说明.md'), workspaceRoot)
      expect(encodedBare.absolutePath).toBe(cnFile)
      const rawSubRel = await resolveChatFilePath('文档 目录/设计 说明.md:4', workspaceRoot)
      expect(rawSubRel.absolutePath).toBe(cnFile)
      const cnUrl = await resolveChatFilePath(`${pathToFileURL(cnFile).href}#L5`, null)
      expect(cnUrl.absolutePath).toBe(cnFile)
      expect(cnUrl.startLine).toBe(5)
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true })
    }
  })
})
