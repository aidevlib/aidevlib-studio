import { cn } from '@/lib/cn'

export type BrandLogoSize = 'xs' | 'sm' | 'md' | 'lg'

export interface BrandLogoProps {
  size?: BrandLogoSize
  /**
   * Optional explicit contrast surface for previewing how the logo renders
   * on light or dark backgrounds inside Settings -> 品牌与关于.
   */
  surface?: 'auto' | 'light' | 'dark'
  className?: string
}

const SIZE_CLASSES: Readonly<Record<BrandLogoSize, { box: string; pad: string }>> = {
  xs: { box: 'size-5 rounded-[6px]', pad: 'p-[2px]' },
  sm: { box: 'size-8 rounded-[9px]', pad: 'p-[3.5px]' },
  md: { box: 'size-9 rounded-[10px]', pad: 'p-[4px]' },
  lg: { box: 'size-14 rounded-2xl', pad: 'p-[6px]' }
}

/**
 * 统一品牌标识：Kanban Flow（泳道流转）
 *
 * 三列看板泳道（规划底座 -> 并行实施 -> 交付收束）与右上紫靛 AI 协同节点。
 * 修改本组件即可同步更新：
 * 1) 左侧边栏底部「AiDevLib」品牌角标
 * 2) 设置弹窗左侧导航顶部品牌标识
 * 3) 设置 -> 品牌与关于 中的浅色 / 深色双底色预览区
 */
export function BrandLogo({
  size = 'sm',
  surface = 'auto',
  className
}: BrandLogoProps): React.JSX.Element {
  const dims = SIZE_CLASSES[size]

  const surfaceClasses =
    surface === 'light'
      ? 'border border-black/[0.08] bg-white text-[#171717] shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
      : surface === 'dark'
        ? 'border border-white/[0.10] bg-[#232326] text-[#f4f4f5]'
        : 'border border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]'

  const accentFill =
    surface === 'light'
      ? 'fill-[#7C3AED]'
      : surface === 'dark'
        ? 'fill-[#A78BFA]'
        : 'fill-[#7C3AED] dark:fill-[#A78BFA]'

  return (
    <span
      data-brand-logo-slot={size}
      aria-label={WORKBENCH_BRAND_NAME}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden select-none',
        dims.box,
        dims.pad,
        surfaceClasses,
        className
      )}
    >
      <svg viewBox="0 0 64 64" fill="none" className="size-full" aria-hidden="true">
        {/* Left lane: local workbench & planning anchor */}
        <rect x="12" y="14" width="10" height="36" rx="4.5" fill="currentColor" />
        {/* Middle lane: active multi-agent task flow */}
        <rect x="27" y="14" width="10" height="20" rx="4.5" fill="currentColor" fillOpacity="0.88" />
        <rect x="27" y="38" width="10" height="12" rx="4.5" fill="currentColor" fillOpacity="0.32" />
        {/* Right lane: AI spark orb + delivery column */}
        <circle cx="47" cy="19" r="5" className={accentFill} />
        <rect x="42" y="29" width="10" height="21" rx="4.5" fill="currentColor" />
      </svg>
    </span>
  )
}

export const BRAND_LOGO_SOURCE_PATH = 'src/renderer/src/components/brand/BrandLogo.tsx'
export const WORKBENCH_BRAND_NAME = 'AiDevLib'
export const WORKBENCH_BRAND_SUBTITLE = 'AI Multi-Agent Workbench'
export const WORKBENCH_VERSION = `v${typeof __AIDEVLIB_APP_VERSION__ !== 'undefined' ? __AIDEVLIB_APP_VERSION__ : '0.1.0'}`
