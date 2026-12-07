import { useEffect, useState } from 'react'
import type { MessageKey, Translate } from '@airpg/ui'
import { Button } from '@airpg/ui'
import { createInitialState, DEFAULT_MODULES, type Choice, type GameState, type ToolModules } from '@airpg/core'
import {
  createCampaign,
  mergeBooks,
  type BookMode,
  type BookSummary,
  type CampaignMode,
  type CampaignSummary,
} from '../lib/library'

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
  const [bookIds, setBookIds] = useState<string[]>(firstBook ? [firstBook] : [])
  const [bookMode, setBookMode] = useState<BookMode>('plot')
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

  const selectedBooks = books.filter((item) => bookIds.includes(item.id))
  const book = selectedBooks[0] ?? null
  const suggested =
    title.trim() ||
    (mode === 'book' && selectedBooks.length > 0
      ? selectedBooks.map((item) => item.title).join(' + ')
      : '')

  const submit = async () => {
    const finalTitle = suggested.trim()
    if (!finalTitle) {
      setError(t('campaign.needTitle'))
      return
    }
    if (mode === 'book' && bookIds.length === 0) {
      setError(t('campaign.needBook'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      // Several books are stitched into one virtual volume, so the plot engine
      // still works with a single book id and a single chapter sequence.
      const campaignBookId =
        mode === 'book' && bookIds.length > 1
          ? (await mergeBooks(bookIds, null)).id
          : mode === 'book'
            ? bookIds[0]
            : null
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
        bookId: campaignBookId,
        premise: premise.trim() || null,
        bookMode,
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
            <>
              <div className="field">
                <span className="field__label">{t('campaign.field.book')}</span>
                <div className="book-picker">
                  {books.map((item) => {
                    const active = bookIds.includes(item.id)
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`book-picker__item ${active ? 'is-active' : ''}`}
                        aria-pressed={active}
                        onClick={() =>
                          setBookIds((current) =>
                            active
                              ? current.filter((id) => id !== item.id)
                              : [...current, item.id],
                          )
                        }
                      >
                        <span className="book-picker__mark" aria-hidden="true" />
                        <span className="book-picker__text">
                          <strong>{item.title}</strong>
                          <small>
                            {item.author ? `${item.author} · ` : ''}
                            {item.chapters} гл.
                          </small>
                        </span>
                      </button>
                    )
                  })}
                </div>
                <p className="field__hint">
                  {bookIds.length > 1
                    ? t('campaign.field.bookMergeHint', { count: bookIds.length })
                    : t('campaign.field.bookHint')}
                </p>
              </div>

              <div className="field">
                <span className="field__label">{t('campaign.field.bookMode')}</span>
                <div className="mode-grid">
                  <button
                    type="button"
                    className={`mode-card ${bookMode === 'plot' ? 'is-active' : ''}`}
                    onClick={() => setBookMode('plot')}
                  >
                    <strong>{t('campaign.bookMode.plot')}</strong>
                    <span>{t('campaign.bookMode.plotHint')}</span>
                  </button>
                  <button
                    type="button"
                    className={`mode-card ${bookMode === 'universe' ? 'is-active' : ''}`}
                    onClick={() => setBookMode('universe')}
                  >
                    <strong>{t('campaign.bookMode.universe')}</strong>
                    <span>{t('campaign.bookMode.universeHint')}</span>
                  </button>
                </div>
              </div>
            </>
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
