import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedChatPath } from '@shared/ipc-contract'
import { turnItemStore, useWorkbenchStore, type TurnShell } from '@/store/workbench-store'
import { useToastStore } from '@/components/ui/toast'
import {
  classifyChatHref,
  isLikelyInlineFilePath,
  openChatLink
} from '../chat-link-router'

describe('classifyChatHref', () => {
  it('classifies web, mailto, and anchor links', () => {
    expect(classifyChatHref('https://example.com/docs')).toBe('web')
    expect(classifyChatHref('http://localhost:3000/app')).toBe('web')
    expect(classifyChatHref('HTTPS://Example.com/README.md')).toBe('web')
    expect(classifyChatHref('mailto:dev@example.com')).toBe('mailto')
    expect(classifyChatHref('MAILTO:hello@test.org')).toBe('mailto')
    expect(classifyChatHref('#section-2')).toBe('anchor')
    expect(classifyChatHref('#L10-L20')).toBe('anchor')
  })

  it('classifies local file URLs, absolute/relative/Windows paths, and known filenames', () => {
    expect(classifyChatHref('file:///Users/afeng/workspace/README.md')).toBe('file')
    expect(classifyChatHref('file:///Users/afeng/workspace/App.tsx#L10-L20')).toBe('file')
    expect(classifyChatHref('/Users/afeng/workspace/ CodeKanban/AGENTS.md')).toBe('file')
    expect(classifyChatHref('./pelicans-xiangqi.svg')).toBe('file')
    expect(classifyChatHref('../docs/spec.md#overview')).toBe('file')
    expect(classifyChatHref('~/notes/todo.md')).toBe('file')
    expect(classifyChatHref('C:\\Users\\Alice\\src\\App.tsx:42')).toBe('file')
    expect(classifyChatHref('D:/projects/demo/index.html')).toBe('file')
    expect(classifyChatHref('pelicans-xiangqi.svg')).toBe('file')
    expect(classifyChatHref('README.md')).toBe('file')
    expect(classifyChatHref('README.md:12')).toBe('file')
    expect(classifyChatHref('src/App.tsx:42')).toBe('file')
    expect(classifyChatHref('src/App.tsx:10-20')).toBe('file')
    expect(classifyChatHref('src/App.tsx:42:8')).toBe('file')
    expect(classifyChatHref('src/App.tsx#L10-L20')).toBe('file')
  })

  it('rejects dangerous schemes, domains, and unknown tokens', () => {
    expect(classifyChatHref('')).toBe('unknown')
    expect(classifyChatHref('   ')).toBe('unknown')
    expect(classifyChatHref('javascript:alert(1)')).toBe('unknown')
    expect(classifyChatHref('data:text/html,<script>alert(1)</script>')).toBe('unknown')
    expect(classifyChatHref('tel:+8613800138000')).toBe('unknown')
    expect(classifyChatHref('ftp://files.example.com/a.md')).toBe('unknown')
    expect(classifyChatHref('//cdn.example.com/app.js')).toBe('unknown')
    expect(classifyChatHref('example.com')).toBe('unknown')
    expect(classifyChatHref('v1.2.3')).toBe('unknown')
    expect(classifyChatHref('just-plain-text')).toBe('unknown')
    expect(classifyChatHref('cat README.md')).toBe('unknown')
  })
})

