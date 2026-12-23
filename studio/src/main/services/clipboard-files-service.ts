import { readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { clipboard, nativeImage, type NativeImage } from 'electron'
import type { ChatAttachment } from '@aidevlib/agent-chat-engine'
import {
  basenameOfPath,
  formatAttachmentPathForProject,
  guessMimeTypeFromPath,
  isRasterImagePath
} from '../../shared/clipboard-files'

export const CLIPBOARD_FILE_LIST_MAX_BYTES = 256 * 1024
export const WINDOWS_FILE_NAME_W_MAX_BYTES = 64 * 1024
export const MAX_LOCAL_IMAGE_INLINE_BYTES = 20 * 1024 * 1024
export const MAX_ATTACHED_FILES_PER_ACTION = 50

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"'
}

export type ClipboardBufferReader = {
  readBuffer: (format: string) => Buffer | Promise<Buffer>
}

export function nativeClipboardFormat(format: string): string {
  return `electron application/osclipboard;format="${format}"`
}

export function clipboardFilePathsFromUrls(
  urls: readonly string[],
  platform: NodeJS.Platform
): string[] {
  if (
    urls.length === 0 ||
    urls.some((url) => !url.startsWith('file://') || url.startsWith('file:///.file/id='))
  ) {
    return []
  }
  try {
    const paths = urls.map((url) => fileURLToPath(url, { windows: platform === 'win32' }))
    return paths.some((p) => !p || p.includes('\0')) ? [] : paths
  } catch {
    return []
  }
}

export function clipboardFilePathsFromUriList(
  buffer: Buffer,
  platform: NodeJS.Platform
): string[] {
  if (buffer.byteLength === 0 || buffer.byteLength > CLIPBOARD_FILE_LIST_MAX_BYTES) {
    return []
  }
  const urls = buffer
    .toString('utf8')
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
  return clipboardFilePathsFromUrls(urls, platform)
}

function isOrdinaryUncShare(share: string | undefined): boolean {
  return typeof share === 'string' && share.length > 0 && share.toLowerCase() !== 'pipe'
}

export function isFullyQualifiedWindowsPath(filePath: string): boolean {
  if (/^[A-Za-z]:[\\/]/.test(filePath)) {
    return true
  }
  if (/^\\\\\?\\[A-Za-z]:\\/.test(filePath)) {
    return true
  }
  const extendedUnc = /^\\\\\?\\UNC\\[^\\/]+\\([^\\/]+)(?:\\|$)/i.exec(filePath)
  if (extendedUnc) {
    return isOrdinaryUncShare(extendedUnc[1])
  }
  const unc = /^[/\\]{2}(?![?.][/\\])[^/\\]+[/\\]([^/\\]+)(?:[/\\]|$)/.exec(filePath)
  return isOrdinaryUncShare(unc?.[1])
}

export function decodeWindowsFileNameW(value: Buffer): string | null {
  if (
    value.byteLength < 2 ||
    value.byteLength > WINDOWS_FILE_NAME_W_MAX_BYTES ||
    value.byteLength % 2 !== 0 ||
    value.readUInt16LE(value.byteLength - 2) !== 0
  ) {
    return null
  }
  let end = value.byteLength - 2
  while (end >= 2 && value.readUInt16LE(end - 2) === 0) {
    end -= 2
  }
  const filePath = value.subarray(0, end).toString('utf16le')
  if (!filePath || filePath.includes('\0') || !isFullyQualifiedWindowsPath(filePath)) {
    return null
  }
  return filePath
}

function hasAtMostOneShellItem(value: Buffer): boolean {
  if (value.byteLength === 0) {
    return true
  }
  return value.byteLength >= 12 && value.readUInt32LE(0) === 1
}

export function readWindowsCopiedFilePath(formats: {
  fileNameW: Buffer
  shellIdListArray: Buffer
}): string | null {
  return hasAtMostOneShellItem(formats.shellIdListArray)
    ? decodeWindowsFileNameW(formats.fileNameW)
    : null
}

