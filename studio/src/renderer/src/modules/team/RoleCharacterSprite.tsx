import type { TeamRoleSlot } from '@shared/ipc-contract'
import { cn } from '@/lib/cn'
import type { RoleActivityPose } from './role-activity'

interface SlotPalette {
  body: string
  bodyShadow: string
  head: string
  accent: string
  cheek: string
  ink: string
}

const SLOT_PALETTE: Readonly<Record<TeamRoleSlot, SlotPalette>> = {
  coordinator: {
    body: '#6D28D9',
    bodyShadow: '#5B21B6',
    head: '#EDE9FE',
    accent: '#8B5CF6',
    cheek: '#C4B5FD',
    ink: '#1E1B4B'
  },
  implementer: {
    body: '#2563EB',
    bodyShadow: '#1D4ED8',
    head: '#DBEAFE',
    accent: '#3B82F6',
    cheek: '#93C5FD',
    ink: '#0F172A'
  },
  tester: {
    body: '#059669',
    bodyShadow: '#047857',
    head: '#D1FAE5',
    accent: '#10B981',
    cheek: '#6EE7B7',
    ink: '#064E3B'
  },
  reviewer: {
    body: '#D97706',
    bodyShadow: '#B45309',
    head: '#FEF3C7',
    accent: '#F59E0B',
    cheek: '#FCD34D',
    ink: '#451A03'
  }
}

export interface RoleCharacterSpriteProps {
  teamSlot: TeamRoleSlot
  pose: RoleActivityPose
  className?: string
}

/**
 * Layered minimalist vector character sprite for each Team role.
 * Reacts to `pose` with subtle expression & workstation prop animations.
 */