describe('isLikelyInlineFilePath', () => {
  it('accepts genuine file paths with known extensions and optional line suffixes', () => {
    expect(isLikelyInlineFilePath('pelicans-xiangqi.svg')).toBe(true)
    expect(isLikelyInlineFilePath('README.md')).toBe(true)
    expect(isLikelyInlineFilePath('src/App.tsx')).toBe(true)
    expect(isLikelyInlineFilePath('src/App.tsx:42')).toBe(true)
    expect(isLikelyInlineFilePath('src/App.tsx:10-20')).toBe(true)
    expect(isLikelyInlineFilePath('src/App.tsx:42:8')).toBe(true)
    expect(isLikelyInlineFilePath('docs/architecture.mdx#L10-L20')).toBe(true)
    expect(isLikelyInlineFilePath('./config/tsconfig.json')).toBe(true)
    expect(isLikelyInlineFilePath('../styles/theme.scss')).toBe(true)
    expect(isLikelyInlineFilePath('/Users/afeng/workspace/ CodeKanban/AGENTS.md')).toBe(true)
    expect(isLikelyInlineFilePath('C:\\Users\\Alice Smith\\report.pdf')).toBe(true)
    expect(isLikelyInlineFilePath('app/posts/[id]/page.tsx')).toBe(true)
    expect(isLikelyInlineFilePath('.eslintrc.json')).toBe(true)
    expect(isLikelyInlineFilePath('schema.sql')).toBe(true)
    expect(isLikelyInlineFilePath('deploy.sh')).toBe(true)
    expect(isLikelyInlineFilePath('diagram.png')).toBe(true)
  })

  it('rejects URLs, versions, IPs, method calls, member accesses, and shell commands', () => {
    expect(isLikelyInlineFilePath('')).toBe(false)
    expect(isLikelyInlineFilePath('https://example.com/README.md')).toBe(false)
    expect(isLikelyInlineFilePath('http://localhost:3000/app.js')).toBe(false)
    expect(isLikelyInlineFilePath('mailto:dev@example.com')).toBe(false)
    expect(isLikelyInlineFilePath('file:///Users/a/README.md')).toBe(false)
    expect(isLikelyInlineFilePath('//cdn.example.com/app.js')).toBe(false)
    expect(isLikelyInlineFilePath('v1.2.3')).toBe(false)
    expect(isLikelyInlineFilePath('127.0.0.1')).toBe(false)
    expect(isLikelyInlineFilePath('192.168.1.1')).toBe(false)
    expect(isLikelyInlineFilePath('foo.bar()')).toBe(false)
    expect(isLikelyInlineFilePath('res.json()')).toBe(false)
    expect(isLikelyInlineFilePath('console.log')).toBe(false)
    expect(isLikelyInlineFilePath('process.env')).toBe(false)
    expect(isLikelyInlineFilePath('npm run')).toBe(false)
    expect(isLikelyInlineFilePath('npm run build')).toBe(false)
    expect(isLikelyInlineFilePath('cat README.md')).toBe(false)
    expect(isLikelyInlineFilePath('git diff src/App.tsx')).toBe(false)
    expect(isLikelyInlineFilePath('src/a.ts src/b.ts')).toBe(false)
    expect(isLikelyInlineFilePath('src/App.tsx --watch')).toBe(false)
    expect(isLikelyInlineFilePath('--config.json')).toBe(false)
    expect(isLikelyInlineFilePath('.ts')).toBe(false)
    expect(isLikelyInlineFilePath('foo..md')).toBe(false)
    expect(isLikelyInlineFilePath('a.ts\nb.ts')).toBe(false)
  })
})

