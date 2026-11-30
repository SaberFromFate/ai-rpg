import { useEffect, useState } from 'react'
import { getCurrentWindow, type Window as TauriWindow } from '@tauri-apps/api/window'
import { Icon, type Translate } from '@airpg/ui'

interface TitleBarProps {
  t: Translate
  isMac: boolean
  subtitle?: string
}

function currentWindow(): TauriWindow | null {
  try {
    return getCurrentWindow()
  } catch {
    return null
  }
}

export function TitleBar({ t, isMac, subtitle }: TitleBarProps) {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    const appWindow = currentWindow()
    if (!appWindow) return

    let disposed = false
    let unlisten: (() => void) | undefined

    const sync = () => {
      appWindow
        .isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value)
        })
        .catch(() => undefined)
    }

    sync()
    appWindow
      .onResized(sync)
      .then((stop) => {
        if (disposed) stop()
        else unlisten = stop
      })
      .catch(() => undefined)

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  const minimize = () => {
    currentWindow()?.minimize().catch(() => undefined)
  }

  const toggleMaximize = () => {
    currentWindow()?.toggleMaximize().catch(() => undefined)
  }

  const close = () => {
    currentWindow()?.close().catch(() => undefined)
  }

  return (
    <header className="titlebar" data-tauri-drag-region onDoubleClick={isMac ? undefined : toggleMaximize}>
      <div className="titlebar__brand" data-tauri-drag-region>
        <span className="titlebar__mark" aria-hidden="true">
          <Icon name="spark" size={15} />
        </span>
        <span className="titlebar__name">{t('app.name')}</span>
        {subtitle ? (
          <>
            <span className="titlebar__sep" aria-hidden="true" />
            <span className="titlebar__subtitle">{subtitle}</span>
          </>
        ) : null}
      </div>

      {isMac ? null : (
        <div className="titlebar__controls">
          <button
            type="button"
            className="titlebar__btn"
            title={t('window.minimize')}
            aria-label={t('window.minimize')}
            onClick={minimize}
          >
            <Icon name="minimize" size={14} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className="titlebar__btn"
            title={maximized ? t('window.restore') : t('window.maximize')}
            aria-label={maximized ? t('window.restore') : t('window.maximize')}
            onClick={toggleMaximize}
          >
            <Icon name={maximized ? 'restore' : 'maximize'} size={13} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className="titlebar__btn titlebar__btn--close"
            title={t('window.close')}
            aria-label={t('window.close')}
            onClick={close}
          >
            <Icon name="close" size={14} strokeWidth={1.8} />
          </button>
        </div>
      )}
    </header>
  )
}
