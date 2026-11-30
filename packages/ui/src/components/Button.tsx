import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Icon, type IconName } from './Icon'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  icon?: IconName
  trailing?: ReactNode
  block?: boolean
}

export function Button({
  variant = 'secondary',
  icon,
  trailing,
  block,
  className,
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const classes = ['btn', `btn--${variant}`, block ? 'btn--block' : '', className ?? '']
    .filter(Boolean)
    .join(' ')
  return (
    <button type={type} className={classes} {...rest}>
      {icon ? <Icon name={icon} size={16} className="btn__icon" /> : null}
      <span className="btn__label">{children}</span>
      {trailing ? <span className="btn__trailing">{trailing}</span> : null}
    </button>
  )
}
