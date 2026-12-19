import { Fragment, memo, useMemo } from 'react'
import { FileTypeIcon, FolderIcon } from '@/components/file-tree'
import { openChatLink } from '@/lib/chat-link-router'
import { cn } from '@/lib/cn'
import {
  SlashCommandIcon,
  getCommandFlagChipStyle,
  getSlashCommandChipStyle,
  parsePlainTextToComposerContent
} from '@/components/composer/composer-token-nodes'

/**
 * Renders user turn text with read-only semantic badges for leading `/command`, workflow flags,
 * and inline `@file` mentions, matching the composer token styling while keeping plain text intact.
 */
export const FormattedUserMessageText = memo(function FormattedUserMessageText({
  text
}: {
  text: string
}): React.JSX.Element {
  const parsed = useMemo(
    () =>
      parsePlainTextToComposerContent(text, undefined, {
        fallbackUnknownSlashCategory: 'agent'
      }),
    [text]
  )

  const hasTokens = useMemo(
    () =>
      parsed.content.some((para) =>
        (para.content ?? []).some((node) => node.type !== 'text')
      ),
    [parsed]
  )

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
                    className={cn(
                      'mx-[1px] inline-flex h-[22px] -translate-y-[0.5px] items-center gap-1 rounded-md px-1.5 align-middle font-mono text-[12.5px] font-medium leading-none select-text',
                      style
                    )}
                  >
                    <SlashCommandIcon
                      name={node.attrs.name}
                      category={node.attrs.category}
                      className="size-3 shrink-0"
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
                      'mx-[1px] inline-flex h-[20px] -translate-y-[0.5px] items-center rounded-md px-1.5 align-middle font-mono text-[11.5px] font-medium leading-none select-text',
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
                  className="mx-[1px] inline-flex h-[22px] max-w-[240px] -translate-y-[0.5px] cursor-pointer items-center gap-1 rounded-md bg-black/[0.07] px-1.5 align-middle text-[12.5px] font-medium leading-none text-[var(--text-primary)] ring-1 ring-inset ring-[var(--border-whisper)] transition-colors duration-120 hover:bg-black/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:bg-white/[0.12] dark:hover:bg-white/[0.18]"
                >
                  {node.attrs.isDirectory ? (
                    <FolderIcon name={node.attrs.name} className="size-3.5 shrink-0" />
                  ) : (
                    <FileTypeIcon name={node.attrs.name} className="size-3.5 shrink-0" />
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