export function RoleCharacterSprite({
  teamSlot,
  pose,
  className
}: RoleCharacterSpriteProps): React.JSX.Element {
  const pal = SLOT_PALETTE[teamSlot] ?? SLOT_PALETTE.implementer
  const isResting = pose === 'resting'
  const isThinking = pose === 'thinking'
  const isEditing = pose === 'editing'
  const isReading = pose === 'reading'
  const isRunningCmd = pose === 'running_cmd'
  const isWriting = pose === 'writing'
  const isWaiting = pose === 'waiting'
  const isBlocked = pose === 'blocked'

  return (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      aria-hidden="true"
      className={cn('size-full select-none', className)}
    >
      {/* Torso & shoulders */}
      <g className={isEditing ? 'wb-role-type-tap' : undefined}>
        <path
          d="M8.5 36.5C8.5 29.8 13.4 26 20 26C26.6 26 31.5 29.8 31.5 36.5"
          fill={pal.body}
        />
        <path
          d="M14.5 26.8L20 31.2L25.5 26.8"
          stroke={pal.head}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeOpacity="0.82"
        />
        {teamSlot === 'implementer' && (
          <path
            d="M16.5 29.5H23.5"
            stroke={pal.bodyShadow}
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        )}
        {teamSlot === 'tester' && (
          <circle cx="24.5" cy="31.8" r="1.6" fill={pal.head} fillOpacity="0.9" />
        )}
      </g>

      {/* Head & role accessories */}
      <g className={isThinking ? 'wb-role-think-bob' : undefined}>
        {/* Coordinator strategist headset band */}
        {teamSlot === 'coordinator' && (
          <>
            <path
              d="M9.8 19.2C9.8 12.6 14.3 8.2 20 8.2C25.7 8.2 30.2 12.6 30.2 19.2"
              stroke={pal.accent}
              strokeWidth="2.1"
              strokeLinecap="round"
            />
            <rect x="8.2" y="16.5" width="2.7" height="5.2" rx="1.35" fill={pal.accent} />
            <rect x="29.1" y="16.5" width="2.7" height="5.2" rx="1.35" fill={pal.accent} />
          </>
        )}

        {/* Face base */}
        <rect
          x="10.8"
          y="10.2"
          width="18.4"
          height="16.6"
          rx="8.3"
          fill={pal.head}
          stroke={pal.accent}
          strokeOpacity="0.35"
          strokeWidth="1"
        />

        {/* Hair / brow cap accent */}
        <path
          d="M11.6 15.6C12.8 11.8 16.1 10.2 20 10.2C23.9 10.2 27.2 11.8 28.4 15.6C25.6 13.7 22.8 13 20 13C17.2 13 14.4 13.7 11.6 15.6Z"
          fill={pal.body}
          fillOpacity="0.88"
        />

        {/* Subtle cheeks */}
        <circle cx="14.2" cy="21" r="1.4" fill={pal.cheek} fillOpacity="0.55" />
        <circle cx="25.8" cy="21" r="1.4" fill={pal.cheek} fillOpacity="0.55" />

        {/* Eyes by pose */}
        {isResting ? (
          <>
            <path
              d="M14.5 18.6C15.1 17.7 16.5 17.7 17.1 18.6"
              stroke={pal.ink}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <path
              d="M22.9 18.6C23.5 17.7 24.9 17.7 25.5 18.6"
              stroke={pal.ink}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </>
        ) : isBlocked ? (
          <>
            <path
              d="M14.4 16.7L17.2 17.7M25.6 16.7L22.8 17.7"
              stroke={pal.ink}
              strokeWidth="1.35"
              strokeLinecap="round"
            />
            <circle cx="15.8" cy="19.1" r="1.2" fill={pal.ink} />
            <circle cx="24.2" cy="19.1" r="1.2" fill={pal.ink} />
          </>
        ) : (
          <g className={isReading ? 'wb-role-eye-scan' : undefined}>
            <circle
              cx={isThinking ? 16.1 : 15.8}
              cy={isThinking ? 17.9 : 18.5}
              r="1.3"
              fill={pal.ink}
            />
            <circle
              cx={isThinking ? 24.5 : 24.2}
              cy={isThinking ? 17.9 : 18.5}
              r="1.3"
              fill={pal.ink}
            />
          </g>
        )}

        {/* Mouth by pose */}
        {isBlocked ? (
          <path
            d="M17.8 23.2C18.8 22.1 21.2 22.1 22.2 23.2"
            stroke={pal.ink}
            strokeWidth="1.35"
            strokeLinecap="round"
          />
        ) : isWaiting || isThinking ? (
          <circle cx="20" cy="22.6" r="1" fill={pal.ink} fillOpacity="0.8" />
        ) : (
          <path
            d="M17.7 22.1C18.8 23.3 21.2 23.3 22.3 22.1"
            stroke={pal.ink}
            strokeWidth="1.35"
            strokeLinecap="round"
          />
        )}

        {/* Implementer glasses */}
        {teamSlot === 'implementer' && (
          <g stroke={pal.bodyShadow} strokeWidth="1.1" strokeOpacity="0.78">
            <circle cx="15.8" cy="18.6" r="3" />
            <circle cx="24.2" cy="18.6" r="3" />
            <path d="M18.8 18.6H21.2" />
          </g>
        )}

        {/* Tester lab goggles */}
        {teamSlot === 'tester' && (
          <g stroke={pal.bodyShadow} strokeWidth="1.15" strokeOpacity="0.78">
            <rect x="12.2" y="15.8" width="6.9" height="5.2" rx="2.2" />
            <rect x="20.9" y="15.8" width="6.9" height="5.2" rx="2.2" />
            <path d="M19.1 18.2H20.9" />
          </g>
        )}

        {/* Reviewer inspection monocle */}
        {teamSlot === 'reviewer' && (
          <g stroke={pal.bodyShadow} strokeWidth="1.2" strokeOpacity="0.85">
            <circle cx="24.2" cy="18.6" r="3.2" />
            <path d="M27.3 19.6L28.8 23.4" strokeLinecap="round" />
          </g>
        )}
      </g>

      {/* Pose overlays & workstation micro-props */}
      {isThinking && (
        <g>
          <circle cx="30.5" cy="9.2" r="1.15" fill={pal.accent} className="wb-role-dot-1" />
          <circle cx="33.6" cy="7.2" r="1.35" fill={pal.accent} className="wb-role-dot-2" />
          <circle cx="36.8" cy="5.2" r="1.55" fill={pal.accent} className="wb-role-dot-3" />
        </g>
      )}

      {isWriting && (
        <g>
          <rect
            x="28.2"
            y="4"
            width="10.2"
            height="6.8"
            rx="3.4"
            fill={pal.accent}
            fillOpacity="0.92"
          />
          <circle cx="30.9" cy="7.4" r="0.9" fill="#FFFFFF" className="wb-role-dot-1" />
          <circle cx="33.3" cy="7.4" r="0.9" fill="#FFFFFF" className="wb-role-dot-2" />
          <circle cx="35.7" cy="7.4" r="0.9" fill="#FFFFFF" className="wb-role-dot-3" />
        </g>
      )}

      {isEditing && (
        <g className="wb-role-type-tap">
          <rect x="11" y="32.5" width="18" height="4.8" rx="1.6" fill="#0F172A" fillOpacity="0.86" />
          <path
            d="M14.2 34.9H19.4M21.2 34.9H25.8"
            stroke="#60A5FA"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </g>
      )}

      {isReading && (
        <g>
          <rect
            x="27.2"
            y="28.2"
            width="9.5"
            height="9.2"
            rx="2"
            fill="#FFFFFF"
            stroke={pal.accent}
            strokeWidth="1.2"
          />
          <path
            d="M29.4 31.2H34.5M29.4 33.8H33.5"
            stroke={pal.accent}
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </g>
      )}

      {isRunningCmd && (
        <g>
          <rect x="26.2" y="27.8" width="11.6" height="9.4" rx="2.2" fill="#0F172A" />
          <path
            d="M28.6 31.2L30.8 32.8L28.6 34.4"
            stroke="#22D3EE"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <rect
            x="32.2"
            y="33.4"
            width="3.2"
            height="1.3"
            rx="0.5"
            fill="#22D3EE"
            className="wb-role-cursor-blink"
          />
        </g>
      )}

      {isWaiting && (
        <g className="wb-role-alert-bounce">
          <circle cx="32.5" cy="7.5" r="5" fill="#F59E0B" />
          <path
            d="M32.5 4.8V8.1M32.5 10.1V10.3"
            stroke="#FFFFFF"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </g>
      )}

      {isResting && (
        <g className="wb-role-steam-rise">
          <path
            d="M31.6 10.2C30.8 8.9 32.4 7.7 31.6 6.4"
            stroke={pal.accent}
            strokeOpacity="0.65"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <path
            d="M34.6 10.8C33.8 9.5 35.4 8.3 34.6 7"
            stroke={pal.accent}
            strokeOpacity="0.5"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </g>
      )}
    </svg>
  )
}
