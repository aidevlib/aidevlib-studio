import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, ListTree, PanelRightClose } from 'lucide-react'
import { StreamingMarkdown } from './StreamingMarkdown'
import {
  extractMarkdownHeadings,
  stripMarkdownFrontmatter,
  type MarkdownHeadingItem
} from './markdown-toc'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/cn'

const WIDE_TOC_MIN_WIDTH = 760

const DEPTH_PADDING_CLASSES = ['pl-2', 'pl-4', 'pl-6', 'pl-8'] as const

export interface MarkdownDocumentWithTocProps {
  content: string
  /** Key that resets scroll position & active heading when switching documents. */
  scrollKey?: string
  /** Optional max-width class for the prose column (default: 'max-w-[820px]'). */
  maxWidthClassName?: string
  /** Optional extra class on the inner prose wrapper. */
  proseClassName?: string
  /** Optional class on the outer container. */
  className?: string
}

interface TocOutlineListProps {
  headings: readonly MarkdownHeadingItem[]
  activeIndex: number
  onSelect: (index: number) => void
  autoScrollActive?: boolean
}

function TocOutlineList({
  headings,
  activeIndex,
  onSelect,
  autoScrollActive = false
}: TocOutlineListProps): React.JSX.Element {
  const activeBtnRef = useRef<HTMLButtonElement | null>(null)

  const minLevel = useMemo(() => {
    let min = 4
    for (const h of headings) {
      if (h.level < min) min = h.level
    }
    return min
  }, [headings])

  useEffect(() => {
    if (!autoScrollActive) return
    activeBtnRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, autoScrollActive])

  return (
    <nav aria-label="文档目录" className="space-y-0.5">
      {headings.map((item) => {
        const depth = Math.min(3, Math.max(0, item.level - minLevel))
        const isActive = item.index === activeIndex
        return (
          <button
            key={`${item.index}-${item.level}-${item.text}`}
            ref={isActive ? activeBtnRef : undefined}
            type="button"
            title={item.text}
            onClick={() => onSelect(item.index)}
            className={cn(
              'flex w-full cursor-pointer items-center rounded-md py-1.5 pr-2 text-left text-[12px] leading-snug transition-[background-color,color] duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
              DEPTH_PADDING_CLASSES[depth],
              isActive
                ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
              depth === 0 && !isActive && 'font-medium text-[var(--text-primary)]/85'
            )}
          >
            <span className="line-clamp-2 break-words">{item.text}</span>
          </button>
        )
      })}
    </nav>
  )
}

