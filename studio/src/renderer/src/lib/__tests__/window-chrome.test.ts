import { describe, expect, it } from 'vitest'
import {
  WINDOWS_DEFAULT_CONTROLS_INSET_RIGHT,
  WINDOWS_DEFAULT_OVERLAY_HEIGHT,
  computeWindowChromeInsets
} from '../window-chrome'

describe('computeWindowChromeInsets', () => {
  it('always returns zero insets on macOS even when an overlay mock is present', () => {
    expect(
      computeWindowChromeInsets({
        platform: 'darwin',
        viewportWidth: 1360,
        overlay: {
          visible: true,
          getTitlebarAreaRect: () => ({ x: 80, y: 0, width: 1200, height: 44 })
        }
      })
    ).toEqual({
      insetLeft: 0,
      insetRight: 0,
      overlayHeight: 0
    })
  })

  it('computes right inset and clamps overlay height on Windows with active WCO', () => {
    expect(
      computeWindowChromeInsets({
        platform: 'win32',
        viewportWidth: 1360,
        overlay: {
          visible: true,
          getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 1222, height: 43 })
        }
      })
    ).toEqual({
      insetLeft: 0,
      insetRight: 138,
      overlayHeight: 44
    })
  })

  it('tracks DPI-scaled Windows caption dimensions accurately', () => {
    expect(
      computeWindowChromeInsets({
        platform: 'win32',
        viewportWidth: 1230,
        overlay: {
          visible: true,
          getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 1080, height: 48 })
        }
      })
    ).toEqual({
      insetLeft: 0,
      insetRight: 150,
      overlayHeight: 48
    })
  })

  it('handles RTL Windows caption buttons on the left side', () => {
    expect(
      computeWindowChromeInsets({
        platform: 'win32',
        viewportWidth: 1360,
        overlay: {
          visible: true,
          getTitlebarAreaRect: () => ({ x: 138, y: 0, width: 1222, height: 43 })
        }
      })
    ).toEqual({
      insetLeft: 138,
      insetRight: 0,
      overlayHeight: 44
    })
  })

  it('falls back to default Windows caption inset when overlay is missing, invisible, or returns zero-inset rect', () => {
    const expectedFallback = {
      insetLeft: 0,
      insetRight: WINDOWS_DEFAULT_CONTROLS_INSET_RIGHT,
      overlayHeight: WINDOWS_DEFAULT_OVERLAY_HEIGHT
    }

    expect(
      computeWindowChromeInsets({
        platform: 'win32',
        viewportWidth: 1360,
        overlay: null
      })
    ).toEqual(expectedFallback)

    expect(
      computeWindowChromeInsets({
        platform: 'win32',
        viewportWidth: 1360,
        overlay: {
          visible: false,
          getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 1360, height: 43 })
        }
      })
    ).toEqual(expectedFallback)

    expect(
      computeWindowChromeInsets({
        platform: 'win32',
        viewportWidth: 1360,
        overlay: {
          visible: true,
          getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 1360, height: 43 })
        }
      })
    ).toEqual(expectedFallback)
  })

  it('supports Linux with visible left-button WCO and returns zero insets without WCO', () => {
    expect(
      computeWindowChromeInsets({
        platform: 'linux',
        viewportWidth: 1360,
        overlay: {
          visible: true,
          getTitlebarAreaRect: () => ({ x: 96, y: 0, width: 1264, height: 43 })
        }
      })
    ).toEqual({
      insetLeft: 96,
      insetRight: 0,
      overlayHeight: 44
    })

    expect(
      computeWindowChromeInsets({
        platform: 'linux',
        viewportWidth: 1360,
        overlay: null
      })
    ).toEqual({
      insetLeft: 0,
      insetRight: 0,
      overlayHeight: 0
    })
  })
})
