import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync } from 'node:fs'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface GithubReleaseAsset {
  name: string
  downloadUrl: string
  size: number
}

export interface ParsedMacYmlFileEntry {
  url: string
  sha512: string | null
  size: number | null
}

export interface ParsedLatestMacYml {
  version: string | null
  files: ParsedMacYmlFileEntry[]
  path: string | null
  sha512: string | null
  releaseDate: string | null
}

export interface MacZipSelection {
  zipAsset: GithubReleaseAsset | null
  latestMacYmlUrl: string | null
}

function stripYamlQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/**
 * Parses electron-builder's `latest-mac.yml` metadata without external YAML deps.
 */
export function parseLatestMacYml(yamlText: string): ParsedLatestMacYml {
  let version: string | null = null
  let primaryPath: string | null = null
  let primarySha512: string | null = null
  let releaseDate: string | null = null
  const files: ParsedMacYmlFileEntry[] = []

  let inFilesSection = false
  let currentFile: ParsedMacYmlFileEntry | null = null

  const flushCurrentFile = (): void => {
    if (currentFile && currentFile.url) {
      files.push(currentFile)
    }
    currentFile = null
  }

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const isTopLevel = !/^\s/.test(rawLine)
    if (isTopLevel) {
      if (inFilesSection) {
        flushCurrentFile()
        inFilesSection = false
      }
      if (trimmed === 'files:') {
        inFilesSection = true
        continue
      }
      const colonIdx = trimmed.indexOf(':')
      if (colonIdx <= 0) continue
      const key = trimmed.slice(0, colonIdx).trim()
      const val = stripYamlQuotes(trimmed.slice(colonIdx + 1))
      if (!val) continue
      if (key === 'version') version = val
      else if (key === 'path') primaryPath = val
      else if (key === 'sha512') primarySha512 = val
      else if (key === 'releaseDate') releaseDate = val
      continue
    }

    if (inFilesSection) {
      if (trimmed.startsWith('- ')) {
        flushCurrentFile()
        currentFile = { url: '', sha512: null, size: null }
        const rest = trimmed.slice(2).trim()
        const colonIdx = rest.indexOf(':')
        if (colonIdx > 0) {
          const k = rest.slice(0, colonIdx).trim()
          const v = stripYamlQuotes(rest.slice(colonIdx + 1))
          if (k === 'url') currentFile.url = v
          else if (k === 'sha512') currentFile.sha512 = v || null
          else if (k === 'size') {
            const parsed = Number.parseInt(v, 10)
            currentFile.size = Number.isFinite(parsed) ? parsed : null
          }
        }
        continue
      }
      if (currentFile) {
        const colonIdx = trimmed.indexOf(':')
        if (colonIdx > 0) {
          const k = trimmed.slice(0, colonIdx).trim()
          const v = stripYamlQuotes(trimmed.slice(colonIdx + 1))
          if (k === 'url') currentFile.url = v
          else if (k === 'sha512') currentFile.sha512 = v || null
          else if (k === 'size') {
            const parsed = Number.parseInt(v, 10)
            currentFile.size = Number.isFinite(parsed) ? parsed : null
          }
        }
      }
    }
  }

  if (inFilesSection) {
    flushCurrentFile()
  }

  return {
    version,
    files,
    path: primaryPath,
    sha512: primarySha512,
    releaseDate
  }
}

/**
 * Selects the matching macOS `.zip` update archive and `latest-mac.yml` from release assets.
 */
export function pickMacZipAsset(
  assets: readonly GithubReleaseAsset[],
  arch: string = process.arch
): MacZipSelection {
  const latestMacYml = assets.find((a) => a.name.toLowerCase() === 'latest-mac.yml') ?? null
  const zipAssets = assets.filter((a) => a.name.toLowerCase().endsWith('.zip'))
  if (zipAssets.length === 0) {
    return { zipAsset: null, latestMacYmlUrl: latestMacYml?.downloadUrl ?? null }
  }

  const isArm64 = arch === 'arm64'
  const hasArm64Tag = (name: string): boolean => name.toLowerCase().includes('arm64')

  const preferred =
    zipAssets.find((a) => (isArm64 ? hasArm64Tag(a.name) : !hasArm64Tag(a.name))) ??
    zipAssets[0] ??
    null

  return {
    zipAsset: preferred,
    latestMacYmlUrl: latestMacYml?.downloadUrl ?? null
  }
}

/**
 * Resolves the enclosing `.app` bundle path from an Electron executable path on macOS.
 */
export function resolveMacAppBundlePath(execPath: string): string | null {
  if (!execPath || typeof execPath !== 'string') return null
  const match = /^(.*?\.app)[/\\]Contents[/\\]MacOS[/\\][^/\\]+$/i.exec(execPath.trim())
  return match?.[1] ?? null
}

/**
 * Checks whether the current macOS `.app` bundle can be replaced in-place.
 */
