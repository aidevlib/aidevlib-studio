export interface TitlebarAreaRectLike {
  x: number
  y: number
  width: number
  height: number
}

export interface WindowControlsOverlayLike {
  visible?: boolean
  getTitlebarAreaRect?: () => TitlebarAreaRectLike
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void
  removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void
}

export interface WindowChromeInsets {
  insetLeft: number
  insetRight: number
  overlayHeight: number
}

type NavigatorWithWco = Navigator & {
  windowControlsOverlay?: WindowControlsOverlayLike
}

export const WINDOWS_DEFAULT_CONTROLS_INSET_RIGHT = 138
export const WINDOWS_DEFAULT_OVERLAY_HEIGHT = 44

export function computeWindowChromeInsets(input: {
  platform: NodeJS.Platform
  viewportWidth: number
  overlay?: WindowControlsOverlayLike | null
}): WindowChromeInsets {
  const { platform, viewportWidth, overlay } = input

  if (platform === 'darwin') {
    return { insetLeft: 0, insetRight: 0, overlayHeight: 0 }
  }

  if (overlay?.visible) {
    let rect: TitlebarAreaRectLike | undefined
    try {
      rect = overlay.getTitlebarAreaRect?.()
    } catch {
      rect = undefined
    }

    if (rect && rect.width > 0 && viewportWidth > 0) {
      const insetLeft = Math.max(0, Math.ceil(rect.x))
      const insetRight = Math.max(0, Math.ceil(viewportWidth - (rect.x + rect.width)))
      const overlayHeight =
        rect.height > 0
          ? Math.max(WINDOWS_DEFAULT_OVERLAY_HEIGHT, Math.ceil(rect.height))
          : WINDOWS_DEFAULT_OVERLAY_HEIGHT

      if (platform === 'win32' && insetLeft === 0 && insetRight === 0) {
        return {
          insetLeft: 0,
          insetRight: WINDOWS_DEFAULT_CONTROLS_INSET_RIGHT,
          overlayHeight
        }
      }

      return { insetLeft, insetRight, overlayHeight }
    }
  }

  if (platform === 'win32') {
    return {
      insetLeft: 0,
      insetRight: WINDOWS_DEFAULT_CONTROLS_INSET_RIGHT,
      overlayHeight: WINDOWS_DEFAULT_OVERLAY_HEIGHT
    }
  }

  return { insetLeft: 0, insetRight: 0, overlayHeight: 0 }
}

export function applyWindowChromeInsets(insets: WindowChromeInsets): void {
  if (typeof document === 'undefined') return
  const rootStyle = document.documentElement.style
  rootStyle.setProperty('--wb-titlebar-inset-left', `${insets.insetLeft}px`)
  rootStyle.setProperty('--wb-titlebar-inset-right', `${insets.insetRight}px`)
  rootStyle.setProperty('--wb-titlebar-overlay-height', `${insets.overlayHeight}px`)
}

export function syncDocumentWindowChromeInsets(platform: NodeJS.Platform): WindowChromeInsets {
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 0
  const overlay =
    typeof navigator !== 'undefined'
      ? ((navigator as NavigatorWithWco).windowControlsOverlay ?? null)
      : null

  const insets = computeWindowChromeInsets({
    platform,
    viewportWidth,
    overlay
  })
  applyWindowChromeInsets(insets)
  return insets
}

export function subscribeWindowChromeInsets(platform: NodeJS.Platform): () => void {
  if (typeof window === 'undefined') {
    return () => {}
  }

  const sync = (): void => {
    syncDocumentWindowChromeInsets(platform)
  }

  sync()

  const overlay =
    typeof navigator !== 'undefined'
      ? ((navigator as NavigatorWithWco).windowControlsOverlay ?? null)
      : null

  window.addEventListener('resize', sync)
  overlay?.addEventListener?.('geometrychange', sync)

  return () => {
    window.removeEventListener('resize', sync)
    overlay?.removeEventListener?.('geometrychange', sync)
  }
}
