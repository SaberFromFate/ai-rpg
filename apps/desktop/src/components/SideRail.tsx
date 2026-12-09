import { useEffect, useState } from 'react'
import { Icon, type IconName, type Translate } from '@airpg/ui'
import type { Theme } from '../app/preferences'
import type { Screen } from '../app/types'

interface SideRailProps {
  t: Translate
  screen: Screen
  onNavigate: (screen: Screen) => void
  onAction: (action: string) => void
  theme: Theme
  version: string | null
  mobile: boolean
}

const ITEMS: ReadonlyArray<{ screen: Screen; icon: IconName; labelKey: 'nav.library' | 'nav.game' | 'nav.settings' }> = [
  { screen: 'library', icon: 'library', labelKey: 'nav.library' },
  { screen: 'game', icon: 'play', labelKey: 'nav.game' },
  { screen: 'settings', icon: 'settings', labelKey: 'nav.settings' },
]

const THEMES: ReadonlyArray<{ value: Theme; labelKey: 'menu.themeDark' | 'menu.themeLight' | 'menu.themeSepia' }> = [
  { value: 'dark', labelKey: 'menu.themeDark' },
  { value: 'light', labelKey: 'menu.themeLight' },
  { value: 'sepia', labelKey: 'menu.themeSepia' },
]

/**
 * The left rail navigates; its drawer repeats every window-menu action. On a
 * phone the top menu bar is hidden entirely, so this drawer is the only menu.
 */
export function SideRail({ t, screen, onNavigate, onAction, theme, version, mobile }: SideRailProps) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const run = (action: string) => {
    setOpen(false)
    onAction(action)
  }

  const go = (target: Screen) => {
    setOpen(false)
    onNavigate(target)
  }

  return (
    <>
      <nav className={['rail', mobile ? 'rail--mobile' : ''].filter(Boolean).join(' ')} aria-label={t('app.name')}>
        <div className="rail__group">
          {ITEMS.map((item) => {
            const active = item.screen === screen
            return (
              <button
                key={item.screen}
                type="button"
                className={['rail__btn', active ? 'is-active' : ''].filter(Boolean).join(' ')}
                title={t(item.labelKey)}
                aria-label={t(item.labelKey)}
                aria-current={active ? 'page' : undefined}
                onClick={() => onNavigate(item.screen)}
              >
                <Icon name={item.icon} size={19} />
              </button>
            )
          })}
        </div>

        <div className="rail__foot">
          {version ? <span className="rail__version" title={t('settings.about.version')}>v{version}</span> : null}
          <button
            type="button"
            className="rail__btn rail__btn--menu"
            title={t('menu.all')}
            aria-label={t('menu.all')}
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            <Icon name="menu" size={19} />
          </button>
        </div>
      </nav>

      {open ? (
        <div className="sidemenu">
          <button
            type="button"
            className="sidemenu__backdrop"
            aria-label={t('common.close')}
            onClick={() => setOpen(false)}
          />
          <div className="sidemenu__panel" role="dialog" aria-modal="true" aria-label={t('menu.all')}>
            <header className="sidemenu__head">
              <span className="titlebar__mark" aria-hidden="true">
                <Icon name="spark" size={15} />
              </span>
              <span className="sidemenu__title">{t('app.name')}</span>
              <button
                type="button"
                className="sidemenu__close"
                onClick={() => setOpen(false)}
                aria-label={t('common.close')}
              >
                <Icon name="close" size={15} />
              </button>
            </header>

            <div className="sidemenu__body">
              <p className="sidemenu__section">{t('menu.file')}</p>
              <button type="button" className="sidemenu__item" onClick={() => run('new_campaign')}>
                <span>{t('menu.newCampaign')}</span>
                <kbd>Ctrl+N</kbd>
              </button>
              <button type="button" className="sidemenu__item" onClick={() => run('import_book')}>
                <span>{t('menu.importBook')}</span>
                <kbd>Ctrl+O</kbd>
              </button>
              <button type="button" className="sidemenu__item" onClick={() => run('copy_setup')}>
                <span>{t('menu.copySetup')}</span>
              </button>

              <p className="sidemenu__section">{t('menu.game')}</p>
              <button type="button" className="sidemenu__item" onClick={() => run('save')}>
                <span>{t('menu.save')}</span>
                <kbd>Ctrl+S</kbd>
              </button>
              <button type="button" className="sidemenu__item" onClick={() => run('rewind')}>
                <span>{t('menu.rewind')}</span>
              </button>
              <button type="button" className="sidemenu__item" onClick={() => run('proceed')}>
                <span>{t('menu.proceed')}</span>
              </button>

              <p className="sidemenu__section">{t('menu.sections')}</p>
              {(['library', 'game', 'settings'] as const).map((target) => (
                <button
                  key={target}
                  type="button"
                  className={['sidemenu__item', screen === target ? 'is-active' : ''].filter(Boolean).join(' ')}
                  onClick={() => go(target)}
                >
                  <span>{t(target === 'library' ? 'nav.library' : target === 'game' ? 'nav.game' : 'nav.settings')}</span>
                </button>
              ))}

              <p className="sidemenu__section">{t('menu.view')}</p>
              {THEMES.map((entry) => (
                <button
                  key={entry.value}
                  type="button"
                  className={['sidemenu__item', theme === entry.value ? 'is-active' : ''].filter(Boolean).join(' ')}
                  onClick={() => run(entry.value === 'dark' ? 'theme_dark' : entry.value === 'light' ? 'theme_light' : 'theme_sepia')}
                >
                  <span>{t(entry.labelKey)}</span>
                  {theme === entry.value ? <span className="sidemenu__check">✓</span> : null}
                </button>
              ))}
              <button type="button" className="sidemenu__item" onClick={() => run('fullscreen')}>
                <span>{t('menu.fullscreen')}</span>
                <kbd>Ctrl+Shift+F</kbd>
              </button>

              <p className="sidemenu__section">{t('menu.help')}</p>
              <button type="button" className="sidemenu__item" onClick={() => run('about')}>
                <span>{t('menu.about')}</span>
              </button>
              <button type="button" className="sidemenu__item" onClick={() => run('quit')}>
                <span>{t('menu.quit')}</span>
              </button>
            </div>

            {version ? <p className="sidemenu__foot">{t('settings.about.version')} {version}</p> : null}
          </div>
        </div>
      ) : null}
    </>
  )
}
