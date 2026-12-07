import { APP_RELEASES_URL, type ReleaseNoteEntry } from './update-contract'

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '')
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersion(raw)
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  }
}

/**
 * Compares two SemVer strings. Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa && !pb) return normalizeVersion(a).localeCompare(normalizeVersion(b))
  if (!pa) return -1
  if (!pb) return 1

  if (pa.major !== pb.major) return pa.major - pb.major
  if (pa.minor !== pb.minor) return pa.minor - pb.minor
  if (pa.patch !== pb.patch) return pa.patch - pb.patch

  const aPre = pa.prerelease
  const bPre = pb.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1

  const len = Math.max(aPre.length, bPre.length)
  for (let i = 0; i < len; i++) {
    const ai = aPre[i]
    const bi = bPre[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    if (ai === bi) continue
    const aNum = /^\d+$/.test(ai)
    const bNum = /^\d+$/.test(bi)
    if (aNum && bNum) return Number(ai) - Number(bi)
    if (aNum) return -1
    if (bNum) return 1
    return ai < bi ? -1 : 1
  }
  return 0
}

/**
 * Parses Keep-a-Changelog formatted Markdown (`## [0.1.0] - 2026-12-07`) into structured entries.
 */
export function parseChangelogMarkdown(
  markdown: string,
  releasesBaseUrl: string = APP_RELEASES_URL
): ReleaseNoteEntry[] {
  if (!markdown || !markdown.trim()) return []
  const normalized = markdown.replace(/\r\n/g, '\n')
  const parts = normalized.split(/^##\s+/m).slice(1)
  const entries: ReleaseNoteEntry[] = []

  for (const part of parts) {
    const firstNewline = part.indexOf('\n')
    const heading = (firstNewline >= 0 ? part.slice(0, firstNewline) : part).trim()
    const body = (firstNewline >= 0 ? part.slice(firstNewline + 1) : '').trim()

    const match =
      /^\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s*[-–—]\s*(\d{4}-\d{2}-\d{2}))?(.*)$/.exec(
        heading
      )
    if (!match) continue

    const version = match[1]
    const dateStr = match[2] ?? null
    const extraTitle = match[3]?.trim().replace(/^[-–—·:\s]+/, '') ?? ''
    const tagName = `v${version}`

    entries.push({
      version,
      tagName,
      title: extraTitle ? `AiDevLib ${tagName} · ${extraTitle}` : `AiDevLib ${tagName}`,
      publishedAt: dateStr,
      notesMarkdown: body,
      releaseUrl: `${releasesBaseUrl}/tag/${tagName}`,
      prerelease: version.includes('-'),
      source: 'bundled'
    })
  }

  return entries.sort((a, b) => compareSemver(b.version, a.version))
}

/**
 * Merges live GitHub Releases with locally bundled `CHANGELOG.md` entries.
 * Prefers GitHub release metadata (publish date, HTML URL, live notes), while falling back
 * to bundled changelog Markdown when a release has an empty body or offline.
 */
export function mergeReleaseNotes(
  githubReleases: readonly ReleaseNoteEntry[],
  bundledEntries: readonly ReleaseNoteEntry[]
): ReleaseNoteEntry[] {
  const byVersion = new Map<string, ReleaseNoteEntry>()

  for (const item of bundledEntries) {
    const key = normalizeVersion(item.version)
    byVersion.set(key, { ...item, version: key })
  }

  for (const gh of githubReleases) {
    const key = normalizeVersion(gh.version)
    const existing = byVersion.get(key)
    const notesMarkdown = gh.notesMarkdown.trim() || existing?.notesMarkdown || ''
    byVersion.set(key, {
      ...gh,
      version: key,
      notesMarkdown,
      publishedAt: gh.publishedAt ?? existing?.publishedAt ?? null
    })
  }

  return [...byVersion.values()].sort((a, b) => compareSemver(b.version, a.version))
}

/**
 * Normalizes `electron-updater`'s polymorphic `releaseNotes` field into plain Markdown text.
 */
export function normalizeReleaseNotesBody(raw: unknown): string {
  if (typeof raw === 'string') {
    return raw.trim()
  }
  if (Array.isArray(raw)) {
    const blocks: string[] = []
    for (const item of raw) {
      if (item && typeof item === 'object') {
        const rec = item as { version?: unknown; note?: unknown }
        const note = typeof rec.note === 'string' ? rec.note.trim() : ''
        if (note) {
          const ver = typeof rec.version === 'string' ? rec.version.trim() : ''
          blocks.push(ver ? `### v${normalizeVersion(ver)}\n${note}` : note)
        }
      }
    }
    return blocks.join('\n\n').trim()
  }
  return ''
}
