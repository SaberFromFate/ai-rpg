import type { ReactNode } from 'react'

interface PanelProps {
  title?: ReactNode
  aside?: ReactNode
  children: ReactNode
  className?: string
  padded?: boolean
}

export function Panel({ title, aside, children, className, padded = true }: PanelProps) {
  return (
    <section className={['panel', padded ? 'panel--padded' : '', className ?? ''].filter(Boolean).join(' ')}>
      {title || aside ? (
        <header className="panel__head">
          {title ? <h2 className="panel__title">{title}</h2> : <span />}
          {aside ? <div className="panel__aside">{aside}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  )
}
