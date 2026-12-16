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
 * 统一品牌标识：AiDevLib Geometric "AD" Mark (`aidevlib-logo.svg`)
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
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-[#18181B] select-none',
        SIZE_CLASSES[size],
        surfaceClasses,
        className
      )}
    >
      <svg viewBox="0 0 1024 1024" fill="none" className="size-full" aria-hidden="true">
        <rect width="1024" height="1024" fill="#18181B" />
        <path
          d="M417 297H491Q503 297 498.6 308.2L340.4 714.8Q336 726 324 726H250Q238 726 242.4 714.8L400.6 308.2Q405 297 417 297Z"
          fill="#FFFFFF"
        />
        <path
          d="M556 297H610A170 170 0 0 1 780 467V490H672V467A62 62 0 0 0 610 405H506L544.5 306Q548 297 556 297Z"
          fill="#ABB0B5"
        />
        <path
          d="M486 457H604Q620 457 620 473V550Q620 566 604 566H444L486 457Z"
          fill="#939AA1"
        />
        <path
          d="M424 617H556V726H394Q382 726 386.4 714.8L424 617Z"
          fill="#DADDE0"
        />
        <path
          d="M672 533H780V556A170 170 0 0 1 610 726H599V618H610A62 62 0 0 0 672 556V533Z"
          fill="#DADDE0"
        />
      </svg>
    </span>
  )
}

export const BRAND_LOGO_SOURCE_PATH = 'src/renderer/src/components/brand/BrandLogo.tsx'
export const WORKBENCH_BRAND_NAME = 'AiDevLib'
export const WORKBENCH_BRAND_SUBTITLE = 'AI Multi-Agent Workbench'
export const WORKBENCH_VERSION = `v${typeof __AIDEVLIB_APP_VERSION__ !== 'undefined' ? __AIDEVLIB_APP_VERSION__ : '0.1.0'}`
