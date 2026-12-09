import { useEffect, useState } from 'react'
import type { MessageKey, Translate } from '@airpg/ui'
import { Button } from '@airpg/ui'
import { createInitialState, DEFAULT_MODULES, type Choice, type GameState, type ToolModules } from '@airpg/core'
import { activeProvider } from '../lib/engine'
import { loadProviders, type ProviderSettings } from '../lib/providers'
import { extractBookProfile, generateOpening } from '../lib/bookProfile'
import {
  bookCharacters,
  bookProfile,
  createCampaign,
  mergeBooks,
  saveBookProfile,
  type BookCharacter,
  type BookMode,
  type BookSummary,
  type CampaignMode,
  type CampaignSummary,
  type CastMember,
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
  const [heroes, setHeroes] = useState<BookCharacter[]>([])
  const [heroId, setHeroId] = useState('')
  const [charMode, setCharMode] = useState<'hero' | 'custom'>('hero')
  const [description, setDescription] = useState('')
  const [replaces, setReplaces] = useState('')
  const [profileReady, setProfileReady] = useState(false)
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileStatus, setProfileStatus] = useState<string | null>(null)
  const [adherence, setAdherence] = useState(70)
  const [extractOnStart, setExtractOnStart] = useState(true)
  const [generateOpen, setGenerateOpen] = useState(true)
  const [phase, setPhase] = useState<string | null>(null)
  const [providers] = useState<ProviderSettings[]>(() =>
    loadProviders().filter((item) => item.baseUrl.trim() && item.model.trim()),
  )
  const [providerId, setProviderId] = useState('')
  const [reasoning, setReasoning] = useState(true)

  const selectedProvider =
    providers.find((item) => item.id === providerId) ?? activeProvider() ?? null
  const modelProvider = selectedProvider
    ? { ...selectedProvider, disableThinking: !reasoning }
    : null
  const providerAvailable = Boolean(modelProvider)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const selectedBooks = books.filter((item) => bookIds.includes(item.id))
  const book = selectedBooks[0] ?? null
  const singleBook = selectedBooks.length === 1 ? selectedBooks[0] : null

  // Character helpers come from the optional model profile; before it exists
  // the Rust side falls back to frequent capitalised names in the text.
  useEffect(() => {
    if (mode !== 'book' || !book) {
      setHeroes([])
      setProfileReady(false)
      setProfileStatus(null)
      return
    }
    let cancelled = false
    setProfileStatus(null)
    void bookProfile(book.id)
      .then((profile) => {
        if (cancelled) return
        setProfileReady(Boolean(profile))
        if (profile && profile.characters.length > 0) {
          setHeroes(profile.characters)
        } else {
          return bookCharacters(book.id).then((fallback) => {
            if (!cancelled) setHeroes(fallback)
          })
        }
        return undefined
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [book, mode])

  useEffect(() => {
    if (heroId && heroes.some((hero) => hero.name === heroId)) return
    const first = heroes[0]?.name ?? ''
    setHeroId(first)
    if (charMode === 'hero' && first) setName(first)
  }, [heroes, heroId, charMode])

  const extractProfile = async () => {
    if (!singleBook) {
      setError(t('campaign.profile.needOneBook'))
      return
    }
    const provider = modelProvider
    if (!provider) {
      setError(t('campaign.profile.needProvider'))
      return
    }
    setProfileBusy(true)
    setProfileStatus(null)
    setError(null)
    try {
      const profile = await extractBookProfile(singleBook.id, provider, locale)
      await saveBookProfile(singleBook.id, profile)
      setProfileReady(true)
      if (profile.characters.length > 0) setHeroes(profile.characters)
      setProfileStatus(t('campaign.profile.ready', { count: profile.characters.length }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setProfileBusy(false)
    }
  }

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
    setPhase(t('campaign.phase.preparing'))
    try {
      // Several books are stitched into one virtual volume, so the plot engine
      // still works with a single book id and a single chapter sequence.
      const campaignBookId =
        mode === 'book' && bookIds.length > 1
          ? (await mergeBooks(bookIds, null)).id
          : mode === 'book'
            ? bookIds[0]
            : null
      const fallbackName = locale === 'ru' ? 'Путник' : 'Wanderer'
      const playerName = name.trim() || heroId || fallbackName
      const cast: CastMember[] =
        mode === 'book'
          ? [
              {
                name: playerName,
                role: charMode === 'hero' ? t('campaign.playAs.heroRole') : t('campaign.playAs.customRole'),
                description: charMode === 'custom' ? description.trim() : '',
                replaces: charMode === 'custom' ? replaces : '',
                player: true,
              },
            ]
          : []
      const provider = modelProvider
      let profile = campaignBookId && profileReady ? await bookProfile(campaignBookId) : null

      // The profile is an option at campaign start, not a global setting.
      if (mode === 'book' && campaignBookId && extractOnStart && provider && !profile) {
        setPhase(t('campaign.phase.profile'))
        try {
          profile = await extractBookProfile(campaignBookId, provider, locale)
          await saveBookProfile(campaignBookId, profile)
        } catch {
          /* the campaign is still playable without a profile */
        }
      }

      let opening: string | null = null
      if (generateOpen && provider) {
        setPhase(t('campaign.phase.opening'))
        try {
          opening = await generateOpening({
            provider,
            locale,
            title: finalTitle,
            premise: premise.trim(),
            bookId: campaignBookId,
            bookMode,
            adherence: adherence / 100,
            profile,
            cast,
          })
        } catch {
          /* an empty opening is better than a failed campaign */
        }
      }

      setPhase(t('campaign.creating'))
      const state: GameState = createInitialState({
        location: mode === 'book' && book ? book.title : locale === 'ru' ? 'Неизвестное место' : 'Unknown place',
        character: {
          ...createInitialState().character,
          name: playerName,
        },
      })
      const choices: Choice[] = STARTING_CHOICES[locale].map((text) => ({ text }))
      const campaign = await createCampaign({
        title: finalTitle,
        mode,
        bookId: campaignBookId,
        premise: premise.trim() || null,
        bookMode,
        bookAdherence: mode === 'book' ? adherence / 100 : 0.7,
        opening,
        providerId: provider?.id ?? null,
        reasoning,
        state,
        choices,
        modules,
        cast,
      })
      onCreated(campaign)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
      setPhase(null)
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

              <div className="field">
                <label className="field__label" htmlFor="campaign-adherence">
                  {t('campaign.field.adherence')}: {adherence}%
                </label>
                <input
                  id="campaign-adherence"
                  className="range"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={adherence}
                  onChange={(event) => setAdherence(Number(event.target.value))}
                />
                <p className="field__hint">{t('campaign.field.adherenceHint')}</p>
              </div>
            </>
          ) : null}

          {mode === 'book' ? (
            <>
              <div className="field">
                <span className="field__label">{t('campaign.field.playAs')}</span>
                <div className="mode-grid">
                  <button
                    type="button"
                    className={`mode-card ${charMode === 'hero' ? 'is-active' : ''}`}
                    onClick={() => {
                      setCharMode('hero')
                      if (heroId) setName(heroId)
                    }}
                  >
                    <strong>{t('campaign.playAs.hero')}</strong>
                    <span>{t('campaign.playAs.heroHint')}</span>
                  </button>
                  <button
                    type="button"
                    className={`mode-card ${charMode === 'custom' ? 'is-active' : ''}`}
                    onClick={() => setCharMode('custom')}
                  >
                    <strong>{t('campaign.playAs.custom')}</strong>
                    <span>{t('campaign.playAs.customHint')}</span>
                  </button>
                </div>
              </div>

              {charMode === 'hero' ? (
                <div className="field">
                  <label className="field__label" htmlFor="campaign-hero">
                    {t('campaign.field.bookHero')}
                  </label>
                  {heroes.length > 0 ? (
                    <select
                      id="campaign-hero"
                      className="input"
                      value={heroId}
                      onChange={(event) => {
                        setHeroId(event.target.value)
                        setName(event.target.value)
                      }}
                    >
                      {heroes.map((hero) => (
                        <option key={hero.name} value={hero.name}>
                          {hero.name}
                          {hero.role ? ` — ${hero.role}` : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="campaign-hero"
                      className="input"
                      value={name}
                      placeholder={t('campaign.heroPlaceholder')}
                      onChange={(event) => setName(event.target.value)}
                    />
                  )}
                  <p className="field__hint">
                    {heroes.length > 0 ? t('campaign.field.bookHeroHint') : t('campaign.heroFallback')}
                  </p>
                </div>
              ) : (
                <>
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
                    <label className="field__label" htmlFor="campaign-desc">
                      {t('campaign.field.heroDescription')}
                    </label>
                    <textarea
                      id="campaign-desc"
                      className="input input--area"
                      rows={3}
                      value={description}
                      placeholder={t('campaign.field.heroDescriptionPlaceholder')}
                      onChange={(event) => setDescription(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-replaces">
                      {t('campaign.field.replace')}
                    </label>
                    {heroes.length > 0 ? (
                      <select
                        id="campaign-replaces"
                        className="input"
                        value={replaces}
                        onChange={(event) => setReplaces(event.target.value)}
                      >
                        <option value="">{t('campaign.field.replaceNone')}</option>
                        {heroes.map((hero) => (
                          <option key={hero.name} value={hero.name}>
                            {hero.name}
                            {hero.role ? ` — ${hero.role}` : ''}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="campaign-replaces"
                        className="input"
                        value={replaces}
                        placeholder={t('campaign.field.replacePlaceholder')}
                        onChange={(event) => setReplaces(event.target.value)}
                      />
                    )}
                    <p className="field__hint">{t('campaign.field.replaceHint')}</p>
                  </div>
                </>
              )}

              <div className="field profile-box">
                <span className="field__label">{t('campaign.profile.title')}</span>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={extractOnStart}
                    onChange={(event) => setExtractOnStart(event.target.checked)}
                  />
                  <span>{t('campaign.profile.onStart')}</span>
                </label>
                <p className="field__hint">
                  {profileReady ? t('campaign.profile.exists') : t('campaign.profile.hint')}
                </p>
                <div className="field__row">
                  <Button
                    variant="ghost"
                    onClick={() => void extractProfile()}
                    disabled={profileBusy || busy || !singleBook}
                  >
                    {profileBusy
                      ? t('campaign.profile.extracting')
                      : profileReady
                        ? t('campaign.profile.refresh')
                        : t('campaign.profile.extract')}
                  </Button>
                  {profileStatus ? <span className="value">{profileStatus}</span> : null}
                </div>
              </div>
            </>
          ) : (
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
          )}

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
            <label className="field__label" htmlFor="campaign-provider">
              {t('campaign.field.provider')}
            </label>
            {providers.length > 0 ? (
              <select
                id="campaign-provider"
                className="input"
                value={selectedProvider?.id ?? ''}
                onChange={(event) => setProviderId(event.target.value)}
              >
                {providers.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label || item.model}
                  </option>
                ))}
              </select>
            ) : (
              <p className="field__hint">{t('campaign.profile.needProvider')}</p>
            )}
            <p className="field__hint">{t('campaign.field.providerHint')}</p>
          </div>

          <div className="field">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={reasoning}
                onChange={(event) => setReasoning(event.target.checked)}
              />
              <span>{t('campaign.field.reasoning')}</span>
            </label>
            <p className="field__hint">{t('campaign.field.reasoningHint')}</p>
          </div>

          <div className="field">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={generateOpen}
                onChange={(event) => setGenerateOpen(event.target.checked)}
              />
              <span>{t('campaign.field.generateOpening')}</span>
            </label>
            <p className="field__hint">
              {providerAvailable ? t('campaign.field.generateOpeningHint') : t('campaign.profile.needProvider')}
            </p>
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
            {busy ? (phase ?? t('campaign.creating')) : t('campaign.create')}
          </Button>
        </footer>
      </div>
    </div>
  )
}
