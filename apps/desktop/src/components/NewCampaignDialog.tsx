import { useEffect, useState } from 'react'
import type { MessageKey, Translate } from '@airpg/ui'
import { Button } from '@airpg/ui'
import { createInitialState, DEFAULT_MODULES, type Choice, type GameState, type ToolModules } from '@airpg/core'
import { createCampaign, type BookSummary, type CampaignMode, type CampaignSummary } from '../lib/library'

interface NewCampaignDialogProps {
  t: Translate
  locale: 'ru' | 'en'
  books: BookSummary[]
  initialBookId?: string | null
  onClose: () => void
  onCreated: (campaign: CampaignSummary) => void
}

const MODULE_TOGGLES: Array<{ key: keyof ToolModules; label: MessageKey; hint: MessageKey }> = [
  { key: 'dice', label: 'module.dice', hint: 'module.diceHint' },
  { key: 'stats', label: 'module.stats', hint: 'module.statsHint' },
  { key: 'inventory', label: 'module.inventory', hint: 'module.inventoryHint' },
  { key: 'world', label: 'module.world', hint: 'module.worldHint' },
]

const STARTING_CHOICES: Record<'ru' | 'en', string[]> = {
  ru: ['Осмотреться', 'Пойти вперёд', 'Заговорить с кем-нибудь'],
  en: ['Look around', 'Move on', 'Talk to someone'],
}

export function NewCampaignDialog({ t, locale, books, initialBookId, onClose, onCreated }: NewCampaignDialogProps) {
  const firstBook = initialBookId ?? books[0]?.id ?? null
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<CampaignMode>(firstBook ? 'book' : 'original')
  const [bookId, setBookId] = useState<string | null>(firstBook)
  const [premise, setPremise] = useState('')
  const [name, setName] = useState('')
  const [modules, setModules] = useState<ToolModules>({ ...DEFAULT_MODULES })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const book = books.find((item) => item.id === bookId) ?? null
  const suggested = title.trim() || (mode === 'book' && book ? book.title : '')

  const submit = async () => {
    const finalTitle = suggested.trim()
    if (!finalTitle) {
      setError(t('campaign.needTitle'))
      return
    }
    if (mode === 'book' && !bookId) {
      setError(t('campaign.needBook'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const state: GameState = createInitialState({
        location: mode === 'book' && book ? book.title : locale === 'ru' ? 'Неизвестное место' : 'Unknown place',
        character: {
          ...createInitialState().character,
          name: name.trim() || (locale === 'ru' ? 'Путник' : 'Wanderer'),
        },
      })
      const choices: Choice[] = STARTING_CHOICES[locale].map((text) => ({ text }))
      const campaign = await createCampaign({
        title: finalTitle,
        mode,
        bookId: mode === 'book' ? bookId : null,
        premise: premise.trim() || null,
        state,
        choices,
        modules,
      })
      onCreated(campaign)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={t('campaign.title')}>
      <div className="modal__backdrop" onClick={onClose} />
      <div className="modal__card">
        <header className="modal__head">
          <h2 className="modal__title">{t('campaign.title')}</h2>
          <button type="button" className="modal__close" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </header>

        <div className="modal__body">
          <div className="field">
            <label className="field__label" htmlFor="campaign-title">
              {t('campaign.field.title')}
            </label>
            <input
              id="campaign-title"
              className="input"
              value={title}
              placeholder={mode === 'book' && book ? book.title : t('campaign.field.titlePlaceholder')}
              onChange={(event) => setTitle(event.target.value)}
              autoFocus
            />
          </div>

          <div className="field">
            <span className="field__label">{t('campaign.field.mode')}</span>
            <div className="mode-grid">
              <button
                type="button"
                className={`mode-card ${mode === 'original' ? 'is-active' : ''}`}
                onClick={() => setMode('original')}
              >
                <strong>{t('library.mode.original')}</strong>
                <span>{t('campaign.mode.originalHint')}</span>
              </button>
              <button
                type="button"
                className={`mode-card ${mode === 'book' ? 'is-active' : ''}`}
                onClick={() => books.length > 0 && setMode('book')}
                disabled={books.length === 0}
              >
                <strong>{t('library.mode.book')}</strong>
                <span>{books.length > 0 ? t('campaign.mode.bookHint') : t('campaign.mode.noBooks')}</span>
              </button>
            </div>
          </div>

          {mode === 'book' ? (
            <div className="field">
              <label className="field__label" htmlFor="campaign-book">
                {t('campaign.field.book')}
              </label>
              <select
                id="campaign-book"
                className="input"
                value={bookId ?? ''}
                onChange={(event) => setBookId(event.target.value || null)}
              >
                {books.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                    {item.author ? ` — ${item.author}` : ''}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="field">
            <label className="field__label" htmlFor="campaign-name">
              {t('campaign.field.character')}
            </label>
            <input
              id="campaign-name"
              className="input"
              value={name}
              placeholder={locale === 'ru' ? 'Путник' : 'Wanderer'}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="field">
            <label className="field__label" htmlFor="campaign-premise">
              {t('campaign.field.premise')}
            </label>
            <textarea
              id="campaign-premise"
              className="input input--area"
              rows={3}
              value={premise}
              placeholder={t('campaign.field.premisePlaceholder')}
              onChange={(event) => setPremise(event.target.value)}
            />
          </div>

          <div className="field">
            <span className="field__label">{t('campaign.field.modules')}</span>
            <p className="field__hint">{t('campaign.field.modulesHint')}</p>
            <div className="module-grid">
              {MODULE_TOGGLES.map(({ key, label, hint }) => {
                const active = modules[key]
                return (
                  <button
                    key={key}
                    type="button"
                    className={`module-toggle ${active ? 'is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => setModules((previous) => ({ ...previous, [key]: !previous[key] }))}
                  >
                    <span className="module-toggle__dot" aria-hidden="true" />
                    <span>
                      <strong>{t(label)}</strong>
                      <small>{t(hint)}</small>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {error ? <p className="form-error">{error}</p> : null}
        </div>

        <footer className="modal__foot">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('providers.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? t('campaign.creating') : t('campaign.create')}
          </Button>
        </footer>
      </div>
    </div>
  )
}
