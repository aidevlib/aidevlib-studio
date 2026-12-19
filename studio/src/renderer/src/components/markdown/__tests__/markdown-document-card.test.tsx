import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { StreamingMarkdown } from '../StreamingMarkdown'

const content = [
  '以下是文档',
  '```markdown',
  '# 接口设计',
  '```ts',
  'type Result = string',
  '```',
  '**验收**',
  '```'
].join('\n')

it('renders a single document card with actions in historical and streaming replies', () => {
  for (const streaming of [true, false]) {
    const html = renderToStaticMarkup(
      <StreamingMarkdown
        chatItemId="reply"
        streaming={streaming}
        content={streaming ? content.slice(0, -4) : content}
      />
    )
    expect(html).toContain('以下是文档')
    expect(html).toContain('接口设计')
    expect(html.match(/预览文档/g)).toHaveLength(1)
    expect(html).toContain('复制 Markdown')
    expect(html).toContain('下载 .md')
    expect(html).not.toContain('复制代码')
    expect(html).not.toContain('<strong>验收</strong>')
    expect(html.includes('生成中')).toBe(streaming)
  }
})

it('preserves ordinary code blocks and examples in Markdown file previews', () => {
  const code = renderToStaticMarkup(
    <StreamingMarkdown chatItemId="reply" content={'```ts\nx\n```'} />
  )
  const example = renderToStaticMarkup(<StreamingMarkdown content={'```md\n# 说明\n```'} />)
  for (const html of [code, example]) {
    expect(html).toContain('复制代码')
    expect(html).not.toContain('下载 .md')
  }
})
