import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon, Panel, StatBar, type MessageKey, type Translate } from '@airpg/ui'
import {
  DEFAULT_MODULES,
  normalizeModules,
  normalizeState,
  type Choice,
  type GameState,
  type NpcState,
  type QuestState,
  type ToolInvocation,
  type ToolModules,
  type TurnStatus,
} from '@airpg/core'
import {
  appendTurn,
  bookChapter,
  bookProfile,
  bookScene,
  campaignDetail,
  deleteLastTurn,
  saveCampaign,
  setCampaignOpening,
  updateCampaignMeta,
  type BookProfile,
  type BookScene,
  type CampaignDetail,
  type CastMember,
  type TurnRecord,
} from '../lib/library'
import { cancelScene, CancelledError, activeProvider, runScene } from '../lib/engine'
import { adherenceGuidance, generateOpening } from '../lib/bookProfile'
import { loadProviders, type ProviderSettings } from '../lib/providers'

interface GameScreenProps {
  t: Translate
  campaignId: string
  locale: 'ru' | 'en'
  autoHideSidebar: boolean
  onBack: () => void
  onNeedSettings: () => void
}

interface Pending {
  action: string
  text: string
  tools: ToolInvocation[]
}

const PROVIDER_KEY = 'airpg.game.provider'

const MODULE_TOGGLES: Array<{ key: keyof ToolModules; label: MessageKey; hint: MessageKey }> = [
  { key: 'dice', label: 'module.dice', hint: 'module.diceHint' },
  { key: 'stats', label: 'module.stats', hint: 'module.statsHint' },
  { key: 'inventory', label: 'module.inventory', hint: 'module.inventoryHint' },
  { key: 'world', label: 'module.world', hint: 'module.worldHint' },
]

const TOOL_LABELS: Record<string, MessageKey> = {
  'dice.roll': 'tool.dice',
  'character.update': 'tool.character',
  'inventory.add': 'tool.inventoryAdd',
  'inventory.remove': 'tool.inventoryRemove',
  'inventory.list': 'tool.inventoryList',
  'facts.remember': 'tool.fact',
  'journal.add': 'tool.journal',
  'world.move': 'tool.move',
  'world.flag': 'tool.flag',
  'world.advance_time': 'tool.time',
  'npc.update': 'tool.npc',
  'quest.log': 'tool.quest',
  'choices.offer': 'tool.choices',
}

const STATUS_LABELS: Record<TurnStatus, MessageKey> = {
  thinking: 'game.status.thinking',
  writing: 'game.status.writing',
  tools: 'game.status.tools',
  choices: 'game.status.choices',
  audit: 'game.status.audit',
}

