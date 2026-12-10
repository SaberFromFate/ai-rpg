import { useState, type ReactNode } from 'react'

interface PanelProps {
  title?: ReactNode
  aside?: ReactNode
  children: ReactNode
  className?: string
  padded?: boolean
  /** Lets the reader fold the panel down to its title to save space. */
  collapsible?: boolean
  /** Panels start open unless the caller says otherwise. */
  defaultOpen?: boolean
  /** Remembering the folded state across sessions. */
  storageKey?: string
}

function readStored(key: string | undefined): boolean | null {
  if (!key) return null
  try {
    const value = window.localStorage.getItem(key)
    return value === null ? null : value === '1'
  } catch {
    return null
  }
}

export function Panel({
  title,
  aside,
  children,
  className,
  padded = true,
  collapsible = false,
  defaultOpen = true,
  storageKey,
}: PanelProps) {
  const [open, setOpen] = useState(() => readStored(storageKey) ?? defaultOpen)

  const toggle = () => {
    setOpen((value) => {
      const next = !value
      if (storageKey) {
        try {
          window.localStorage.setItem(storageKey, next ? '1' : '0')
        } catch {
          /* private mode: the panel still works, it just forgets */
        }
      }
      return next
    })
  }

  const head = title || aside ? (
    <header className="panel__head">
      {title ? (
        collapsible ? (
          <button
            type="button"
            className="panel__title panel__title--button"
            aria-expanded={open}
            onClick={toggle}
          >
            <span className={`panel__chevron ${open ? 'is-open' : ''}`} aria-hidden="true">
              ▾
            </span>
            <span className="panel__titleText">{title}</span>
          </button>
        ) : (
          <h2 className="panel__title">{title}</h2>
        )
      ) : (
        <span />
      )}
      {aside ? <div className="panel__aside">{aside}</div> : null}
    </header>
  ) : null

  return (
    <section
      className={[
        'panel',
        padded && open ? 'panel--padded' : '',
        collapsible ? 'panel--collapsible' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {head}
      {open ? children : null}
    </section>
  )
}
