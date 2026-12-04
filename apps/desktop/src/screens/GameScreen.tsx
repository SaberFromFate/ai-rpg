import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Icon, Panel, StatBar, type Translate } from '@airpg/ui'
import type { Choice, GameState } from '@airpg/core'
import {
  appendTurn,
  bookChapter,
  campaignDetail,
  saveCampaign,
  type CampaignDetail,
  type TurnRecord,
} from '../lib/library'
import { activeProvider, runScene } from '../lib/engine'
import { loadProviders, type ProviderSettings } from '../lib/providers'

interface GameScreenProps {
  t: Translate
  campaignId: string
  locale: 'ru' | 'en'
  onBack: () => void
  onNeedSettings: () => void
}

interface Pending {
  action: string
  text: string
}

const PROVIDER_KEY = 'airpg.game.provider'

export function GameScreen({ t, campaignId, locale, onBack, onNeedSettings }: GameScreenProps) {
  const [detail, setDetail] = useState<CampaignDetail | null>(null)
  const [state, setState] = useState<GameState | null>(null)
  const [choices, setChoices] = useState<Choice[]>([])
  const [turns, setTurns] = useState<TurnRecord[]>([])
  const [providers, setProviders] = useState<ProviderSettings[]>([])
  const [providerId, setProviderId] = useState<string>(() => window.localStorage.getItem(PROVIDER_KEY) ?? '')
  const [pending, setPending] = useState<Pending | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [chapterText, setChapterText] = useState<string | null>(null)
  const feedRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    void campaignDetail(campaignId)
      .then((value) => {
        if (cancelled) return
        setDetail(value)
        setState(value.state)
        setChoices(value.choices)
        setTurns(value.turns)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      cancelled = true
    }
  }, [campaignId])

  useEffect(() => {
    setProviders(loadProviders().filter((item) => item.baseUrl.trim() && item.model.trim()))
  }, [])

  const loadChapter = useCallback(
    (index: number) => {
      if (!detail?.campaign.bookId) return
      void bookChapter(detail.campaign.bookId, index)
        .then((text) => setChapterText(text.body.slice(0, 9000)))
        .catch(() => setChapterText(null))
    },
    [detail?.campaign.bookId],
  )

  useEffect(() => {
    if (!detail || detail.campaign.mode !== 'book') {
      setChapterText(null)
      return
    }
    loadChapter(detail.campaign.chapter)
  }, [detail, loadChapter])

  const provider = activeProvider(providerId || null)

  useEffect(() => {
    if (provider && provider.id !== providerId) {
      setProviderId(provider.id)
      window.localStorage.setItem(PROVIDER_KEY, provider.id)
    }
  }, [provider, providerId])

  useEffect(() => {
    const node = feedRef.current
    if (!node) return
    node.scrollTo({ top: node.scrollHeight, behavior: pending ? 'auto' : 'smooth' })
  }, [turns.length, pending?.text, pending])

  const persist = useCallback(
    async (nextState: GameState, nextChoices: Choice[]) => {
      setState(nextState)
      setChoices(nextChoices)
      try {
        await saveCampaign(campaignId, nextState, nextChoices)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    },
    [campaignId],
  )

  const act = useCallback(
    async (rawAction: string) => {
      const action = rawAction.trim()
      if (!action || pending || !state) return

      if (!provider) {
        setError(t('game.noProvider'))
        return
      }

      setError(null)
      setDraft('')
      setPending({ action, text: '' })
      try {
        const context =
          detail?.campaign.mode === 'book'
            ? [detail.campaign.premise, chapterText].filter(Boolean).join('\n\n')
            : detail?.campaign.premise ?? undefined

        const result = await runScene({
          provider,
          state,
          turns: turns.map((turn) => ({ action: turn.action, narration: turn.narration })),
          action,
          context: context || undefined,
          locale,
          onDelta: (text) => setPending((current) => (current ? { ...current, text: current.text + text } : current)),
        })

        const record = await appendTurn(campaignId, action, result.narration, result.choices, result.raw)
        setTurns((previous) => [...previous, record])

        const nextState: GameState = { ...state, turn: state.turn + 1 }
        await persist(nextState, result.choices)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
        setDraft(action)
      } finally {
        setPending(null)
      }
    },
    [campaignId, chapterText, detail, locale, pending, persist, provider, state, t, turns],
  )

  const changeChapter = useCallback(
    async (delta: number) => {
      if (!detail || !state) return
      const next = Math.max(0, detail.campaign.chapter + delta)
      setDetail({ ...detail, campaign: { ...detail.campaign, chapter: next } })
      loadChapter(next)
      try {
        await saveCampaign(campaignId, state, choices, next)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    },
    [campaignId, choices, detail, loadChapter, state],
  )

  if (error && !detail) {
    return (
      <div className="screen">
        <button type="button" className="backlink" onClick={onBack}>
          <Icon name="back" size={15} />
          {t('library.title')}
        </button>
        <p className="form-error">{error}</p>
      </div>
    )
  }

  if (!detail || !state) {
    return <div className="screen empty-note">{t('library.loading')}</div>
  }

  const character = state.character
  const lastChoices = pending ? [] : choices

  return (
    <div className="game">
      <aside className="game__chapters">
        <button type="button" className="backlink" onClick={onBack}>
          <Icon name="back" size={15} />
          {t('library.title')}
        </button>

        <div className="reader__meta">
          <h1 className="reader__bookTitle">{detail.campaign.title}</h1>
          <p className="reader__bookAuthor">
            {detail.campaign.mode === 'book'
              ? detail.campaign.bookTitle ?? t('library.mode.book')
              : t('library.mode.original')}
          </p>
        </div>

        {detail.campaign.mode === 'book' ? (
          <div className="chapter-stepper">
            <span className="chapter-stepper__label">
              {t('game.chapterLabel', { current: detail.campaign.chapter + 1 })}
            </span>
            <div className="chapter-stepper__row">
              <Button variant="ghost" onClick={() => void changeChapter(-1)} disabled={detail.campaign.chapter === 0}>
                ←
              </Button>
              <Button variant="ghost" onClick={() => void changeChapter(1)}>
                →
              </Button>
            </div>
          </div>
        ) : null}

        <h2 className="game__chaptersTitle">{t('game.history')}</h2>
        {turns.length === 0 ? (
          <p className="hint">{t('game.noHistory')}</p>
        ) : (
          <ol className="chapters">
            {turns.map((turn) => (
              <li key={turn.idx} className="chapter">
                <span className="chapter__index">{String(turn.idx + 1).padStart(2, '0')}</span>
                <span className="chapter__title">{turn.action}</span>
              </li>
            ))}
          </ol>
        )}
      </aside>

      <section className="game__stage">
        <div className="narration" ref={feedRef}>
          <div className="narration__inner">
            {detail.campaign.premise && turns.length === 0 ? (
              <p className="prose prose--past">{detail.campaign.premise}</p>
            ) : null}

            {turns.map((turn) => (
              <div key={turn.idx} className="turn">
                <p className="turn__action">
                  <span className="turn__who">{t('game.playerAction')}</span>
                  {turn.action}
                </p>
                {turn.narration
                  .split(/\n{2,}/)
                  .filter((paragraph) => paragraph.trim())
                  .map((paragraph, index) => (
                    <p key={index} className="prose">
                      {paragraph}
                    </p>
                  ))}
              </div>
            ))}

            {pending ? (
              <div className="turn">
                <p className="turn__action">
                  <span className="turn__who">{t('game.playerAction')}</span>
                  {pending.action}
                </p>
                {pending.text ? (
                  pending.text
                    .split(/\n{2,}/)
                    .filter((paragraph) => paragraph.trim())
                    .map((paragraph, index) => (
                      <p key={index} className="prose">
                        {paragraph}
                      </p>
                    ))
                ) : (
                  <p className="turn__system">{t('game.thinking')}</p>
                )}
              </div>
            ) : null}

            {lastChoices.length > 0 ? (
              <div className="choices">
                <h3 className="choices__title">{t('game.choices')}</h3>
                {lastChoices.map((choice, index) => (
                  <button
                    key={`${choice.text}-${index}`}
                    type="button"
                    className="choice"
                    onClick={() => void act(choice.text)}
                  >
                    <span className="choice__index">{index + 1}</span>
                    <span className="choice__text">{choice.text}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault()
            void act(draft)
          }}
        >
          {error ? <p className="form-error">{error}</p> : null}
          <textarea
            className="composer__input"
            rows={2}
            placeholder={t('game.freePlaceholder')}
            value={draft}
            disabled={pending !== null}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                void act(draft)
              }
            }}
          />
          <div className="composer__foot">
            <div className="composer__tools">
              <span className="composer__hint">{t('game.continueHint')}</span>
              {providers.length > 0 ? (
                <select
                  className="select"
                  value={provider?.id ?? ''}
                  onChange={(event) => {
                    setProviderId(event.target.value)
                    window.localStorage.setItem(PROVIDER_KEY, event.target.value)
                  }}
                  title={t('game.provider')}
                >
                  {providers.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label || item.model}
                    </option>
                  ))}
                </select>
              ) : (
                <button type="button" className="link-btn" onClick={onNeedSettings}>
                  {t('game.setupProvider')}
                </button>
              )}
            </div>
            <Button variant="primary" icon="send" type="submit" disabled={pending !== null || !draft.trim()}>
              {pending ? t('game.thinking') : t('game.send')}
            </Button>
          </div>
        </form>
      </section>

      <aside className="game__sidebar">
        <Panel title={t('sidebar.character')}>
          <div className="character">
            <div className="character__avatar" aria-hidden="true">
              {character.name.charAt(0)}
            </div>
            <div>
              <div className="character__name">{character.name}</div>
              <div className="character__level">{t('sidebar.level', { level: character.level })}</div>
            </div>
          </div>
          <StatBar label={t('sidebar.hp')} value={character.hp} max={character.maxHp} tone="danger" />
          <h3 className="subhead">{t('sidebar.stats')}</h3>
          <dl className="attrs">
            {Object.entries(character.stats).map(([label, value]) => (
              <div key={label} className="attr">
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </Panel>

        <Panel title={t('sidebar.inventory')}>
          {state.inventory.length === 0 ? (
            <p className="hint">{t('sidebar.empty')}</p>
          ) : (
            <ul className="chips">
              {state.inventory.map((item) => (
                <li key={item.name} className="chip">
                  {item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={t('sidebar.journal')}>
          {state.facts.length === 0 && state.journal.length === 0 ? (
            <p className="hint">{t('sidebar.empty')}</p>
          ) : (
            <ol className="journal">
              {state.journal.map((entry, index) => (
                <li key={`j-${index}`} className="journal__item">
                  {entry}
                </li>
              ))}
              {state.facts.map((fact, index) => (
                <li key={`f-${index}`} className="journal__item">
                  {fact.text}
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </aside>
    </div>
  )
}
