import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon, Panel, StatBar, type MessageKey, type Translate } from '@airpg/ui'
import {
  DEFAULT_MODULES,
  normalizeModules,
  normalizeState,
  sanitizeNarration,
  xpToNext,
  type CharacterBio,
  type Choice,
  type GameState,
  type NpcState,
  type QuestState,
  type ToolInvocation,
  type ToolModules,
  type TurnStatus,
  type WorldInfo,
} from '@airpg/core'
import {
  appendTurn,
  bookChapter,
  bookProfile,
  bookScene,
  campaignDetail,
  deleteLastTurn,
  restartCampaign,
  rewindCampaign,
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
import { askConfirm } from '../lib/confirm'
import { loadProviders, saveProviders, upsertProvider, type ProviderSettings } from '../lib/providers'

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
  'npc.check': 'tool.npcCheck',
  'character.update': 'tool.character',
  'character.profile': 'tool.profile',
  'character.level_up': 'tool.levelUp',
  'character.award_xp': 'tool.xp',
  'inventory.add': 'tool.inventoryAdd',
  'inventory.remove': 'tool.inventoryRemove',
  'inventory.list': 'tool.inventoryList',
  'facts.remember': 'tool.fact',
  'journal.add': 'tool.journal',
  'world.move': 'tool.move',
  'world.flag': 'tool.flag',
  'world.update': 'tool.world',
  'world.advance_time': 'tool.time',
  'rest.take': 'tool.rest',
  'npc.update': 'tool.npc',
  'npc.rename': 'tool.rename',
  'npc.relationship': 'tool.relationship',
  'party.set': 'tool.party',
  'quest.log': 'tool.quest',
  'choices.offer': 'tool.choices',
  'story.write': 'tool.story',
  'dialogue.write': 'tool.dialogue',
}

const STATUS_LABELS: Record<TurnStatus, MessageKey> = {
  thinking: 'game.status.thinking',
  writing: 'game.status.writing',
  tools: 'game.status.tools',
  choices: 'game.status.choices',
  audit: 'game.status.audit',
  directing: 'game.status.directing',
  story: 'game.status.story',
  dialogue: 'game.status.dialogue',
}

