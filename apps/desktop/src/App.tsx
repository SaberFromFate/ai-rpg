import { useCallback, useEffect, useMemo, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { confirm } from '@tauri-apps/plugin-dialog'
import { createTranslator } from '@airpg/ui'
import { applyPreferences, loadPreferences, savePreferences, type Preferences, type Theme } from './app/preferences'
import type { Screen, SettingsTab } from './app/types'
import { MenuBar } from './components/MenuBar'
import { NewCampaignDialog } from './components/NewCampaignDialog'
import { SideRail } from './components/SideRail'
import { TitleBar } from './components/TitleBar'
import { Toast } from './components/Toast'
import {
  deleteBook,
  deleteCampaign,
  librarySnapshot,
  pickAndImportBooks,
  saveBookProfile,
  type BookSummary,
  type CampaignSummary,
  type Snapshot,
} from './lib/library'
import { activeProvider } from './lib/engine'
import { extractBookProfile } from './lib/bookProfile'
import { getPlatformInfo, openDevTools, setMenuLanguage, type PlatformInfo } from './lib/tauri'
import { GameScreen } from './screens/GameScreen'
import { LibraryScreen, type LibraryTab } from './screens/LibraryScreen'
import { ReaderScreen } from './screens/ReaderScreen'
import { SettingsScreen } from './screens/SettingsScreen'

const THEME_CYCLE: readonly Theme[] = ['dark', 'sepia', 'light']

function nextTheme(theme: Theme): Theme {
  return THEME_CYCLE[(THEME_CYCLE.indexOf(theme) + 1) % THEME_CYCLE.length]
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

async function askConfirm(message: string, title: string): Promise<boolean> {
  try {
    return await confirm(message, { title, kind: 'warning' })
  } catch {
    return window.confirm(message)
  }
}

export function App() {
  const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences())
  const [screen, setScreen] = useState<Screen>('library')
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance')
  const [platform, setPlatform] = useState<PlatformInfo | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const [snapshot, setSnapshot] = useState<Snapshot>({ books: [], campaigns: [] })
  const [snapshotReady, setSnapshotReady] = useState(false)
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('campaigns')
  const [activeCampaign, setActiveCampaign] = useState<string | null>(null)
  const [activeBook, setActiveBook] = useState<string | null>(null)
  const [newCampaignOpen, setNewCampaignOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const t = useMemo(() => createTranslator(preferences.locale), [preferences.locale])
  const isMac = platform?.os === 'macos'
  const isMobile = platform?.os === 'android' || platform?.os === 'ios'

  const reloadLibrary = useCallback(async () => {
    try {
      const next = await librarySnapshot()
      setSnapshot(next)
    } catch {
      /* Rust side unavailable (browser preview) — keep the last snapshot. */
    } finally {
      setSnapshotReady(true)
    }
  }, [])

  useEffect(() => {
    applyPreferences(preferences)
    savePreferences(preferences)
  }, [preferences])

  useEffect(() => {
    try {
      void getCurrentWindow()
        .setFullscreen(preferences.fullscreen)
        .catch(() => undefined)
    } catch {
      /* no window API (browser preview) */
    }
  }, [preferences.fullscreen])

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

  useEffect(() => {
    void reloadLibrary()
  }, [reloadLibrary])

  // Coming back from the reader or the game screen must show fresh counters,
  // turn counts and reading progress.
  useEffect(() => {
    if (screen === 'library') void reloadLibrary()
  }, [screen, reloadLibrary])

  const update = useCallback((patch: Partial<Preferences>) => {
    setPreferences((previous) => ({ ...previous, ...patch }))
  }, [])

  const importBooks = useCallback(async () => {
    if (busy) return
    setBusy(t('library.importing'))
    try {
      const { books, errors } = await pickAndImportBooks()
      if (books.length > 0) {
        let profiled = 0
        if (preferences.autoProfileOnImport) {
          const provider = activeProvider()
          if (provider) {
            for (const book of books) {
              try {
                const profile = await extractBookProfile(book.id, provider, preferences.locale)
                await saveBookProfile(book.id, profile)
                profiled += 1
                setToast(t('library.profilingOne', { title: book.title }))
              } catch {
                /* keep the book even when the profile pass fails */
              }
            }
          } else {
            setToast(t('library.profileNeedProvider'))
          }
        }
        await reloadLibrary()
        setLibraryTab('books')
        setToast(
          profiled > 0
            ? t('library.importedProfiles', { books: books.length, profiles: profiled })
            : t('library.imported', { count: books.length }),
        )
      }
      if (errors.length > 0) {
        setToast(t('library.importFailed', { message: errors[0] }))
      } else if (books.length === 0) {
        setToast(null)
      }
    } catch (reason) {
      setToast(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
    }
  }, [busy, preferences.autoProfileOnImport, preferences.locale, reloadLibrary, t])

  const profileBook = useCallback(
    async (book: BookSummary) => {
      if (busy) return
      const provider = activeProvider()
      if (!provider) {
        setToast(t('library.profileNeedProvider'))
        return
      }
      setBusy(t('library.profiling'))
      try {
        const profile = await extractBookProfile(book.id, provider, preferences.locale)
        await saveBookProfile(book.id, profile)
        await reloadLibrary()
        setToast(t('library.profileReady', { count: profile.characters.length }))
      } catch (reason) {
        setToast(reason instanceof Error ? reason.message : String(reason))
      } finally {
        setBusy(null)
      }
    },
    [busy, preferences.locale, reloadLibrary, t],
  )

  const openCampaign = useCallback((id: string) => {
    setActiveCampaign(id)
    setScreen('game')
  }, [])

  const openBook = useCallback((id: string) => {
    setActiveBook(id)
    setScreen('reader')
  }, [])

  const removeCampaign = useCallback(
    async (campaign: CampaignSummary) => {
      const ok = await askConfirm(t('library.deleteCampaignConfirm', { title: campaign.title }), t('common.delete'))
      if (!ok) return
      try {
        await deleteCampaign(campaign.id)
        if (activeCampaign === campaign.id) {
          setActiveCampaign(null)
          setScreen('library')
        }
        await reloadLibrary()
        setToast(t('library.deleted'))
      } catch (reason) {
        setToast(reason instanceof Error ? reason.message : String(reason))
      }
    },
    [activeCampaign, reloadLibrary, t],
  )

  const removeBook = useCallback(
    async (book: BookSummary) => {
      const ok = await askConfirm(t('library.deleteBookConfirm', { title: book.title }), t('common.delete'))
      if (!ok) return
      try {
        await deleteBook(book.id)
        if (activeBook === book.id) {
          setActiveBook(null)
          setScreen('library')
        }
        await reloadLibrary()
        setToast(t('library.deleted'))
      } catch (reason) {
        setToast(reason instanceof Error ? reason.message : String(reason))
      }
    },
    [activeBook, reloadLibrary, t],
  )

  /** Single entry point for both the in-app menu bar and the native macOS menu. */
  const handleMenuAction = useCallback(
    (action: string) => {
      switch (action) {
        case 'new_campaign':
          setNewCampaignOpen(true)
          break
        case 'import_book':
          void importBooks()
          break
        case 'save':
          setToast(t('toast.autoSaved'))
          break
        case 'rewind':
          setToast(t('toast.rewind'))
          break
        case 'proceed':
          setToast(t('toast.proceed'))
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
          update({ fullscreen: !preferences.fullscreen })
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
    [importBooks, preferences.fullscreen, t, update],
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

  const navigate = useCallback(
    (next: Screen) => {
      if (next === 'game') {
        const target = activeCampaign ?? snapshot.campaigns[0]?.id ?? null
        if (!target) {
          setToast(t('game.noCampaign'))
          return
        }
        setActiveCampaign(target)
      }
      setScreen(next)
    },
    [activeCampaign, snapshot.campaigns, t],
  )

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
            navigate(event.code === 'Digit1' ? 'library' : event.code === 'Digit2' ? 'game' : 'settings')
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
  }, [handleMenuAction, navigate])

  const dismissToast = useCallback(() => setToast(null), [])
  const activeCampaignTitle = snapshot.campaigns.find((item) => item.id === activeCampaign)?.title

  return (
    <div className="app">
      {isMobile ? null : (
        <TitleBar t={t} isMac={isMac} subtitle={screen === 'game' ? activeCampaignTitle : undefined} />
      )}

      {isMac || isMobile ? null : (
        <MenuBar t={t} theme={preferences.theme} onAction={handleMenuAction} />
      )}

      <div className="app__body">
        <SideRail
          t={t}
          screen={screen === 'reader' ? 'library' : screen}
          onNavigate={navigate}
          onAction={handleMenuAction}
          theme={preferences.theme}
          version={platform?.version ?? null}
          mobile={isMobile}
        />

        <main className="app__main">
          {screen === 'library' ? (
            <LibraryScreen
              t={t}
              snapshot={snapshot}
              tab={libraryTab}
              onTab={setLibraryTab}
              onOpenCampaign={openCampaign}
              onOpenBook={openBook}
              onNew={() => setNewCampaignOpen(true)}
              onImport={() => void importBooks()}
              onDeleteCampaign={(campaign) => void removeCampaign(campaign)}
              onDeleteBook={(book) => void removeBook(book)}
              onProfileBook={(book) => void profileBook(book)}
              busy={busy}
              ready={snapshotReady}
            />
          ) : null}

          {screen === 'reader' && activeBook ? (
            <ReaderScreen t={t} bookId={activeBook} onBack={() => setScreen('library')} />
          ) : null}

          {screen === 'game' && activeCampaign ? (
            <GameScreen
              t={t}
              campaignId={activeCampaign}
              locale={preferences.locale}
              autoHideSidebar={preferences.autoHideSidebar}
              onBack={() => {
                setScreen('library')
                void reloadLibrary()
              }}
              onNeedSettings={() => {
                setSettingsTab('providers')
                setScreen('settings')
              }}
            />
          ) : null}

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

      {newCampaignOpen ? (
        <NewCampaignDialog
          t={t}
          locale={preferences.locale}
          books={snapshot.books}
          onClose={() => setNewCampaignOpen(false)}
          onCreated={(campaign) => {
            setNewCampaignOpen(false)
            void reloadLibrary()
            openCampaign(campaign.id)
          }}
        />
      ) : null}

      <Toast message={toast} onDismiss={dismissToast} />
    </div>
  )
}
