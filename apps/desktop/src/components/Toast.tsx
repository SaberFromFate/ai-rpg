import { useEffect } from 'react'

interface ToastProps {
  message: string | null
  onDismiss: () => void
}

export function Toast({ message, onDismiss }: ToastProps) {
  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(onDismiss, 3600)
    return () => window.clearTimeout(timer)
  }, [message, onDismiss])

  if (!message) return null

  return (
    <div className="toast" role="status" aria-live="polite">
      <span className="toast__dot" aria-hidden="true" />
      {message}
      <button type="button" className="toast__close" onClick={onDismiss} aria-label="close">
        ×
      </button>
    </div>
  )
}
