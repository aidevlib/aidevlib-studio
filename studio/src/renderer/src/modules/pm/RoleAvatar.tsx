import type { ProjectRoleAssigneeType } from '@aidevlib/agent-chat-engine'
import type { TeamRoleSlot } from '@shared/ipc-contract'
import { cn } from '@/lib/cn'

export type RolePersonaKind = 'architect' | 'frontend' | 'backend' | 'tester' | 'reviewer'

export function inferRolePersona(
  roleKey: string,
  name: string,
  teamSlot?: TeamRoleSlot,
  assigneeType?: ProjectRoleAssigneeType
): RolePersonaKind {
  const hay = `${roleKey} ${name}`.toLowerCase()
  if (assigneeType === 'human' || /review|audit|human|审核|审查|负责人|安全/.test(hay)) {
    return 'reviewer'
  }
  if (/front|ui|ux|web|proto|design|前端|原型|设计|交互/.test(hay)) {
    return 'frontend'
  }
  if (/test|qa|verify|验收|测试|质量/.test(hay)) {
    return 'tester'
  }
  if (/coord|arch|lead|pm|product|规划|架构|总控|产品/.test(hay)) {
    return 'architect'
  }
  if (teamSlot === 'coordinator') return 'architect'
  if (teamSlot === 'reviewer') return 'reviewer'
  if (teamSlot === 'tester') return 'tester'
  return 'backend'
}

const PERSONA_STYLES: Readonly<Record<RolePersonaKind, { bg: string; fg: string; accent: string }>> =
  {
    architect: {
      bg: 'bg-violet-500/12 dark:bg-violet-500/20',
      fg: 'text-violet-700 dark:text-violet-300',
      accent: 'text-violet-500/35 dark:text-violet-300/30'
    },
    frontend: {
      bg: 'bg-sky-500/12 dark:bg-sky-500/20',
      fg: 'text-sky-700 dark:text-sky-300',
      accent: 'text-sky-500/35 dark:text-sky-300/30'
    },
    backend: {
      bg: 'bg-emerald-500/12 dark:bg-emerald-500/20',
      fg: 'text-emerald-700 dark:text-emerald-300',
      accent: 'text-emerald-500/35 dark:text-emerald-300/30'
    },
    tester: {
      bg: 'bg-amber-500/14 dark:bg-amber-500/22',
      fg: 'text-amber-700 dark:text-amber-300',
      accent: 'text-amber-500/35 dark:text-amber-300/30'
    },
    reviewer: {
      bg: 'bg-rose-500/12 dark:bg-rose-500/20',
      fg: 'text-rose-700 dark:text-rose-300',
      accent: 'text-rose-500/35 dark:text-rose-300/30'
    }
  }

const SIZE_CLASSES = {
  sm: 'size-7 rounded-full',
  md: 'size-10 rounded-xl',
  lg: 'size-12 rounded-2xl'
} as const

export interface RoleAvatarProps {
  roleKey: string
  name: string
  teamSlot?: TeamRoleSlot
  assigneeType?: ProjectRoleAssigneeType
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

/**
 * Minimalist geometric persona illustration avatar tailored to each engineering role.
 * Renders cleanly in light & dark mode with zero harsh borders or heavy shadows.
 */
export function RoleAvatar({
  roleKey,
  name,
  teamSlot,
  assigneeType,
  size = 'md',
  className
}: RoleAvatarProps): React.JSX.Element {
  const persona = inferRolePersona(roleKey, name, teamSlot, assigneeType)
  const palette = PERSONA_STYLES[persona]
  const svgSize = size === 'sm' ? 'size-4' : size === 'md' ? 'size-6' : 'size-7'

  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center select-none',
        SIZE_CLASSES[size],
        palette.bg,
        palette.fg,
        className
      )}
    >
      <svg viewBox="0 0 32 32" fill="none" className={svgSize}>
        {/* Shoulders / Bust */}
        <path
          d="M6.5 27.5C7.6 22.8 11.2 20.2 16 20.2C20.8 20.2 24.4 22.8 25.5 27.5"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />

        {/* Head */}
        <circle cx="16" cy="12.2" r="5.2" stroke="currentColor" strokeWidth="2" />

        {/* Role-distinct minimalist accessory / silhouette */}
        {persona === 'architect' && (
          <>
            {/* Architect glasses */}
            <rect x="12.2" y="10.8" width="3.1" height="2.4" rx="1" stroke="currentColor" strokeWidth="1.4" />
            <rect x="16.7" y="10.8" width="3.1" height="2.4" rx="1" stroke="currentColor" strokeWidth="1.4" />
            <path d="M15.3 12H16.7" stroke="currentColor" strokeWidth="1.3" />
            {/* Collar tie dot */}
            <path d="M16 20.6V24.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </>
        )}

        {persona === 'frontend' && (
          <>
            {/* Stylish side swoop hair + creative spark */}
            <path
              d="M11 10.6C12 7.2 17.8 6.4 20.8 9.4"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
            <circle cx="14.2" cy="12.4" r="0.8" fill="currentColor" />
            <circle cx="17.8" cy="12.4" r="0.8" fill="currentColor" />
            <path
              d="M25.5 7.5L26.3 9.2L28 10L26.3 10.8L25.5 12.5L24.7 10.8L23 10L24.7 9.2L25.5 7.5Z"
              fill="currentColor"
            />
          </>
        )}

        {persona === 'backend' && (
          <>
            {/* Engineer headphones */}
            <path
              d="M9.5 12.4C9.5 8.5 12.4 5.8 16 5.8C19.6 5.8 22.5 8.5 22.5 12.4"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
            <rect x="8.2" y="11" width="2.2" height="4.2" rx="1.1" fill="currentColor" />
            <rect x="21.6" y="11" width="2.2" height="4.2" rx="1.1" fill="currentColor" />
            <circle cx="14.3" cy="12.4" r="0.8" fill="currentColor" />
            <circle cx="17.7" cy="12.4" r="0.8" fill="currentColor" />
          </>
        )}

        {persona === 'tester' && (
          <>
            {/* Eyes + verification check badge */}
            <circle cx="14.2" cy="12" r="0.8" fill="currentColor" />
            <circle cx="17.8" cy="12" r="0.8" fill="currentColor" />
            <path
              d="M22.2 21.8L24.1 23.7L27.5 19.8"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        )}

        {persona === 'reviewer' && (
          <>
            {/* Calm lead reviewer smile + shield pin */}
            <circle cx="14.2" cy="11.6" r="0.8" fill="currentColor" />
            <circle cx="17.8" cy="11.6" r="0.8" fill="currentColor" />
            <path
              d="M14.3 14.3C14.8 15 17.2 15 17.7 14.3"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <path
              d="M16 21.8L18.5 23V25.2C18.5 26.4 17.4 27.3 16 27.8C14.6 27.3 13.5 26.4 13.5 25.2V23L16 21.8Z"
              fill="currentColor"
              opacity="0.28"
            />
          </>
        )}
      </svg>
    </span>
  )
}
