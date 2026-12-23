import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  clipboard: {
    read: vi.fn(async () => [])
  },
  nativeImage: {
    createEmpty: () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) }),
    createFromBuffer: (buf: Buffer) => ({
      isEmpty: () => buf.byteLength < 8,
      toPNG: () => buf
    })
  }
}))

import {
  readClipboardCopiedFilePathsFromReader,
  readClipboardNativeImageFromReader,
  resolveLocalFileAttachments,
  type ClipboardBufferReader
} from '../services/clipboard-files-service'

function createBufferReader(map: Record<string, Buffer>): ClipboardBufferReader {
  return {
    readBuffer: (format) => map[format] ?? Buffer.alloc(0)
  }
}

function encodeUtf16LeNullTerminated(text: string): Buffer {
  return Buffer.from(`${text}\0`, 'utf16le')
}

describe('clipboard-files-service', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('reads macOS multi-file plist with XML entities and falls back to public.file-url', async () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<array>
  <string>/Users/afeng/Docs/A &amp; B.txt</string>
  <string>/Users/afeng/Docs/中文&#32;File.pdf</string>
</array>
</plist>`

    const macMulti = await readClipboardCopiedFilePathsFromReader(
      createBufferReader({
        NSFilenamesPboardType: Buffer.from(plist, 'utf8')
      }),
      'darwin'
    )
    expect(macMulti).toEqual(['/Users/afeng/Docs/A & B.txt', '/Users/afeng/Docs/中文 File.pdf'])

    const macFallback = await readClipboardCopiedFilePathsFromReader(
      createBufferReader({
        'public.file-url': Buffer.from('file:///Users/afeng/Docs/demo.ts', 'utf8')
      }),
      'darwin'
    )
    expect(macFallback).toEqual(['/Users/afeng/Docs/demo.ts'])
  })

  it('reads Windows single FileNameW and rejects multi-item CIDA or UNC pipe paths', async () => {
    const singleCida = Buffer.alloc(12)
    singleCida.writeUInt32LE(1, 0)
    const winSingle = await readClipboardCopiedFilePathsFromReader(
      createBufferReader({
        FileNameW: encodeUtf16LeNullTerminated('C:\\Users\\afeng\\notes.md'),
        'Shell IDList Array': singleCida
      }),
      'win32'
    )
    expect(winSingle).toEqual(['C:\\Users\\afeng\\notes.md'])

    const multiCida = Buffer.alloc(12)
    multiCida.writeUInt32LE(2, 0)
    const winMulti = await readClipboardCopiedFilePathsFromReader(
      createBufferReader({
        FileNameW: encodeUtf16LeNullTerminated('C:\\Users\\afeng\\notes.md'),
        'Shell IDList Array': multiCida
      }),
      'win32'
    )
    expect(winMulti).toEqual([])

    const winPipe = await readClipboardCopiedFilePathsFromReader(
      createBufferReader({
        FileNameW: encodeUtf16LeNullTerminated('\\\\.\\pipe\\secret'),
        'Shell IDList Array': Buffer.alloc(0)
      }),
      'win32'
    )
    expect(winPipe).toEqual([])
  })

  it('reads Linux text/uri-list while ignoring comments and decoding percent-encoding', async () => {
    const uriList = [
      '# comment line',
      'file:///home/afeng/my%20file.ts',
      'file:///home/afeng/%E6%96%87%E6%A1%A3.md',
      ''
    ].join('\r\n')

    const linuxPaths = await readClipboardCopiedFilePathsFromReader(
      createBufferReader({
        'text/uri-list': Buffer.from(uriList, 'utf8')
      }),
      'linux'
    )
    expect(linuxPaths).toEqual(['/home/afeng/my file.ts', '/home/afeng/文档.md'])
  })

  it('resolves local files, folders, raster images, SVGs, and skips missing paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'clipboard-files-test-'))
    tempDirs.push(root)
    const projectDir = join(root, 'project')
    const subDir = join(projectDir, 'src')
    await mkdir(subDir, { recursive: true })

    const tsFile = join(subDir, 'app.ts')
    const pngFile = join(projectDir, 'shot.png')
    const svgFile = join(projectDir, 'icon.svg')
    const outsideFile = join(root, 'outside.md')

    await writeFile(tsFile, 'export const ok = true\n', 'utf8')
    await writeFile(pngFile, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    await writeFile(svgFile, '<svg></svg>', 'utf8')
    await writeFile(outsideFile, '# Outside\n', 'utf8')

    const attachments = await resolveLocalFileAttachments(
      [tsFile, subDir, pngFile, svgFile, outsideFile, join(root, 'missing.txt'), tsFile],
      projectDir
    )

    expect(attachments).toHaveLength(5)
    expect(attachments[0]).toMatchObject({
      kind: 'file',
      name: 'app.ts',
      mimeType: 'text/typescript',
      path: 'src/app.ts'
    })
    expect(attachments[1]).toMatchObject({
      kind: 'file',
      name: 'src',
      mimeType: 'inode/directory',
      path: 'src'
    })
    expect(attachments[2]).toMatchObject({
      kind: 'image',
      name: 'shot.png',
      mimeType: 'image/png',
      path: 'shot.png',
      base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')
    })
    expect(attachments[3]).toMatchObject({
      kind: 'file',
      name: 'icon.svg',
      mimeType: 'image/svg+xml',
      path: 'icon.svg'
    })
    expect(attachments[4]).toMatchObject({
      kind: 'file',
      name: 'outside.md',
      mimeType: 'text/markdown',
      path: outsideFile
    })
  })

  it('falls back to legacy Apple PNG pasteboard formats on macOS when image/png is absent', async () => {
    const fakePng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])
    const macImg = await readClipboardNativeImageFromReader(
      createBufferReader({
        'Apple PNG pasteboard type': fakePng
      }),
      ['public.file-url'],
      'darwin'
    )
    expect(macImg.isEmpty()).toBe(false)
    expect(macImg.toPNG()).toEqual(fakePng)

    const linuxImg = await readClipboardNativeImageFromReader(
      createBufferReader({
        'Apple PNG pasteboard type': fakePng
      }),
      ['public.file-url'],
      'linux'
    )
    expect(linuxImg.isEmpty()).toBe(true)
  })
})
