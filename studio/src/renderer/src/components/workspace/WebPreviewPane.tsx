import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Lock,
  Monitor,
  RefreshCw,
  Smartphone,
  X
} from 'lucide-react'
import type { PreviewTarget } from '@/store/workbench-store'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

interface WebviewNavigateEvent extends Event {
  url: string
  isMainFrame?: boolean
}

interface WebviewFailLoadEvent extends Event {
  errorCode: number
  errorDescription: string
  validatedURL: string
  isMainFrame: boolean
}

interface WebviewTitleUpdatedEvent extends Event {
  title: string
}

interface ElectronWebviewElement extends HTMLWebViewElement {
  src: string
  loadURL: (url: string) => Promise<void>
  reload: () => void
  stop: () => void
  goBack: () => void
  goForward: () => void
  canGoBack: () => boolean
  canGoForward: () => boolean
  getURL: () => string
}

type NormalizeUrlResult = { ok: true; url: string } | { ok: false; error: string }

function isLoopbackHost(raw: string): boolean {
  return (
    /^localhost(?::\d+)?(?:[/?#]|$)/i.test(raw) ||
    /^127\.0\.0\.1(?::\d+)?(?:[/?#]|$)/.test(raw) ||
    /^0\.0\.0\.0(?::\d+)?(?:[/?#]|$)/.test(raw) ||
    /^\[::1\](?::\d+)?(?:[/?#]|$)/.test(raw)
  )
}

function isBareHostWithPort(raw: string): boolean {
  return /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+:\d+(?:[/?#]|$)/.test(raw)
}

export function normalizeBrowserUrl(raw: string): NormalizeUrlResult {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, error: '请输入有效的网页地址' }
  }

  let candidate: string
  if (/^https?:\/\//i.test(trimmed)) {
    candidate = trimmed
  } else if (isLoopbackHost(trimmed)) {
    candidate = `http://${trimmed}`
  } else if (isBareHostWithPort(trimmed)) {
    candidate = `https://${trimmed}`
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return { ok: false, error: '仅支持打开 http:// 或 https:// 协议的网页地址' }
  } else {
    candidate = `https://${trimmed}`
  }

  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: '仅支持打开 http:// 或 https:// 协议的网页地址' }
    }
    if (!parsed.hostname) {
      return { ok: false, error: '无法解析该网页地址' }
    }
    const isValidHost =
      parsed.hostname === 'localhost' ||
      parsed.hostname.includes('.') ||
      parsed.hostname.startsWith('[')
    if (!isValidHost) {
      return { ok: false, error: '请输入完整的域名或 http(s):// 地址' }
    }
    return { ok: true, url: parsed.toString() }
  } catch {
    return { ok: false, error: '网页地址格式无效' }
  }
}

interface WebLoadError {
  url: string
  code?: number
  description: string
}

export interface WebPreviewPaneProps {
  target: Extract<PreviewTarget, { kind: 'web' }>
}

export function WebPreviewPane({ target }: WebPreviewPaneProps): React.JSX.Element {
  const targetKey = `${target.nonce}:${target.url}`
  const targetNormalized = normalizeBrowserUrl(target.url)
  const normalizedTargetUrl = targetNormalized.ok ? targetNormalized.url : null
  const [initialWebviewSrc] = useState<string>(() => normalizedTargetUrl ?? 'about:blank')

  const webviewRef = useRef<ElectronWebviewElement | null>(null)
  const domReadyRef = useRef(false)
  const pendingUrlRef = useRef<string | null>(null)
  const lastImperativeTargetKeyRef = useRef<string>(targetKey)
  const addressInputRef = useRef<HTMLInputElement | null>(null)

  const [syncedTargetKey, setSyncedTargetKey] = useState<string>(targetKey)
  const [currentUrl, setCurrentUrl] = useState<string>(normalizedTargetUrl ?? target.url)
  const currentUrlRef = useRef<string>(normalizedTargetUrl ?? target.url)
  const [addressInput, setAddressInput] = useState<string>(normalizedTargetUrl ?? target.url)
  const [pageTitle, setPageTitle] = useState<string>(target.title ?? '')
  const [isLoading, setIsLoading] = useState<boolean>(targetNormalized.ok)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [loadError, setLoadError] = useState<WebLoadError | null>(() =>
    targetNormalized.ok ? null : { url: target.url, description: targetNormalized.error }
  )

  // Adjust local display state during render when a new PreviewTarget arrives
  if (syncedTargetKey !== targetKey) {
    setSyncedTargetKey(targetKey)
    setPageTitle(target.title ?? '')
    if (targetNormalized.ok) {
      setCurrentUrl(targetNormalized.url)
      setAddressInput(targetNormalized.url)
      setLoadError(null)
      setIsLoading(true)
    } else {
      setCurrentUrl(target.url)
      setAddressInput(target.url)
      setLoadError({ url: target.url, description: targetNormalized.error })
      setIsLoading(false)
    }
  }

  const syncNavHistory = useCallback(() => {
    const view = webviewRef.current
    if (!view || !domReadyRef.current) return
    try {
      setCanGoBack(view.canGoBack())
      setCanGoForward(view.canGoForward())
    } catch {
      // Ignore while webview is attaching or detaching
    }
  }, [])

  const navigateWebview = useCallback((url: string) => {
    setLoadError(null)
    currentUrlRef.current = url
    setCurrentUrl(url)
    setAddressInput(url)
    setIsLoading(true)

    const view = webviewRef.current
    if (view && domReadyRef.current) {
      pendingUrlRef.current = null
      try {
        void view.loadURL(url).catch(() => {
          // Real navigation failures are surfaced via did-fail-load
        })
      } catch {
        pendingUrlRef.current = url
      }
    } else {
      pendingUrlRef.current = url
    }
  }, [])

  // Drive imperative <webview> navigation whenever incoming PreviewTarget updates after initial mount
  useEffect(() => {
    currentUrlRef.current = normalizedTargetUrl ?? target.url
    if (lastImperativeTargetKeyRef.current === targetKey) return
    lastImperativeTargetKeyRef.current = targetKey

    if (!normalizedTargetUrl) {
      pendingUrlRef.current = null
      return
    }

    const view = webviewRef.current
    if (view && domReadyRef.current) {
      pendingUrlRef.current = null
      try {
        void view.loadURL(normalizedTargetUrl).catch(() => {
          // Real navigation failures are surfaced via did-fail-load
        })
      } catch {
        pendingUrlRef.current = normalizedTargetUrl
      }
    } else {
      pendingUrlRef.current = normalizedTargetUrl
    }
  }, [normalizedTargetUrl, target.url, targetKey])

  // Subscribe to Electron <webview> navigation and lifecycle events
  useEffect(() => {
    const view = webviewRef.current
    if (!view) return

    const onDomReady = (): void => {
      domReadyRef.current = true
      syncNavHistory()
      const queuedUrl = pendingUrlRef.current
      if (queuedUrl) {
        pendingUrlRef.current = null
        try {
          void view.loadURL(queuedUrl).catch(() => {
            // Failures are surfaced via did-fail-load
          })
        } catch {
          // Ignore detached element
        }
      }
    }

    const onStartLoading = (): void => {
      setIsLoading(true)
    }

    const onStopLoading = (): void => {
      setIsLoading(false)
      syncNavHistory()
    }

    const onDidNavigate = (event: Event): void => {
      const navEvent = event as WebviewNavigateEvent
      if (navEvent.url && /^https?:\/\//i.test(navEvent.url)) {
        currentUrlRef.current = navEvent.url
        setCurrentUrl(navEvent.url)
        if (document.activeElement !== addressInputRef.current) {
          setAddressInput(navEvent.url)
        }
        setLoadError(null)
      }
      syncNavHistory()
    }

    const onDidNavigateInPage = (event: Event): void => {
      const navEvent = event as WebviewNavigateEvent
      if (navEvent.isMainFrame === false) return
      if (navEvent.url && /^https?:\/\//i.test(navEvent.url)) {
        currentUrlRef.current = navEvent.url
        setCurrentUrl(navEvent.url)
        if (document.activeElement !== addressInputRef.current) {
          setAddressInput(navEvent.url)
        }
      }
      syncNavHistory()
    }

    const onTitleUpdated = (event: Event): void => {
      const titleEvent = event as WebviewTitleUpdatedEvent
      if (titleEvent.title) {
        setPageTitle(titleEvent.title)
      }
    }

    const onDidFailLoad = (event: Event): void => {
      const failEvent = event as WebviewFailLoadEvent
      // Ignore ERR_ABORTED (-3) and non-main-frame subresource/iframe errors
      if (failEvent.errorCode === -3 || failEvent.isMainFrame === false) return
      setIsLoading(false)
      setLoadError({
        url: failEvent.validatedURL || currentUrlRef.current,
        code: failEvent.errorCode,
        description: failEvent.errorDescription || '页面加载失败，可能被目标站点限制内嵌或网络不可达'
      })
    }

    view.addEventListener('dom-ready', onDomReady)
    view.addEventListener('did-start-loading', onStartLoading)
    view.addEventListener('did-stop-loading', onStopLoading)
    view.addEventListener('did-navigate', onDidNavigate)
    view.addEventListener('did-navigate-in-page', onDidNavigateInPage)
    view.addEventListener('page-title-updated', onTitleUpdated)
    view.addEventListener('did-fail-load', onDidFailLoad)

    return () => {
      domReadyRef.current = false
      view.removeEventListener('dom-ready', onDomReady)
      view.removeEventListener('did-start-loading', onStartLoading)
      view.removeEventListener('did-stop-loading', onStopLoading)
      view.removeEventListener('did-navigate', onDidNavigate)
      view.removeEventListener('did-navigate-in-page', onDidNavigateInPage)
      view.removeEventListener('page-title-updated', onTitleUpdated)
      view.removeEventListener('did-fail-load', onDidFailLoad)
    }
  }, [syncNavHistory])

  const handleGoBack = (): void => {
    const view = webviewRef.current
    if (!view || !domReadyRef.current) return
    try {
      if (view.canGoBack()) {
        setLoadError(null)
        view.goBack()
      }
    } catch {
      // Ignore detached webview
    }
  }

  const handleGoForward = (): void => {
    const view = webviewRef.current
    if (!view || !domReadyRef.current) return
    try {
      if (view.canGoForward()) {
        setLoadError(null)
        view.goForward()
      }
    } catch {
      // Ignore detached webview
    }
  }

  const handleReloadOrStop = (): void => {
    const view = webviewRef.current
    if (!view || !domReadyRef.current) return
    try {
      if (isLoading) {
        view.stop()
        setIsLoading(false)
      } else {
        setLoadError(null)
        const normalized = normalizeBrowserUrl(currentUrl)
        if (normalized.ok) {
          void view.loadURL(normalized.url).catch(() => {
            // Handled via did-fail-load
          })
        } else {
          view.reload()
        }
      }
    } catch {
      // Ignore detached webview
    }
  }

  const handleAddressSubmit = (): void => {
    const normalized = normalizeBrowserUrl(addressInput)
    if (!normalized.ok) {
      showToast(normalized.error, 'error')
      return
    }
    addressInputRef.current?.blur()
    navigateWebview(normalized.url)
  }

  const handleOpenExternal = (overrideUrl?: string): void => {
    const normalized = normalizeBrowserUrl(overrideUrl ?? currentUrl)
    if (!normalized.ok) {
      showToast(normalized.error, 'error')
      return
    }
    void window.workbenchApi.openExternal(normalized.url)
  }

  const handleRetry = (): void => {
    const retryTarget = loadError?.url || currentUrl
    const normalized = normalizeBrowserUrl(retryTarget)
    if (!normalized.ok) {
      showToast(normalized.error, 'error')
      return
    }
    navigateWebview(normalized.url)
  }

  const isHttps = /^https:\/\//i.test(currentUrl)
  const canOpenExternally = normalizeBrowserUrl(loadError?.url || currentUrl).ok

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--surface-canvas)]">
      {/* Single-row slim 40px crisp browser navigation & URL toolbar */}
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-[var(--border-whisper)] bg-[var(--surface-canvas)] px-3">
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip content="后退" side="bottom">
            <button
              type="button"
              aria-label="后退"
              disabled={!canGoBack}
              onClick={handleGoBack}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
            >
              <ArrowLeft className="size-3.5" />
            </button>
          </Tooltip>

          <Tooltip content="前进" side="bottom">
            <button
              type="button"
              aria-label="前进"
              disabled={!canGoForward}
              onClick={handleGoForward}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
            >
              <ArrowRight className="size-3.5" />
            </button>
          </Tooltip>

          <Tooltip content={isLoading ? '停止加载' : '重新加载'} side="bottom">
            <button
              type="button"
              aria-label={isLoading ? '停止加载' : '重新加载'}
              onClick={handleReloadOrStop}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              {isLoading ? <X className="size-3.5" /> : <RefreshCw className="size-3.5" />}
            </button>
          </Tooltip>
        </div>

        {/* Editable URL address bar with p-1 -m-1 focus-ring clearance & CJK IME Enter guard */}
        <div className="-m-1 min-w-0 flex-1 p-1">
          <div className="flex h-7 items-center gap-1.5 rounded-full bg-[var(--surface-pill)] px-3 text-xs focus-within:ring-2 focus-within:ring-[var(--focus-ring)]">
            {isHttps ? (
              <Lock className="size-3 shrink-0 text-[var(--text-tertiary)]" />
            ) : (
              <Globe className="size-3 shrink-0 text-[var(--text-tertiary)]" />
            )}
            <input
              ref={addressInputRef}
              type="text"
              value={addressInput}
              onChange={(e) => setAddressInput(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleAddressSubmit()
                } else if (e.key === 'Escape') {
                  setAddressInput(currentUrl)
                  e.currentTarget.blur()
                }
              }}
              spellCheck={false}
              autoComplete="off"
              aria-label="网页地址栏"
              placeholder="输入网址（https://…）"
              title={pageTitle || currentUrl}
              className="min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
            />
          </div>
        </div>

        {/* Desktop / Mobile viewport width segmented pill (borderless soft fill) */}
        <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-[var(--surface-pill)] p-0.5">
          <Tooltip content="桌面宽度（100%）" side="bottom">
            <button
              type="button"
              aria-label="桌面宽度"
              aria-pressed={viewport === 'desktop'}
              onClick={() => setViewport('desktop')}
              className={cn(
                'inline-flex size-6 cursor-pointer items-center justify-center rounded-md transition-[background-color,color] duration-120',
                viewport === 'desktop'
                  ? 'bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              <Monitor className="size-3.5" />
            </button>
          </Tooltip>
          <Tooltip content="移动端视口（390px）" side="bottom">
            <button
              type="button"
              aria-label="移动端视口"
              aria-pressed={viewport === 'mobile'}
              onClick={() => setViewport('mobile')}
              className={cn(
                'inline-flex size-6 cursor-pointer items-center justify-center rounded-md transition-[background-color,color] duration-120',
                viewport === 'mobile'
                  ? 'bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              <Smartphone className="size-3.5" />
            </button>
          </Tooltip>
        </div>

        <Tooltip content="在默认浏览器打开" side="bottom">
          <button
            type="button"
            aria-label="在默认浏览器打开"
            onClick={() => handleOpenExternal()}
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[background-color,color] duration-120 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <ExternalLink className="size-3.5" />
          </button>
        </Tooltip>
      </div>

      {/* Browser viewport + subtle 2px loading indicator + graceful error fallback */}
      <div
        className={cn(
          'relative flex min-h-0 flex-1 overflow-hidden',
          viewport === 'mobile'
            ? 'justify-center bg-[var(--surface-pill)]/55'
            : 'bg-[var(--surface-canvas)]'
        )}
      >
        {isLoading && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 left-0 z-10 h-[2px] overflow-hidden bg-[var(--border-whisper)]"
          >
            <div className="h-full w-1/2 animate-pulse bg-[var(--text-primary)]/55" />
          </div>
        )}

        <div
          className={cn(
            'relative flex h-full min-h-0 flex-col bg-white',
            viewport === 'mobile'
              ? 'w-[390px] max-w-full border-x border-[var(--border-whisper)]'
              : 'w-full'
          )}
        >
          <webview
            ref={(el) => {
              webviewRef.current = el as ElectronWebviewElement | null
            }}
            src={initialWebviewSrc}
            partition="persist:workbench-browser"
            allowpopups={false}
            className="h-full w-full flex-1 border-0 bg-white"
          />
        </div>

        {loadError && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[var(--surface-canvas)] px-6 text-center">
            <div className="inline-flex size-10 items-center justify-center rounded-full bg-[var(--surface-pill)] text-[var(--text-secondary)]">
              <AlertCircle className="size-5" />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-medium text-[var(--text-primary)]">
                无法在内嵌浏览器中打开此页面
              </div>
              <div className="max-w-md break-all font-mono text-[11.5px] text-[var(--text-secondary)]">
                {loadError.url}
              </div>
              <div className="max-w-md text-xs text-[var(--text-tertiary)]">
                {loadError.description}
                {loadError.code !== undefined ? ` (${loadError.code})` : ''}
              </div>
            </div>
            <div className="mt-1 flex items-center gap-2">
              {canOpenExternally && (
                <Button variant="soft" size="sm" onClick={handleRetry}>
                  <RefreshCw className="size-3.5" />
                  重试
                </Button>
              )}
              {canOpenExternally && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => handleOpenExternal(loadError.url || currentUrl)}
                >
                  <ExternalLink className="size-3.5" />
                  在系统默认浏览器中打开
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
