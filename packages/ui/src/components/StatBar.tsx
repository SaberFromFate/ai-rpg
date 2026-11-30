interface StatBarProps {
  label: string
  value: number
  max: number
  tone?: 'accent' | 'danger' | 'calm'
}

export function StatBar({ label, value, max, tone = 'accent' }: StatBarProps) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0
  return (
    <div className="statbar">
      <div className="statbar__row">
        <span className="statbar__label">{label}</span>
        <span className="statbar__value">
          {value}
          <span className="statbar__max">/{max}</span>
        </span>
      </div>
      <div className="statbar__track" role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
        <div className={`statbar__fill statbar__fill--${tone}`} style={{ width: `${ratio * 100}%` }} />
      </div>
    </div>
  )
}
