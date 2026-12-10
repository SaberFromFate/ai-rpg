import { useEffect, useState } from 'react'
import type { MessageKey, Translate } from '@airpg/ui'
import { Button } from '@airpg/ui'
import { createInitialState, DEFAULT_MODULES, normalizeState, type CharacterBio, type Choice, type GameState, type ToolModules, type WorldInfo } from '@airpg/core'
import { activeProvider } from '../lib/engine'
import { loadProviders, type ProviderSettings } from '../lib/providers'
import { extractBookProfile, generateCharacter, generateOpening, generateWorld } from '../lib/bookProfile'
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
  const [editorOpen, setEditorOpen] = useState(false)
  const [role, setRole] = useState('')
  const [bio, setBio] = useState('')
  const [gender, setGender] = useState('')
  const [race, setRace] = useState('')
  const [className, setClassName] = useState('')
  const [age, setAge] = useState('')
  const [appearance, setAppearance] = useState('')
  const [personality, setPersonality] = useState('')
  const [background, setBackground] = useState('')
  const [goal, setGoal] = useState('')
  const [traits, setTraits] = useState('')
  const [level, setLevel] = useState(1)
  const [hp, setHp] = useState(12)
  const [maxHp, setMaxHp] = useState(() => createInitialState().character.maxHp)
  const [statRows, setStatRows] = useState<Array<{ name: string; value: number }>>(() =>
    Object.entries(createInitialState().character.stats).map(([name, value]) => ({ name, value })),
  )
  const [items, setItems] = useState('')
  const [characterBusy, setCharacterBusy] = useState(false)
  const [characterStatus, setCharacterStatus] = useState<string | null>(null)
  const [worldOpen, setWorldOpen] = useState(false)
  const [worldName, setWorldName] = useState('')
  const [worldEra, setWorldEra] = useState('')
  const [worldPlaces, setWorldPlaces] = useState('')
  const [worldFactions, setWorldFactions] = useState('')
  const [worldRules, setWorldRules] = useState('')
  const [worldTone, setWorldTone] = useState('')
  const [worldNotes, setWorldNotes] = useState('')
  const [worldBusy, setWorldBusy] = useState(false)
  const [worldStatus, setWorldStatus] = useState<string | null>(null)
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
  const selectedBooks = books.filter((item) => bookIds.includes(item.id))
  const book = selectedBooks[0] ?? null
  const singleBook = selectedBooks.length === 1 ? selectedBooks[0] : null

  const openEditor = (next: boolean) => {
    setEditorOpen(next)
    if (!next) return
    if (charMode === 'hero') {
      const hero = heroes.find((entry) => entry.name === heroId)
      if (hero) {
        setRole(hero.role)
        setBio(hero.description)
      }
    } else if (!bio.trim() && description.trim()) {
      setBio(description)
    }
  }

  const clamp = (value: number, min: number, max: number): number =>
    Math.max(min, Math.min(max, Math.round(Number.isFinite(value) ? value : min)))

  const statsRecord = (): Record<string, number> => {
    const result: Record<string, number> = {}
    for (const row of statRows) {
      const label = row.name.trim()
      if (!label || label in result) continue
      result[label] = clamp(row.value, 1, 30)
    }
    return Object.keys(result).length > 0 ? result : { ...createInitialState().character.stats }
  }

  const startingInventory = () =>
    items
      .split(/[\n,;]+/)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 12)
      .map((item) => ({ name: item, quantity: 1 }))

  /** Structured world from the optional editor; empty fields are dropped. */
  const worldInfo = (): WorldInfo | undefined => {
    const world: WorldInfo = {}
    const add = (key: keyof WorldInfo, value: string) => {
      const trimmed = value.trim()
      if (trimmed) world[key] = trimmed
    }
    add('name', worldName)
    add('era', worldEra)
    add('places', worldPlaces)
    add('factions', worldFactions)
    add('rules', worldRules)
    add('tone', worldTone)
    add('notes', worldNotes)
    return Object.keys(world).length > 0 ? world : undefined
  }

  const generateWorldDraft = async () => {
    const provider = modelProvider
    if (!provider) {
      setError(t('campaign.world.needProvider'))
      return
    }
    setWorldBusy(true)
    setWorldStatus(null)
    setError(null)
    try {
      const generationBook = mode === 'book' ? (singleBook ?? selectedBooks[0] ?? null) : null
      const bookProfileData = generationBook && profileReady ? await bookProfile(generationBook.id) : null
      const generated = await generateWorld({
        provider,
        locale,
        mode,
        profile: bookProfileData,
        title:
          title.trim() ||
          (mode === 'book' && selectedBooks.length > 0
            ? selectedBooks.map((item) => item.title).join(' + ')
            : '') ||
          (locale === 'ru' ? 'Новая история' : 'A new story'),
        premise: premise.trim(),
        seed: worldInfo(),
      })
      setWorldName(generated.name ?? '')
      setWorldEra(generated.era ?? '')
      setWorldPlaces(generated.places ?? '')
      setWorldFactions(generated.factions ?? '')
      setWorldRules(generated.rules ?? '')
      setWorldTone(generated.tone ?? '')
      setWorldNotes(generated.notes ?? '')
      setWorldStatus(t('campaign.world.generated'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setWorldBusy(false)
    }
  }

  const characterProfile = (): CharacterBio | undefined => {
    const profile: CharacterBio = {}
    const add = (key: keyof CharacterBio, value: string) => {
      const trimmed = value.trim()
      if (trimmed) (profile as Record<string, unknown>)[key] = trimmed
    }
    add('gender', gender)
    add('race', race)
    add('className', className)
    add('age', age)
    add('appearance', appearance)
    add('personality', personality)
    add('background', background)
    add('goal', goal)
    const traitList = traits
      .split(/[,;\n]+/)
      .map((trait) => trait.trim())
      .filter(Boolean)
      .slice(0, 12)
    if (traitList.length > 0) profile.traits = traitList
    return Object.keys(profile).length > 0 ? profile : undefined
  }

  const generateHero = async () => {
    const provider = modelProvider
    if (!provider) {
      setError(t('campaign.character.needProvider'))
      return
    }
    setCharacterBusy(true)
    setCharacterStatus(null)
    setError(null)
    try {
      const generationBook = mode === 'book' ? (singleBook ?? selectedBooks[0] ?? null) : null
      const profile = generationBook && profileReady ? await bookProfile(generationBook.id) : null
      const generated = await generateCharacter({
        provider,
        locale,
        mode,
        bookId: generationBook?.id ?? null,
        bookMode,
        profile,
        title:
          title.trim() ||
          (mode === 'book' && selectedBooks.length > 0
            ? selectedBooks.map((item) => item.title).join(' + ')
            : '') ||
          (locale === 'ru' ? 'Новая история' : 'A new story'),
        premise: premise.trim(),
        world: worldInfo(),
        name: charMode === 'hero' ? heroId : name,
        role,
        replaces: charMode === 'custom' ? replaces : '',
      })
      if (charMode === 'custom' && !name.trim()) setName(generated.name)
      setRole(generated.role)
      setBio(generated.bio)
      setGender(generated.profile.gender ?? '')
      setRace(generated.profile.race ?? '')
      setClassName(generated.profile.className ?? '')
      setAge(generated.profile.age ?? '')
      setAppearance(generated.profile.appearance ?? '')
      setPersonality(generated.profile.personality ?? '')
      setBackground(generated.profile.background ?? '')
      setGoal(generated.profile.goal ?? '')
      setTraits((generated.profile.traits ?? []).join(', '))
      setLevel(generated.level)
      setHp(generated.hp)
      setMaxHp(generated.maxHp)
      setStatRows(Object.entries(generated.stats).map(([stat, value]) => ({ name: stat, value })))
      setItems(generated.inventory.join(', '))
      setCharacterStatus(t('campaign.character.generated'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setCharacterBusy(false)
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Keep the editor in sync when the player switches to another canon hero.
  useEffect(() => {
    if (!editorOpen || charMode !== 'hero') return
    const hero = heroes.find((entry) => entry.name === heroId)
    if (!hero) return
    setRole(hero.role)
    setBio(hero.description)
  }, [editorOpen, charMode, heroId, heroes])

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
      const hero = heroes.find((entry) => entry.name === heroId)
      const castRole =
        role.trim() ||
        (charMode === 'hero' ? hero?.role || t('campaign.playAs.heroRole') : t('campaign.playAs.customRole'))
      const castDescription = editorOpen ? bio.trim() : charMode === 'custom' ? description.trim() : ''
      const cast: CastMember[] =
        mode === 'book'
          ? [
              {
                name: playerName,
                role: castRole,
                description: castDescription,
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
            world: worldInfo(),
          })
        } catch {
          /* an empty opening is better than a failed campaign */
        }
      }

      setPhase(t('campaign.creating'))
      const baseCharacter = createInitialState().character
      const finalMaxHp = editorOpen ? clamp(maxHp, 1, 999) : baseCharacter.maxHp
      const finalHp = editorOpen ? clamp(hp, 0, finalMaxHp) : baseCharacter.hp
      const state: GameState = normalizeState(createInitialState({
        location: mode === 'book' && book ? book.title : locale === 'ru' ? 'Неизвестное место' : 'Unknown place',
        ...(worldInfo() ? { world: worldInfo() } : {}),
        character: {
          ...baseCharacter,
          name: playerName,
          ...(editorOpen && bio.trim() ? { bio: bio.trim() } : {}),
          ...(editorOpen && characterProfile() ? { profile: characterProfile() } : {}),
          level: editorOpen ? clamp(level, 1, 20) : baseCharacter.level,
          hp: finalHp,
          maxHp: finalMaxHp,
          stats: editorOpen ? statsRecord() : baseCharacter.stats,
        },
        inventory: editorOpen ? startingInventory() : [],
      }))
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
      <div className="modal__backdrop" />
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

          <div className="field profile-box character-editor">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={editorOpen}
                onChange={(event) => openEditor(event.target.checked)}
              />
              <span>{t('campaign.character.toggle')}</span>
            </label>
            <p className="field__hint">{t('campaign.character.toggleHint')}</p>

            {editorOpen ? (
              <>
                <div className="field__row">
                  <Button
                    variant="ghost"
                    onClick={() => void generateHero()}
                    disabled={characterBusy || busy || !providerAvailable}
                  >
                    {characterBusy ? t('campaign.character.generating') : t('campaign.character.generate')}
                  </Button>
                  {characterStatus ? <span className="value">{characterStatus}</span> : null}
                </div>
                <p className="field__hint">
                  {providerAvailable ? t('campaign.character.aiHint') : t('campaign.character.needProvider')}
                </p>

                <div className="field-grid">
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-editor-name">
                      {t('campaign.field.character')}
                    </label>
                    <input
                      id="campaign-editor-name"
                      className="input"
                      value={name}
                      placeholder={locale === 'ru' ? 'Путник' : 'Wanderer'}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-editor-role">
                      {t('campaign.character.role')}
                    </label>
                    <input
                      id="campaign-editor-role"
                      className="input"
                      value={role}
                      placeholder={t('campaign.character.rolePlaceholder')}
                      onChange={(event) => setRole(event.target.value)}
                    />
                  </div>
                </div>

                <div className="field">
                  <label className="field__label" htmlFor="campaign-editor-bio">
                    {t('campaign.character.bio')}
                  </label>
                  <textarea
                    id="campaign-editor-bio"
                    className="input input--area"
                    rows={4}
                    value={bio}
                    placeholder={t('campaign.character.bioPlaceholder')}
                    onChange={(event) => setBio(event.target.value)}
                  />
                </div>

                <div className="field-grid">
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-editor-gender">
                      {t('campaign.character.gender')}
                    </label>
                    <input
                      id="campaign-editor-gender"
                      className="input"
                      value={gender}
                      onChange={(event) => setGender(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-editor-race">
                      {t('campaign.character.race')}
                    </label>
                    <input
                      id="campaign-editor-race"
                      className="input"
                      value={race}
                      onChange={(event) => setRace(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-editor-class">
                      {t('campaign.character.className')}
                    </label>
                    <input
                      id="campaign-editor-class"
                      className="input"
                      value={className}
                      onChange={(event) => setClassName(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-editor-age">
                      {t('campaign.character.age')}
                    </label>
                    <input
                      id="campaign-editor-age"
                      className="input"
                      value={age}
                      onChange={(event) => setAge(event.target.value)}
                    />
                  </div>
                </div>

                {(
                  [
                    ['appearance', appearance, setAppearance, 'campaign.character.appearance'],
                    ['personality', personality, setPersonality, 'campaign.character.personality'],
                    ['background', background, setBackground, 'campaign.character.background'],
                    ['goal', goal, setGoal, 'campaign.character.goal'],
                  ] as const
                ).map(([id, value, setValue, label]) => (
                  <div className="field" key={id}>
                    <label className="field__label" htmlFor={`campaign-editor-${id}`}>
                      {t(label)}
                    </label>
                    <textarea
                      id={`campaign-editor-${id}`}
                      className="input input--area"
                      rows={2}
                      value={value}
                      onChange={(event) => setValue(event.target.value)}
                    />
                  </div>
                ))}

                <div className="field">
                  <label className="field__label" htmlFor="campaign-editor-traits">
                    {t('campaign.character.traits')}
                  </label>
                  <input
                    id="campaign-editor-traits"
                    className="input"
                    value={traits}
                    placeholder={t('campaign.character.traitsPlaceholder')}
                    onChange={(event) => setTraits(event.target.value)}
                  />
                </div>

                <div className="field-grid field-grid--three">
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-editor-level">
                      {t('campaign.character.level')}
                    </label>
                    <input
                      id="campaign-editor-level"
                      className="input"
                      type="number"
                      min={1}
                      max={20}
                      value={level}
                      onChange={(event) => setLevel(Number(event.target.value))}
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-editor-hp">
                      {t('campaign.character.hp')}
                    </label>
                    <input
                      id="campaign-editor-hp"
                      className="input"
                      type="number"
                      min={0}
                      max={maxHp}
                      value={hp}
                      onChange={(event) => setHp(Number(event.target.value))}
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-editor-maxhp">
                      {t('campaign.character.maxHp')}
                    </label>
                    <input
                      id="campaign-editor-maxhp"
                      className="input"
                      type="number"
                      min={1}
                      max={999}
                      value={maxHp}
                      onChange={(event) => {
                        const next = Number(event.target.value)
                        setMaxHp(next)
                        if (hp > next) setHp(next)
                      }}
                    />
                  </div>
                </div>

                <div className="field">
                  <span className="field__label">{t('campaign.character.stats')}</span>
                  <div className="stat-editor">
                    {statRows.map((row, index) => (
                      <div className="stat-editor__row" key={index}>
                        <input
                          className="input"
                          value={row.name}
                          aria-label={t('campaign.character.statName')}
                          placeholder={t('campaign.character.statName')}
                          onChange={(event) =>
                            setStatRows((current) =>
                              current.map((entry, position) =>
                                position === index ? { ...entry, name: event.target.value } : entry,
                              ),
                            )
                          }
                        />
                        <input
                          className="input stat-editor__value"
                          type="number"
                          min={1}
                          max={30}
                          aria-label={t('campaign.character.statValue')}
                          value={row.value}
                          onChange={(event) =>
                            setStatRows((current) =>
                              current.map((entry, position) =>
                                position === index ? { ...entry, value: Number(event.target.value) } : entry,
                              ),
                            )
                          }
                        />
                        <button
                          type="button"
                          className="link-btn stat-editor__remove"
                          aria-label={t('campaign.character.removeStat')}
                          onClick={() => setStatRows((current) => current.filter((_, position) => position !== index))}
                          disabled={statRows.length <= 1}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  <Button
                    variant="ghost"
                    onClick={() => setStatRows((current) => [...current, { name: '', value: 10 }])}
                  >
                    {t('campaign.character.addStat')}
                  </Button>
                </div>

                <div className="field">
                  <label className="field__label" htmlFor="campaign-editor-items">
                    {t('campaign.character.inventory')}
                  </label>
                  <input
                    id="campaign-editor-items"
                    className="input"
                    value={items}
                    placeholder={t('campaign.character.inventoryPlaceholder')}
                    onChange={(event) => setItems(event.target.value)}
                  />
                  <p className="field__hint">{t('campaign.character.inventoryHint')}</p>
                </div>
              </>
            ) : null}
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

          <div className="field profile-box world-editor">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={worldOpen}
                onChange={(event) => setWorldOpen(event.target.checked)}
              />
              <span>{t('campaign.world.toggle')}</span>
            </label>
            <p className="field__hint">{t('campaign.world.toggleHint')}</p>

            {worldOpen ? (
              <>
                <div className="field__row">
                  <Button
                    variant="ghost"
                    onClick={() => void generateWorldDraft()}
                    disabled={worldBusy || busy || !providerAvailable}
                  >
                    {worldBusy ? t('campaign.world.generating') : t('campaign.world.generate')}
                  </Button>
                  {worldStatus ? <span className="value">{worldStatus}</span> : null}
                </div>
                <p className="field__hint">
                  {providerAvailable ? t('campaign.world.hint') : t('campaign.world.needProvider')}
                </p>

                <div className="field-grid">
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-world-name">
                      {t('campaign.world.name')}
                    </label>
                    <input
                      id="campaign-world-name"
                      className="input"
                      value={worldName}
                      placeholder={t('campaign.world.namePlaceholder')}
                      onChange={(event) => setWorldName(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="campaign-world-era">
                      {t('campaign.world.era')}
                    </label>
                    <input
                      id="campaign-world-era"
                      className="input"
                      value={worldEra}
                      placeholder={t('campaign.world.eraPlaceholder')}
                      onChange={(event) => setWorldEra(event.target.value)}
                    />
                  </div>
                </div>

                {(
                  [
                    ['places', worldPlaces, setWorldPlaces, 'campaign.world.places', 'campaign.world.placesPlaceholder'],
                    ['factions', worldFactions, setWorldFactions, 'campaign.world.factions', 'campaign.world.factionsPlaceholder'],
                    ['rules', worldRules, setWorldRules, 'campaign.world.rules', 'campaign.world.rulesPlaceholder'],
                    ['tone', worldTone, setWorldTone, 'campaign.world.tone', 'campaign.world.tonePlaceholder'],
                    ['notes', worldNotes, setWorldNotes, 'campaign.world.notes', 'campaign.world.notesPlaceholder'],
                  ] as const
                ).map(([id, value, setValue, label, placeholder]) => (
                  <div className="field" key={id}>
                    <label className="field__label" htmlFor={`campaign-world-${id}`}>
                      {t(label)}
                    </label>
                    <textarea
                      id={`campaign-world-${id}`}
                      className="input input--area"
                      rows={2}
                      value={value}
                      placeholder={t(placeholder)}
                      onChange={(event) => setValue(event.target.value)}
                    />
                  </div>
                ))}
              </>
            ) : null}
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
