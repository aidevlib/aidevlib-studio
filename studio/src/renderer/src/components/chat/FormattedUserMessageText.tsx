import { Fragment, memo, useMemo } from 'react'
import { FileTypeIcon, FolderIcon } from '@/components/file-tree'
import { openChatLink } from '@/lib/chat-link-router'
import { cn } from '@/lib/cn'
import { useActiveKnownSlashCategories } from '@/store/slash-command-store'
import {
  SlashCommandIcon,
  getCommandFlagChipStyle,
  getSlashCommandChipStyle,
  hasComposerTokens,
  parsePlainTextToComposerContent,
  type SlashCommandCategory
} from '@/components/composer/composer-token-nodes'

/**
 * Renders user turn text with read-only semantic badges for leading or inline `/command` and
 * `/skill` tokens, workflow flags, and inline `@file` mentions, matching the composer token
 * styling while keeping plain text intact.
 */
export const FormattedUserMessageText = memo(function FormattedUserMessageText({
  text,
  compact = false,
  knownCategories
}: {
  text: string
  compact?: boolean
  knownCategories?: ReadonlyMap<string, SlashCommandCategory>
}): React.JSX.Element {
  const activeKnownCategories = useActiveKnownSlashCategories()
  const resolvedCategories = knownCategories ?? activeKnownCategories

  const parsed = useMemo(
    () =>
      parsePlainTextToComposerContent(text, resolvedCategories, {
        fallbackUnknownSlashCategory: 'agent'
      }),
    [text, resolvedCategories]
  )

  const hasTokens = useMemo(() => hasComposerTokens(parsed), [parsed])

  if (!hasTokens) {
    return <>{text}</>
  }

  return (
    <>
      {parsed.content.map((para, pIdx) => {
        const nodes = para.content ?? []
        return (
          <Fragment key={pIdx}>
            {pIdx > 0 ? '\n' : null}
            {nodes.map((node, nIdx) => {
              if (node.type === 'text') {
                return <Fragment key={nIdx}>{node.text}</Fragment>
              }
              if (node.type === 'slashCommandChip') {
                const style = getSlashCommandChipStyle(
                  node.attrs.name,
                  node.attrs.category,
                  'bubble'
                )
                return (
                  <span
                    key={nIdx}
                    data-user-token="slash"
                    data-command={node.attrs.name}
                    data-category={node.attrs.category}
                    className={cn(
                      'mx-[1px] inline-flex -translate-y-[0.5px] items-center gap-1 rounded-md align-middle font-mono font-medium leading-none select-text',
                      compact ? 'h-[18px] px-1 text-[11px]' : 'h-[22px] px-1.5 text-[12.5px]',
                      style
                    )}
                  >
                    <SlashCommandIcon
                      name={node.attrs.name}
                      category={node.attrs.category}
                      className={compact ? 'size-2.5 shrink-0' : 'size-3 shrink-0'}
                    />
                    <span>/{node.attrs.name}</span>
                  </span>
                )
              }
              if (node.type === 'commandFlagChip') {
                const style = getCommandFlagChipStyle(node.attrs.flag, 'bubble')
                return (
                  <span
                    key={nIdx}
                    data-user-token="flag"
                    data-flag={node.attrs.flag}
                    className={cn(
                      'mx-[1px] inline-flex -translate-y-[0.5px] items-center rounded-md align-middle font-mono font-medium leading-none select-text',
                      compact ? 'h-[17px] px-1 text-[10.5px]' : 'h-[20px] px-1.5 text-[11.5px]',
                      style
                    )}
                  >
                    {node.attrs.flag}
                  </span>
                )
              }
              return (
                <button
                  key={nIdx}
                  type="button"
                  data-user-token="file"
                  data-file-path={node.attrs.path}
                  title={node.attrs.path}
                  onClick={() =>
                    void openChatLink(node.attrs.path, { label: node.attrs.name })
                  }
                  className={cn(
                    'mx-[1px] inline-flex max-w-[240px] -translate-y-[0.5px] cursor-pointer items-center gap-1 rounded-md bg-black/[0.07] align-middle font-medium leading-none text-[var(--text-primary)] ring-1 ring-inset ring-[var(--border-whisper)] transition-colors duration-120 hover:bg-black/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-white/[0.12] dark:hover:bg-white/[0.18]',
                    compact ? 'h-[18px] px-1 text-[11px]' : 'h-[22px] px-1.5 text-[12.5px]'
                  )}
                >
                  {node.attrs.isDirectory ? (
                    <FolderIcon
                      name={node.attrs.name}
                      className={compact ? 'size-3 shrink-0' : 'size-3.5 shrink-0'}
                    />
                  ) : (
                    <FileTypeIcon
                      name={node.attrs.name}
                      className={compact ? 'size-3 shrink-0' : 'size-3.5 shrink-0'}
                    />
                  )}
                  <span className="truncate">{node.attrs.name}</span>
                </button>
              )
            })}
          </Fragment>
        )
      })}
    </>
  )
})
