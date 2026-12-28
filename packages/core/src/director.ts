import type {
  ChatClient,
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ToolContext,
  ToolDefinition,
  ToolInvocation,
  TurnResult,
  TurnStatus,
} from './chat'
import {
  dialogueSystemPrompt,
  directorSystemPrompt,
  storySystemPrompt,
  type RolePromptOptions,
} from './directorPrompt'
import { awardExperience, autoSpendNpcPoints, XP_AWARD } from './progression'
import { bioText, stateSummary } from './prompt'
import { reconcileState } from './reconcile'
import { foreignWords, sanitizeNarration } from './sanitize'
import { executeTool, selectDirectorTools, toolSpecs } from './tools'
import { cloneState, DEFAULT_MODULES, sameNpcName, type GameState, type NpcState, type ToolCall } from './types'

/**
 * Director engine.
 *
 * One model plays every role, but each role is a separate call with its own
 * instructions. The turn is a loop owned by the director: on every step it
 * sees the state, the recent history and the chronicle of what already happened
 * in this turn, and picks exactly one command:
 *
 *   - story.write / dialogue.write — carried out by a focused writer call
 *     (same model, text-only prompt);
 *   - dice.roll, npc.check, state tools — executed by code, as before;
 *   - choices.offer — ends the turn.
 *
 * Nothing prescribes the order or the number of steps: a turn can start with a
 * check, with a spoken line, with prose, or end immediately. The loop only
 * enforces safety limits and a guaranteed finish with choices.
 */

const STORY_TOOL = 'story.write'
const DIALOGUE_TOOL = 'dialogue.write'
const WRITER_TOOLS = new Set([STORY_TOOL, DIALOGUE_TOOL])

const DIRECTOR_MAX_TOKENS = 900
/**
 * Writers get the provider budget instead of a small fixed cap: reasoning
 * models (GLM, Qwen, DeepSeek) spend part of the answer on hidden thoughts,
 * and a 600-token cap cuts the prose mid-word. A cut answer is retried once
 * with double the budget and discarded if it is cut again.
 */
const WRITER_MAX_TOKENS = 2048
const WRITER_MIN_TOKENS = 1024
const WRITER_MAX_TOKENS_CAP = 8192
const WRITER_ATTEMPTS = 2
const FORCED_CHOICES_MAX_TOKENS = 500
const DIRECTOR_TEMPERATURE_CAP = 0.45
const DEFAULT_MAX_STEPS = 12
const DEFAULT_MAX_WRITES = 6
/** A longer run of text pieces without any other step means the turn is stalling. */
const MAX_CONSECUTIVE_WRITES = 3
/** Consecutive director steps where every call failed: stop burning model calls. */
const MAX_DEAD_STEPS = 3

const DIRECTOR_RETRY =
  'Ты ответил текстом, а не шагом. Текст режиссёра игроку не показывается. ' +
  'Вызови ровно один инструмент — story.write, dialogue.write, инструмент состояния или choices.offer — и ничего не пиши.'

const FORCED_CHOICES_MESSAGE =
  'Ход ещё не завершён: вариантов действий нет. Заверши ход прямо сейчас — вызови choices.offer ' +
  'с 3–4 конкретными вариантами, вытекающими из уже написанной сцены. Новый текст не пиши.'

export interface DirectorOptions {
  client: ChatClient
  state: GameState
  /** Prior turns as chat messages (oldest first, already capped by the caller). */
  history: ChatMessage[]
  playerAction: string
  /** Book excerpt / premise the scene must respect. */
  context?: string
  language?: 'ru' | 'en'
  style?: string
  /** Tools the director may call; defaults to state tools + the two writers. */
  tools?: ToolDefinition[]
  maxSteps?: number
  /** Maximum story/dialogue pieces per turn. */
  maxWrites?: number
  /** Provider creativity, used for story and dialogue writers. */
  temperature?: number
  /** Provider token limit; writers never get a smaller budget than this. */
  maxTokens?: number
  rng?: () => number
  /** A tool step finished (dice, state change, writer commission). */
  onTool?: (invocation: ToolInvocation) => void
  /** Every director decision and every written piece, for debugging. */
  onStep?: (step: DirectorStep) => void
  /** A new writer starts: streamed drafts must continue in a new paragraph. */
  onSegment?: () => void
  /**
   * Drops the streamed draft of the current piece. With `keep` the pending
   * text is set to the already accepted pieces; without it the draft is
   * cleared completely (used when the turn falls back to plain narration).
   */
  onStreamReset?: (keep?: string) => void
  /** Live phase label for the UI. */
  onStatus?: (status: TurnStatus) => void
  /** Send a forced choices.offer when the turn ends without choices (default on). */
  nudge?: boolean
  /** Run the post-turn state audit (default on). */
  reconcile?: boolean
}

