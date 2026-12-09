import { Button, Icon, Panel, Segmented, type IconName, type Locale, type Translate } from '@airpg/ui'
import { EnginePanel } from '../components/EnginePanel'
import { HotkeysPanel } from '../components/HotkeysPanel'
import { ProvidersPanel } from '../components/ProvidersPanel'
import { UpdatePanel } from '../components/UpdatePanel'
import {
  GAP_MAX,
  GAP_MIN,
  LINE_HEIGHT_MAX,
  LINE_HEIGHT_MIN,
  MEASURE_MAX,
  MEASURE_MIN,
  PROSE_SIZE_MAX,
  PROSE_SIZE_MIN,
  TRACKING_MAX,
  TRACKING_MIN,
  type Accent,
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
    | 'settings.tab.controls'
    | 'settings.tab.providers'
    | 'settings.tab.engine'
    | 'settings.tab.language'
    | 'settings.tab.about'
}> = [
  { id: 'appearance', icon: 'palette', labelKey: 'settings.tab.appearance' },
  { id: 'controls', icon: 'settings', labelKey: 'settings.tab.controls' },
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

const ACCENTS: ReadonlyArray<{ value: Accent; labelKey:
  | 'settings.accent.ember'
  | 'settings.accent.gold'
  | 'settings.accent.teal'
  | 'settings.accent.violet'
  | 'settings.accent.rose'
  | 'settings.accent.blue' }> = [
  { value: 'ember', labelKey: 'settings.accent.ember' },
  { value: 'gold', labelKey: 'settings.accent.gold' },
  { value: 'teal', labelKey: 'settings.accent.teal' },
  { value: 'violet', labelKey: 'settings.accent.violet' },
  { value: 'rose', labelKey: 'settings.accent.rose' },
  { value: 'blue', labelKey: 'settings.accent.blue' },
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

              <Panel title={t('settings.appearance.accent')}>
                <Segmented
                  value={preferences.accent}
                  ariaLabel={t('settings.appearance.accent')}
                  options={ACCENTS.map((entry) => ({ value: entry.value, label: t(entry.labelKey) }))}
                  onChange={(accent) => onChange({ accent })}
                />
                <p className="hint">{t('settings.appearance.accentHint')}</p>
              </Panel>

              <Panel title={t('settings.appearance.proseFont')}>
                <Segmented
                  value={preferences.proseFont}
                  ariaLabel={t('settings.appearance.proseFont')}
                  options={[
                    { value: 'serif', label: t('settings.appearance.fontSerif') },
                    { value: 'sans', label: t('settings.appearance.fontSans') },
                  ]}
                  onChange={(proseFont) => onChange({ proseFont: proseFont as 'serif' | 'sans' })}
                />
                <Segmented
                  value={preferences.proseAlign}
                  ariaLabel={t('settings.appearance.align')}
                  options={[
                    { value: 'left', label: t('settings.appearance.alignLeft') },
                    { value: 'justify', label: t('settings.appearance.alignJustify') },
                  ]}
                  onChange={(proseAlign) =>
                    onChange({ proseAlign: proseAlign as 'left' | 'justify' })
                  }
                />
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
                    onClick={() =>
                      onChange({
                        proseSize: 18,
                        measure: 68,
                        proseFont: 'serif',
                        lineHeight: 1.72,
                        paragraphGap: 1.05,
                        letterSpacing: 0,
                        proseAlign: 'left',
                        accent: 'ember',
                        reduceMotion: false,
                      })
                    }
                  >
                    {t('common.reset')}
                  </Button>
                </div>
              </Panel>

              <Panel
                title={t('settings.appearance.typography')}
                aside={<span className="value">{preferences.lineHeight.toFixed(2)}</span>}
              >
                <label className="field__label" htmlFor="pref-line-height">
                  {t('settings.appearance.lineHeight')}
                </label>
                <input
                  id="pref-line-height"
                  className="range"
                  type="range"
                  min={LINE_HEIGHT_MIN}
                  max={LINE_HEIGHT_MAX}
                  step={0.02}
                  value={preferences.lineHeight}
                  onChange={(event) => onChange({ lineHeight: Number(event.target.value) })}
                />
                <label className="field__label" htmlFor="pref-gap">
                  {t('settings.appearance.paragraphGap')}: {preferences.paragraphGap.toFixed(2)} em
                </label>
                <input
                  id="pref-gap"
                  className="range"
                  type="range"
                  min={GAP_MIN}
                  max={GAP_MAX}
                  step={0.05}
                  value={preferences.paragraphGap}
                  onChange={(event) => onChange({ paragraphGap: Number(event.target.value) })}
                />
                <label className="field__label" htmlFor="pref-tracking">
                  {t('settings.appearance.letterSpacing')}: {preferences.letterSpacing.toFixed(2)} px
                </label>
                <input
                  id="pref-tracking"
                  className="range"
                  type="range"
                  min={TRACKING_MIN}
                  max={TRACKING_MAX}
                  step={0.05}
                  value={preferences.letterSpacing}
                  onChange={(event) => onChange({ letterSpacing: Number(event.target.value) })}
                />
                <div className="preview">
                  <p className="prose">{t('settings.appearance.preview')}</p>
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
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={preferences.reduceMotion}
                    onChange={(event) => onChange({ reduceMotion: event.target.checked })}
                  />
                  <span>{t('settings.appearance.reduceMotion')}</span>
                </label>
                <p className="hint">{t('settings.appearance.reduceMotionHint')}</p>
              </Panel>
            </>
          ) : null}

          {tab === 'controls' ? (
            <HotkeysPanel
              t={t}
              hotkeys={preferences.hotkeys}
              onChange={(hotkeys) => onChange({ hotkeys })}
            />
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
                    <dd>{platform?.version ?? '0.3.3'}</dd>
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
