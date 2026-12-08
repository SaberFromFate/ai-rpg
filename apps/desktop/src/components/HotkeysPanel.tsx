import { useEffect, useMemo, useState } from 'react'
import { Button, Panel, type Translate } from '@airpg/ui'
import {
  DEFAULT_HOTKEYS,
  HOTKEY_DEFINITIONS,
  formatHotkey,
  hotkeyFromEvent,
  type HotkeyAction,
  type HotkeyMap,
} from '../app/hotkeys'

interface HotkeysPanelProps {
  t: Translate
  hotkeys: HotkeyMap
  onChange: (hotkeys: HotkeyMap) => void
}

export function HotkeysPanel({ t, hotkeys, onChange }: HotkeysPanelProps) {
  const [capturing, setCapturing] = useState<HotkeyAction | null>(null)

  useEffect(() => {
    if (!capturing) return
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setCapturing(null)
        return
      }
      const spec = hotkeyFromEvent(event)
      if (!spec) return
      onChange({ ...hotkeys, [capturing]: spec })
      setCapturing(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capturing, hotkeys, onChange])

  const duplicates = useMemo(() => {
    const groups = new Map<string, HotkeyAction[]>()
    for (const definition of HOTKEY_DEFINITIONS) {
      const spec = hotkeys[definition.action]
      groups.set(spec, [...(groups.get(spec) ?? []), definition.action])
    }
    const result = new Set<HotkeyAction>()
    for (const actions of groups.values()) {
      if (actions.length > 1) for (const action of actions) result.add(action)
    }
    return result
  }, [hotkeys])

  return (
    <Panel title={t('settings.hotkeys.title')}>
      <p className="hint">{t('settings.hotkeys.hint')}</p>
      <ul className="hotkey-list">
        {HOTKEY_DEFINITIONS.map((definition) => {
          const active = capturing === definition.action
          return (
            <li key={definition.action} className="hotkey-row">
              <span className="hotkey-row__label">{t(definition.labelKey)}</span>
              <button
                type="button"
                className={[
                  'hotkey-key',
                  active ? 'is-capturing' : '',
                  duplicates.has(definition.action) ? 'is-conflict' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => setCapturing(active ? null : definition.action)}
              >
                {active ? t('settings.hotkeys.press') : formatHotkey(hotkeys[definition.action])}
              </button>
            </li>
          )
        })}
      </ul>
      {duplicates.size > 0 ? (
        <p className="status status--error">{t('settings.hotkeys.conflict')}</p>
      ) : null}
      <div className="settings__row">
        <Button variant="ghost" onClick={() => onChange({ ...DEFAULT_HOTKEYS })}>
          {t('common.reset')}
        </Button>
      </div>
    </Panel>
  )
}