function parseArgs(invocation: ToolInvocation): Record<string, unknown> {
  try {
    const parsed = JSON.parse(invocation.arguments)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function toolDetail(invocation: ToolInvocation, t: Translate): string {
  const args = parseArgs(invocation)
  const result = (invocation.result ?? {}) as Record<string, unknown>

  if (invocation.name === 'dice.roll') {
    if (typeof result.total !== 'number') return String(args.stat ?? '')
    return t('tool.diceResult', {
      stat: String(result.stat ?? args.stat ?? ''),
      total: result.total,
      dc: String(result.dc ?? args.dc ?? ''),
      outcome: result.success ? t('tool.success') : t('tool.failure'),
    })
  }
  if (invocation.name === 'character.update') {
    const delta = typeof args.hpDelta === 'number' ? args.hpDelta : null
    return delta === null ? t('tool.characterStat') : t('tool.hpDelta', { delta: delta > 0 ? `+${delta}` : String(delta) })
  }
  if (invocation.name === 'inventory.add' || invocation.name === 'inventory.remove') {
    const quantity = typeof args.quantity === 'number' ? args.quantity : 1
    return `${String(args.name ?? '')}${quantity > 1 ? ` ×${quantity}` : ''}`
  }
  if (invocation.name === 'npc.update') return String(args.name ?? '')
  if (invocation.name === 'quest.log') return String(args.title ?? '')
  if (invocation.name === 'world.move') return String(args.location ?? '')
  if (invocation.name === 'world.flag') return String(args.key ?? '')
  if (invocation.name === 'world.advance_time') {
    return t('tool.minutes', { count: Math.round(Number(args.minutes) || 0) })
  }
  if (invocation.name === 'facts.remember' || invocation.name === 'journal.add') return String(args.text ?? '').slice(0, 60)
  return ''
}

function ToolChips({ tools, t }: { tools: ToolInvocation[]; t: Translate }) {
  if (tools.length === 0) return null
  return (
    <ul className="tool-chips">
      {tools.map((invocation, index) => {
        const label = TOOL_LABELS[invocation.name] ? t(TOOL_LABELS[invocation.name]) : invocation.name
        const detail = toolDetail(invocation, t)
        return (
          <li
            key={`${invocation.name}-${index}`}
            className={`tool-chip ${invocation.ok ? 'is-ok' : 'is-error'}`}
            title={invocation.ok ? invocation.arguments : invocation.error ?? invocation.arguments}
          >
            <span className="tool-chip__dot" aria-hidden="true" />
            <span className="tool-chip__name">{label}</span>
            {detail ? <span className="tool-chip__detail">{detail}</span> : null}
          </li>
        )
      })}
    </ul>
  )
}

function formatClock(day: number, minute: number): string {
  return `${day}·${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

function attitudeLabel(attitude: number, t: Translate): { text: string; tone: string } {
  if (attitude >= 2) return { text: t('world.attitude.ally'), tone: 'is-good' }
  if (attitude === 1) return { text: t('world.attitude.friendly'), tone: 'is-good' }
  if (attitude <= -2) return { text: t('world.attitude.hostile'), tone: 'is-bad' }
  if (attitude === -1) return { text: t('world.attitude.wary'), tone: 'is-bad' }
  return { text: t('world.attitude.neutral'), tone: '' }
}

function NpcList({ npcs, t }: { npcs: NpcState[]; t: Translate }) {
  return (
    <ul className="world-list">
      {npcs.map((npc, index) => {
        const attitude = attitudeLabel(npc.attitude, t)
        return (
          <li key={`${npc.name}-${index}`} className="world-list__item">
            <div className="world-list__head">
              <strong>{npc.name}</strong>
              <span className={`world-badge ${attitude.tone}`}>{attitude.text}</span>
            </div>
            {npc.role ? <span className="world-list__role">{npc.role}</span> : null}
            {npc.notes ? <p className="world-list__note">{npc.notes}</p> : null}
          </li>
        )
      })}
    </ul>
  )
}

function QuestList({ quests }: { quests: QuestState[] }) {
  const marks: Record<QuestState['status'], string> = { active: '!', done: '✓', failed: '✗' }
  return (
    <ul className="world-list">
      {quests.map((quest, index) => (
        <li key={`${quest.title}-${index}`} className={`world-list__item quest quest--${quest.status}`}>
          <div className="world-list__head">
            <strong>
              <span className="quest__mark">{marks[quest.status]}</span> {quest.title}
            </strong>
          </div>
          {quest.notes ? <p className="world-list__note">{quest.notes}</p> : null}
        </li>
      ))}
    </ul>
  )
}

function castBrief(cast: CastMember[]): string {
  const player = cast.find((entry) => entry.player) ?? cast[0]
  if (!player) return ''
  const lines = [
    `ИГРОК: ${player.name}${player.role ? ` — ${player.role}` : ''}.`,
    player.description ? `О персонаже: ${player.description}` : '',
    player.replaces
      ? `В каноне книги эту роль исполняет «${player.replaces}». Игрок заменяет этого героя: все события с «${player.replaces}» происходят с «${player.name}».`
      : '',
  ]
  return lines.filter(Boolean).join('\n')
}

export function GameScreen({ t, campaignId, locale, autoHideSidebar, onBack, onNeedSettings }: GameScreenProps) {
  const [detail, setDetail] = useState<CampaignDetail | null>(null)
  const [state, setState] = useState<GameState | null>(null)
  const [modules, setModules] = useState<ToolModules>({ ...DEFAULT_MODULES })
  const [choices, setChoices] = useState<Choice[]>([])
  const [turns, setTurns] = useState<TurnRecord[]>([])
  const [providers, setProviders] = useState<ProviderSettings[]>([])
  const [providerId, setProviderId] = useState<string>(() => window.localStorage.getItem(PROVIDER_KEY) ?? '')
  const [reasoning, setReasoning] = useState(true)
  const [pending, setPending] = useState<Pending | null>(null)
  const [stage, setStage] = useState<TurnStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [scene, setScene] = useState<BookScene | null>(null)
  const [profile, setProfile] = useState<BookProfile | null>(null)
  const [bookExcerpt, setBookExcerpt] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(
    () => !autoHideSidebar || (typeof window !== 'undefined' && window.innerWidth > 900),
  )
  const [cancelling, setCancelling] = useState(false)
  const [openingBusy, setOpeningBusy] = useState(false)
  const [copyHint, setCopyHint] = useState<string | null>(null)
  const runToken = useRef(0)
  const runPromise = useRef<Promise<void> | null>(null)
  const feedRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const toggle = () => setSidebarOpen((value) => !value)
    const focus = () => composerRef.current?.focus()
    window.addEventListener('airpg:toggle-sidebar', toggle)
    window.addEventListener('airpg:focus-input', focus)
    return () => {
      window.removeEventListener('airpg:toggle-sidebar', toggle)
      window.removeEventListener('airpg:focus-input', focus)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void campaignDetail(campaignId)
      .then((value) => {
        if (cancelled) return
        setDetail(value)
        setState(normalizeState(value.state))
        setModules(normalizeModules(value.campaign.modules))
        setChoices(value.choices)
        setTurns(value.turns)
        setReasoning(value.campaign.reasoning !== false)
        if (value.campaign.providerId) setProviderId(value.campaign.providerId)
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

  // The optional book profile and the opening pages are canon for both book
  // modes: the plot mode also uses the full chapter fetched per turn.
  useEffect(() => {
    const bookId = detail?.campaign.bookId
    const chapter = detail?.campaign.chapter ?? 0
    if (!bookId) {
      setProfile(null)
      setBookExcerpt('')
      return
    }
    let cancelled = false
    void bookProfile(bookId)
      .then((value) => {
        if (!cancelled) setProfile(value)
      })
      .catch(() => undefined)
    void bookChapter(bookId, chapter)
      .then((value) => {
        if (!cancelled) setBookExcerpt(value.body.slice(0, 5000))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [detail?.campaign.bookId, detail?.campaign.chapter])

  const loadScene = useCallback(
    (index: number, cursor: number) => {
      if (!detail?.campaign.bookId) return
      void bookScene(detail.campaign.bookId, index, cursor, 0, 1400)
        .then(setScene)
        .catch(() => setScene(null))
    },
    [detail?.campaign.bookId],
  )

  useEffect(() => {
    if (
      !detail ||
      detail.campaign.mode !== 'book' ||
      detail.campaign.bookMode !== 'plot'
    ) {
      setScene(null)
      return
    }
    loadScene(detail.campaign.chapter, detail.campaign.bookCursor)
  }, [detail, loadScene])

  const provider = useMemo(
    () =>
      providers.find((item) => item.id === providerId) ??
      providers[0] ??
      activeProvider(providerId || null),
    [providers, providerId],
  )
  // Reasoning is a campaign-level choice: the same provider may be used with
  // and without it in different campaigns.
  const modelProvider = useMemo(
    () => (provider ? { ...provider, disableThinking: !reasoning } : null),
    [provider, reasoning],
  )

  useEffect(() => {
    if (provider && provider.id !== providerId) {
      setProviderId(provider.id)
      window.localStorage.setItem(PROVIDER_KEY, provider.id)
    }
  }, [provider, providerId])

  const changeReasoning = useCallback(
    (value: boolean) => {
      setReasoning(value)
      void updateCampaignMeta(campaignId, null, value).catch(() => undefined)
    },
    [campaignId],
  )

  useEffect(() => {
    const node = feedRef.current
    if (!node) return
    node.scrollTo({ top: node.scrollHeight, behavior: pending ? 'auto' : 'smooth' })
  }, [turns.length, pending?.text, pending?.tools.length, pending])

  const persist = useCallback(
    async (
      nextState: GameState,
      nextChoices: Choice[],
      nextModules?: ToolModules,
      nextCursor?: number,
    ) => {
      setState(nextState)
      setChoices(nextChoices)
      if (nextModules) setModules(nextModules)
      if (nextCursor !== undefined) {
        setDetail((current) =>
          current
            ? { ...current, campaign: { ...current.campaign, bookCursor: nextCursor } }
            : current,
        )
      }
      try {
        await saveCampaign(campaignId, nextState, nextChoices, undefined, nextCursor, nextModules)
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

      if (!modelProvider) {
        setError(t('game.noProvider'))
        return
      }

      const token = ++runToken.current
      setError(null)
      setDraft('')
      setStage('thinking')
      setPending({ action, text: '', tools: [] })

      const task = (async () => {
        try {
          let context: string | undefined = detail?.campaign.premise ?? undefined
          let nextCursor: number | undefined

          if (detail?.campaign.mode === 'book' && detail.campaign.bookId) {
            const world = detail.campaign.bookTitle ?? detail.campaign.title
            const adherence = detail.campaign.bookAdherence ?? 0.7
            const canon = profile
              ? [
                  profile.summary ? `СЮЖЕТ КНИГИ: ${profile.summary}` : '',
                  profile.world ? `МИР И РЕАЛИИ: ${profile.world}` : '',
                  profile.tone ? `ТОН: ${profile.tone}` : '',
                  profile.rules ? `ПРАВИЛА МИРА: ${profile.rules}` : '',
                ]
                  .filter(Boolean)
                  .join('\n')
              : bookExcerpt
                ? `НАЧАЛО КНИГИ (канон):\n${bookExcerpt}`
                : ''

            if (detail.campaign.bookMode === 'universe') {
              // Universe campaigns never replay the plot, but they must not
              // invent facts that contradict the book's world.
              context = [
                detail.campaign.premise,
                castBrief(detail.campaign.cast),
                `Вселенная книги «${world}». Сюжет книги не разыгрывается и не пересказывается. ` +
                  'СТРОГО опирайся на канон ниже: мир, эпоху, места, правила, тон и реалии. ' +
                  'Не вводи факты, противоречащие канону; если чего-то нет в каноне, оставайся правдоподобным и не спорь с ним.',
                adherenceGuidance(adherence, locale, 'universe'),
                canon,
              ]
                .filter(Boolean)
                .join('\n\n')
            } else {
              // The model is trusted with the rest of the chapter so it can steer
              // the scene toward canon, but it must not reveal future events.
              const beat = await bookScene(
                detail.campaign.bookId,
                detail.campaign.chapter,
                detail.campaign.bookCursor,
                1600,
                1400,
                24000,
              )
              if (!beat.fragment.trim()) {
                setError(t('game.chapterFinished'))
                setPending(null)
                return
              }
              context = [
                detail.campaign.premise,
                castBrief(detail.campaign.cast),
                canon,
                `ТЫ ЗНАЕШЬ СЮЖЕТ ЭТОЙ ГЛАВЫ НАПЕРЁД. Игрок — нет. ` +
                  'Веди сцену к канону, но не пересказывай будущие события, не называй их и не намекай на них прямо. ' +
                  'Если игрок уходит в сторону, мягко возвращай историю к событиям книги.',
                adherenceGuidance(adherence, locale, 'plot'),
                beat.future.trim()
                  ? `ДАЛЬШЕ В КНИГЕ (секрет для игрока, канон для тебя):\n${beat.future}`
                  : '',
                beat.before.trim()
                  ? `УЖЕ ПРОИЗОШЛО В КНИГЕ (для непрерывности, не пересказывай заново):\n${beat.before}`
                  : '',
                `СЕЙЧАС РАЗЫГРАЙ ИМЕННО ЭТОТ ФРАГМЕНТ, не забегая дальше:\n${beat.fragment}`,
              ]
                .filter(Boolean)
                .join('\n\n')
              nextCursor = beat.nextCursor
            }
          } else {
            context = [detail?.campaign.premise, castBrief(detail?.campaign.cast ?? [])]
              .filter(Boolean)
              .join('\n\n')
          }

          const alive = () => token === runToken.current
          const result = await runScene({
            provider: modelProvider,
            state,
            turns: turns.map((turn) => ({ action: turn.action, narration: turn.narration })),
            action,
            context: context || undefined,
            locale,
            modules,
            onDelta: (text) => {
              if (alive()) {
                setStage('writing')
                setPending((current) => (current ? { ...current, text: current.text + text } : current))
              }
            },
            onTool: (invocation) => {
              if (alive()) {
                setStage('tools')
                setPending((current) =>
                  current ? { ...current, tools: [...current.tools, invocation] } : current,
                )
              }
            },
            onStatus: (status) => {
              if (alive()) setStage(status)
            },
            onRound: () => {
              if (alive()) {
                setStage('thinking')
                setPending((current) => (current ? { ...current, text: '' } : current))
              }
            },
            onStreamReset: () => {
              if (alive()) setPending((current) => (current ? { ...current, text: '' } : current))
            },
          })

          // The player pressed Cancel while the model was still writing: do not
          // append a half-written turn.
          if (!alive()) return

          const record = await appendTurn(
            campaignId,
            action,
            result.narration,
            result.choices,
            result.raw,
            result.invocations,
            result.warnings,
          )
          if (!alive()) {
            // Cancel raced the insert: drop it so the previous turn is restored.
            await deleteLastTurn(campaignId)
            return
          }
          setTurns((previous) => [...previous, record])
          await persist(result.state, result.choices, undefined, nextCursor)
        } catch (reason) {
          if (reason instanceof CancelledError) {
            setDraft(action)
            return
          }
          setError(reason instanceof Error ? reason.message : String(reason))
          setDraft(action)
        }
      })()

      runPromise.current = task
      try {
        await task
      } finally {
        if (runPromise.current === task) runPromise.current = null
        if (token === runToken.current) {
          setPending(null)
          setStage(null)
        }
      }
    },
    [campaignId, detail, locale, modelProvider, modules, pending, persist, state, t, turns],
  )

  /** Stops the model and rolls the campaign back to the turn before this one. */
  const cancel = useCallback(async () => {
    if (!pending || !detail || !state) return
    const action = pending.action
    const previousTurns = turns.length
    runToken.current += 1
    setCancelling(true)
    try {
      await cancelScene()
      await runPromise.current?.catch(() => undefined)
      let value = await campaignDetail(campaignId)
      if (value.turns.length > previousTurns) {
        await deleteLastTurn(campaignId)
        await saveCampaign(campaignId, state, choices, undefined, detail.campaign.bookCursor, modules)
        value = await campaignDetail(campaignId)
      }
      setDetail(value)
      setState(normalizeState(value.state))
      setChoices(value.choices)
      setTurns(value.turns)
      setPending(null)
      setStage(null)
      setDraft(action)
      setError(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setCancelling(false)
    }
  }, [campaignId, choices, detail, modules, pending, state, turns.length])

  const writeOpening = useCallback(async () => {
    if (!detail || !modelProvider || openingBusy) return
    setOpeningBusy(true)
    setError(null)
    try {
      const text = await generateOpening({
        provider: modelProvider,
        locale,
        title: detail.campaign.title,
        premise: detail.campaign.premise ?? '',
        bookId: detail.campaign.bookId,
        bookMode: detail.campaign.bookMode,
        adherence: detail.campaign.bookAdherence ?? 0.7,
        profile,
        cast: detail.campaign.cast,
      })
      await setCampaignOpening(campaignId, text)
      setDetail((current) =>
        current ? { ...current, campaign: { ...current.campaign, opening: text } } : current,
      )
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setOpeningBusy(false)
    }
  }, [campaignId, detail, locale, modelProvider, openingBusy, profile])

  /** Copies the campaign setup exactly as it was created: no turns. */
  const copySetup = useCallback(async () => {
    if (!detail) return
    const campaign = detail.campaign
    const mode =
      campaign.mode === 'book'
        ? `${t('library.mode.book')} — ${
            campaign.bookMode === 'universe'
              ? t('campaign.bookMode.universe')
              : t('campaign.bookMode.plot')
          }`
        : t('library.mode.original')
    const cast = campaign.cast
      .map(
        (member) =>
          `- ${member.name}${member.role ? ` — ${member.role}` : ''}${member.player ? ` (${t('game.copyPlayer')})` : ''}` +
          `${member.replaces ? ` [${t('game.copyReplaces')}: ${member.replaces}]` : ''}` +
          `${member.description ? `\n  ${member.description}` : ''}`,
      )
      .join('\n')
    const body = [
      `# ${campaign.title}`,
      `${t('game.copyMode')}: ${mode}`,
      campaign.bookTitle ? `${t('game.copyBook')}: ${campaign.bookTitle}` : '',
      campaign.mode === 'book'
        ? `${t('game.copyAdherence')}: ${Math.round((campaign.bookAdherence ?? 0) * 100)}%`
        : '',
      campaign.premise ? `\n## ${t('game.copyPremise')}\n${campaign.premise}` : '',
      cast ? `\n## ${t('game.copyCast')}\n${cast}` : '',
      campaign.opening ? `\n## ${t('game.copyOpening')}\n${campaign.opening}` : '',
    ]
      .filter(Boolean)
      .join('\n')

    try {
      await navigator.clipboard.writeText(body)
      setCopyHint(t('game.copySetupDone'))
    } catch (reason) {
      try {
        const area = document.createElement('textarea')
        area.value = body
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        area.remove()
        setCopyHint(t('game.copySetupDone'))
      } catch {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    }
  }, [detail, t])

  useEffect(() => {
    const handler = () => void copySetup()
    window.addEventListener('airpg:copy-setup', handler)
    return () => window.removeEventListener('airpg:copy-setup', handler)
  }, [copySetup])

  const changeChapter = useCallback(
    async (delta: number) => {
      if (!detail || !state) return
      const limit = scene && scene.chapters > 0 ? scene.chapters - 1 : Number.MAX_SAFE_INTEGER
      const next = Math.max(0, Math.min(limit, detail.campaign.chapter + delta))
      setDetail({ ...detail, campaign: { ...detail.campaign, chapter: next, bookCursor: 0 } })
      loadScene(next, 0)
      try {
        await saveCampaign(campaignId, state, choices, next, 0, modules)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    },
    [campaignId, choices, detail, loadScene, modules, scene, state],
  )

  const toggleModule = useCallback(
    async (key: keyof ToolModules) => {
      if (!state || pending) return
      const next = { ...modules, [key]: !modules[key] }
      setModules(next)
      try {
        await saveCampaign(campaignId, state, choices, undefined, undefined, next)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    },
    [campaignId, choices, modules, pending, state],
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
  const activeQuests = state.quests.filter((quest) => quest.status === 'active')

  return (
    <div className={['game', sidebarOpen ? 'is-sidebar-open' : ''].filter(Boolean).join(' ')}>
      <aside className="game__chapters">
        <button type="button" className="backlink" onClick={onBack}>
          <Icon name="back" size={15} />
          {t('library.title')}
        </button>

        <div className="reader__meta">
          <h1 className="reader__bookTitle">{detail.campaign.title}</h1>
          <p className="reader__bookAuthor">
            {detail.campaign.mode === 'book'
              ? `${detail.campaign.bookTitle ?? t('library.mode.book')} · ${
                  detail.campaign.bookMode === 'universe'
                    ? t('campaign.bookMode.universe')
                    : t('campaign.bookMode.plot')
                }`
              : t('library.mode.original')}
          </p>
        </div>

        {detail.campaign.mode === 'book' && detail.campaign.bookMode === 'plot' ? (
          <div className="chapter-stepper">
            <span className="chapter-stepper__label">
              {t('game.chapterLabel', { current: detail.campaign.chapter + 1 })}
              {scene ? ` / ${scene.chapters}` : ''}
            </span>
            {scene?.title ? <span className="chapter-stepper__title">{scene.title}</span> : null}
            <div className="chapter-progress">
              <span
                style={{
                  width: `${scene && scene.chars > 0 ? Math.min(100, Math.round((scene.cursor / scene.chars) * 100)) : 0}%`,
                }}
              />
            </div>
            <div className="chapter-stepper__row">
              <Button variant="ghost" onClick={() => void changeChapter(-1)} disabled={detail.campaign.chapter === 0}>
                ←
              </Button>
              <Button variant="ghost" onClick={() => void changeChapter(1)}>
                →
              </Button>
            </div>
            {scene?.chapterEnd ? (
              <p className="hint">{t('game.chapterFinishedHint')}</p>
            ) : null}
          </div>
        ) : null}

        <div className="game__sectionHead">
          <h2 className="game__chaptersTitle">{t('game.history')}</h2>
          <Button variant="ghost" onClick={() => void copySetup()}>
            {t('game.copySetup')}
          </Button>
        </div>
        {copyHint ? <p className="hint">{copyHint}</p> : null}
        {turns.length === 0 ? (
          <p className="hint">{t('game.noHistory')}</p>
        ) : (
          <ol className="chapters">
            {turns.map((turn) => (
              <li key={turn.idx} className="chapter">
                <span className="chapter__index">{String(turn.idx + 1).padStart(2, '0')}</span>
                <span className="chapter__title">{turn.action}</span>
                {turn.tools.length > 0 ? (
                  <span className="chapter__tools" title={turn.tools.map((tool) => tool.name).join(', ')}>
                    {turn.tools.length}
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        )}

        <div className="game__modules">
          <h2 className="game__chaptersTitle">{t('game.modules')}</h2>
          <p className="hint">{t('game.modulesHint')}</p>
          <div className="module-grid module-grid--compact">
            {MODULE_TOGGLES.map(({ key, label, hint }) => {
              const active = modules[key]
              return (
                <button
                  key={key}
                  type="button"
                  className={`module-toggle ${active ? 'is-active' : ''}`}
                  aria-pressed={active}
                  title={t(hint)}
                  onClick={() => void toggleModule(key)}
                  disabled={pending !== null}
                >
                  <span className="module-toggle__dot" aria-hidden="true" />
                  <strong>{t(label)}</strong>
                </button>
              )
            })}
          </div>
        </div>
      </aside>

      <section className="game__stage">
        <div className="narration" ref={feedRef}>
          <div className="narration__inner">
            {turns.length === 0 && (detail.campaign.opening || detail.campaign.premise) ? (
              <div className="game__opening">
                <p className="prose prose--past">
                  {detail.campaign.opening ?? detail.campaign.premise}
                </p>
                {detail.campaign.opening ? null : provider ? (
                  <Button
                    variant="ghost"
                    onClick={() => void writeOpening()}
                    disabled={openingBusy}
                  >
                    {openingBusy ? t('game.openingWriting') : t('game.generateOpening')}
                  </Button>
                ) : null}
              </div>
            ) : null}

            {turns.length === 0 && !detail.campaign.opening && !detail.campaign.premise && provider ? (
              <div className="game__opening">
                <Button
                  variant="primary"
                  onClick={() => void writeOpening()}
                  disabled={openingBusy}
                >
                  {openingBusy ? t('game.openingWriting') : t('game.generateOpening')}
                </Button>
                <p className="hint">{t('game.openingHint')}</p>
              </div>
            ) : null}

            {turns.map((turn) => (
              <div key={turn.idx} className="turn">
                <p className="turn__action">
                  <span className="turn__who">{t('game.playerAction')}</span>
                  {turn.action}
                </p>
                <ToolChips tools={turn.tools} t={t} />
                {turn.narration
                  .split(/\n{2,}/)
                  .filter((paragraph) => paragraph.trim())
                  .map((paragraph, index) => (
                    <p key={index} className="prose">
                      {paragraph}
                    </p>
                  ))}
                {turn.warnings.length > 0 ? (
                  <ul className="turn__warnings">
                    {turn.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}

            {pending ? (
              <div className="turn">
                <p className="turn__action">
                  <span className="turn__who">{t('game.playerAction')}</span>
                  {pending.action}
                </p>
                <ToolChips tools={pending.tools} t={t} />
                <p className="turn__status" aria-live="polite">
                  <span className="turn__statusDot" aria-hidden="true" />
                  {stage ? t(STATUS_LABELS[stage]) : t('game.thinking')}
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
                ) : null}
                <div className="game__cancelRow">
                  <Button variant="ghost" onClick={() => void cancel()} disabled={cancelling}>
                    {cancelling ? t('game.cancelling') : t('game.cancelTurn')}
                  </Button>
                  <span className="hint">{t('game.cancelHint')}</span>
                </div>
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
            ref={composerRef}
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
                    void updateCampaignMeta(campaignId, event.target.value, null).catch(() => undefined)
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
              <label className="checkbox checkbox--inline" title={t('game.reasoningHint')}>
                <input
                  type="checkbox"
                  checked={reasoning}
                  onChange={(event) => changeReasoning(event.target.checked)}
                />
                <span>{t('game.reasoning')}</span>
              </label>
            </div>
            <Button variant="primary" icon="send" type="submit" disabled={pending !== null || !draft.trim()}>
              {pending ? t('game.thinking') : t('game.send')}
            </Button>
          </div>
        </form>
      </section>

      {sidebarOpen ? (
        <button
          type="button"
          className="game__sidebarScrim"
          aria-label={t('common.close')}
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}

      <button
        type="button"
        className="game__sidebarHandle"
        title={sidebarOpen ? t('sidebar.hide') : t('sidebar.show')}
        aria-label={sidebarOpen ? t('sidebar.hide') : t('sidebar.show')}
        aria-expanded={sidebarOpen}
        onClick={() => setSidebarOpen((value) => !value)}
      >
        <Icon name={sidebarOpen ? 'back' : 'user'} size={16} />
        <span>{t('sidebar.panel')}</span>
      </button>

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
          {character.bio ? <p className="character__bio">{character.bio}</p> : null}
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
          <p className="world-line">
            <span>{state.location}</span>
            <span>{formatClock(state.clock.day, state.clock.minute)}</span>
          </p>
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

        {state.npcs.length > 0 ? (
          <Panel title={t('sidebar.npcs')}>
            <NpcList npcs={state.npcs.slice(-8)} t={t} />
          </Panel>
        ) : null}

        {state.quests.length > 0 ? (
          <Panel title={t('sidebar.quests')}>
            <QuestList quests={[...activeQuests, ...state.quests.filter((quest) => quest.status !== 'active')]} />
          </Panel>
        ) : null}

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

        {Object.keys(state.flags).length > 0 ? (
          <Panel title={t('sidebar.flags')}>
            <ul className="chips">
              {Object.entries(state.flags).map(([key, value]) => (
                <li key={key} className="chip" title={key}>
                  {key}: {String(value)}
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
      </aside>
    </div>
  )
}
