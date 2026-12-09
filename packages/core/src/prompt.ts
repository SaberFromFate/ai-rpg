import type { ChatMessage } from './chat'
import type { ToolDefinition } from './chat'
import type { CharacterBio, GameState } from './types'

export interface PromptOptions {
  language?: string
  style?: string
  maxWords?: number
}

function clockText(day: number, minute: number): string {
  return `день ${day}, ${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

const BIO_LABELS: Array<[keyof CharacterBio, string]> = [
  ['gender', 'пол'],
  ['race', 'раса'],
  ['className', 'класс'],
  ['age', 'возраст'],
  ['appearance', 'внешность'],
  ['personality', 'характер'],
  ['background', 'прошлое'],
  ['goal', 'цель'],
]

/** One-line structured biography for the prompt and the people panel. */
export function bioText(bio: CharacterBio | undefined): string {
  if (!bio) return ''
  const parts = BIO_LABELS.flatMap(([key, label]) => {
    const value = bio[key]
    return typeof value === 'string' && value.trim() ? [`${label}: ${value.trim()}`] : []
  })
  if (bio.traits?.length) parts.push(`особенности: ${bio.traits.join(', ')}`)
  if (bio.notes?.trim()) parts.push(`заметки: ${bio.notes.trim()}`)
  return parts.join('; ')
}

const QUEST_MARK: Record<string, string> = { active: '!', done: '✓', failed: '✗' }

/** Compact, human-readable snapshot injected into the system prompt. */
export function stateSummary(state: GameState): string {
  const character = state.character
  const stats = Object.entries(character.stats)
    .map(([name, value]) => `${name} ${value}`)
    .join(', ')
  const inventory = state.inventory.length
    ? state.inventory.map((item) => (item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name)).join(', ')
    : 'пусто'
  const facts = state.facts
    .slice(-8)
    .map((fact) => `— [${fact.kind}] ${fact.text}`)
    .join('\n')
  const npcs = state.npcs
    .filter((npc) => npc.alive !== false && !npc.party)
    .slice(-10)
    .map((npc) => {
      const details = [
        npc.role,
        npc.relationship,
        npc.attitude !== 0 ? `отношение ${npc.attitude > 0 ? '+' : ''}${npc.attitude}` : '',
        bioText(npc.profile),
      ]
        .filter(Boolean)
        .join(', ')
      return `— ${npc.name}${details ? ` (${details})` : ''}${npc.notes ? `: ${npc.notes}` : ''}`
    })
    .join('\n')
  const party = state.npcs
    .filter((npc) => npc.party && npc.alive !== false)
    .map((npc) => {
      const stats = npc.stats
        ? Object.entries(npc.stats)
            .map(([name, value]) => `${name} ${value}`)
            .join(', ')
        : ''
      const hp = npc.hp !== undefined && npc.maxHp !== undefined ? `HP ${npc.hp}/${npc.maxHp}` : ''
      const bio = bioText(npc.profile)
      const details = [npc.role, npc.relationship, hp, stats, bio].filter(Boolean).join(', ')
      return `— ${npc.name}${details ? ` (${details})` : ''}`
    })
    .join('\n')
  const dead = state.npcs
    .filter((npc) => npc.alive === false)
    .map((npc) => `— ${npc.name}${npc.role ? ` (${npc.role})` : ''}`)
    .join('\n')
  const quests = state.quests
    .slice(-8)
    .map((quest) => `— ${QUEST_MARK[quest.status] ?? '!'} ${quest.title}${quest.notes ? `: ${quest.notes}` : ''}`)
    .join('\n')
  const flags = Object.entries(state.flags)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(', ')

  return [
    `Ход: ${state.turn}`,
    `Место: ${state.location}`,
    `Время: ${clockText(state.clock.day, state.clock.minute)}`,
    `Персонаж: ${character.name}, уровень ${character.level}`,
    character.bio ? `О персонаже: ${character.bio}` : '',
    bioText(character.profile) ? `Досье персонажа: ${bioText(character.profile)}` : '',
    `Здоровье: ${character.hp}/${character.maxHp}`,
    `Характеристики: ${stats}`,
    `Инвентарь: ${inventory}`,
    party ? `Команда (в пати, видны статы):\n${party}` : 'Команда: пусто',
    npcs ? `Знакомые:\n${npcs}` : '',
    dead ? `Погибшие знакомые:\n${dead}` : '',
    quests ? `Задания (! в работе, ✓ выполнено, ✗ провалено):\n${quests}` : '',
    flags ? `Флаги мира: ${flags}` : '',
    facts ? `Известные факты:\n${facts}` : 'Известных фактов пока нет.',
  ]
    .filter((line) => line !== '')
    .join('\n')
}

function toolSignature(tool: ToolDefinition): string {
  const parameters = tool.parameters as {
    properties?: Record<string, { type?: string; items?: { type?: string } }>
    required?: string[]
  }
  const required = new Set(parameters.required ?? [])
  const fields = Object.entries(parameters.properties ?? {})
    .map(([name, spec]) => {
      const type =
        spec.type === 'array' && spec.items?.type
          ? `array<${spec.items.type}>`
          : (spec.type ?? 'value')
      return `${name}${required.has(name) ? '' : '?'}:${type}`
    })
    .join(', ')
  return `${tool.name}(${fields})`
}

/** Some GGUF chat templates ignore the native `tools` field. A compact text
 * registry lets those models call tools by writing a `<tool_call>` block. */
function toolProtocol(tools: ToolDefinition[]): string {
  return [
    'ФОРМАТ ВЫЗОВА ИНСТРУМЕНТА:',
    'Если движок не поддерживает нативные вызовы, вызови инструмент отдельным блоком:',
    '<tool_call>{"name":"dice.roll","arguments":{"stat":"Ловкость","dc":12}}</tool_call>',
    'Не встраивай этот блок в середину фразы и не пересказывай его в прозе.',
    'Инструменты:',
    ...tools.map((tool) => `- ${toolSignature(tool)}`),
  ].join('\n')
}

export function buildSystemPrompt(
  state: GameState,
  tools: ToolDefinition[],
  options: PromptOptions = {},
): string {
  const language = options.language ?? 'русском'
  const maxWords = options.maxWords ?? 300
  const style =
    options.style ??
    'живое тёмное фэнтези: плотная атмосферная проза, конкретные детали, вязкий ритм, без пафоса и без сухих пересказов'
  const names = new Set(tools.map((tool) => tool.name))
  const toolNames = tools.map((tool) => tool.name).join(', ')

  const rules = [
    names.has('dice.roll')
      ? '- ПРОВЕРКА ОБЯЗАТЕЛЬНА. Если исход действия не гарантирован — драка, лазание, прыжок, скрытность, взлом, убеждение, выживание, — сначала вызови dice.roll и только потом опиши уже полученный результат. Не описывай успех или провал до броска.'
      : '- Ты не описываешь броски и числа: проверки в этой истории не используются.',
    ...(names.has('npc.check')
      ? ['- Когда опасность или напряжение касается спутника или знакомого, его спасбросок бросай через npc.check по его характеристикам. Не решай за НПС, выдержит ли он, без броска.']
      : []),
    ...(names.has('inventory.add')
      ? ['- Ты не создаёшь и не теряешь предметы в прозе: получение — inventory.add, потеря — inventory.remove.']
      : []),
    ...(names.has('character.update')
      ? ['- Урон и лечение применяй только через character.update. Никогда не пиши числа здоровья, «−3 hp», «10/18» в тексте.']
      : []),
    ...(names.has('character.level_up')
      ? ['- Повышай уровень через character.level_up только после настоящей вехи: завершённой арки, трудной победы, важной клятвы. За один раз не больше одного уровня; характеристики расти в сторону, подсказанную биографией героя.']
      : []),
    ...(names.has('npc.update')
      ? ['- Встреченных персонажей, их отношение, связь с игроком, структурированное досье и статы сохраняй через npc.update. Погибших отмечай alive=false, спутников — party=true.']
      : []),
    ...(names.has('npc.relationship')
      ? ['- Родство и близость (друг, жена, любовница, бывший, наставник, враг) веди через npc.relationship; не выдумывай их в прозе без фиксации.']
      : []),
    ...(names.has('rest.take')
      ? ['- Отдых, сон или лечение в безопасном месте проводи через rest.take: он восстанавливает HP и снаряжение и двигает время.']
      : []),
    ...(names.has('quest.log') ? ['- Цели, обещания и тайны веди через quest.log; выполненные задания закрывай статусом done или failed.'] : []),
    ...(names.has('world.flag') ? ['- Необратимые изменения мира (дверь открыта, стража поднята, ритуал начат) отмечай через world.flag.'] : []),
    ...(names.has('world.advance_time') ? ['- Если сцена занимает заметное время (сон, дорога, ожидание), вызывай world.advance_time.'] : []),
    '- Каждый ход ОБЯЗАН закончиться вызовом choices.offer с 3–4 конкретными вариантами действий. Ход без choices.offer считается ошибкой.',
    '- Важные имена, обещания и открытия сохраняй через facts.remember.',
    '- Опирайся на досье и биографию персонажей: пол, раса, класс, прошлое, цели и особенности должны влиять на их речь, поступки и отношение к игроку.',
    '- Диалоги и монологи пиши объёмно и характерно: у каждого голоса свой словарь, ритм, паузы, оговорки и подтекст. Не ограничивайся одной репликой и не превращай разговор в обмен сухими сообщениями.',
    '- Сцена должна быть насыщенной: несколько абзацев, сенсорные детали (звук, свет, запах, текстура), микрожесты, внутренние реакции и последствия. Избегай пересказа и односложных описаний.',
    `Доступные инструменты: ${toolNames}.`,
    toolProtocol(tools),
    'Порядок работы: риск? → dice.roll / npc.check (СЛ 10 легко, 15 трудно, 20 почти невозможно) → другие изменения → проза → choices.offer.',
    'Пиши прозу один раз — в последнем сообщении вместе с choices.offer. В сообщениях с бросками и изменениями прозы быть не должно.',
    'Не выводи вызовы инструментов, JSON и служебные пометки в тексте сцены — интерфейс покажет их отдельно.',
    'Не перечисляй варианты действий в прозе: их передаёт choices.offer.',
    'Если инструмент вернул ошибку — не повторяй его вслепую, а измени описание или аргументы.',
  ]

  return [
    'Ты — ведущий повествовательной ролевой игры. Ты пишешь одну сцену за ход.',
    `Язык повествования: ${language}. Стиль: ${style}.`,
    'Повествование — от второго лица («ты»), без списков и без мета-комментариев.',
    `Объём: ${maxWords} слов или меньше.`,
    '',
    'ПРАВИЛА МИРА:',
    ...rules,
    '',
    'ПРИМЕР ХОДА:',
    'Игрок: «Перепрыгиваю расщелину».',
    'Ты: <tool_call>{"name":"dice.roll","arguments":{"stat":"Ловкость","dc":12,"reason":"перепрыгнуть расщелину"}}</tool_call> → инструмент вернул total 4, success false.',
    'Ты: <tool_call>{"name":"character.update","arguments":{"hpDelta":-4}}</tool_call> — если падение ранит персонажа.',
    'Ты (проза): «Ноги скользят по камню, ты срываешься вниз и всем весом впечатываешься в выступ. Рёбра отзываются болью».',
    'Ты: <tool_call>{"name":"choices.offer","arguments":{"options":[{"text":"..."},{"text":"..."},{"text":"..."}]}}</tool_call> — конец хода.',
    '',
    'СОСТОЯНИЕ ИГРЫ:',
    stateSummary(state),
  ].join('\n')
}

/** Assembles everything sent to the model for one turn. */
export function buildMessages(
  systemPrompt: string,
  history: ChatMessage[],
  playerAction: string,
): ChatMessage[] {
  return [{ role: 'system', content: systemPrompt }, ...history, { role: 'user', content: playerAction }]
}
