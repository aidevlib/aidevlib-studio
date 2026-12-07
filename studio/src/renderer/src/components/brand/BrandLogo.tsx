import { cn } from '@/lib/cn'

export type BrandLogoSize = 'xs' | 'sm' | 'md' | 'lg'

export interface BrandLogoProps {
  size?: BrandLogoSize
  /**
   * Optional explicit contrast surface for previewing how the logo renders
   * on light or dark backgrounds.
   */
  surface?: 'auto' | 'light' | 'dark'
  className?: string
}

const SIZE_CLASSES: Readonly<Record<BrandLogoSize, string>> = {
  xs: 'size-5 rounded-[5px]',
  sm: 'size-8 rounded-[8px]',
  md: 'size-9 rounded-[9px]',
  lg: 'size-14 rounded-[14px]'
}

const DARK_GLOW_BY_SIZE: Readonly<Record<BrandLogoSize, string>> = {
  xs: 'ring-1 ring-white/[0.10] shadow-[0_0_4px_rgba(255,255,255,0.05)]',
  sm: 'ring-1 ring-white/[0.11] shadow-[0_0_5px_rgba(255,255,255,0.06)]',
  md: 'ring-1 ring-white/[0.11] shadow-[0_0_6px_rgba(255,255,255,0.06)]',
  lg: 'ring-1 ring-white/[0.12] shadow-[0_0_9px_rgba(255,255,255,0.07)]'
}

const AUTO_DARK_GLOW_BY_SIZE: Readonly<Record<BrandLogoSize, string>> = {
  xs: 'ring-1 ring-black/[0.08] shadow-[0_1px_2px_rgba(0,0,0,0.10)] dark:ring-white/[0.10] dark:shadow-[0_0_4px_rgba(255,255,255,0.05)]',
  sm: 'ring-1 ring-black/[0.08] shadow-[0_1px_2px_rgba(0,0,0,0.12)] dark:ring-white/[0.11] dark:shadow-[0_0_5px_rgba(255,255,255,0.06)]',
  md: 'ring-1 ring-black/[0.08] shadow-[0_1px_2px_rgba(0,0,0,0.12)] dark:ring-white/[0.11] dark:shadow-[0_0_6px_rgba(255,255,255,0.06)]',
  lg: 'ring-1 ring-black/[0.08] shadow-[0_2px_4px_rgba(0,0,0,0.14)] dark:ring-white/[0.12] dark:shadow-[0_0_9px_rgba(255,255,255,0.07)]'
}

/**
 * 统一品牌标识：AiDevLib Geometric "A" Mark (`aidevlib-logo.svg`)
 * 深色模式下外层附带极轻微的边缘柔光与细描边，避免深黑底色与暗色背景融合。
 */
export function BrandLogo({
  size = 'sm',
  surface = 'auto',
  className
}: BrandLogoProps): React.JSX.Element {
  const surfaceClasses =
    surface === 'light'
      ? 'ring-1 ring-black/[0.08] shadow-[0_1px_2px_rgba(0,0,0,0.12)]'
      : surface === 'dark'
        ? DARK_GLOW_BY_SIZE[size]
        : AUTO_DARK_GLOW_BY_SIZE[size]

  return (
    <span
      data-brand-logo-slot={size}
      aria-label={WORKBENCH_BRAND_NAME}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-[#111113] select-none',
        SIZE_CLASSES[size],
        surfaceClasses,
        className
      )}
    >
      <svg viewBox="0 0 32 32" fill="none" className="size-full" aria-hidden="true">
        <rect width="32" height="32" fill="#111113" />
        <path d="M6.2 25.5L13.8 6.5H18.4L10.8 25.5H6.2Z" fill="#FFFFFF" />
        <rect x="18.2" y="13.5" width="7.4" height="4.4" rx="1.3" fill="#FFFFFF" fillOpacity="0.48" />
        <rect x="15.2" y="20.5" width="10.4" height="5" rx="1.4" fill="#FFFFFF" />
      </svg>
    </span>
  )
}

export const BRAND_LOGO_SOURCE_PATH = 'src/renderer/src/components/brand/BrandLogo.tsx'
export const WORKBENCH_BRAND_NAME = 'AiDevLib'
export const WORKBENCH_BRAND_SUBTITLE = 'AI Multi-Agent Workbench'
export const WORKBENCH_VERSION = `v${typeof __AIDEVLIB_APP_VERSION__ !== 'undefined' ? __AIDEVLIB_APP_VERSION__ : '0.1.0'}`
