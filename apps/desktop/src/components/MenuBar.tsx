import { useEffect, useMemo, useRef, useState } from 'react'
import type { MessageKey, Translate } from '@airpg/ui'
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
        { id: 'file.sep', separator: true },
        { id: 'quit', labelKey: 'menu.quit', accelerator: 'Ctrl+Q' },
      ],
    },
    {
      id: 'edit',
      labelKey: 'menu.edit',
      entries: [
        { id: 'edit_undo', labelKey: 'menu.undo' },
        { id: 'edit_redo', labelKey: 'menu.redo' },
        { id: 'edit.sep1', separator: true },
        { id: 'edit_cut', labelKey: 'menu.cut' },
        { id: 'edit_copy', labelKey: 'menu.copy' },
        { id: 'edit_paste', labelKey: 'menu.paste' },
        { id: 'edit_select_all', labelKey: 'menu.selectAll' },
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
  onAction: (action: MenuAction) => void
}

export function MenuBar({ t, theme, onAction }: MenuBarProps) {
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
                      {entry.accelerator ? <span className="menubar__accel">{entry.accelerator}</span> : null}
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