const TEMPERATURE_PRESETS: Array<{ value: number; label: MessageKey }> = [
  { value: 0.6, label: 'game.temp.calm' },
  { value: 0.8, label: 'game.temp.balanced' },
  { value: 1.0, label: 'game.temp.lively' },
  { value: 1.15, label: 'game.temp.wild' },
]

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
  if (invocation.name === 'npc.check') {
    if (typeof result.total !== 'number') return String(args.name ?? '')
    return `${String(result.name ?? args.name ?? '')}: ${t('tool.diceResult', {
      stat: String(result.stat ?? args.stat ?? ''),
      total: result.total,
      dc: String(result.dc ?? args.dc ?? ''),
      outcome: result.success ? t('tool.success') : t('tool.failure'),
    })}`
  }
  if (invocation.name === 'rest.take') {
    return `${Number(args.hours) || 0} ч · ${t('tool.hpDelta', { delta: `+${Number(result.hp) || 0}` })}`
  }
  if (invocation.name === 'character.level_up') {
    return `Lv ${String(result.level ?? '')}`
  }
  if (invocation.name === 'party.set') {
    return `${String(args.name ?? '')} ${args.inParty ? '→' : '←'} ${t('tool.party')}`
  }
  if (invocation.name === 'npc.relationship') {
    return `${String(args.name ?? '')}: ${String(args.relationship ?? '')}`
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
  if (invocation.name === 'npc.rename') return `${String(args.from ?? '')} → ${String(args.to ?? '')}`
  if (invocation.name === 'character.award_xp') {
    return t('tool.xpGain', { amount: Math.round(Number(args.amount) || 0) })
  }
  if (invocation.name === 'world.update') {
    const keys = Object.keys(args)
    return keys.slice(0, 3).join(', ')
  }
  if (invocation.name === 'quest.log') return String(args.title ?? '')
  if (invocation.name === 'world.move') return String(args.location ?? '')
  if (invocation.name === 'world.flag') return String(args.key ?? '')
  if (invocation.name === 'world.advance_time') {
    return t('tool.minutes', { count: Math.round(Number(args.minutes) || 0) })
  }
  if (invocation.name === 'facts.remember' || invocation.name === 'journal.add') return String(args.text ?? '').slice(0, 60)
  if (invocation.name === 'story.write' || invocation.name === 'dialogue.write') {
    const line =
      invocation.name === 'story.write'
        ? (() => {
            const brief = String(args.brief ?? '')
            return brief.length > 70 ? `${brief.slice(0, 70)}…` : brief
          })()
        : (() => {
            const participants = Array.isArray(args.participants) ? args.participants.map(String).join(', ') : ''
            const purpose = String(args.purpose ?? '')
            const value = participants ? `${participants}: ${purpose}` : purpose
            return value.length > 70 ? `${value.slice(0, 70)}…` : value
          })()
    // A retried or cut piece is visible in the chip: "оборвано" and the number of attempts.
    const marks: string[] = []
    if (result.truncated === true) marks.push(t('tool.truncated'))
    if (typeof result.attempts === 'number' && result.attempts > 1) marks.push(`↻${result.attempts}`)
    return marks.length > 0 ? `${line} · ${marks.join(' · ')}` : line
  }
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

/** Old saves may still contain protocol noise from earlier versions. */
function cleanTurns(turns: TurnRecord[]): TurnRecord[] {
  return turns.map((turn) => {
    const narration = sanitizeNarration(turn.narration)
    return narration === turn.narration ? turn : { ...turn, narration }
  })
}

function attitudeLabel(attitude: number, t: Translate): { text: string; tone: string } {
  if (attitude >= 2) return { text: t('world.attitude.ally'), tone: 'is-good' }
  if (attitude === 1) return { text: t('world.attitude.friendly'), tone: 'is-good' }
  if (attitude <= -2) return { text: t('world.attitude.hostile'), tone: 'is-bad' }
  if (attitude === -1) return { text: t('world.attitude.wary'), tone: 'is-bad' }
  return { text: t('world.attitude.neutral'), tone: '' }
}

const BIO_FIELDS: Array<[keyof CharacterBio, MessageKey]> = [
  ['gender', 'sidebar.bio.gender'],
  ['race', 'sidebar.bio.race'],
  ['className', 'sidebar.bio.className'],
  ['age', 'sidebar.bio.age'],
  ['appearance', 'sidebar.bio.appearance'],
  ['personality', 'sidebar.bio.personality'],
  ['background', 'sidebar.bio.background'],
  ['goal', 'sidebar.bio.goal'],
]

const WORLD_FIELDS: Array<[keyof WorldInfo, MessageKey]> = [
  ['name', 'sidebar.world.name'],
  ['era', 'sidebar.world.era'],
  ['places', 'sidebar.world.places'],
  ['factions', 'sidebar.world.factions'],
  ['rules', 'sidebar.world.rules'],
  ['tone', 'sidebar.world.tone'],
  ['notes', 'sidebar.world.notes'],
]

function BioBlock({ bio, t }: { bio: CharacterBio | undefined; t: Translate }) {
  if (!bio) return null
  const rows = BIO_FIELDS.flatMap(([key, label]) => {
    const value = bio[key]
    return typeof value === 'string' && value.trim() ? [[t(label), value.trim()] as const] : []
  })
  if (bio.traits?.length) rows.push([t('sidebar.bio.traits'), bio.traits.join(', ')])
  if (rows.length === 0) return null
  return (
    <dl className="bio-grid">
      {rows.map(([label, value]) => (
        <div key={label} className="bio-grid__row">
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function NpcCard({
  npc,
  t,
  showStats,
}: {
  npc: NpcState
  t: Translate
  showStats: boolean
}) {
  const [open, setOpen] = useState(false)
  const attitude = attitudeLabel(npc.attitude, t)
  const hasDetails = Boolean(npc.profile || npc.notes || npc.role)
  const hp = npc.hp !== undefined && npc.maxHp !== undefined ? { hp: npc.hp, maxHp: npc.maxHp } : null
  const level = npc.level ?? 1

  return (
    <li className={['world-list__item', npc.alive === false ? 'is-dead' : ''].filter(Boolean).join(' ')}>
      <button
        type="button"
        className="world-list__head world-list__head--button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={`world-list__chevron ${open ? 'is-open' : ''}`} aria-hidden="true">
          ▾
        </span>
        <strong>{npc.name}</strong>
        <span className="world-badges">
          {npc.alive === false ? (
            <span className="world-badge is-bad">{t('sidebar.dead')}</span>
          ) : npc.relationship ? (
            <span className="world-badge is-bond">{npc.relationship}</span>
          ) : (
            <span className={`world-badge ${attitude.tone}`}>{attitude.text}</span>
          )}
        </span>
      </button>

      {showStats ? (
        <div className="world-list__stats">
          <div className="world-list__meta">
            <span>{t('sidebar.levelShort', { level })}</span>
            {npc.xp !== undefined ? (
              <span>
                {t('sidebar.xp')} {npc.xp}/{xpToNext(level)}
              </span>
            ) : null}
            {npc.statPoints ? (
              <span className="world-list__points">
                {t('sidebar.pointsShort', { count: npc.statPoints })}
              </span>
            ) : null}
          </div>
          {hp ? <StatBar label="HP" value={hp.hp} max={hp.maxHp} tone="danger" /> : null}
          {npc.stats ? (
            <div className="world-list__attrs">
              {Object.entries(npc.stats).map(([name, value]) => (
                <span key={name} className="world-attr">
                  {name} {value}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {open ? (
        <div className="world-list__body">
          {npc.role ? <span className="world-list__role">{npc.role}</span> : null}
          {npc.aliases?.length ? (
            <p className="world-list__note">{t('sidebar.aliases')}: {npc.aliases.join(', ')}</p>
          ) : null}
          <BioBlock bio={npc.profile} t={t} />
          {npc.notes ? <p className="world-list__note">{npc.notes}</p> : null}
          {!hasDetails ? <p className="hint">{t('sidebar.empty')}</p> : null}
        </div>
      ) : null}
    </li>
  )
}

function NpcList({
  npcs,
  t,
  showStats = false,
}: {
  npcs: NpcState[]
  t: Translate
  showStats?: boolean
}) {
  return (
    <ul className="world-list">
      {npcs.map((npc, index) => (
        <NpcCard key={`${npc.name}-${index}`} npc={npc} t={t} showStats={showStats} />
      ))}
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

function composeAction(
  mode: 'do' | 'say' | 'think',
  text: string,
  sayTarget: string,
  locale: 'ru' | 'en',
): string {
  const body = text.trim()
  if (mode === 'do') return body
  if (mode === 'think') {
    return locale === 'ru'
      ? `Игрок размышляет про себя: «${body}». Опиши ход мыслей, то, что он может сообразить, и при необходимости проверь Волю или соответствующую характеристику.`
      : `The player thinks to themselves: “${body}”. Show the train of thought, what they may realise, and roll a check if needed.`
  }
  const target = sayTarget === 'auto' ? '' : sayTarget === 'all' ? (locale === 'ru' ? 'всем присутствующим' : 'everyone present') : sayTarget
  if (locale === 'ru') {
    return target
      ? `Игрок говорит (${target}): «${body}». Передай ответные реплики и реакцию собеседников, сохраняя их голос и характер.`
      : `Игрок говорит вслух: «${body}». Определи по контексту, к кому обращена речь, и передай ответные реплики и реакцию.`
  }
  return target
    ? `The player says (to ${target}): “${body}”. Write the replies and reactions, keeping each voice in character.`
    : `The player says aloud: “${body}”. Work out from context who is addressed, then write the replies and reactions.`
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
  const [notice, setNotice] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<'do' | 'say' | 'think'>('do')
  const [sayTarget, setSayTarget] = useState<string>(
    () => window.localStorage.getItem('airpg.game.sayTarget') ?? 'auto',
  )
  const [temperature, setTemperature] = useState(0.9)
  const [rewindBusy, setRewindBusy] = useState(false)
  const [regenerateBusy, setRegenerateBusy] = useState(false)
  const [highlight, setHighlight] = useState<number | null>(null)
  const [scene, setScene] = useState<BookScene | null>(null)
  const [profile, setProfile] = useState<BookProfile | null>(null)
  const [bookExcerpt, setBookExcerpt] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(
    () => !autoHideSidebar || (typeof window !== 'undefined' && window.innerWidth > 900),
  )
  const [chaptersOpen, setChaptersOpen] = useState(
    () => window.localStorage.getItem('airpg.game.chapters') !== '0',
  )
  const [modulesOpen, setModulesOpen] = useState(true)
  const [cancelling, setCancelling] = useState(false)
  const [openingBusy, setOpeningBusy] = useState(false)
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
        setTurns(cleanTurns(value.turns))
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
    () => (provider ? { ...provider, disableThinking: !reasoning, temperature } : null),
    [provider, reasoning, temperature],
  )

  useEffect(() => {
    if (provider) setTemperature(provider.temperature)
    // Load the saved value when the provider changes; edits stay local to the session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider?.id])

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

  const changeTemperature = useCallback(
    (value: number) => {
      setTemperature(value)
      if (!provider) return
      const next = { ...provider, temperature: value }
      saveProviders(upsertProvider(loadProviders(), next))
      setProviders((current) => current.map((item) => (item.id === next.id ? next : item)))
    },
    [provider],
  )

  const toggleChapters = useCallback(() => {
    setChaptersOpen((value) => {
      window.localStorage.setItem('airpg.game.chapters', value ? '0' : '1')
      return !value
    })
  }, [])

  const changeSayTarget = useCallback((value: string) => {
    setSayTarget(value)
    window.localStorage.setItem('airpg.game.sayTarget', value)
  }, [])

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
    async (
      rawAction: string,
      displayAction?: string,
      from?: { state: GameState; turns: TurnRecord[]; detail: CampaignDetail },
    ) => {
      const action = rawAction.trim()
      const shownAction = (displayAction ?? rawAction).trim() || action
      const baseState = from?.state ?? state
      const baseTurns = from?.turns ?? turns
      const baseDetail = from?.detail ?? detail
      if (!action || pending || !baseState) return

      if (!modelProvider) {
        setError(t('game.noProvider'))
        return
      }

      const token = ++runToken.current
      setError(null)
      setNotice(null)
      setDraft('')
      setStage('thinking')
      setPending({ action: shownAction, text: '', tools: [] })

      const task = (async () => {
        try {
          let context: string | undefined = baseDetail?.campaign.premise ?? undefined
          let nextCursor: number | undefined

          if (baseDetail?.campaign.mode === 'book' && baseDetail.campaign.bookId) {
            const world = baseDetail.campaign.bookTitle ?? baseDetail.campaign.title
            const adherence = baseDetail.campaign.bookAdherence ?? 0.7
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

            if (baseDetail.campaign.bookMode === 'universe') {
              // Universe campaigns never replay the plot, but they must not
              // invent facts that contradict the book's world.
              context = [
                baseDetail.campaign.premise,
                castBrief(baseDetail.campaign.cast),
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
                baseDetail.campaign.bookId,
                baseDetail.campaign.chapter,
                baseDetail.campaign.bookCursor,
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
                baseDetail.campaign.premise,
                castBrief(baseDetail.campaign.cast),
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
            context = [baseDetail?.campaign.premise, castBrief(baseDetail?.campaign.cast ?? [])]
              .filter(Boolean)
              .join('\n\n')
          }

          const alive = () => token === runToken.current
          const result = await runScene({
            provider: modelProvider,
            state: baseState,
            turns: baseTurns.map((turn) => ({ action: turn.action, narration: turn.narration })),
            action,
            context: context || undefined,
            locale,
            modules,
            onDelta: (text) => {
              if (alive()) {
                // Writers report their own phase; raw text must not overwrite it.
                setStage((current) => (current === 'story' || current === 'dialogue' ? current : 'writing'))
                setPending((current) => (current ? { ...current, text: current.text + text } : current))
              }
            },
            onTool: (invocation) => {
              if (alive()) {
                // Writer commissions are shown as chips but are not "tool work":
                // the next director step changes the phase right away.
                if (invocation.name !== 'story.write' && invocation.name !== 'dialogue.write') setStage('tools')
                setPending((current) =>
                  current ? { ...current, tools: [...current.tools, invocation] } : current,
                )
              }
            },
            onStatus: (status) => {
              if (alive()) setStage(status)
            },
            onSegment: () => {
              if (alive()) {
                setPending((current) =>
                  current && current.text && !/\n\n$/.test(current.text)
                    ? { ...current, text: `${current.text.replace(/\s+$/, '')}\n\n` }
                    : current,
                )
              }
            },
            onStreamReset: (keep) => {
              if (alive()) {
                setPending((current) => (current ? { ...current, text: keep ?? '' } : current))
              }
            },
          })

          // The player pressed Cancel while the model was still writing: do not
          // append a half-written turn.
          if (!alive()) return

          const record = await appendTurn(
            campaignId,
            shownAction,
            result.narration,
            result.choices,
            result.raw,
            result.invocations,
            result.warnings,
            result.state,
            nextCursor,
          )
          if (!alive()) {
            // Cancel raced the insert: drop it so the previous turn is restored.
            await deleteLastTurn(campaignId)
            return
          }
          if (from) setTurns([...from.turns, record])
          else setTurns((previous) => [...previous, record])
          await persist(result.state, result.choices, undefined, nextCursor)
        } catch (reason) {
          if (reason instanceof CancelledError) {
            setDraft(shownAction)
            return
          }
          setError(reason instanceof Error ? reason.message : String(reason))
          setDraft(shownAction)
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

  useEffect(() => {
    const handler = () => {
      if (!draft.trim() || pending) return
      void act(composeAction(mode, draft, sayTarget, locale), draft)
    }
    window.addEventListener('airpg:proceed', handler)
    return () => window.removeEventListener('airpg:proceed', handler)
  }, [act, draft, locale, mode, pending, sayTarget])

  /** Rewinds one step and reruns the same player action. */
  const regenerate = useCallback(async () => {
    if (!state || pending || regenerateBusy || turns.length === 0) return
    const last = turns[turns.length - 1]
    const ok = await askConfirm(t('game.regenerateConfirm'), t('game.regenerate'))
    if (!ok) return
    setRegenerateBusy(true)
    setError(null)
    setNotice(null)
    try {
      const value =
        turns.length >= 2
          ? await rewindCampaign(campaignId, turns.length - 2)
          : await restartCampaign(campaignId)
      const baseState = normalizeState(value.state)
      setDetail(value)
      setState(baseState)
      setChoices(value.choices)
      setTurns(cleanTurns(value.turns))
      setDraft('')
      await act(last.action, last.action, { state: baseState, turns: value.turns, detail: value })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setRegenerateBusy(false)
    }
  }, [act, campaignId, pending, regenerateBusy, state, t, turns])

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
      setTurns(cleanTurns(value.turns))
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

  /** Scrolls the story to a turn and flashes it; no state is changed. */
  const jumpToTurn = useCallback((index: number) => {
    const node = document.getElementById(`turn-${index}`)
    if (!node) return
    node.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setHighlight(index)
    window.setTimeout(() => setHighlight((value) => (value === index ? null : value)), 1600)
  }, [])

  /** Returns to the state right after the clicked turn; later turns are dropped. */
  const rewindTo = useCallback(
    async (index: number) => {
      if (rewindBusy || pending) return
      const ok = await askConfirm(t('game.rewindConfirm'), t('menu.rewind'))
      if (!ok) return
      setRewindBusy(true)
      setError(null)
      setNotice(null)
      try {
        const value = await rewindCampaign(campaignId, index)
        setDetail(value)
        setState(normalizeState(value.state))
        setChoices(value.choices)
        setTurns(cleanTurns(value.turns))
        setDraft('')
        setNotice(t('game.rewindDone', { turn: index + 1 }))
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        setRewindBusy(false)
      }
    },
    [campaignId, pending, rewindBusy, t],
  )

  // The menu item and the rewind hotkey both dispatch this event, so there is
  // exactly one binding that actually works.
  useEffect(() => {
    const handler = () => {
      if (pending) return
      if (turns.length < 2) {
        setNotice(t('game.rewindNothing'))
        return
      }
      void rewindTo(turns.length - 2)
    }
    window.addEventListener('airpg:rewind', handler)
    return () => window.removeEventListener('airpg:rewind', handler)
  }, [pending, rewindTo, t, turns.length])

  /** Spends one attribute point from the player's pool. */
  const raiseStat = useCallback(
    async (name: string) => {
      if (!state || pending) return
      const points = state.character.statPoints ?? 0
      const current = state.character.stats[name]
      if (points <= 0 || current === undefined || current >= 30) return
      const next: GameState = {
        ...state,
        character: {
          ...state.character,
          statPoints: points - 1,
          stats: { ...state.character.stats, [name]: current + 1 },
        },
      }
      await persist(next, choices)
    },
    [choices, pending, persist, state],
  )

  /** Drops one item (or one unit of it) without asking the model. */
  const dropItem = useCallback(
    async (name: string) => {
      if (!state || pending) return
      const inventory = state.inventory.flatMap((item) => {
        if (item.name !== name) return [item]
        if (item.quantity > 1) return [{ ...item, quantity: item.quantity - 1 }]
        return []
      })
      try {
        await persist({ ...state, inventory }, choices)
        setNotice(t('game.dropItemDone', { name }))
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    },
    [choices, pending, persist, state, t],
  )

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
  const party = state.npcs.filter((npc) => npc.party && npc.alive !== false)
  const acquaintances = state.npcs.filter((npc) => !npc.party && npc.alive !== false)
  const dead = state.npcs.filter((npc) => npc.alive === false)
  const contextWindow = provider?.contextWindow ?? 32768
  const contextChars =
    turns.slice(-8).reduce((sum, turn) => sum + turn.action.length + turn.narration.length, 0) +
    choices.reduce((sum, choice) => sum + choice.text.length, 0) +
    draft.length
  const contextTokens = Math.max(0, Math.round(contextChars / 4))

  return (
    <div
      className={[
        'game',
        sidebarOpen ? 'is-sidebar-open' : '',
        chaptersOpen ? 'is-chapters-open' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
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
        </div>
        {turns.length === 0 ? (
          <p className="hint">{t('game.noHistory')}</p>
        ) : (
          <ol className="chapters">
            {turns.map((turn) => (
              <li key={turn.idx} className="chapter">
                <button
                  type="button"
                  className="chapter__jump"
                  title={t('game.jumpToTurn')}
                  onClick={() => jumpToTurn(turn.idx)}
                >
                  <span className="chapter__index">{String(turn.idx + 1).padStart(2, '0')}</span>
                  <span className="chapter__title">{turn.action}</span>
                  {turn.tools.length > 0 ? (
                    <span className="chapter__tools" title={turn.tools.map((tool) => tool.name).join(', ')}>
                      {turn.tools.length}
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className="chapter__rewind"
                  title={t('game.rewind')}
                  aria-label={`${t('game.rewind')}: ${turn.action}`}
                  disabled={rewindBusy || pending !== null}
                  onClick={() => void rewindTo(turn.idx)}
                >
                  <Icon name="undo" size={12} />
                </button>
              </li>
            ))}
          </ol>
        )}

        <div className="game__modules">
          <button
            type="button"
            className="game__chaptersTitle game__chaptersTitle--button"
            aria-expanded={modulesOpen}
            onClick={() => setModulesOpen((value) => !value)}
          >
            <span className={`panel__chevron ${modulesOpen ? 'is-open' : ''}`} aria-hidden="true">
              ▾
            </span>
            {t('game.modules')}
          </button>
          {modulesOpen ? (
            <>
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
            </>
          ) : null}
        </div>
      </aside>

      <button
        type="button"
        className="game__chaptersHandle"
        title={chaptersOpen ? t('sidebar.chaptersHide') : t('sidebar.chaptersShow')}
        aria-label={chaptersOpen ? t('sidebar.chaptersHide') : t('sidebar.chaptersShow')}
        aria-expanded={chaptersOpen}
        onClick={toggleChapters}
      >
        <Icon name={chaptersOpen ? 'chevron-left' : 'chevron-right'} size={15} />
        <span>{t('game.history')}</span>
      </button>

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
              <div
                key={turn.idx}
                id={`turn-${turn.idx}`}
                className={`turn ${highlight === turn.idx ? 'is-highlighted' : ''}`}
              >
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
            void act(composeAction(mode, draft, sayTarget, locale), draft)
          }}
        >
          {notice ? <p className="status status--ok">{notice}</p> : null}
          {error ? <p className="form-error">{error}</p> : null}
          <div className="composer__modes" role="group" aria-label={t('game.choices')}>
            {(['do', 'say', 'think'] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={`composer__mode ${mode === value ? 'is-active' : ''}`}
                aria-pressed={mode === value}
                onClick={() => setMode(value)}
              >
                {t(value === 'do' ? 'game.mode.do' : value === 'say' ? 'game.mode.say' : 'game.mode.think')}
              </button>
            ))}
            {mode !== 'do' ? (
              <span className="composer__modeHint">
                {t(mode === 'say' ? 'game.mode.sayHint' : 'game.mode.thinkHint')}
              </span>
            ) : null}
            {mode === 'say' ? (
              <select
                className="select select--compact"
                value={sayTarget}
                onChange={(event) => changeSayTarget(event.target.value)}
                title={t('game.sayTo')}
              >
                <option value="auto">{t('game.sayAuto')}</option>
                <option value="all">{t('game.sayAll')}</option>
                {state.npcs
                  .filter((npc) => npc.alive !== false)
                  .map((npc) => (
                    <option key={npc.name} value={npc.name}>
                      {npc.name}
                    </option>
                  ))}
              </select>
            ) : null}
          </div>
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
                event.stopPropagation()
                void act(composeAction(mode, draft, sayTarget, locale), draft)
              }
            }}
          />
          <div className="composer__foot">
            <div className="composer__tools">
              <span className="composer__hint">{t('game.continueHint')}</span>
              <span className="composer__meter" title={t('game.contextHint')}>
                {t('game.context')}: {contextTokens.toLocaleString()} / {contextWindow.toLocaleString()}
              </span>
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
              <label className="composer__temp" title={t('game.contextHint')}>
                <span>{t('game.temperature')}</span>
                <select
                  className="select select--compact"
                  value={temperature}
                  onChange={(event) => changeTemperature(Number(event.target.value))}
                >
                  {!TEMPERATURE_PRESETS.some((preset) => preset.value === temperature) ? (
                    <option value={temperature}>{temperature.toFixed(2)}</option>
                  ) : null}
                  {TEMPERATURE_PRESETS.map((preset) => (
                    <option key={preset.value} value={preset.value}>
                      {t(preset.label)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="checkbox checkbox--inline" title={t('game.reasoningHint')}>
                <input
                  type="checkbox"
                  checked={reasoning}
                  onChange={(event) => changeReasoning(event.target.checked)}
                />
                <span>{t('game.reasoning')}</span>
              </label>
            </div>
            <Button
              variant="ghost"
              type="button"
              icon="refresh"
              onClick={() => void regenerate()}
              disabled={pending !== null || regenerateBusy || turns.length === 0}
              title={t('game.regenerateHint')}
            >
              {regenerateBusy ? t('game.regenerating') : t('game.regenerate')}
            </Button>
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
        <Icon name={sidebarOpen ? 'chevron-right' : 'chevron-left'} size={16} />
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
          <BioBlock bio={character.profile} t={t} />
          <StatBar label={t('sidebar.hp')} value={character.hp} max={character.maxHp} tone="danger" />
          <StatBar
            label={t('sidebar.xp')}
            value={character.xp}
            max={xpToNext(character.level)}
            tone="accent"
          />
          {character.statPoints > 0 ? (
            <p className="character__points">
              {t('sidebar.pointsAvailable', { count: character.statPoints })}
            </p>
          ) : null}
          <h3 className="subhead">{t('sidebar.stats')}</h3>
          <dl className="attrs">
            {Object.entries(character.stats).map(([label, value]) => (
              <div key={label} className="attr">
                <dt>{label}</dt>
                <dd>
                  {value}
                  {character.statPoints > 0 ? (
                    <button
                      type="button"
                      className="attr__plus"
                      title={t('sidebar.spendPoint')}
                      aria-label={`${t('sidebar.spendPoint')}: ${label}`}
                      disabled={pending !== null || value >= 30}
                      onClick={() => void raiseStat(label)}
                    >
                      +
                    </button>
                  ) : null}
                </dd>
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
                <li key={item.name} className="chip chip--item">
                  <span>{item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name}</span>
                  <button
                    type="button"
                    className="chip__drop"
                    title={t('game.dropItem')}
                    aria-label={`${t('game.dropItem')}: ${item.name}`}
                    disabled={pending !== null}
                    onClick={() => void dropItem(item.name)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title={t('sidebar.party')}
          collapsible
          storageKey="airpg.panel.party"
          defaultOpen
        >
          {party.length === 0 ? (
            <p className="hint">{t('sidebar.partyEmpty')}</p>
          ) : (
            <NpcList
              npcs={party}
              t={t}
              showStats
            />
          )}
        </Panel>

        {acquaintances.length > 0 ? (
          <Panel
            title={t('sidebar.npcs')}
            collapsible
            storageKey="airpg.panel.npcs"
            defaultOpen
          >
            <NpcList
              npcs={acquaintances.slice(-10)}
              t={t}
            />
          </Panel>
        ) : null}

        {dead.length > 0 ? (
          <Panel
            title={t('sidebar.dead')}
            collapsible
            storageKey="airpg.panel.dead"
            defaultOpen={false}
          >
            <NpcList npcs={dead} t={t} />
          </Panel>
        ) : null}

        {state.quests.length > 0 ? (
          <Panel
            title={t('sidebar.quests')}
            collapsible
            storageKey="airpg.panel.quests"
            defaultOpen
          >
            <QuestList quests={[...activeQuests, ...state.quests.filter((quest) => quest.status !== 'active')]} />
          </Panel>
        ) : null}

        <Panel
          title={t('sidebar.journal')}
          collapsible
          storageKey="airpg.panel.journal"
          defaultOpen
        >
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
          <Panel
            title={t('sidebar.flags')}
            collapsible
            storageKey="airpg.panel.flags"
            defaultOpen
          >
            <ul className="chips">
              {Object.entries(state.flags).map(([key, value]) => (
                <li key={key} className="chip" title={key}>
                  {key}: {String(value)}
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}

        {state.world ? (
          <Panel
            title={t('sidebar.world')}
            collapsible
            storageKey="airpg.panel.world"
            defaultOpen
          >
            <dl className="bio-grid">
              {WORLD_FIELDS.flatMap(([key, label]) => {
                const value = state.world?.[key]
                return value ? (
                  <div key={key} className="bio-grid__row">
                    <dt>{t(label)}</dt>
                    <dd>{value}</dd>
                  </div>
                ) : []
              })}
            </dl>
          </Panel>
        ) : null}
      </aside>
    </div>
  )
}
