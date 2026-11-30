import { useCallback, useEffect, useMemo, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { createTranslator, type MessageKey } from '@airpg/ui'
import { applyPreferences, loadPreferences, savePreferences, type Preferences, type Theme } from './app/preferences'
import type { Screen, SettingsTab } from './app/types'
import { MenuBar } from './components/MenuBar'
import { SideRail } from './components/SideRail'
import { TitleBar } from './components/TitleBar'
import { Toast } from './components/Toast'
import { demoContent } from './lib/demo'
import { getPlatformInfo, openDevTools, setMenuLanguage, type PlatformInfo } from './lib/tauri'
import { GameScreen } from './screens/GameScreen'
import { LibraryScreen } from './screens/LibraryScreen'
import { SettingsScreen } from './screens/SettingsScreen'

const THEME_CYCLE: readonly Theme[] = ['dark', 'sepia', 'light']

function nextTheme(theme: Theme): Theme {
  return THEME_CYCLE[(THEME_CYCLE.indexOf(theme) + 1) % THEME_CYCLE.length]
}

async function toggleFullscreen(): Promise<void> {
  try {
    const appWindow = getCurrentWindow()
    const full = await appWindow.isFullscreen()
    await appWindow.setFullscreen(!full)
  } catch {
    /* no window API — nothing to toggle */
  }
}

async function quitApp(): Promise<void> {
  try {
    await getCurrentWindow().close()
  } catch {
    /* no window API */
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
}

export function App() {
  const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences())
  const [screen, setScreen] = useState<Screen>('library')
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance')
  const [platform, setPlatform] = useState<PlatformInfo | null>(null)
  const [toastKey, setToastKey] = useState<MessageKey | null>(null)

  const t = useMemo(() => createTranslator(preferences.locale), [preferences.locale])
  const demo = useMemo(() => demoContent(preferences.locale), [preferences.locale])
  const isMac = platform?.os === 'macos'

  useEffect(() => {
    applyPreferences(preferences)
    savePreferences(preferences)
  }, [preferences])

  useEffect(() => {
    void setMenuLanguage(preferences.locale)
  }, [preferences.locale])

  useEffect(() => {
    let cancelled = false
    void getPlatformInfo().then((info) => {
      if (cancelled || !info) return
      setPlatform(info)
      document.body.dataset.os = info.os
    })
    return () => {
      cancelled = true
    }
  }, [])

  const update = useCallback((patch: Partial<Preferences>) => {
    setPreferences((previous) => ({ ...previous, ...patch }))
  }, [])

  /** Single entry point for both the in-app menu bar and the native macOS menu. */
  const handleMenuAction = useCallback(
    (action: string) => {
      switch (action) {
        case 'new_campaign':
          setToastKey('toast.newCampaign')
          break
        case 'import_book':
          setToastKey('toast.importBook')
          break
        case 'save':
          setToastKey('toast.save')
          break
        case 'rewind':
          setToastKey('toast.rewind')
          break
        case 'proceed':
          setToastKey('toast.proceed')
          break
        case 'theme_dark':
          update({ theme: 'dark' })
          break
        case 'theme_light':
          update({ theme: 'light' })
          break
        case 'theme_sepia':
          update({ theme: 'sepia' })
          break
        case 'fullscreen':
          void toggleFullscreen()
          break
        case 'about':
          setSettingsTab('about')
          setScreen('settings')
          break
        case 'quit':
          void quitApp()
          break
        case 'devtools':
          void openDevTools()
          break
        case 'edit_undo':
          document.execCommand('undo')
          break
        case 'edit_redo':
          document.execCommand('redo')
          break
        case 'edit_cut':
          document.execCommand('cut')
          break
        case 'edit_copy':
          document.execCommand('copy')
          break
        case 'edit_paste':
          document.execCommand('paste')
          break
        case 'edit_select_all':
          document.execCommand('selectAll')
          break
        default:
          break
      }
    },
    [update],
  )

  useEffect(() => {
    let cancelled = false
    let dispose: (() => void) | undefined

    listen<string>('menu-action', (event) => handleMenuAction(event.payload))
      .then((stop) => {
        if (cancelled) stop()
        else dispose = stop
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
      dispose?.()
    }
  }, [handleMenuAction])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'F12') {
        event.preventDefault()
        void openDevTools()
        return
      }

      if (!event.ctrlKey && !event.metaKey) return

      if (!event.shiftKey && !event.altKey) {
        switch (event.code) {
          case 'Digit1':
          case 'Digit2':
          case 'Digit3':
            event.preventDefault()
            setScreen(event.code === 'Digit1' ? 'library' : event.code === 'Digit2' ? 'game' : 'settings')
            return
          case 'KeyN':
            event.preventDefault()
            handleMenuAction('new_campaign')
            return
          case 'KeyO':
            event.preventDefault()
            handleMenuAction('import_book')
            return
          case 'KeyS':
            event.preventDefault()
            handleMenuAction('save')
            return
          case 'KeyQ':
            event.preventDefault()
            handleMenuAction('quit')
            return
          case 'Enter':
            if (isTypingTarget(event.target)) return
            event.preventDefault()
            handleMenuAction('proceed')
            return
          default:
            return
        }
      }

      if (event.altKey) return

      // `event.code` keeps shortcuts working on a non-Latin keyboard layout.
      switch (event.code) {
        case 'KeyT':
          event.preventDefault()
          setPreferences((previous) => ({ ...previous, theme: nextTheme(previous.theme) }))
          break
        case 'KeyZ':
          event.preventDefault()
          handleMenuAction('rewind')
          break
        case 'KeyF':
          event.preventDefault()
          handleMenuAction('fullscreen')
          break
        default:
          break
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [handleMenuAction])
  const dismissToast = useCallback(() => setToastKey(null), [])

  return (
    <div className="app">
      <TitleBar t={t} isMac={isMac} subtitle={screen === 'game' ? demo.campaigns[0].title : undefined} />

      {isMac ? null : <MenuBar t={t} theme={preferences.theme} onAction={handleMenuAction} />}

      <div className="app__body">
        <SideRail t={t} screen={screen} onNavigate={setScreen} version={platform?.version ?? null} />

        <main className="app__main">
          {screen === 'library' ? (
            <LibraryScreen
              t={t}
              content={demo}
              onOpen={() => setScreen('game')}
              onNew={() => setToastKey('toast.newCampaign')}
              onImport={() => setToastKey('toast.importBook')}
            />
          ) : null}

          {screen === 'game' ? <GameScreen t={t} content={demo} onBack={() => setScreen('library')} /> : null}

          {screen === 'settings' ? (
            <SettingsScreen
              t={t}
              preferences={preferences}
              onChange={update}
              tab={settingsTab}
              onTab={setSettingsTab}
              platform={platform}
            />
          ) : null}
        </main>
      </div>

      <Toast message={toastKey ? t(toastKey) : null} onDismiss={dismissToast} />
    </div>
  )
}