export type DirectorStep =
  | { kind: 'director'; step: number; command: string; arguments: string; text?: string }
  | { kind: 'writer'; step: number; tool: string; brief: string; text: string }
  | { kind: 'tool'; step: number; name: string; ok: boolean }

type ChronicleEntry =
  | { kind: 'story'; text: string }
  | { kind: 'dialogue'; text: string }
  | { kind: 'event'; text: string }

interface Labels {
  story: string
  dialogue: string
  roll: string
  check: string
  change: string
  error: string
  success: string
  failure: string
  empty: string
}

const LABELS: Record<'ru' | 'en', Labels> = {
  ru: {
    story: 'проза',
    dialogue: 'диалог',
    roll: 'бросок',
    check: 'проверка',
    change: 'изменение',
    error: 'ошибка',
    success: 'УСПЕХ',
    failure: 'ПРОВАЛ',
    empty: 'пока пусто — ты делаешь первый шаг.',
  },
  en: {
    story: 'prose',
    dialogue: 'dialogue',
    roll: 'roll',
    check: 'check',
    change: 'change',
    error: 'error',
    success: 'SUCCESS',
    failure: 'FAILURE',
    empty: 'empty so far — you are making the first step.',
  },
}

function isCancellation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /отмен|cancel|abort/i.test(message)
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

