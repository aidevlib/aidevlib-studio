import { describe, expect, it } from 'vitest'
import {
  buildHintCandidatePaths,
  extractChatPathHints,
  mergeChatPathHints,
  pathEndsWithSegments,
  pickBestChatPathMatch,
  toSearchableSegments
} from '../chat-path-resolution'

describe('chat-path-resolution', () => {
  it('normalizes searchable segments and rejects traversal / absolute paths', () => {
    expect(toSearchableSegments('triad-role-autoloop.md')).toEqual(['triad-role-autoloop.md'])
    expect(toSearchableSegments('./.coding/plans/a.md')).toEqual(['.coding', 'plans', 'a.md'])
    expect(toSearchableSegments('docs\\设计 文档.md')).toEqual(['docs', '设计 文档.md'])
    expect(toSearchableSegments('../secret.md')).toBeNull()
    expect(toSearchableSegments('/abs/a.md')).toBeNull()
    expect(toSearchableSegments('C:\\abs\\a.md')).toBeNull()
    expect(toSearchableSegments('~/a.md')).toBeNull()
    expect(toSearchableSegments('')).toBeNull()
  })

  it('matches trailing path segments exactly', () => {
    expect(pathEndsWithSegments('/r/aidevlib-studio/.coding/plans/a.md', ['plans', 'a.md'])).toBe(true)
    expect(pathEndsWithSegments('/r/aidevlib-studio/.coding/plans/a.md', ['a.md'])).toBe(true)
    expect(pathEndsWithSegments('/r/xplans/a.md', ['plans', 'a.md'])).toBe(false)
    expect(pathEndsWithSegments('/a.md', ['x', 'a.md'])).toBe(false)
  })

  it('extracts directory hints and absolute paths from assistant markdown', () => {
    const text = [
      '计划已写入 `triad-role-autoloop.md`，位于 `aidevlib-studio/.coding/plans/` 目录。',
      '参考 [设计](<docs/my notes/设计 文档.md#L3>) 与 /Users/afeng/ws/app/src/main.ts:12。',
      '链接 https://example.com/a/b.md 不应作为提示，`npm run build` 也不是。',
      '也可见 file:///Users/afeng/ws/%E6%96%87%E6%A1%A3/readme.md#L1'
    ].join('\n')
    const hints = extractChatPathHints(text)
    expect(hints.directoryHints).toEqual(
      expect.arrayContaining([
        'aidevlib-studio/.coding/plans',
        'docs/my notes',
        '/Users/afeng/ws/app/src',
        '/Users/afeng/ws/文档'
      ])
    )
    expect(hints.knownPaths).toEqual(
      expect.arrayContaining(['/Users/afeng/ws/app/src/main.ts', '/Users/afeng/ws/文档/readme.md'])
    )
    expect(hints.directoryHints?.some((d) => d.includes('example.com'))).toBe(false)
    expect(extractChatPathHints(undefined)).toEqual({ directoryHints: [], knownPaths: [] })
  })

  it('builds ordered hint candidates: known paths first, then directory joins with overlap merge', () => {
    const candidates = buildHintCandidatePaths(['plans', 'triad-role-autoloop.md'], {
      knownPaths: [
        '/Users/afeng/workspace/aidevlib/aidevlib-studio/.coding/plans/triad-role-autoloop.md',
        '/Users/afeng/elsewhere/other.md'
      ],
      directoryHints: ['aidevlib-studio/.coding/plans/']
    })
    expect(candidates).toEqual([
      '/Users/afeng/workspace/aidevlib/aidevlib-studio/.coding/plans/triad-role-autoloop.md',
      'aidevlib-studio/.coding/plans/triad-role-autoloop.md',
      'aidevlib-studio/.coding/plans/plans/triad-role-autoloop.md'
    ])
    expect(buildHintCandidatePaths(['a.md'], null)).toEqual([])
    expect(buildHintCandidatePaths(['a.md'], { directoryHints: ['../up'] })).toEqual([])
  })

  it('ranks fallback matches: files first, then directory hints, then newest mtime', () => {
    const older = { absolutePath: '/r/a/plans/x.md', isDirectory: false, mtimeMs: 1 }
    const newer = { absolutePath: '/r/b/x.md', isDirectory: false, mtimeMs: 5 }
    const dir = { absolutePath: '/r/c/x.md', isDirectory: true, mtimeMs: 9 }
    expect(pickBestChatPathMatch([older, newer, dir])).toBe(newer)
    expect(pickBestChatPathMatch([older, newer, dir], ['a/plans/'])).toBe(older)
    expect(pickBestChatPathMatch([dir])).toBe(dir)
    expect(pickBestChatPathMatch([])).toBeNull()
  })

  it('merges hint bags without duplicates', () => {
    expect(
      mergeChatPathHints(
        { directoryHints: ['a', 'b'], knownPaths: ['/x'] },
        null,
        { directoryHints: ['b', 'c'], knownPaths: ['/x', '/y'] }
      )
    ).toEqual({ directoryHints: ['a', 'b', 'c'], knownPaths: ['/x', '/y'] })
  })
})
