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

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
}

function stripInnerHtmlTags(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
}

function looksLikeHtmlReleaseNotes(text: string): boolean {
  const withoutCode = text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]+`/g, '')
  if (/<(?:h[1-6]|ul|ol|li|p|div|blockquote|pre|hr|table)\b[^>]*>/i.test(withoutCode)) {
    return true
  }
  return /<(strong|b|em|i|code|a)\b[^>]*>[\s\S]*?<\/\1>/i.test(withoutCode)
}

/**
 * Converts GitHub / electron-updater HTML release notes back into clean Markdown
 * while preserving pure Markdown inputs (including inline code snippets like `<br>`).
 */
export function htmlReleaseNotesToMarkdown(input: string): string {
  const trimmed = input.replace(/\r\n/g, '\n').trim()
  if (!trimmed || !looksLikeHtmlReleaseNotes(trimmed)) {
    return trimmed
  }

  const protectedBlocks: string[] = []
  const stashToken = (markdown: string): string => {
    const idx = protectedBlocks.length
    protectedBlocks.push(markdown)
    return `\u0000CODE_TOKEN_${idx}\u0000`
  }

  let out = trimmed

  // 1. Protect <pre><code>...</code></pre> and standalone <pre>...</pre> first
  out = out.replace(
    /<pre\b[^>]*>\s*<code(?:\s+[^>]*)?>([\s\S]*?)<\/code>\s*<\/pre>/gi,
    (_m, body: string) => {
      const code = decodeHtmlEntities(stripInnerHtmlTags(body)).replace(/^\n+|\n+$/g, '')
      return `\n\n${stashToken(`\`\`\`\n${code}\n\`\`\``)}\n\n`
    }
  )
  out = out.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, body: string) => {
    const code = decodeHtmlEntities(stripInnerHtmlTags(body)).replace(/^\n+|\n+$/g, '')
    return `\n\n${stashToken(`\`\`\`\n${code}\n\`\`\``)}\n\n`
  })

  // 2. Protect inline <code>...</code>
  out = out.replace(/<code(?:\s+[^>]*)?>([\s\S]*?)<\/code>/gi, (_m, body: string) => {
    const rawCode = decodeHtmlEntities(stripInnerHtmlTags(body)).replace(/\s*\n+\s*/g, ' ').trim()
    if (!rawCode) return ''
    const fence = rawCode.includes('`') ? '``' : '`'
    const padded = rawCode.startsWith('`') || rawCode.endsWith('`') ? ` ${rawCode} ` : rawCode
    return stashToken(`${fence}${padded}${fence}`)
  })

  // 3. Inline links and emphasis
  out = out.replace(
    /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, q1: string, q2: string, q3: string, inner: string) => {
      const href = decodeHtmlEntities((q1 || q2 || q3 || '').trim())
      const label = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      if (!href) return label
      return `[${label || href}](${href})`
    }
  )
  out = out.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, inner: string) => {
    const text = inner.trim()
    return text ? `**${text}**` : ''
  })
  out = out.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, inner: string) => {
    const text = inner.trim()
    return text ? `*${text}*` : ''
  })
  out = out.replace(/<(del|s|strike)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, inner: string) => {
    const text = inner.trim()
    return text ? `~~${text}~~` : ''
  })

  // 4. Headings, dividers, line breaks, and blockquotes
  out = out.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
    const hashes = '#'.repeat(Number(level))
    const text = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    return text ? `\n\n${hashes} ${text}\n\n` : '\n\n'
  })
  out = out.replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n')
  out = out.replace(/<br\s*\/?>/gi, '\n')
  out = out.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const cleaned = inner
      .replace(/<\/?p\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .trim()
    if (!cleaned) return '\n\n'
    const quoted = cleaned
      .split('\n')
      .map((line) => `> ${line.trim()}`)
      .join('\n')
    return `\n\n${quoted}\n\n`
  })

  // 5. Ordered and unordered lists
  const formatListItems = (inner: string, ordered: boolean): string => {
    let index = 0
    const items: string[] = []
    inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, itemHtml: string) => {
      index += 1
      const itemText = itemHtml
        .replace(/<\/?p\b[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .join(' ')
      if (itemText) {
        items.push(`${ordered ? `${index}.` : '-'} ${itemText}`)
      }
      return ''
    })
    return items.length > 0 ? `\n\n${items.join('\n')}\n\n` : '\n\n'
  }

  out = out.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner: string) =>
    formatListItems(inner, true)
  )
  out = out.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_m, inner: string) =>
    formatListItems(inner, false)
  )
  // Fallback for orphan <li>
  out = out.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => {
    const text = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    return text ? `\n- ${text}` : ''
  })

  // 6. Paragraphs, remaining tags, entities, and restore protected code tokens
  out = out.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, '\n\n$1\n\n')
  out = out.replace(/<\/?(?:div|span|section|article|header|footer|ul|ol)\b[^>]*>/gi, '\n')
  out = out.replace(/<[^>]+>/g, '')
  out = decodeHtmlEntities(out)

  // Restore code tokens (loop handles tokens inside blockquotes or paragraphs cleanly)
  for (let i = 0; i < protectedBlocks.length; i++) {
    out = out.replace(`\u0000CODE_TOKEN_${i}\u0000`, () => protectedBlocks[i])
  }

  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Normalizes `electron-updater`'s polymorphic `releaseNotes` field into plain Markdown text.
 */
export function normalizeReleaseNotesBody(raw: unknown): string {
  if (typeof raw === 'string') {
    return htmlReleaseNotesToMarkdown(raw)
  }
  if (Array.isArray(raw)) {
    const blocks: string[] = []
    for (const item of raw) {
      if (item && typeof item === 'object') {
        const rec = item as { version?: unknown; note?: unknown }
        const note = typeof rec.note === 'string' ? htmlReleaseNotesToMarkdown(rec.note) : ''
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