describe('openChatLink', () => {
  const openExternal = vi.fn<(_url: string) => Promise<void>>(async () => {})
  const openInFinder = vi.fn<(_path: string) => Promise<void>>(async () => {})
  const resolveChatFilePath = vi.fn<
    (_rawTarget: string, _projectRoot?: string | null) => Promise<ResolvedChatPath>
  >()

  const originalWindow = (globalThis as { window?: unknown }).window

  beforeEach(() => {
    vi.clearAllMocks()
    useToastStore.setState({ items: [] })
    useWorkbenchStore.setState({
      activeProjectId: 'proj-1',
      projects: [
        {
          id: 'proj-1',
          name: 'Demo',
          rootPath: '/workspace/demo',
          isGitRepo: true,
          sortOrder: 0,
          createdAt: 1,
          lastOpenedAt: 1,
          settingsJson: '{}'
        }
      ],
      previewTarget: null,
      rightDrawerOpen: false,
      rightDrawerTab: 'files'
    })
    ;(globalThis as { window?: unknown }).window = {
      workbenchApi: {
        openExternal,
        openInFinder,
        resolveChatFilePath
      }
    }
  })

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      ;(globalThis as { window?: unknown }).window = originalWindow
    }
  })

  it('opens web links in right-side built-in browser by default and externally on modifier click', async () => {
    await openChatLink('https://example.com/guide', { label: 'Guide' })
    const state = useWorkbenchStore.getState()
    expect(state.rightDrawerOpen).toBe(true)
    expect(state.rightDrawerTab).toBe('preview')
    expect(state.previewTarget).toMatchObject({
      kind: 'web',
      url: 'https://example.com/guide',
      title: 'Guide'
    })
    expect(openExternal).not.toHaveBeenCalled()

    await openChatLink('https://example.com/guide', { openExternalDirectly: true })
    expect(openExternal).toHaveBeenCalledWith('https://example.com/guide')
  })

  it('routes mailto links to system external handler', async () => {
    await openChatLink('mailto:team@example.com')
    expect(openExternal).toHaveBeenCalledWith('mailto:team@example.com')
  })

  it('resolves local files and opens right-side file preview with line range', async () => {
    resolveChatFilePath.mockResolvedValueOnce({
      exists: true,
      isDirectory: false,
      absolutePath: '/workspace/demo/src/App.tsx',
      relativePath: 'src/App.tsx',
      inProject: true,
      startLine: 10,
      endLine: 25
    })

    await openChatLink('src/App.tsx#L10-L25')
    expect(resolveChatFilePath).toHaveBeenCalledWith(
      'src/App.tsx#L10-L25',
      '/workspace/demo',
      expect.objectContaining({ directoryHints: [], knownPaths: [] })
    )

    const state = useWorkbenchStore.getState()
    expect(state.rightDrawerOpen).toBe(true)
    expect(state.rightDrawerTab).toBe('preview')
    expect(state.previewTarget).toMatchObject({
      kind: 'file',
      absolutePath: '/workspace/demo/src/App.tsx',
      relativePath: 'src/App.tsx',
      startLine: 10,
      endLine: 25
    })
  })

  it('passes message directory hints and thread tool-call paths to the resolver', async () => {
    turnItemStore.set('item-write', {
      id: 'item-write',
      turnId: 'turn-1',
      seq: 1,
      kind: 'tool_call',
      status: 'completed',
      text: '',
      meta: {
        toolName: 'Write',
        title: 'Write',
        kind: 'edit',
        filePath: '/workspace/demo/sub/.coding/plans/plan-a.md',
        cwd: '/workspace/demo'
      },
      updatedAt: 1
    })
    useWorkbenchStore.setState({
      activeTurns: [
        {
          id: 'turn-1',
          threadId: 'thread-1',
          seq: 1,
          status: 'completed',
          createdAt: 1,
          updatedAt: 1,
          itemIds: ['item-write']
        } as unknown as TurnShell
      ]
    })
    resolveChatFilePath.mockResolvedValueOnce({
      exists: true,
      isDirectory: false,
      absolutePath: '/workspace/demo/sub/.coding/plans/plan-a.md',
      relativePath: 'sub/.coding/plans/plan-a.md',
      inProject: true
    })

    await openChatLink('plan-a.md', {
      contextText: '已写入 `plan-a.md`，目录见 `sub/.coding/plans/`。'
    })
    expect(resolveChatFilePath).toHaveBeenCalledWith('plan-a.md', '/workspace/demo', {
      directoryHints: ['sub/.coding/plans', '/workspace/demo'],
      knownPaths: ['/workspace/demo/sub/.coding/plans/plan-a.md']
    })
    expect(useWorkbenchStore.getState().previewTarget).toMatchObject({
      kind: 'file',
      absolutePath: '/workspace/demo/sub/.coding/plans/plan-a.md'
    })
    turnItemStore.delete('item-write')
    useWorkbenchStore.setState({ activeTurns: [] })
  })

  it('opens directories in Finder instead of file preview', async () => {
    resolveChatFilePath.mockResolvedValueOnce({
      exists: true,
      isDirectory: true,
      absolutePath: '/workspace/demo/src',
      relativePath: 'src',
      inProject: true
    })

    await openChatLink('./src')
    expect(openInFinder).toHaveBeenCalledWith('/workspace/demo/src')
    expect(useWorkbenchStore.getState().previewTarget).toBeNull()
  })

  it('shows an info toast when a referenced local file does not exist', async () => {
    resolveChatFilePath.mockResolvedValueOnce({
      exists: false,
      isDirectory: false,
      absolutePath: '',
      relativePath: null,
      inProject: false
    })

    await openChatLink('missing-file.svg')
    expect(useWorkbenchStore.getState().previewTarget).toBeNull()
    const toasts = useToastStore.getState().items
    expect(toasts).toHaveLength(1)
    expect(toasts[0]?.kind).toBe('info')
    expect(toasts[0]?.message).toContain('missing-file.svg')
  })

  it('classifies dotfiles with line suffixes and $-parameter route paths as files while rejecting bare extensions and calls', () => {
    expect(classifyChatHref('.gitignore:3')).toBe('file')
    expect(classifyChatHref('.env.local#L12')).toBe('file')
    expect(classifyChatHref('.prettierrc')).toBe('file')
    expect(classifyChatHref('routes/$slug.tsx')).toBe('file')
    expect(classifyChatHref('.ts')).toBe('unknown')
    expect(classifyChatHref('.md')).toBe('unknown')

    expect(isLikelyInlineFilePath('users.$userId.tsx')).toBe(true)
    expect(isLikelyInlineFilePath('routes/($locale).$handle.tsx')).toBe(true)
    expect(isLikelyInlineFilePath('.gitignore:3')).toBe(true)
    expect(isLikelyInlineFilePath('.prettierrc')).toBe(true)
    expect(isLikelyInlineFilePath('foo(bar)')).toBe(false)
    expect(isLikelyInlineFilePath('.ts')).toBe(false)
  })
})
