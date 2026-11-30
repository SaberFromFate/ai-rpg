import { Icon, type IconName, type Translate } from '@airpg/ui'
import type { Screen } from '../app/types'

interface SideRailProps {
  t: Translate
  screen: Screen
  onNavigate: (screen: Screen) => void
  version: string | null
}

const ITEMS: ReadonlyArray<{ screen: Screen; icon: IconName; labelKey: 'nav.library' | 'nav.game' | 'nav.settings' }> = [
  { screen: 'library', icon: 'library', labelKey: 'nav.library' },
  { screen: 'game', icon: 'play', labelKey: 'nav.game' },
  { screen: 'settings', icon: 'settings', labelKey: 'nav.settings' },
]

export function SideRail({ t, screen, onNavigate, version }: SideRailProps) {
  return (
    <nav className="rail" aria-label={t('app.name')}>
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
      </div>
    </nav>
  )
}
