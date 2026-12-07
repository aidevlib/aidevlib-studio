import type { ProviderId } from '@aidevlib/agent-chat-engine'
import { cn } from '@/lib/cn'

interface ProviderIconProps {
  provider: ProviderId
  className?: string
}

export function ProviderIcon({ provider, className }: ProviderIconProps): React.JSX.Element {
  const cls = cn('size-4 shrink-0', className)

  switch (provider) {
    case 'antigravity':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={cls} aria-hidden="true">
          <defs>
            <linearGradient id="wb-agy-grad" x1="4" y1="20" x2="20" y2="4" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#3B82F6" />
              <stop offset="48%" stopColor="#06B6D4" />
              <stop offset="100%" stopColor="#F59E0B" />
            </linearGradient>
          </defs>
          <path
            d="M4.5 19.5C6.4 13.8 9.2 5.2 12 4.5C14.8 5.2 17.6 13.8 19.5 19.5C17.2 17.8 15.1 16.5 12 16.5C8.9 16.5 6.8 17.8 4.5 19.5Z"
            fill="url(#wb-agy-grad)"
          />
        </svg>
      )

    case 'claude':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={cls} aria-hidden="true">
          <g stroke="#D97757" strokeWidth="1.9" strokeLinecap="round">
            <line x1="12" y1="3.2" x2="12" y2="20.8" />
            <line x1="3.2" y1="12" x2="20.8" y2="12" />
            <line x1="5.8" y1="5.8" x2="18.2" y2="18.2" />
            <line x1="18.2" y1="5.8" x2="5.8" y2="18.2" />
            <line x1="8.2" y1="4.1" x2="15.8" y2="19.9" strokeWidth="1.35" />
            <line x1="19.9" y1="8.2" x2="4.1" y2="15.8" strokeWidth="1.35" />
          </g>
        </svg>
      )

    case 'codex':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={cls} aria-hidden="true">
          <path
            d="M12 3.5a4.5 4.5 0 0 1 3.9 2.25 4.5 4.5 0 0 1 3.85 6.35 4.5 4.5 0 0 1-1.95 6.1 4.5 4.5 0 0 1-5.8 2.3 4.5 4.5 0 0 1-6.1-1.95 4.5 4.5 0 0 1-1.65-6.65 4.5 4.5 0 0 1 3.85-6.15A4.5 4.5 0 0 1 12 3.5Z"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="12" r="2.75" stroke="currentColor" strokeWidth="1.65" />
        </svg>
      )

    case 'cursor':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={cls} aria-hidden="true">
          <path
            d="M12 3L19.8 7.5V16.5L12 21L4.2 16.5V7.5L12 3Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path
            d="M12 3V12M12 12L19.8 7.5M12 12L4.2 7.5M12 12V21"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeOpacity="0.6"
          />
          <path d="M12 12L19.8 7.5V16.5L12 21V12Z" fill="currentColor" fillOpacity="0.22" />
        </svg>
      )

    case 'opencode':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={cls} aria-hidden="true">
          <rect
            x="4.5"
            y="4.5"
            width="15"
            height="15"
            rx="3.5"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <path
            d="M9.2 9.5L12.2 12L9.2 14.5M13.5 14.5H15.8"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )

    case 'kimi':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={cls} aria-hidden="true">
          <path
            d="M6.5 5V19M6.5 12.2L15.8 5.2M10.4 9.4L17.2 19"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="17.8" cy="5.8" r="1.8" fill="#38BDF8" />
        </svg>
      )
  }
}

export const PROVIDER_DISPLAY_NAMES: Readonly<Record<ProviderId, string>> = {
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  kimi: 'Kimi'
}