function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|apos|gt|lt|quot));/g,
    (_entity, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (decimal) return String.fromCodePoint(Number(decimal))
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
      return XML_ENTITIES[name ?? ''] ?? ''
    }
  )
}

export function parseMacFilenamesPlist(plistXml: string): string[] {
  const paths: string[] = []
  for (const match of plistXml.matchAll(/<string>([^<]*)<\/string>/g)) {
    const decoded = decodeXmlEntities(match[1] ?? '').trim()
    if (decoded) {
      paths.push(decoded)
    }
  }
  return paths
}

async function readBoundedUtf8(reader: ClipboardBufferReader, format: string): Promise<string> {
  const buffer = await reader.readBuffer(format)
  if (buffer.byteLength === 0 || buffer.byteLength > CLIPBOARD_FILE_LIST_MAX_BYTES) {
    return ''
  }
  return buffer.toString('utf8')
}

/** Read copied local file paths from a clipboard buffer reader across macOS, Windows, and Linux. */
export async function readClipboardCopiedFilePathsFromReader(
  reader: ClipboardBufferReader,
  platform: NodeJS.Platform = process.platform
): Promise<string[]> {
  try {
    const uriList = await reader.readBuffer('text/uri-list')
    if (uriList.byteLength > 0) {
      const paths = clipboardFilePathsFromUriList(uriList, platform)
      if (platform === 'win32' && !paths.every(isFullyQualifiedWindowsPath)) {
        return []
      }
      if (paths.length > 0) {
        return paths
      }
    }

    if (platform === 'darwin') {
      const plist = await readBoundedUtf8(reader, 'NSFilenamesPboardType')
      const listed = parseMacFilenamesPlist(plist)
      if (listed.length > 0) {
        return listed
      }
      const singleUrl = (await readBoundedUtf8(reader, 'public.file-url')).trim()
      return singleUrl ? clipboardFilePathsFromUrls([singleUrl], 'darwin') : []
    }

    if (platform === 'win32') {
      const [fileNameW, shellIdListArray] = await Promise.all([
        reader.readBuffer('FileNameW'),
        reader.readBuffer('Shell IDList Array')
      ])
      const filePath = readWindowsCopiedFilePath({ fileNameW, shellIdListArray })
      return filePath ? [filePath] : []
    }

    return []
  } catch {
    return []
  }
}

/** Read copied file paths from the OS clipboard using Electron 45 async clipboard.read(). */
export async function readClipboardCopiedFilePaths(): Promise<string[]> {
  try {
    const items = await clipboard.read()
    if (!items || items.length === 0) return []

    const cache = new Map<string, Promise<Buffer>>()
    const reader: ClipboardBufferReader = {
      readBuffer: (format) => {
        const cached = cache.get(format)
        if (cached) return cached

        const promise = (async () => {
          for (const type of [format, nativeClipboardFormat(format)]) {
            const item = items.find((entry) => entry.types.includes(type))
            if (!item) continue
            const blob = await item.getType(type)
            if (!(blob instanceof Blob)) continue
            if (blob.size > CLIPBOARD_FILE_LIST_MAX_BYTES) {
              return Buffer.alloc(0)
            }
            return Buffer.from(await blob.arrayBuffer())
          }
          return Buffer.alloc(0)
        })()
        cache.set(format, promise)
        return promise
      }
    }

    return await readClipboardCopiedFilePathsFromReader(reader, process.platform)
  } catch {
    return []
  }
}

export async function readClipboardNativeImageFromReader(
  reader: ClipboardBufferReader,
  availableFormats: readonly string[],
  platform: NodeJS.Platform = process.platform
): Promise<NativeImage> {
  const imageTypes = availableFormats.filter((type) => type.startsWith('image/'))
  const formats = [
    ...new Set([
      'image/png',
      ...imageTypes,
      // On macOS Electron 45.6.1, screenshots copied alongside a file URL can hide image/png
      // while keeping raw bytes under legacy Apple PNG / TIFF pasteboard types.
      ...(platform === 'darwin'
        ? ['public.png', 'Apple PNG pasteboard type', 'public.tiff']
        : [])
    ])
  ]
  for (const format of formats) {
    const buffer = await reader.readBuffer(format)
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_LOCAL_IMAGE_INLINE_BYTES) {
      continue
    }
    const image = nativeImage.createFromBuffer(buffer)
    if (!image.isEmpty()) {
      return image
    }
  }
  return nativeImage.createEmpty()
}

