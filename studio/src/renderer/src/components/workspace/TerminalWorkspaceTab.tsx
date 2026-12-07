import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import '@xterm/xterm/css/xterm.css'
import { AgentTerminalPane, type TerminalTransport } from '@aidevlib/terminal-ui'
import { Eraser, Plus, TerminalSquare, X } from 'lucide-react'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/cn'

interface TerminalSessionTab {
  id: string
  label: string
  projectPath: string
  exited: boolean
}

const DARK_MATTE_TERMINAL_THEME = {
  background: '#171717',
  foreground: '#ececec',
  cursor: '#ececec',
  cursorAccent: '#171717',
  selectionBackground: 'rgba(96, 165, 250, 0.32)',
  black: '#1e1e1e',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#ececec',
  brightBlack: '#737373',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#ffffff'
}

const LIGHT_PAPER_TERMINAL_THEME = {
  background: '#f9f9f9',
  foreground: '#0d0d0d',
  cursor: '#0d0d0d',
  cursorAccent: '#f9f9f9',
  selectionBackground: 'rgba(59, 130, 246, 0.24)',
  black: '#1f2937',
  red: '#dc2626',
  green: '#16a34a',
  yellow: '#ca8a04',
  blue: '#2563eb',
  magenta: '#9333ea',
  cyan: '#0891b2',
  white: '#e5e7eb',
  brightBlack: '#6b7280',
  brightRed: '#ef4444',
  brightGreen: '#22c55e',
  brightYellow: '#eab308',
  brightBlue: '#3b82f6',
  brightMagenta: '#a855f7',
  brightCyan: '#06b6d4',
  brightWhite: '#ffffff'
}

function SessionTerminalCanvas({
  session,
  visible,
  isDark,
  onExited
}: {
  session: TerminalSessionTab
  visible: boolean
  isDark: boolean
  onExited: (sessionId: string) => void
}): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const initializedRef = useRef(false)

  const transport = useMemo<TerminalTransport>(() => {
    return {
      subscribeOutput: (handler) => {
        return window.workbenchApi.onTerminalEvent((ev) => {
          if (ev.sessionId !== session.id) return
          if (ev.type === 'data') {
            handler(ev.data)
          } else if (ev.type === 'exit') {
            handler(`\r\n\x1b[90m[进程已退出${ev.exitCode !== null ? `，退出码 ${ev.exitCode}` : ''}]\x1b[0m\r\n`)
            onExited(session.id)
          }
        })
      },
      sendInput: (data) => {
        void window.workbenchApi.terminalWrite(session.id, data)
      },
      resize: (cols, rows) => {
        void window.workbenchApi.terminalResize(session.id, cols, rows)
      },
      getInitialSnapshot: async () => {
        if (initializedRef.current) return null
        initializedRef.current = true
        const res = await window.workbenchApi.terminalCreate({
          sessionId: session.id,
          cwd: session.projectPath,
          cols: 96,
          rows: 26
        })
        if (!res.ok) {
          setError(res.error ?? '无法启动本地 Rust PTY 终端')
          return null
        }
        return res.snapshotAnsi ?? null
      }
    }
  }, [onExited, session.id, session.projectPath])

  if (error) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-rose-500">
        <div>终端启动失败</div>
        <div className="max-w-sm font-mono text-[11px] text-[var(--text-secondary)]">{error}</div>
      </div>
    )
  }

  return (
    <div className={cn('min-h-0 flex-1 overflow-hidden px-2.5 py-2', !visible && 'hidden')}>
      <AgentTerminalPane
        sessionId={session.id}
        transport={transport}
        visible={visible}
        focused={visible}
        themeMode={isDark ? 'dark' : 'light'}
        customTheme={isDark ? DARK_MATTE_TERMINAL_THEME : LIGHT_PAPER_TERMINAL_THEME}
        fontFamily='"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace'
        fontSize={12.5}
        className="h-full w-full"
      />
    </div>
  )
}

