import { memo, useMemo, useState } from 'react'
import { Code2, Copy, Download, FileText, PanelRightOpen } from 'lucide-react'
import { useWorkbenchStore } from '@/store/workbench-store'
import { showToast } from '@/components/ui/toast'
import { documentInfo } from './chat-markdown'

export async function downloadMarkdown(title: string, content: string): Promise<void> {
  try {
    const result = await window.workbenchApi.saveMarkdown(title, content)
    if (!result.canceled) showToast('Markdown 文档已保存', 'success')
  } catch (error) {
    showToast(error instanceof Error ? error.message : '保存 Markdown 失败', 'error')
  }
}

const actionClass =
  'inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-default disabled:opacity-50'

export const MarkdownDocumentCard = memo(function MarkdownDocumentCard({
  content,
  itemId,
  startOffset,
  pending
}: {
  content: string
  itemId: string
  startOffset: number
  pending: boolean
}): React.JSX.Element {
  const [source, setSource] = useState(false)
  const info = useMemo(() => documentInfo(content), [content])
  const preview = () => {
    useWorkbenchStore.getState().openArtifactPreview({
      title: info.title,
      language: 'markdown',
      content,
      liveMarkdown: pending ? { itemId, startOffset } : undefined
    })
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      showToast('Markdown 已复制', 'success')
    } catch {
      showToast('复制失败，请展开源码后手动复制', 'error')
    }
  }

  return (
    <section
      aria-label={info.title}
      className="my-3 flex min-w-0 flex-col gap-3 rounded-2xl bg-[var(--surface-code)] p-4"
    >
      <div className="flex min-w-0 items-start gap-3">
        <FileText className="mt-0.5 size-5 shrink-0 text-[var(--text-secondary)]" />
        <div className="min-w-0 flex-1">
          <div
            className="line-clamp-2 text-[14px] leading-5 font-semibold text-balance break-words"
            title={info.title}
          >
            {info.title}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs leading-5 text-[var(--text-secondary)] tabular-nums">
            {pending && <span className="wb-thinking-shimmer">生成中</span>}
            <span>Markdown</span>
            <span>{info.lines} 行</span>
            {info.headings > 0 && <span>{info.headings} 个标题</span>}
            {info.examples > 0 && <span>{info.examples} 段代码</span>}
          </div>
        </div>
        <button
          type="button"
          className={
            actionClass + ' text-[var(--text-secondary)] aria-expanded:bg-[var(--surface-active)]'
          }
          aria-expanded={source}
          onClick={() => setSource(!source)}
        >
          <Code2 className="size-3.5" />
          {source ? '收起' : '源码'}
        </button>
      </div>
      {source && (
        <pre className="thin-scroll max-h-[420px] overflow-auto text-xs leading-5 whitespace-pre-wrap">
          {content}
        </pre>
      )}
      <div className="-mx-1 flex flex-wrap items-center gap-1 text-[var(--text-secondary)]">
        <button
          type="button"
          className={actionClass + ' bg-[var(--surface-active)] text-[var(--text-primary)]'}
          onClick={preview}
        >
          <PanelRightOpen className="size-3.5" />
          预览文档
        </button>
        <button
          type="button"
          className={actionClass}
          disabled={!content}
          onClick={() => void copy()}
        >
          <Copy className="size-3.5" />
          复制 Markdown
        </button>
        <button
          type="button"
          className={actionClass}
          disabled={!content}
          onClick={() => void downloadMarkdown(info.title, content)}
        >
          <Download className="size-3.5" />
          下载 .md
        </button>
      </div>
    </section>
  )
})
