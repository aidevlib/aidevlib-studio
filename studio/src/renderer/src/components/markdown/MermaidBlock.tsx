import { memo, useEffect, useId, useState } from 'react'
import { Code2, Eye } from 'lucide-react'
import { CodeBlockView } from './CodeBlockView'

let mermaidReady: Promise<typeof import('mermaid').default> | null = null

function getMermaid(): Promise<typeof import('mermaid').default> {
  mermaidReady ??= import('mermaid').then((mod) => mod.default)
  return mermaidReady
}

export const MermaidBlock = memo(function MermaidBlock({
  source
}: {
  source: string
}): React.JSX.Element {
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, '')
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [showSource, setShowSource] = useState(false)

  useEffect(() => {
    let active = true
    const isDark = document.documentElement.classList.contains('dark')
    void getMermaid()
      .then(async (m) => {
        m.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'default',
          securityLevel: 'strict'
        })
        const { svg: rendered } = await m.render(`wb-mmd-${rawId}`, source)
        if (active) {
          setSvg(rendered)
          setFailed(false)
        }
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [rawId, source])

  if (failed || showSource) {
    return (
      <div className="my-3.5">
        {!failed && (
          <div className="mb-1 flex justify-end">
            <button
              type="button"
              onClick={() => setShowSource(false)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Eye className="size-3.5" />
              查看图表
            </button>
          </div>
        )}
        <CodeBlockView code={source} language="mermaid" />
      </div>
    )
  }

  return (
    <div className="my-3.5 overflow-hidden rounded-2xl bg-[var(--surface-code)]">
      <div className="flex h-9 items-center justify-between bg-[var(--surface-code-header)] px-3.5 text-xs text-[var(--text-secondary)]">
        <span className="font-mono text-[11px] font-medium">mermaid</span>
        <button
          type="button"
          onClick={() => setShowSource(true)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        >
          <Code2 className="size-3.5" />
          源码
        </button>
      </div>
      <div className="thin-scroll flex justify-center overflow-x-auto p-4">
        {svg ? (
          <div
            className="max-w-full [&>svg]:h-auto [&>svg]:max-w-full"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : (
          <span className="py-4 text-xs text-[var(--text-tertiary)]">正在渲染图表…</span>
        )}
      </div>
    </div>
  )
})