/** Read a clipboard image attachment (including macOS legacy Apple PNG fallback when file URLs hide image/png). */
export async function readClipboardImageAttachment(): Promise<ChatAttachment | null> {
  try {
    let image = nativeImage.createEmpty()
    const items = await clipboard.read().catch(() => [])
    if (items && items.length > 0) {
      const availableFormats = [...new Set(items.flatMap((entry) => entry.types))]
      const cache = new Map<string, Promise<Buffer>>()
      const reader: ClipboardBufferReader = {
        readBuffer: (format) => {
          const cached = cache.get(format)
          if (cached) return cached
          const promise = (async () => {
            for (const type of [format, nativeClipboardFormat(format)]) {
              const item = items.find((entry) => entry.types.includes(type))
              if (!item) continue
              const blob = await item.getType(type)
              if (!(blob instanceof Blob)) continue
              if (blob.size > MAX_LOCAL_IMAGE_INLINE_BYTES) {
                return Buffer.alloc(0)
              }
              return Buffer.from(await blob.arrayBuffer())
            }
            return Buffer.alloc(0)
          })()
          cache.set(format, promise)
          return promise
        }
      }
      image = await readClipboardNativeImageFromReader(reader, availableFormats, process.platform)
    }

    if (image.isEmpty()) return null
    const png = image.toPNG()
    if (png.byteLength === 0 || png.byteLength > MAX_LOCAL_IMAGE_INLINE_BYTES) {
      return null
    }
    return {
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: 'image',
      name: 'clipboard-image.png',
      mimeType: 'image/png',
      base64: png.toString('base64'),
      sizeBytes: png.byteLength
    }
  } catch {
    return null
  }
}

/**
 * Inspect local filesystem paths and convert them into ChatAttachment objects:
 * - Raster images (<= 20 MB) -> kind: 'image' with inline base64 + project-formatted path
 * - Other files & directories -> kind: 'file' with project-formatted path
 */
export async function resolveLocalFileAttachments(
  paths: readonly string[],
  projectRoot?: string | null
): Promise<ChatAttachment[]> {
  const uniquePaths: string[] = []
  const seen = new Set<string>()
  for (const raw of paths) {
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    uniquePaths.push(trimmed)
    if (uniquePaths.length >= MAX_ATTACHED_FILES_PER_ACTION) break
  }

  const resolved: ChatAttachment[] = []
  for (const absPath of uniquePaths) {
    try {
      const info = await stat(absPath)
      const name = basenameOfPath(absPath)
      const displayPath = formatAttachmentPathForProject(absPath, projectRoot)

      if (info.isDirectory()) {
        resolved.push({
          id: `file-${displayPath}`,
          kind: 'file',
          name,
          mimeType: 'inode/directory',
          path: displayPath
        })
        continue
      }

      if (!info.isFile()) continue

      const mimeType = guessMimeTypeFromPath(absPath)
      if (
        isRasterImagePath(absPath) &&
        info.size > 0 &&
        info.size <= MAX_LOCAL_IMAGE_INLINE_BYTES
      ) {
        const bytes = await readFile(absPath)
        resolved.push({
          id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'image',
          name,
          mimeType,
          path: displayPath,
          base64: bytes.toString('base64'),
          sizeBytes: info.size
        })
      } else {
        resolved.push({
          id: `file-${displayPath}`,
          kind: 'file',
          name,
          mimeType,
          path: displayPath,
          sizeBytes: info.size
        })
      }
    } catch {
      // Skip unreadable or non-existent paths
    }
  }

  return resolved
}
