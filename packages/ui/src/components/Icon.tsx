import type { ReactNode } from 'react'

export type IconName =
  | 'library'
  | 'play'
  | 'settings'
  | 'plus'
  | 'import'
  | 'send'
  | 'minimize'
  | 'maximize'
  | 'restore'
  | 'close'
  | 'book'
  | 'user'
  | 'bag'
  | 'journal'
  | 'globe'
  | 'palette'
  | 'info'
  | 'spark'
  | 'back'
  | 'chevron-left'
  | 'chevron-right'
  | 'server'
  | 'menu'
  | 'refresh'
  | 'trash'
  | 'copy'
  | 'undo'

const PATHS: Record<IconName, ReactNode> = {
  library: (
    <>
      <rect x="3.5" y="4" width="5" height="16" rx="1.2" />
      <rect x="10.5" y="4" width="5" height="16" rx="1.2" />
      <path d="M18.2 5.2l2.8 13.4" />
    </>
  ),
  play: <path d="M8 4.8v14.4L19 12z" />,
  settings: (
    <>
      <path d="M4 7.5h9M18.5 7.5H20M4 16.5h2M11.5 16.5H20" />
      <circle cx="15.5" cy="7.5" r="2.1" />
      <circle cx="8.5" cy="16.5" r="2.1" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  import: (
    <>
      <path d="M12 3.5v11" />
      <path d="M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4.5 19.5h15" />
    </>
  ),
  send: <path d="M4 12l16-7.5-6 16-4-6.5z" />,
  minimize: <path d="M5 12h14" />,
  maximize: <rect x="5.5" y="5.5" width="13" height="13" rx="1.4" />,
  restore: (
    <>
      <rect x="4.5" y="8.5" width="11" height="11" rx="1.3" />
      <path d="M8 8.5V5.5h11v11h-3" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  book: (
    <>
      <path d="M4.5 5.2A2.2 2.2 0 0 1 6.7 3H19.5v17.5H6.7a2.2 2.2 0 0 0-2.2 2.2z" />
      <path d="M4.5 5.2v15.3" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.6" />
      <path d="M5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6" />
    </>
  ),
  bag: (
    <>
      <path d="M5.5 8h13l-1.2 12h-10.6z" />
      <path d="M9 8V6.3a3 3 0 0 1 6 0V8" />
    </>
  ),
  journal: (
    <>
      <path d="M5 6h14M5 12h14M5 18h9" />
      <circle cx="18.5" cy="18" r="1.2" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5s1.2-6.2 3.6-8.5z" />
    </>
  ),
  palette: (
    <>
      <path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.4 0 2-.9 2-1.8 0-1.6-1.6-1.9-1.6-3.2 0-1.1.9-1.6 2-1.6h1.6a4.5 4.5 0 0 0 4.5-4.5c0-3.2-3.7-5.9-8.5-5.9z" />
      <circle cx="8" cy="10" r="0.9" />
      <circle cx="12" cy="7.5" r="0.9" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5" />
      <circle cx="12" cy="7.8" r="0.9" />
    </>
  ),
  spark: <path d="M12 3l1.9 5.4L19.5 10l-5.6 1.6L12 17l-1.9-5.4L4.5 10l5.6-1.6z" />,
  back: <path d="M15 5l-7 7 7 7" />,
  'chevron-left': <path d="M14.5 5.5L8 12l6.5 6.5" />,
  'chevron-right': <path d="M9.5 5.5L16 12l-6.5 6.5" />,
  server: (
    <>
      <rect x="3.5" y="4.5" width="17" height="6" rx="1.6" />
      <rect x="3.5" y="13.5" width="17" height="6" rx="1.6" />
      <circle cx="7.2" cy="7.5" r="0.9" />
      <circle cx="7.2" cy="16.5" r="0.9" />
      <path d="M11 7.5h6M11 16.5h6" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  refresh: (
    <>
      <path d="M20 11a8 8 0 1 1-2.3-5.6" />
      <path d="M20 4v7h-7" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15M9 7V5.2A1.2 1.2 0 0 1 10.2 4h3.6A1.2 1.2 0 0 1 15 5.2V7" />
      <path d="M6.5 7l.9 12.2A1.8 1.8 0 0 0 9.2 21h5.6a1.8 1.8 0 0 0 1.8-1.8L17.5 7" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="12" rx="1.5" />
      <path d="M15.5 8.5V5.5A1.5 1.5 0 0 0 14 4H5.5A1.5 1.5 0 0 0 4 5.5V15a1.5 1.5 0 0 0 1.5 1.5h3" />
    </>
  ),
  undo: (
    <>
      <path d="M8.5 5.5L4 10l4.5 4.5" />
      <path d="M4 10h9.5a5.5 5.5 0 0 1 0 11H9" />
    </>
  ),
}

interface IconProps {
  name: IconName
  size?: number
  strokeWidth?: number
  className?: string
}

export function Icon({ name, size = 18, strokeWidth = 1.6, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  )
}
