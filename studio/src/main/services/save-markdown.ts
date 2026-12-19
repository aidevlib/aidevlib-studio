import { writeFile } from 'node:fs/promises'
import type { SaveDialogOptions, SaveDialogReturnValue } from 'electron'

// Model-generated headings can contain paths, reserved names and long Unicode strings.
function suggestedName(title: string): string {
  const clean = Array.from(title, (ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch))
    .join('')
    .replace(/[<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.md$/i, '')
  const base = Array.from(clean)
    .slice(0, 60)
    .join('')
    .replace(/^[. -]+|[. -]+$/g, '')
  return !base || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base) ? '文档.md' : base + '.md'
}

export async function saveMarkdown(
  title: string,
  content: string,
  choose: (options: SaveDialogOptions) => Promise<SaveDialogReturnValue>
): Promise<{ canceled: boolean }> {
  if (typeof title !== 'string' || typeof content !== 'string')
    throw new Error('无效的 Markdown 文档')
  const { canceled, filePath } = await choose({
    title: '保存 Markdown 文档',
    defaultPath: suggestedName(title),
    filters: [{ name: 'Markdown 文档', extensions: ['md'] }]
  })
  if (canceled || !filePath) return { canceled: true }
  // Never overwrite a different path than the one confirmed by the native dialog.
  if (/\.md$/i.test(filePath)) await writeFile(filePath, content, 'utf8')
  else await writeFile(filePath + '.md', content, { encoding: 'utf8', flag: 'wx' })
  return { canceled: false }
}
