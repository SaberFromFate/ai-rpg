import { Button, Icon, Panel, Segmented, type IconName, type Locale, type Translate } from '@airpg/ui'
import { EnginePanel } from '../components/EnginePanel'
import { ProvidersPanel } from '../components/ProvidersPanel'
import { UpdatePanel } from '../components/UpdatePanel'
import {
  MEASURE_MAX,
  MEASURE_MIN,
  PROSE_SIZE_MAX,
  PROSE_SIZE_MIN,
  type Preferences,
  type Theme,
} from '../app/preferences'
import type { SettingsTab } from '../app/types'
import type { PlatformInfo } from '../lib/tauri'

interface SettingsScreenProps {
  t: Translate
  preferences: Preferences
  onChange: (patch: Partial<Preferences>) => void
  tab: SettingsTab
  onTab: (tab: SettingsTab) => void
  platform: PlatformInfo | null
}

const TABS: ReadonlyArray<{
  id: SettingsTab
  icon: IconName
  labelKey:
    | 'settings.tab.appearance'
    | 'settings.tab.providers'
    | 'settings.tab.engine'
    | 'settings.tab.language'
    | 'settings.tab.about'
}> = [
  { id: 'appearance', icon: 'palette', labelKey: 'settings.tab.appearance' },
  { id: 'providers', icon: 'server', labelKey: 'settings.tab.providers' },
  { id: 'engine', icon: 'spark', labelKey: 'settings.tab.engine' },
  { id: 'language', icon: 'globe', labelKey: 'settings.tab.language' },
  { id: 'about', icon: 'info', labelKey: 'settings.tab.about' },
]

const THEMES: ReadonlyArray<{ value: Theme; labelKey: 'settings.theme.dark' | 'settings.theme.light' | 'settings.theme.sepia' }> = [
  { value: 'dark', labelKey: 'settings.theme.dark' },
  { value: 'light', labelKey: 'settings.theme.light' },
  { value: 'sepia', labelKey: 'settings.theme.sepia' },
]

export function SettingsScreen({ t, preferences, onChange, tab, onTab, platform }: SettingsScreenProps) {
  const localeOptions: ReadonlyArray<{ value: Locale; label: string }> = [
    { value: 'ru', label: t('settings.language.ru') },
    { value: 'en', label: t('settings.language.en') },
  ]

  // Running a local llama.cpp server is a desktop feature; Android has no
  // usable process API for it, so the tab is hidden there.
  const mobile = platform?.os === 'android' || platform?.os === 'ios'
  const tabs = mobile ? TABS.filter((entry) => entry.id !== 'engine') : TABS

  return (
    <div className="screen settings">
      <header className="screen__head">
        <h1 className="screen__title">{t('settings.title')}</h1>
      </header>

      <div className="settings__body">
        <nav className="settings__nav">
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={['settings__tab', entry.id === tab ? 'is-active' : ''].filter(Boolean).join(' ')}
              onClick={() => onTab(entry.id)}
            >
              <Icon name={entry.icon} size={16} />
              {t(entry.labelKey)}
            </button>
          ))}
        </nav>

        <div className="settings__content">
          {tab === 'appearance' ? (
            <>
              <Panel title={t('settings.appearance.theme')}>
                <Segmented
                  value={preferences.theme}
                  ariaLabel={t('settings.appearance.theme')}
                  options={THEMES.map((theme) => ({ value: theme.value, label: t(theme.labelKey) }))}
                  onChange={(theme) => onChange({ theme })}
                />
                <p className="hint">{t('settings.appearance.themeHint')}</p>
              </Panel>

              <Panel title={t('settings.appearance.proseSize')} aside={<span className="value">{preferences.proseSize} px</span>}>
                <input
                  className="range"
                  type="range"
                  min={PROSE_SIZE_MIN}
                  max={PROSE_SIZE_MAX}
                  step={1}
                  value={preferences.proseSize}
                  aria-label={t('settings.appearance.proseSize')}
                  onChange={(event) => onChange({ proseSize: Number(event.target.value) })}
                />
                <div className="preview">
                  <p className="prose">{t('settings.appearance.preview')}</p>
                </div>
              </Panel>

              <Panel title={t('settings.appearance.measure')} aside={<span className="value">{preferences.measure} ch</span>}>
                <input
                  className="range"
                  type="range"
                  min={MEASURE_MIN}
                  max={MEASURE_MAX}
                  step={1}
                  value={preferences.measure}
                  aria-label={t('settings.appearance.measure')}
                  onChange={(event) => onChange({ measure: Number(event.target.value) })}
                />
                <div className="settings__row">
                  <Button
                    variant="ghost"
                    onClick={() => onChange({ proseSize: 18, measure: 68 })}
                  >
                    {t('common.reset')}
                  </Button>
                </div>
              </Panel>

              <Panel title={t('settings.appearance.layout')}>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={preferences.fullscreen}
                    onChange={(event) => onChange({ fullscreen: event.target.checked })}
                  />
                  <span>{t('settings.appearance.fullscreen')}</span>
                </label>
                <p className="hint">{t('settings.appearance.fullscreenHint')}</p>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={preferences.autoHideSidebar}
                    onChange={(event) => onChange({ autoHideSidebar: event.target.checked })}
                  />
                  <span>{t('settings.appearance.autoHideSidebar')}</span>
                </label>
                <p className="hint">{t('settings.appearance.autoHideSidebarHint')}</p>
              </Panel>

              <Panel title={t('settings.appearance.books')}>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={preferences.autoProfileOnImport}
                    onChange={(event) => onChange({ autoProfileOnImport: event.target.checked })}
                  />
                  <span>{t('settings.appearance.autoProfile')}</span>
                </label>
                <p className="hint">{t('settings.appearance.autoProfileHint')}</p>
              </Panel>
            </>
          ) : null}

          {tab === 'providers' ? <ProvidersPanel t={t} /> : null}

          {tab === 'engine' ? <EnginePanel t={t} /> : null}

          {tab === 'language' ? (
            <Panel title={t('settings.language.title')}>
              <Segmented
                value={preferences.locale}
                ariaLabel={t('settings.language.title')}
                options={localeOptions}
                onChange={(locale) => onChange({ locale })}
              />
              <p className="hint">{t('settings.language.hint')}</p>
            </Panel>
          ) : null}

          {tab === 'about' ? (
            <>
              <Panel title={t('app.name')}>
                <p className="about__tagline">{t('app.tagline')}</p>
                <p className="about__description">{t('settings.about.description')}</p>
                <dl className="about__rows">
                  <div className="about__row">
                    <dt>{t('settings.about.version')}</dt>
                    <dd>{platform?.version ?? '0.3.0'}</dd>
                  </div>
                  <div className="about__row">
                    <dt>{t('settings.about.platform')}</dt>
                    <dd>{platform ? `${platform.os} · ${platform.arch}` : '—'}</dd>
                  </div>
                  <div className="about__row">
                    <dt>{t('settings.about.stage')}</dt>
                    <dd>{t('settings.about.stageValue')}</dd>
                  </div>
                </dl>
              </Panel>
              <UpdatePanel t={t} platform={platform} />
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
