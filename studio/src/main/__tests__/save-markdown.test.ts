import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveMarkdown } from '../services/save-markdown'

describe('saveMarkdown', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'studio-md-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('suggests a safe filename and saves the exact UTF-8 body including line endings', async () => {
    const body = '# 文档 🎛️\r\n\r\n```ts\r\nx\r\n```\r\n末尾  '
    const filePath = join(dir, '验收.md')
    await saveMarkdown('../../项目/工作区:需求?.md', body, async (options) => {
      expect(options.defaultPath).toBe('项目-工作区-需求.md')
      expect(options.filters?.[0].extensions).toEqual(['md'])
      return { canceled: false, filePath }
    })
    expect(await readFile(filePath, 'utf8')).toBe(body)
  })

  it('does not write when canceled or use reserved device names', async () => {
    const result = await saveMarkdown('CON.md', 'text', async (options) => {
      expect(options.defaultPath).toBe('文档.md')
      return { canceled: true, filePath: join(dir, 'ignored.md') }
    })
    expect(result.canceled).toBe(true)
    expect(await readdir(dir)).toEqual([])
  })

  it('adds a missing extension without clobbering an unconfirmed destination', async () => {
    const filePath = join(dir, 'report')
    await writeFile(filePath + '.md', 'old')
    await expect(
      saveMarkdown('doc', 'new', async () => ({ filePath, canceled: false }))
    ).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(filePath + '.md', 'utf8')).toBe('old')
  })
})
