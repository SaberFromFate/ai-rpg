import { useState } from 'react'
import { Button, Panel, type Translate } from '@airpg/ui'
import { openUrl } from '@tauri-apps/plugin-opener'
import type { PlatformInfo } from '../lib/tauri'
import { checkForUpdate, installUpdate, restartApp, type UpdateInfo } from '../lib/updater'

interface UpdatePanelProps {
  t: Translate
  platform: PlatformInfo | null
}

type Phase = 'idle' | 'checking' | 'none' | 'available' | 'installing' | 'ready' | 'error'

const MOBILE = new Set(['android', 'ios'])

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export function UpdatePanel({ t, platform }: UpdatePanelProps) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')

  const mobile = MOBILE.has(platform?.os ?? '')

  const check = async () => {
    setPhase('checking')
    setError('')
    try {
      const found = await checkForUpdate()
      setInfo(found)
      setPhase(found ? 'available' : 'none')
    } catch (reason) {
      setError(errorText(reason))
      setPhase('error')
    }
  }

  const install = async () => {
    setPhase('installing')
    setError('')
    setProgress(0)
    try {
      await installUpdate((downloaded, total) => {
        setProgress(total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0)
      })
      setPhase('ready')
    } catch (reason) {
      setError(errorText(reason))
      setPhase('error')
    }
  }

  return (
    <Panel title={t('update.title')}>
      <p className="hint">{t('update.current', { version: platform?.version ?? '0.1.0' })}</p>

      {mobile ? (
        <>
          <p className="hint">{t('update.mobileHint')}</p>
          <div className="form__actions">
            <Button
              variant="primary"
              onClick={() =>
                void openUrl('https://github.com/SaberFromFate/ai-rpg/releases/latest')
              }
            >
              {t('update.openReleases')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="form__actions">
            <Button
              variant="primary"
              onClick={() => void check()}
              disabled={phase === 'checking' || phase === 'installing'}
            >
              {phase === 'checking' ? t('update.checking') : t('update.check')}
            </Button>
            {phase === 'available' ? (
              <Button onClick={() => void install()}>{t('update.install')}</Button>
            ) : null}
            {phase === 'ready' ? (
              <Button variant="primary" onClick={() => void restartApp()}>
                {t('update.restart')}
              </Button>
            ) : null}
          </div>

          {phase === 'none' ? <p className="status status--ok">{t('update.none')}</p> : null}

          {phase === 'available' && info ? (
            <div className="update-card">
              <strong>{t('update.available', { version: info.version })}</strong>
              {info.notes ? <pre className="update-card__notes">{info.notes}</pre> : null}
            </div>
          ) : null}

          {phase === 'installing' ? (
            <div className="model-progress update-progress">
              <span style={{ width: `${progress}%` }} />
              <em>{progress}%</em>
            </div>
          ) : null}

          {phase === 'ready' ? (
            <p className="status status--ok">{t('update.ready')}</p>
          ) : null}
        </>
      )}

      {phase === 'error' ? <p className="status status--error">{error}</p> : null}
    </Panel>
  )
}