export function MarkdownDocumentWithToc({
  content,
  scrollKey,
  maxWidthClassName = 'max-w-[820px]',
  proseClassName,
  className
}: MarkdownDocumentWithTocProps): React.JSX.Element {
  const outerRef = useRef<HTMLDivElement | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const headingElsRef = useRef<HTMLElement[]>([])
  const programmaticScrollUntilRef = useRef(0)
  const rafRef = useRef<number | null>(null)

  const [isWide, setIsWide] = useState(true)
  const [tocOpen, setTocOpen] = useState(true)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [metaExpanded, setMetaExpanded] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [prevScrollKey, setPrevScrollKey] = useState(scrollKey)

  if (prevScrollKey !== scrollKey) {
    setPrevScrollKey(scrollKey)
    setActiveIndex(0)
    setMetaExpanded(false)
    setPopoverOpen(false)
  }

  const { frontmatter, body } = useMemo(() => stripMarkdownFrontmatter(content), [content])
  const headings = useMemo(() => extractMarkdownHeadings(body), [body])
  const effectiveActiveIndex = activeIndex < headings.length ? activeIndex : 0
  const hasToc = headings.length >= 2

  // Observe container width so wide views get a persistent right TOC rail and narrow panes get a floating popover
  useEffect(() => {
    const el = outerRef.current
    if (!el) return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) {
        setIsWide(entry.contentRect.width >= WIDE_TOC_MIN_WIDTH)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Reset scroll position when switching documents
  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0
    }
  }, [scrollKey])

  // Sync live DOM heading nodes after Markdown renders
  useEffect(() => {
    const root = contentRef.current
    headingElsRef.current = root
      ? Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3, h4'))
      : []
  }, [body])

  const updateActiveFromScroll = useCallback(() => {
    const container = scrollContainerRef.current
    const els = headingElsRef.current
    if (!container || els.length === 0) return
    if (Date.now() < programmaticScrollUntilRef.current) return

    const containerRect = container.getBoundingClientRect()
    const nearBottom =
      container.scrollTop + container.clientHeight >= container.scrollHeight - 12
    if (nearBottom) {
      setActiveIndex(els.length - 1)
      return
    }

    let currentIdx = 0
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      if (!el) continue
      const topDelta = el.getBoundingClientRect().top - containerRect.top
      if (topDelta <= 48) {
        currentIdx = i
      } else {
        break
      }
    }
    setActiveIndex(currentIdx)
  }, [])

  useEffect(() => {
    const container = scrollContainerRef.current
    if (!container || !hasToc) return

    const onScroll = (): void => {
      if (rafRef.current !== null) return
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null
        updateActiveFromScroll()
      })
    }

    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [hasToc, updateActiveFromScroll])

  const handleJumpToHeading = useCallback((index: number) => {
    const container = scrollContainerRef.current
    const target = headingElsRef.current[index]
    if (!container || !target) return

    const containerRect = container.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const nextTop = container.scrollTop + (targetRect.top - containerRect.top) - 16

    programmaticScrollUntilRef.current = Date.now() + 450
    setActiveIndex(index)
    setPopoverOpen(false)
    container.scrollTo({
      top: Math.max(0, nextTop),
      behavior: 'smooth'
    })
  }, [])

  return (
    <div ref={outerRef} className={cn('relative flex min-h-0 flex-1 overflow-hidden', className)}>
      {/* Scrollable Markdown Prose Region */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Keep the outline control clear of headings even while scrolling. */}
        {hasToc && (!isWide || !tocOpen) && (
          <div className="flex shrink-0 justify-end px-4 pt-2">
            {isWide ? (
              <Tooltip content="展开目录大纲" side="left">
                <button
                  type="button"
                  aria-label="展开目录大纲"
                  onClick={() => setTocOpen(true)}
                  className="pointer-events-auto inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-elevated)]/90 px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] shadow-xs backdrop-blur-md transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <ListTree className="size-3.5" />
                  <span>目录</span>
                  <span className="tabular-nums text-[var(--text-tertiary)]">
                    {headings.length}
                  </span>
                </button>
              </Tooltip>
            ) : (
              <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      aria-label="查看文档目录"
                      className="pointer-events-auto inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-elevated)]/90 px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] shadow-xs backdrop-blur-md transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-active)] data-[popup-open]:text-[var(--text-primary)]"
                    >
                      <ListTree className="size-3.5" />
                      <span>目录</span>
                      <span className="tabular-nums text-[var(--text-tertiary)]">
                        {headings.length}
                      </span>
                    </button>
                  }
                />
                <PopoverContent
                  side="bottom"
                  align="end"
                  sideOffset={6}
                  className="w-[248px] p-2"
                >
                  <div className="mb-1.5 flex items-center justify-between px-2 pt-0.5 text-[11px] font-medium text-[var(--text-tertiary)]">
                    <span>文档目录</span>
                    <span className="tabular-nums">{headings.length}</span>
                  </div>
                  <div className="thin-scroll max-h-[60vh] overflow-y-auto">
                    <TocOutlineList
                      headings={headings}
                      activeIndex={effectiveActiveIndex}
                      onSelect={handleJumpToHeading}
                    />
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>
        )}

        <div
          ref={scrollContainerRef}
          className={cn(
            'thin-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-6 pb-5',
            hasToc && (!isWide || !tocOpen) ? 'pt-2' : 'pt-5'
          )}
        >
          <div ref={contentRef} className={cn('mx-auto w-full', maxWidthClassName, proseClassName)}>
            {frontmatter && (
              <div className="mb-4">
                <button
                  type="button"
                  onClick={() => setMetaExpanded((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] font-medium text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <ChevronRight
                    className={cn(
                      'size-3.5 transition-transform duration-150',
                      metaExpanded && 'rotate-90'
                    )}
                  />
                  <span>文档元信息</span>
                </button>
                {metaExpanded && (
                  <pre className="thin-scroll mt-1.5 overflow-x-auto bg-[var(--surface-pill)]/55 px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                    {frontmatter}
                  </pre>
                )}
              </div>
            )}

            <StreamingMarkdown content={body} />
          </div>
        </div>
      </div>

      {/* Persistent Right-Side TOC Rail (wide mode only) */}
      {hasToc && isWide && tocOpen && (
        <aside
          aria-label="文档目录侧栏"
          className="flex h-full w-[220px] shrink-0 flex-col border-l border-[var(--border-whisper)] bg-[var(--surface-canvas)]"
        >
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-whisper)] px-3">
            <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
              <ListTree className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
              <span>目录</span>
              <span className="tabular-nums text-[var(--text-tertiary)]">{headings.length}</span>
            </div>
            <Tooltip content="收起目录" side="left">
              <button
                type="button"
                aria-label="收起目录"
                onClick={() => setTocOpen(false)}
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <PanelRightClose className="size-3.5" />
              </button>
            </Tooltip>
          </div>
          <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2">
            <TocOutlineList
              headings={headings}
              activeIndex={effectiveActiveIndex}
              onSelect={handleJumpToHeading}
              autoScrollActive
            />
          </div>
        </aside>
      )}
    </div>
  )
}