export function canReplaceMacAppBundle(appBundlePath: string): {
  writable: boolean
  reason?: string
} {
  if (!appBundlePath) {
    return { writable: false, reason: '无法定位当前应用安装包路径' }
  }
  if (appBundlePath.startsWith('/Volumes/')) {
    return {
      writable: false,
      reason: '当前应用正从磁盘映像（DMG）运行，请先将 AiDevLib 拖入「应用程序」文件夹'
    }
  }
  if (appBundlePath.includes('/AppTranslocation/')) {
    return {
      writable: false,
      reason: '当前应用处于系统安全隔离路径（AppTranslocation），请先将其移至「应用程序」文件夹'
    }
  }
  const parentDir = dirname(appBundlePath)
  if (!existsSync(appBundlePath) || !existsSync(parentDir)) {
    return { writable: false, reason: '目标应用目录不存在' }
  }
  try {
    accessSync(appBundlePath, constants.W_OK)
    accessSync(parentDir, constants.W_OK)
    return { writable: true }
  } catch {
    return { writable: false, reason: '当前应用所在目录缺少写入权限' }
  }
}

/**
 * Extracts a macOS `.zip` update archive with `ditto` and locates the `.app` bundle.
 */
export async function extractMacZipApp(zipPath: string, extractDir: string): Promise<string> {
  await rm(extractDir, { recursive: true, force: true })
  await mkdir(extractDir, { recursive: true })

  await execFileAsync('/usr/bin/ditto', ['-xk', zipPath, extractDir], {
    maxBuffer: 10 * 1024 * 1024
  })

  const entries = readdirSync(extractDir, { withFileTypes: true })
  const appDirs = entries
    .filter((entry) => entry.isDirectory() && entry.name.toLowerCase().endsWith('.app'))
    .map((entry) => join(extractDir, entry.name))

  const preferredApp =
    appDirs.find((p) => p.toLowerCase().endsWith('/aidevlib.app')) ?? appDirs[0] ?? null

  if (!preferredApp || !existsSync(join(preferredApp, 'Contents', 'Info.plist'))) {
    throw new Error('更新包解压后未找到有效的 .app 应用包')
  }

  try {
    await execFileAsync('/usr/bin/xattr', ['-cr', preferredApp])
  } catch {
    // Best-effort quarantine cleanup; do not block update if xattr returns non-zero
  }

  return preferredApp
}

/**
 * Generates the detached POSIX shell script that waits for the running app to exit,
 * atomically swaps the `.app` bundle with backup rollback on failure, and relaunches.
 */
export function buildMacSwapScript(): string {
  return `#!/bin/sh
set -u

PID="$1"
TARGET_APP="$2"
NEW_APP="$3"
CLEANUP_DIR="$4"

# Wait up to 20s for the Electron main process to exit cleanly
ATTEMPTS=0
while kill -0 "$PID" 2>/dev/null; do
  ATTEMPTS=$((ATTEMPTS + 1))
  if [ "$ATTEMPTS" -ge 100 ]; then
    break
  fi
  sleep 0.2
done
sleep 0.5

BACKUP_APP="\${TARGET_APP}.backup-$$"

if ! mv "$TARGET_APP" "$BACKUP_APP"; then
  exit 1
fi

SWAP_OK=0
if mv "$NEW_APP" "$TARGET_APP" 2>/dev/null; then
  SWAP_OK=1
elif /usr/bin/ditto "$NEW_APP" "$TARGET_APP"; then
  SWAP_OK=1
fi

if [ "$SWAP_OK" -eq 1 ]; then
  /usr/bin/xattr -cr "$TARGET_APP" >/dev/null 2>&1 || true
  rm -rf "$BACKUP_APP" "$CLEANUP_DIR" >/dev/null 2>&1 || true
  /usr/bin/open "$TARGET_APP"
  exit 0
fi

# Roll back on failure so the user never ends up with a missing app
rm -rf "$TARGET_APP" >/dev/null 2>&1 || true
mv "$BACKUP_APP" "$TARGET_APP" >/dev/null 2>&1 || true
exit 1
`
}

export interface LaunchMacAppSwapperArgs {
  scriptPath: string
  pid: number
  targetAppPath: string
  newAppPath: string
  cleanupDir: string
}

/**
 * Writes the macOS swap script and launches it detached from the exiting Electron process.
 */
export async function launchMacAppSwapper(args: LaunchMacAppSwapperArgs): Promise<void> {
  await mkdir(dirname(args.scriptPath), { recursive: true })
  await writeFile(args.scriptPath, buildMacSwapScript(), 'utf8')
  await chmod(args.scriptPath, 0o755)

  const child = spawn(
    '/bin/sh',
    [args.scriptPath, String(args.pid), args.targetAppPath, args.newAppPath, args.cleanupDir],
    {
      detached: true,
      stdio: 'ignore'
    }
  )
  child.unref()
}
