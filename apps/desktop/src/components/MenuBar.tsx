import { useEffect, useMemo, useRef, useState } from 'react'
import type { MessageKey, Translate } from '@airpg/ui'
import { formatHotkey, type HotkeyAction, type HotkeyMap } from '../app/hotkeys'
import type { Theme } from '../app/preferences'

export type MenuAction = string

interface MenuLeaf {
  id: MenuAction
  labelKey: MessageKey
  accelerator?: string
  checked?: boolean
}

interface MenuSeparator {
  id: string
  separator: true
}

type MenuEntry = MenuLeaf | MenuSeparator

interface MenuDefinition {
  id: string
  labelKey: MessageKey
  entries: MenuEntry[]
}

function isSeparator(entry: MenuEntry): entry is MenuSeparator {
  return 'separator' in entry
}

function buildMenus(theme: Theme, isDev: boolean): MenuDefinition[] {
  const view: MenuEntry[] = [
    { id: 'theme_dark', labelKey: 'menu.themeDark', checked: theme === 'dark' },
    { id: 'theme_light', labelKey: 'menu.themeLight', checked: theme === 'light' },
    { id: 'theme_sepia', labelKey: 'menu.themeSepia', checked: theme === 'sepia' },
    { id: 'view.sep1', separator: true },
    { id: 'fullscreen', labelKey: 'menu.fullscreen', accelerator: 'Ctrl+Shift+F' },
  ]

  if (isDev) {
    view.push({ id: 'view.sep2', separator: true })
    view.push({ id: 'devtools', labelKey: 'menu.devtools', accelerator: 'F12' })
  }

  return [
    {
      id: 'file',
      labelKey: 'menu.file',
      entries: [
        { id: 'new_campaign', labelKey: 'menu.newCampaign', accelerator: 'Ctrl+N' },
        { id: 'import_book', labelKey: 'menu.importBook', accelerator: 'Ctrl+O' },
        { id: 'copy_setup', labelKey: 'menu.copySetup' },
        { id: 'file.sep', separator: true },
        { id: 'quit', labelKey: 'menu.quit', accelerator: 'Ctrl+Q' },
      ],
    },
    {
      id: 'game',
      labelKey: 'menu.game',
      entries: [
        { id: 'save', labelKey: 'menu.save', accelerator: 'Ctrl+S' },
        { id: 'rewind', labelKey: 'menu.rewind', accelerator: 'Ctrl+Shift+Z' },
        { id: 'game.sep', separator: true },
        { id: 'proceed', labelKey: 'menu.proceed', accelerator: 'Ctrl+Enter' },
      ],
    },
    {
      id: 'view',
      labelKey: 'menu.view',
      entries: view,
    },
    {
      id: 'help',
      labelKey: 'menu.help',
      entries: [{ id: 'about', labelKey: 'menu.about' }],
    },
  ]
}

interface MenuBarProps {
  t: Translate
  theme: Theme
  /** The menu must show the same keys the hotkey settings do. */
  hotkeys: HotkeyMap
  onAction: (action: MenuAction) => void
}

/** Menu ids that have a configurable hotkey. */
const MENU_HOTKEYS: Partial<Record<MenuAction, HotkeyAction>> = {
  new_campaign: 'new.campaign',
  import_book: 'book.import',
  rewind: 'rewind',
  proceed: 'proceed',
  quit: 'quit',
  fullscreen: 'fullscreen',
}

export function MenuBar({ t, theme, hotkeys, onAction }: MenuBarProps) {
  const [open, setOpen] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const isDev = import.meta.env.DEV
  const menus = useMemo(() => buildMenus(theme, isDev), [theme, isDev])

  useEffect(() => {
    if (!open) return

    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null)
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const activate = (action: MenuAction) => {
    setOpen(null)
    onAction(action)
  }

  return (
    <div className="menubar" ref={rootRef} role="menubar">
      {menus.map((menu) => {
        const expanded = open === menu.id
        return (
          <div className="menubar__group" key={menu.id}>
            <button
              type="button"
              role="menuitem"
              className={['menubar__label', expanded ? 'is-open' : ''].filter(Boolean).join(' ')}
              aria-haspopup="menu"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : menu.id)}
              onMouseEnter={() => {
                if (open) setOpen(menu.id)
              }}
            >
              {t(menu.labelKey)}
            </button>

            {expanded ? (
              <div className="menubar__dropdown" role="menu" aria-label={t(menu.labelKey)}>
                {menu.entries.map((entry) =>
                  isSeparator(entry) ? (
                    <div key={entry.id} className="menubar__sep" role="separator" />
                  ) : (
                    <button
                      key={entry.id}
                      type="button"
                      role={entry.checked === undefined ? 'menuitem' : 'menuitemradio'}
                      aria-checked={entry.checked}
                      className="menubar__item"
                      onClick={() => activate(entry.id)}
                    >
                      <span className="menubar__check" aria-hidden="true">
                        {entry.checked ? '✓' : ''}
                      </span>
                      <span className="menubar__text">{t(entry.labelKey)}</span>
                      {(() => {
                        const action = MENU_HOTKEYS[entry.id]
                        const label = action && hotkeys[action] ? formatHotkey(hotkeys[action]) : entry.accelerator
                        return label ? <span className="menubar__accel">{label}</span> : null
                      })()}
                    </button>
                  ),
                )}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
