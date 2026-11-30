import { useEffect, useRef, useState } from 'react'
import { Button, Icon, Panel, StatBar, type Translate } from '@airpg/ui'
import type { DemoContent } from '../lib/demo'

interface GameScreenProps {
  t: Translate
  content: DemoContent
  onBack: () => void
}

interface LocalTurn {
  id: number
  action: string
}

export function GameScreen({ t, content, onBack }: GameScreenProps) {
  const [draft, setDraft] = useState('')
  const [turns, setTurns] = useState<LocalTurn[]>([])
  const nextId = useRef(1)
  const feedRef = useRef<HTMLDivElement>(null)
  const character = content.character

  const act = (action: string) => {
    const trimmed = action.trim()
    if (!trimmed) return
    setTurns((previous) => [...previous, { id: nextId.current++, action: trimmed }])
  }

  const submit = () => {
    act(draft)
    setDraft('')
  }

  useEffect(() => {
    if (turns.length === 0) return
    feedRef.current?.scrollTo({ top: feedRef.current.scrollHeight, behavior: 'smooth' })
  }, [turns.length])

  return (
    <div className="game">
      <aside className="game__chapters">
        <button type="button" className="backlink" onClick={onBack}>
          <Icon name="back" size={15} />
          {t('game.back')}
        </button>
        <h2 className="game__chaptersTitle">{t('game.chapters')}</h2>
        <ol className="chapters">
          {content.chapters.map((chapter, index) => {
            const state = index < content.currentChapter ? 'is-past' : index === content.currentChapter ? 'is-current' : 'is-future'
            return (
              <li key={chapter} className={`chapter ${state}`}>
                <span className="chapter__index">{String(index + 1).padStart(2, '0')}</span>
                <span className="chapter__title">{chapter}</span>
              </li>
            )
          })}
        </ol>
      </aside>

      <section className="game__stage">
        <div className="narration" ref={feedRef}>
          <div className="narration__inner">
            {content.pastScenes.map((scene, index) => (
              <p key={index} className="prose prose--past">
                {scene}
              </p>
            ))}

            {content.scene.split('\n\n').map((paragraph, index) => (
              <p key={index} className="prose">
                {paragraph}
              </p>
            ))}

            {turns.map((turn) => (
              <div key={turn.id} className="turn">
                <p className="turn__action">
                  <span className="turn__who">{t('game.playerAction')}</span>
                  {turn.action}
                </p>
                <p className="turn__system">{t('game.systemReply')}</p>
              </div>
            ))}

            {turns.length === 0 ? (
              <div className="choices">
                <h3 className="choices__title">{t('game.choices')}</h3>
                {content.choices.map((choice, index) => (
                  <button key={choice} type="button" className="choice" onClick={() => act(choice)}>
                    <span className="choice__index">{index + 1}</span>
                    <span className="choice__text">{choice}</span>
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
            submit()
          }}
        >
          <textarea
            className="composer__input"
            rows={2}
            placeholder={t('game.freePlaceholder')}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                submit()
              }
            }}
          />
          <div className="composer__foot">
            <span className="composer__hint">{t('game.continueHint')}</span>
            <Button variant="primary" icon="send" type="submit" disabled={!draft.trim()}>
              {t('game.send')}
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
          <StatBar
            label={t('sidebar.hp')}
            value={character.hp.current}
            max={character.hp.max}
            tone="danger"
          />
          <h3 className="subhead">{t('sidebar.stats')}</h3>
          <dl className="attrs">
            {character.stats.map((stat) => (
              <div key={stat.label} className="attr">
                <dt>{stat.label}</dt>
                <dd>{stat.value}</dd>
              </div>
            ))}
          </dl>
        </Panel>

        <Panel title={t('sidebar.inventory')}>
          <ul className="chips">
            {content.inventory.map((item) => (
              <li key={item} className="chip">
                {item}
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title={t('sidebar.journal')}>
          <ol className="journal">
            {content.journal.map((entry, index) => (
              <li key={index} className="journal__item">
                {entry}
              </li>
            ))}
          </ol>
        </Panel>
      </aside>
    </div>
  )
}