interface TerminalWorkspaceTabProps {
  projectPath: string
  visible: boolean
}

export function TerminalWorkspaceTab({
  projectPath,
  visible
}: TerminalWorkspaceTabProps): React.JSX.Element {
  const counterRef = useRef(1)
  const [sessions, setSessions] = useState<TerminalSessionTab[]>(() => [
    {
      id: `wb-term-${Date.now()}-1`,
      label: '终端 1',
      projectPath,
      exited: false
    }
  ])
  const [activeId, setActiveId] = useState<string>(() => sessions[0]!.id)
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : true
  )

  useEffect(() => {
    const obs = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'))
    })
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => obs.disconnect()
  }, [])

  const handleAddSession = useCallback(() => {
    counterRef.current += 1
    const next: TerminalSessionTab = {
      id: `wb-term-${Date.now()}-${counterRef.current}`,
      label: `终端 ${counterRef.current}`,
      projectPath,
      exited: false
    }
    setSessions((prev) => [...prev, next])
    setActiveId(next.id)
  }, [projectPath])

  const handleCloseSession = useCallback(
    (sessionId: string) => {
      void window.workbenchApi.terminalKill(sessionId)
      setSessions((prev) => {
        const remaining = prev.filter((s) => s.id !== sessionId)
        if (remaining.length === 0) {
          counterRef.current += 1
          const fresh: TerminalSessionTab = {
            id: `wb-term-${Date.now()}-${counterRef.current}`,
            label: `终端 ${counterRef.current}`,
            projectPath,
            exited: false
          }
          setActiveId(fresh.id)
          return [fresh]
        }
        if (activeId === sessionId) {
          setActiveId(remaining[remaining.length - 1]!.id)
        }
        return remaining
      })
    },
    [activeId, projectPath]
  )

  const handleSessionExited = useCallback((sessionId: string) => {
    setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, exited: true } : s)))
  }, [])

  const handleClearActive = (): void => {
    if (!activeId) return
    void window.workbenchApi.terminalClear(activeId)
    void window.workbenchApi.terminalWrite(activeId, '\x0c')
  }

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col bg-[var(--surface-sidebar)]', !visible && 'hidden')}>
      {/* Compact borderless session bar (strictly zero underline/indicator bars) */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-[var(--border-whisper)] px-2.5">
        <div className="thin-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {sessions.map((s) => {
            const active = s.id === activeId
            return (
              <div
                key={s.id}
                className={cn(
                  'group flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs transition-[background-color,color] duration-120',
                  active
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                )}
              >
                <button
                  type="button"
                  onClick={() => setActiveId(s.id)}
                  className="flex cursor-pointer items-center gap-1.5"
                >
                  <TerminalSquare className="size-3 text-[var(--text-tertiary)]" />
                  <span>{s.label}</span>
                  {s.exited && <span className="text-[10px] text-[var(--text-tertiary)]">(已结束)</span>}
                </button>
                {sessions.length > 1 && (
                  <button
                    type="button"
                    aria-label={`关闭 ${s.label}`}
                    onClick={() => handleCloseSession(s.id)}
                    className="inline-flex size-4 cursor-pointer items-center justify-center rounded text-[var(--text-tertiary)] opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="size-2.5" />
                  </button>
                )}
              </div>
            )
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip content="新建终端会话" side="bottom">
            <button
              type="button"
              aria-label="新建终端"
              onClick={handleAddSession}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Plus className="size-3.5" />
            </button>
          </Tooltip>
          <Tooltip content="清屏" side="bottom">
            <button
              type="button"
              aria-label="清屏"
              onClick={handleClearActive}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Eraser className="size-3.5" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Live PTY panes */}
      {sessions.map((session) => (
        <SessionTerminalCanvas
          key={session.id}
          session={session}
          visible={visible && session.id === activeId}
          isDark={isDark}
          onExited={handleSessionExited}
        />
      ))}
    </div>
  )
}
