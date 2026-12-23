import { describe, expect, it } from 'vitest'
import type { ChatAttachment } from '@aidevlib/agent-chat-engine'
import {
  basenameOfPath,
  formatAttachmentPathForProject,
  guessMimeTypeFromPath,
  isRasterImagePath,
  looksLikePossibleCopiedFileLabels,
  mergeUniqueAttachments,
  shouldTreatPasteAsCopiedFiles,
  textOnlyLabelsCopiedFiles
} from '../clipboard-files'

describe('clipboard-files shared helpers', () => {
  it('extracts basenames across POSIX and Windows paths', () => {
    expect(basenameOfPath('/Users/afeng/repo/src/App.tsx')).toBe('App.tsx')
    expect(basenameOfPath('/Users/afeng/repo/docs/')).toBe('docs')
    expect(basenameOfPath('C:\\Users\\afeng\\notes\\设计 文档.md')).toBe('设计 文档.md')
    expect(basenameOfPath('README.md')).toBe('README.md')
  })

  it('distinguishes raster images from vector/code files and guesses MIME types', () => {
    expect(isRasterImagePath('/tmp/photo.PNG')).toBe(true)
    expect(isRasterImagePath('/tmp/photo.jpeg')).toBe(true)
    expect(isRasterImagePath('/tmp/anim.webp')).toBe(true)
    expect(isRasterImagePath('/tmp/diagram.svg')).toBe(false)
    expect(isRasterImagePath('/tmp/main.ts')).toBe(false)

    expect(guessMimeTypeFromPath('/tmp/diagram.svg')).toBe('image/svg+xml')
    expect(guessMimeTypeFromPath('/tmp/spec.pdf')).toBe('application/pdf')
    expect(guessMimeTypeFromPath('/tmp/pkg.json')).toBe('application/json')
    expect(guessMimeTypeFromPath('/tmp/notes.md')).toBe('text/markdown')
    expect(guessMimeTypeFromPath('/tmp/archive.unknown')).toBe('application/octet-stream')
  })

  it('formats project-internal paths relatively while keeping external paths absolute', () => {
    expect(
      formatAttachmentPathForProject('/Users/afeng/repo/src/App.tsx', '/Users/afeng/repo/')
    ).toBe('src/App.tsx')
    expect(
      formatAttachmentPathForProject('/Users/afeng/repo-other/src/App.tsx', '/Users/afeng/repo')
    ).toBe('/Users/afeng/repo-other/src/App.tsx')
    expect(formatAttachmentPathForProject('/tmp/outside.txt', '/Users/afeng/repo')).toBe(
      '/tmp/outside.txt'
    )
    expect(
      formatAttachmentPathForProject('c:\\Work\\App\\src\\index.ts', 'C:\\Work\\App')
    ).toBe('src/index.ts')
  })

  it('identifies copied file labels vs real prompt text', () => {
    expect(textOnlyLabelsCopiedFiles('App.tsx', ['/Users/afeng/repo/src/App.tsx'])).toBe(true)
    expect(
      textOnlyLabelsCopiedFiles('b.ts\r\na.ts', ['/tmp/a.ts', '/tmp/b.ts'])
    ).toBe(true)
    expect(
      textOnlyLabelsCopiedFiles('file:///Users/afeng/My%20Docs/%E8%AE%BE%E8%AE%A1.pdf', [
        '/Users/afeng/My Docs/设计.pdf'
      ])
    ).toBe(true)
    expect(
      textOnlyLabelsCopiedFiles('C:\\temp\\report.pdf', ['C:\\temp\\report.pdf'])
    ).toBe(true)

    expect(
      textOnlyLabelsCopiedFiles('请帮我看下 App.tsx', ['/Users/afeng/repo/src/App.tsx'])
    ).toBe(false)
    expect(textOnlyLabelsCopiedFiles('App.tsx', [])).toBe(false)

    expect(shouldTreatPasteAsCopiedFiles('', ['/tmp/a.ts'])).toBe(true)
    expect(shouldTreatPasteAsCopiedFiles('a.ts', ['/tmp/a.ts'])).toBe(true)
    expect(shouldTreatPasteAsCopiedFiles('explain a.ts', ['/tmp/a.ts'])).toBe(false)
  })

  it('fast-filters possible copied file labels without intercepting commands or code', () => {
    expect(looksLikePossibleCopiedFileLabels('App.tsx')).toBe(true)
    expect(looksLikePossibleCopiedFileLabels('a.ts\nb.md')).toBe(true)
    expect(looksLikePossibleCopiedFileLabels('/Users/afeng/repo/README.md')).toBe(true)

    expect(looksLikePossibleCopiedFileLabels('/do fix bug')).toBe(false)
    expect(looksLikePossibleCopiedFileLabels('/team --auto build')).toBe(false)
    expect(looksLikePossibleCopiedFileLabels('  const x = 1')).toBe(false)
    expect(looksLikePossibleCopiedFileLabels('col1\tcol2')).toBe(false)
    expect(looksLikePossibleCopiedFileLabels('a'.repeat(17_000))).toBe(false)
  })

  it('merges unique attachments without duplicating paths while keeping distinct clipboard bitmaps', () => {
    const existing: ChatAttachment[] = [
      { id: 'file-1', kind: 'file', name: 'a.ts', mimeType: 'text/typescript', path: 'src/a.ts' },
      { id: 'img-1', kind: 'image', name: 'shot.png', mimeType: 'image/png', path: '/tmp/shot.png', base64: 'AAA' },
      { id: 'img-2', kind: 'image', name: 'image.png', mimeType: 'image/png', base64: 'BBB' }
    ]
    const incoming: ChatAttachment[] = [
      { id: 'file-dup', kind: 'file', name: 'a.ts', mimeType: 'text/typescript', path: 'src/a.ts' },
      { id: 'file-new', kind: 'file', name: 'b.ts', mimeType: 'text/typescript', path: 'src/b.ts' },
      { id: 'img-dup', kind: 'image', name: 'shot.png', mimeType: 'image/png', path: '/tmp/shot.png', base64: 'AAA' },
      { id: 'img-anon', kind: 'image', name: 'image.png', mimeType: 'image/png', base64: 'CCC' }
    ]

    const merged = mergeUniqueAttachments(existing, incoming)
    expect(merged).toHaveLength(5)
    expect(merged.map((m) => m.id)).toEqual(['file-1', 'img-1', 'img-2', 'file-new', 'img-anon'])
  })

  it('matches macOS Finder hidden-extension image labels with NFC normalization', () => {
    const nfdFile = `/Users/afeng/Desktop/${'e\u0301cran.png'}`
    const nfcStem = 'e\u0301cran'.normalize('NFC')
    expect(textOnlyLabelsCopiedFiles('Screenshot 2026', ['/Users/afeng/Desktop/Screenshot 2026.png'], { isMac: true })).toBe(true)
    expect(textOnlyLabelsCopiedFiles('Screenshot 2026', ['/Users/afeng/Desktop/Screenshot 2026.png'], { isMac: false })).toBe(false)
    expect(textOnlyLabelsCopiedFiles(nfcStem, [nfdFile], { isMac: true })).toBe(true)
    expect(shouldTreatPasteAsCopiedFiles('notes', ['/Users/afeng/Desktop/notes.ts'], { isMac: true })).toBe(false)
  })
})