function parseCallArgs(call: ToolCall): Record<string, unknown> | string {
  try {
    const parsed = call.arguments?.trim() ? JSON.parse(call.arguments) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return 'Аргументы должны быть JSON-объектом'
    }
    return parsed as Record<string, unknown>
  } catch (error) {
    return `Не удалось разобрать аргументы: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** JSON with sorted keys, so `{a:1,b:2}` and `{b:2,a:1}` count as the same call. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function callKey(call: ToolCall): string {
  try {
    const parsed = call.arguments?.trim() ? JSON.parse(call.arguments) : {}
    return `${call.name}|${stableStringify(parsed)}`
  } catch {
    return `${call.name}|${call.arguments.trim()}`
  }
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

/** Latin words that belong to the game state (names, places, items) and must not be flagged. */
function allowedLatinNames(state: GameState): string[] {
  const words = new Set<string>()
  const add = (value?: string | null) => {
    if (!value) return
    for (const match of value.matchAll(/[A-Za-z][A-Za-z'-]{2,}/g)) words.add(match[0].toLowerCase())
  }
  add(state.character.name)
  add(state.character.profile?.className)
  for (const npc of state.npcs) {
    add(npc.name)
    for (const alias of npc.aliases ?? []) add(alias)
  }
  add(state.location)
  add(state.world?.name)
  for (const item of state.inventory) add(item.name)
  return [...words]
}

function eventText(invocation: ToolInvocation, labels: Labels): string {
  if (invocation.ok && (invocation.name === 'dice.roll' || invocation.name === 'npc.check')) {
    const result = (invocation.result ?? {}) as Record<string, unknown>
    if (typeof result.total === 'number') {
      const modifier = typeof result.modifier === 'number' ? result.modifier : 0
      const who = typeof result.name === 'string' ? `${result.name}: ` : ''
      return (
        `[${invocation.name === 'npc.check' ? labels.check : labels.roll}] ` +
        `${who}d20 ${String(result.d20)} ${modifier >= 0 ? '+' : ''}${modifier} = ${result.total}` +
        ` против ${String(result.dc)} — ${result.success ? labels.success : labels.failure}` +
        ` (${invocation.name} ${invocation.arguments})`
      )
    }
  }
  if (!invocation.ok) {
    return `[${labels.error}] ${invocation.name}(${invocation.arguments}) → ${invocation.error ?? 'неизвестная ошибка'}`
  }
  let payload = ''
  try {
    payload = JSON.stringify(invocation.result)
  } catch {
    payload = String(invocation.result)
  }
  if (payload.length > 600) payload = `${payload.slice(0, 600)}…`
  return `[${labels.change}] ${invocation.name}(${invocation.arguments}) → ${payload}`
}

function renderChronicle(entries: ChronicleEntry[], language: 'ru' | 'en'): string {
  const labels = LABELS[language]
  if (entries.length === 0) return labels.empty
  return entries
    .map((entry) => {
      if (entry.kind === 'story') return `[${labels.story}]\n${entry.text}`
      if (entry.kind === 'dialogue') return `[${labels.dialogue}]\n${entry.text}`
      return entry.text
    })
    .join('\n\n')
}

function npcCardText(npc: NpcState): string {
  const details = [
    npc.role,
    npc.relationship ? `связь с игроком: ${npc.relationship}` : '',
    npc.attitude ? `расположение ${npc.attitude > 0 ? '+' : ''}${npc.attitude}` : '',
    npc.party ? 'в команде' : '',
    npc.alive === false ? 'погиб' : '',
    npc.aliases?.length ? `известен как ${npc.aliases.join(', ')}` : '',
    bioText(npc.profile),
    npc.notes ? `заметки: ${npc.notes}` : '',
  ]
    .filter(Boolean)
    .join('; ')
  return `${npc.name}${details ? `: ${details}` : ''}`
}

function participantCards(state: GameState, participants: string[]): string {
  const playerKey = state.character.name.trim().toLowerCase()
  const lines: string[] = []
  for (const rawName of participants) {
    const name = rawName.trim()
    if (!name) continue
    const key = name.toLowerCase()
    if (key === playerKey || key === 'игрок' || key === 'player' || key === 'you') {
      lines.push(`— ${name}: это игрок; его реплика уже передана в действии игрока, не переписывай её.`)
      continue
    }
    const npc = state.npcs.find((item) => sameNpcName(item, name))
    if (!npc) {
      lines.push(`— ${name}: карточки нет; не выдумывай новых собеседников и фактов о нём.`)
      continue
    }
    lines.push(`— ${npcCardText(npc)}`)
  }
  return lines.join('\n')
}

interface Progress {
  stories: number
  dialogues: number
  rolls: number
  changes: number
}

function progressLine(progress: Progress, language: 'ru' | 'en'): string {
  if (language === 'en') {
    return (
      `Done this turn: prose ×${progress.stories}, dialogue ×${progress.dialogues}, ` +
      `rolls ×${progress.rolls}, state changes ×${progress.changes}.`
    )
  }
  return (
    `Сделано в этом ходе: проза ×${progress.stories}, диалог ×${progress.dialogues}, ` +
    `броски ×${progress.rolls}, изменения состояния ×${progress.changes}.`
  )
}

function directorMessages(input: {
  state: GameState
  history: ChatMessage[]
  playerAction: string
  context?: string
  chronicle: string
  progress: Progress
  role: RolePromptOptions
}): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: directorSystemPrompt(input.role) }]
  if (input.context) {
    messages.push({ role: 'system', content: `ИСТОЧНИК / КОНТЕКСТ СЦЕНЫ (канон):\n\n${input.context}` })
  }
  messages.push(...input.history)
  messages.push({
    role: 'user',
    content: [
      `ДЕЙСТВИЕ ИГРОКА: «${input.playerAction}»`,
      '',
      'ХРОНИКА ЭТОГО ХОДА (что уже произошло, по порядку):',
      input.chronicle,
      '',
      progressLine(input.progress, input.role.language ?? 'ru'),
      '',
      'СОСТОЯНИЕ ИГРЫ:',
      stateSummary(input.state),
      '',
      'Выбери следующий шаг и вызови ровно один инструмент.',
    ].join('\n'),
  })
  return messages
}

function storyTask(state: GameState, playerAction: string, chronicle: string, brief: string): string {
  return [
    `ДЕЙСТВИЕ ИГРОКА: «${playerAction}»`,
    '',
    'ХРОНИКА ЭТОГО ХОДА (что уже написано и произошло, по порядку):',
    chronicle,
    '',
    'ЗАКАЗ РЕЖИССЁРА — напиши следующий описательный кусок:',
    brief,
    '',
    'СОСТОЯНИЕ ИГРЫ:',
    stateSummary(state),
    '',
    'Напиши только текст этого куска. Не повторяй уже написанное.',
  ].join('\n')
}

function dialogueTask(
  state: GameState,
  playerAction: string,
  chronicle: string,
  brief: { participants: string[]; purpose: string; tone?: string },
): string {
  return [
    `ДЕЙСТВИЕ ИГРОКА: «${playerAction}»`,
    '',
    'ХРОНИКА ЭТОГО ХОДА (что уже написано и произошло, по порядку):',
    chronicle,
    '',
    'ЗАКАЗ РЕЖИССЁРА — напиши реплики:',
    `Говорят: ${brief.participants.join(', ')}`,
    `Что должны сделать реплики: ${brief.purpose}`,
    ...(brief.tone ? [`Тон: ${brief.tone}`] : []),
    '',
    'КАРТОЧКИ УЧАСТНИКОВ:',
    participantCards(state, brief.participants) || '— карточек нет; опирайся на состояние игры ниже.',
    '',
    'СОСТОЯНИЕ ИГРЫ:',
    stateSummary(state),
    '',
    'Напиши только реплики по заказу (обычно 1–4 реплики на говорящего).',
  ].join('\n')
}

function writerMessages(
  system: string,
  context: string | undefined,
  history: ChatMessage[],
  task: string,
): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: system }]
  if (context) messages.push({ role: 'system', content: `ИСТОЧНИК / КОНТЕКСТ СЦЕНЫ (канон):\n\n${context}` })
  messages.push(...history, { role: 'user', content: task })
  return messages
}

/** One director decision: a forced single tool call, with a text-only retry. */
async function askDirector(
  client: ChatClient,
  messages: ChatMessage[],
  tools: ToolDefinition[],
  temperature: number,
): Promise<ChatResponse> {
  const send = async (withChoice: boolean): Promise<ChatResponse> => {
    const request: ChatRequest = {
      messages,
      tools: toolSpecs(tools),
      temperature,
      maxTokens: DIRECTOR_MAX_TOKENS,
      stream: false,
    }
    if (withChoice) request.toolChoice = 'required'
    try {
      return await client.chat(request)
    } catch (error) {
      // Some OpenAI-compatible servers reject a forced tool_choice: retry on auto.
      if (!withChoice || isCancellation(error)) throw error
      delete request.toolChoice
      return await client.chat(request)
    }
  }

  let response = await send(true)
  if (response.toolCalls.length === 0) {
    // The model answered with text instead of a step. Director text is never
    // shown to the player; ask once more, showing it what went wrong.
    const retry: ChatMessage[] = [
      ...messages,
      { role: 'assistant', content: response.text?.trim() || '…' },
      { role: 'user', content: DIRECTOR_RETRY },
    ]
    const request: ChatRequest = {
      messages: retry,
      tools: toolSpecs(tools),
      temperature,
      maxTokens: DIRECTOR_MAX_TOKENS,
      stream: false,
      toolChoice: 'required',
    }
    try {
      response = await client.chat(request)
    } catch (error) {
      if (isCancellation(error)) throw error
      response = await client.chat({ ...request, toolChoice: undefined })
    }
  }
  return response
}

interface WriterSettings {
  temperature: number | undefined
  /** Token budget of the first attempt. */
  maxTokens: number
  language: 'ru' | 'en'
  kind: 'story' | 'dialogue'
  /** Latin words from the state that are legitimate in a Russian text. */
  allowedLatin: string[]
  /** Remove the streamed draft of the current piece, keeping accepted pieces. */
  resetDraft: () => void
  /** Start a new paragraph in the streamed pending text. */
  beginSegment: () => void
}

interface WriterOutcome {
  text: string
  finishReason: string | null
  attempts: number
  truncated: boolean
  error?: string
}

/**
 * Text-only writer call with a quality gate.
 *
 * Attempt 1 uses the provider budget. A `length` finish means the model ran
 * out of tokens (usually inside hidden reasoning) and the piece is cut
 * mid-word: the streamed draft is rolled back, the budget is doubled and the
 * same commission is repeated once. An empty answer or Latin words in a
 * Russian text get one corrective retry. Whatever still fails is discarded and
 * returned to the director as a step error — nothing half-written is appended.
 */
async function askWriter(
  client: ChatClient,
  messages: ChatMessage[],
  settings: WriterSettings,
): Promise<WriterOutcome> {
  let budget = settings.maxTokens
  let note: string | undefined
  let finishReason: string | null = null
  let truncated = false
  let foreign: string[] = []

  for (let attempt = 1; attempt <= WRITER_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      settings.resetDraft()
      settings.beginSegment()
    }
    const request: ChatRequest = {
      messages: note ? [...messages, { role: 'user', content: note }] : messages,
      tools: [],
      temperature: settings.temperature,
      maxTokens: budget,
      stream: true,
    }
    const response = await client.chat(request)
    finishReason = response.finishReason
    const text = sanitizeNarration(response.text ?? '', { dialogueOnly: settings.kind === 'dialogue' })
    // A cut answer is either flagged by the provider or ends mid-sentence:
    // book prose always closes with terminal punctuation or a closing quote.
    const endsWhole = /[.!?…»"')]\s*$/.test(text)
    truncated = response.finishReason === 'length' || (text.length > 0 && !endsWhole)

    if (truncated) {
      budget = Math.min(budget * 2, WRITER_MAX_TOKENS_CAP)
      note =
        'Предыдущий ответ оборвался на середине (нет законченного конца). Напиши этот же кусок заново — ' +
        'целиком, законченно и короче, без повтора начала и без черновика.'
      continue
    }
    if (!text) {
      note = 'Ответ пришёл пустым. Напиши кусок заново по тому же заказу — одним окончательным вариантом.'
      continue
    }
    if (settings.language === 'ru') {
      const leaked = foreignWords(text, settings.allowedLatin)
      if (leaked.length > 0) {
        foreign = leaked
        note =
          `В тексте остались английские слова: ${leaked.slice(0, 5).join(', ')}. ` +
          'Перепиши кусок целиком только по-русски, без английских слов и латиницы, сохранив смысл и структуру.'
        continue
      }
    }

    return { text, finishReason, attempts: attempt, truncated: false }
  }

  // Nothing was accepted: remove the last streamed draft from the screen.
  settings.resetDraft()
  const missing =
    settings.kind === 'story'
      ? 'Прозаик ничего не написал. Попробуй другой шаг или другой brief.'
      : 'Диалогист ничего не написал. Попробуй другой шаг или другой заказ.'
  const error = truncated
    ? `Текст оборвался по лимиту длины даже с увеличенным бюджетом (${budget} токенов). Кусок отброшен — закажи более короткий новый brief с нового места или другой шаг.`
    : foreign.length > 0
      ? `В тексте остались английские слова (${foreign.slice(0, 5).join(', ')}). Кусок отброшен — переформулируй заказ по-русски.`
      : missing
  return { text: '', finishReason, attempts: WRITER_ATTEMPTS, truncated, error }
}

/**
 * Runs one turn as a chain of director decisions. The sequence of steps is
 * decided by the model at runtime; the code only dispatches commands, keeps
 * the chronicle and enforces limits.
 */
export async function runDirectorTurn(options: DirectorOptions): Promise<TurnResult> {
  const tools = options.tools ?? selectDirectorTools(DEFAULT_MODULES)
  const language: 'ru' | 'en' = options.language === 'en' ? 'en' : 'ru'
  const labels = LABELS[language]
  const offerTools = tools.filter((tool) => tool.name === 'choices.offer')
  const maxSteps = Math.max(1, options.maxSteps ?? DEFAULT_MAX_STEPS)
  const maxWrites = Math.max(1, options.maxWrites ?? DEFAULT_MAX_WRITES)
  const rng = options.rng ?? (() => Math.random())
  const canon = options.context?.trim()
  const directorTemperature = Math.min(options.temperature ?? DIRECTOR_TEMPERATURE_CAP, DIRECTOR_TEMPERATURE_CAP)
  const writerBudget = Math.min(
    WRITER_MAX_TOKENS_CAP,
    Math.max(WRITER_MIN_TOKENS, Math.round(options.maxTokens ?? WRITER_MAX_TOKENS)),
  )

  const previousState = cloneState(options.state)
  const state = cloneState(options.state)
  const context: ToolContext = { state, rng, choices: [] }
  const chronicle: ChronicleEntry[] = []
  const invocations: ToolInvocation[] = []
  const written: string[] = []
  let stories = 0
  let dialogues = 0
  let rolls = 0
  let changes = 0
  let consecutiveWrites = 0
  let deadSteps = 0
  let halt = false
  let rounds = 0
  // Every call attempted in this turn: a fresh director context makes weak models
  // repeat themselves, and a repeated dice.roll would even farm XP.
  const attempted = new Set<string>()
  let endedBy: TurnResult['endedBy'] = 'max-rounds'
  const progress = (): Progress => ({ stories, dialogues, rolls, changes })

  const roleOptions: RolePromptOptions = { language, style: options.style, hasContext: Boolean(canon) }

  const remember = (invocation: ToolInvocation, step: number) => {
    invocations.push(invocation)
    if (invocation.ok) {
      if (invocation.name === 'dice.roll' || invocation.name === 'npc.check') rolls += 1
      else if (invocation.name !== 'choices.offer' && !WRITER_TOOLS.has(invocation.name)) changes += 1
      // Any real event between text pieces starts a new run of writing.
      if (!WRITER_TOOLS.has(invocation.name) && invocation.name !== 'choices.offer') consecutiveWrites = 0
    }
    options.onTool?.(invocation)
    chronicle.push({ kind: 'event', text: eventText(invocation, labels) })
    options.onStep?.({ kind: 'tool', step, name: invocation.name, ok: invocation.ok })
  }

  const failWriter = (
    call: ToolCall,
    step: number,
    error: string,
    details?: { finishReason: string | null; attempts: number; truncated: boolean },
  ) => {
    remember(
      {
        round: step,
        callId: call.id,
        name: call.name,
        arguments: call.arguments,
        ok: false,
        error,
        ...(details ? { result: details } : {}),
      },
      step,
    )
  }

  /** Roll the streamed pending text back to the pieces already accepted this turn. */
  const resetDraft = () => options.onStreamReset?.(written.join('\n\n'))
  const beginSegment = () => options.onSegment?.()

  const runStory = async (call: ToolCall, args: Record<string, unknown>, step: number) => {
    const brief = nonEmptyString(args.brief)
    if (!brief) {
      failWriter(call, step, 'Не указан brief — что должна описать проза')
      return
    }
    if (stories + dialogues >= maxWrites) {
      failWriter(call, step, `Лимит текстовых кусков на ход исчерпан (${maxWrites}) — переходи к choices.offer`)
      halt = true
      return
    }
    if (consecutiveWrites >= MAX_CONSECUTIVE_WRITES) {
      failWriter(
        call,
        step,
        `Подряд написано уже ${MAX_CONSECUTIVE_WRITES} куска — не заказывай следующий текст, выбери другой шаг или choices.offer`,
      )
      halt = true
      return
    }
    options.onSegment?.()
    options.onStatus?.('story')
    const outcome = await askWriter(
      options.client,
      writerMessages(
        storySystemPrompt(roleOptions),
        canon,
        options.history,
        storyTask(state, options.playerAction, renderChronicle(chronicle, language), brief),
      ),
      {
        temperature: options.temperature,
        maxTokens: writerBudget,
        language,
        kind: 'story',
        allowedLatin: allowedLatinNames(state),
        resetDraft,
        beginSegment,
      },
    )
    if (!outcome.text) {
      failWriter(call, step, outcome.error ?? 'Прозаик ничего не написал. Попробуй другой шаг или другой brief.', {
        finishReason: outcome.finishReason,
        attempts: outcome.attempts,
        truncated: outcome.truncated,
      })
      return
    }
    stories += 1
    consecutiveWrites += 1
    const invocation: ToolInvocation = {
      round: step,
      callId: call.id,
      name: STORY_TOOL,
      arguments: call.arguments,
      ok: true,
      result: {
        accepted: true,
        words: countWords(outcome.text),
        finishReason: outcome.finishReason,
        attempts: outcome.attempts,
      },
    }
    invocations.push(invocation)
    options.onTool?.(invocation)
    chronicle.push({ kind: 'story', text: outcome.text })
    written.push(outcome.text)
    options.onStep?.({ kind: 'writer', step, tool: STORY_TOOL, brief, text: outcome.text })
  }

  const runDialogue = async (call: ToolCall, args: Record<string, unknown>, step: number) => {
    const participantsRaw = Array.isArray(args.participants) ? args.participants : []
    const participants = participantsRaw
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim())
      .slice(0, 6)
    const purpose = nonEmptyString(args.purpose)
    if (participants.length === 0) {
      failWriter(call, step, 'Не указаны участники диалога (participants)')
      return
    }
    if (!purpose) {
      failWriter(call, step, 'Не указано, что должны сделать реплики (purpose)')
      return
    }
    if (stories + dialogues >= maxWrites) {
      failWriter(call, step, `Лимит текстовых кусков на ход исчерпан (${maxWrites}) — переходи к choices.offer`)
      halt = true
      return
    }
    if (consecutiveWrites >= MAX_CONSECUTIVE_WRITES) {
      failWriter(
        call,
        step,
        `Подряд написано уже ${MAX_CONSECUTIVE_WRITES} куска — не заказывай следующий текст, выбери другой шаг или choices.offer`,
      )
      halt = true
      return
    }
    const tone = nonEmptyString(args.tone)
    options.onSegment?.()
    options.onStatus?.('dialogue')
    const outcome = await askWriter(
      options.client,
      writerMessages(
        dialogueSystemPrompt(roleOptions),
        canon,
        options.history,
        dialogueTask(state, options.playerAction, renderChronicle(chronicle, language), {
          participants,
          purpose,
          tone,
        }),
      ),
      {
        temperature: options.temperature,
        maxTokens: writerBudget,
        language,
        kind: 'dialogue',
        allowedLatin: allowedLatinNames(state),
        resetDraft,
        beginSegment,
      },
    )
    if (!outcome.text) {
      failWriter(call, step, outcome.error ?? 'Диалогист ничего не написал. Попробуй другой шаг или другой заказ.', {
        finishReason: outcome.finishReason,
        attempts: outcome.attempts,
        truncated: outcome.truncated,
      })
      return
    }
    dialogues += 1
    consecutiveWrites += 1
    const invocation: ToolInvocation = {
      round: step,
      callId: call.id,
      name: DIALOGUE_TOOL,
      arguments: call.arguments,
      ok: true,
      result: {
        accepted: true,
        words: countWords(outcome.text),
        finishReason: outcome.finishReason,
        attempts: outcome.attempts,
      },
    }
    invocations.push(invocation)
    options.onTool?.(invocation)
    chronicle.push({ kind: 'dialogue', text: outcome.text })
    written.push(outcome.text)
    options.onStep?.({
      kind: 'writer',
      step,
      tool: DIALOGUE_TOOL,
      brief: `${participants.join(', ')} — ${purpose}${tone ? ` (${tone})` : ''}`,
      text: outcome.text,
    })
  }

  for (let step = 1; step <= maxSteps; step += 1) {
    rounds = step
    options.onStatus?.('directing')
    const messages = directorMessages({
      state,
      history: options.history,
      playerAction: options.playerAction,
      context: canon,
      chronicle: renderChronicle(chronicle, language),
      progress: progress(),
      role: roleOptions,
    })
    const response = await askDirector(options.client, messages, tools, directorTemperature)

    if (response.toolCalls.length === 0) {
      // Even after the retry the director only wrote text. Its text is not a
      // scene: stop deciding and force the choices below.
      options.onStep?.({
        kind: 'director',
        step,
        command: '',
        arguments: '',
        ...(response.text.trim() ? { text: response.text.trim().slice(0, 300) } : {}),
      })
      endedBy = 'no-tools'
      break
    }

    const before = invocations.length
    for (const call of response.toolCalls) {
      if (context.choices.length > 0) break
      options.onStep?.({ kind: 'director', step, command: call.name, arguments: call.arguments })

      const key = callKey(call)
      if (attempted.has(key)) {
        const error = `Такой вызов уже был в этом ходе (${call.name}) — не повторяй его; используй результат из хроники, выбери другой шаг или choices.offer.`
        if (call.name === STORY_TOOL || call.name === DIALOGUE_TOOL) {
          failWriter(call, step, error)
        } else {
          remember(
            { round: step, callId: call.id, name: call.name, arguments: call.arguments, ok: false, error },
            step,
          )
        }
        continue
      }
      attempted.add(key)

      if (call.name === STORY_TOOL || call.name === DIALOGUE_TOOL) {
        const args = parseCallArgs(call)
        if (typeof args === 'string') {
          failWriter(call, step, args)
        } else if (call.name === STORY_TOOL) {
          await runStory(call, args, step)
        } else {
          await runDialogue(call, args, step)
        }
        if (halt) break
        continue
      }
      const invocation = executeTool(tools, call, context, step)
      remember(invocation, step)
      if (invocation.name === 'choices.offer' && invocation.ok && context.choices.length > 0) break
    }

    // A step is "dead" when nothing succeeded: three in a row means the director is stuck.
    const stepSucceeded = invocations
      .slice(before)
      .some((invocation) => invocation.ok && invocation.name !== 'choices.offer')
    deadSteps = stepSucceeded ? 0 : deadSteps + 1

    if (context.choices.length > 0) {
      endedBy = 'choices'
      break
    }
    if (halt || deadSteps >= MAX_DEAD_STEPS) break
  }

  // Dead-end guard: a turn must offer something to do next.
  if (context.choices.length === 0 && offerTools.length > 0 && options.nudge !== false) {
    rounds += 1
    options.onStatus?.('choices')
    const messages = directorMessages({
      state,
      history: options.history,
      playerAction: options.playerAction,
      context: canon,
      chronicle: renderChronicle(chronicle, language),
      progress: progress(),
      role: roleOptions,
    })
    const request: ChatRequest = {
      messages: [...messages, { role: 'user', content: FORCED_CHOICES_MESSAGE }],
      tools: toolSpecs(offerTools),
      temperature: 0.2,
      maxTokens: FORCED_CHOICES_MAX_TOKENS,
      stream: false,
    }
    let response: ChatResponse
    try {
      // Naming the tool is stricter than `required` and works with llama.cpp.
      response = await options.client.chat({ ...request, toolChoice: { name: 'choices.offer' } })
    } catch (error) {
      if (isCancellation(error)) throw error
      response = await options.client.chat(request)
    }
    for (const call of response.toolCalls) {
      const invocation = executeTool(offerTools, call, context, rounds)
      remember(invocation, rounds)
      if (invocation.ok && context.choices.length > 0) {
        endedBy = 'choices'
        break
      }
    }
  }

  state.turn += 1
  awardExperience(state, XP_AWARD.turn)

  const narrationText = sanitizeNarration(written.join('\n\n'))
  const warnings: string[] = []

  if (options.reconcile !== false && narrationText) {
    options.onStatus?.('audit')
    try {
      const applied = new Set(
        invocations
          .filter((invocation) => invocation.ok && !WRITER_TOOLS.has(invocation.name))
          .map((invocation) => `${invocation.name}|${invocation.arguments}`),
      )
      const usedTools = new Set(
        invocations.filter((invocation) => invocation.ok && !WRITER_TOOLS.has(invocation.name)).map((invocation) => invocation.name),
      )
      const skipTools = new Set<string>()
      if (usedTools.has('character.update')) skipTools.add('character.update')
      if (usedTools.has('rest.take')) skipTools.add('rest.take')
      const repairs = await reconcileState({
        client: options.client,
        state,
        narration: narrationText,
        skip: applied,
        skipTools,
      })
      if (repairs.length > 0) invocations.push(...repairs)
    } catch (error) {
      if (isCancellation(error)) throw error
      warnings.push(`Сверка состояния не удалась: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  autoSpendNpcPoints(state)
  if (/\b\d{1,3}\s*\/\s*\d{1,3}\b/.test(narrationText)) {
    warnings.push('В прозе указано здоровье — проверь, применён ли character.update.')
  }
  const used = new Set(
    invocations.filter((invocation) => invocation.ok && !WRITER_TOOLS.has(invocation.name)).map((invocation) => invocation.name),
  )
  if (/\b(потерян|потерял|выронил|разбит|разбился|сломан)\b/i.test(narrationText)) {
    if (!used.has('inventory.remove')) {
      warnings.push('Проза сообщает о потере или поломке предмета, но inventory.remove не вызывался.')
    }
  }

  const newMessages: ChatMessage[] = [{ role: 'user', content: options.playerAction }]
  if (narrationText) newMessages.push({ role: 'assistant', content: narrationText })

  return {
    narration: narrationText,
    choices: context.choices,
    invocations,
    previousState,
    state,
    messages: newMessages,
    rounds,
    endedBy,
    warnings,
  }
}