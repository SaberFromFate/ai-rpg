import type { ChatMessage } from './chat'
import type { ToolDefinition } from './chat'
import type { GameState } from './types'

export interface PromptOptions {
  language?: string
  style?: string
  maxWords?: number
}

function clockText(day: number, minute: number): string {
  return `день ${day}, ${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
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
    .slice(-8)
    .map((npc) => {
      const details = [npc.role, npc.attitude !== 0 ? `отношение ${npc.attitude > 0 ? '+' : ''}${npc.attitude}` : '']
        .filter(Boolean)
        .join(', ')
      return `— ${npc.name}${details ? ` (${details})` : ''}${npc.notes ? `: ${npc.notes}` : ''}`
    })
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
    `Здоровье: ${character.hp}/${character.maxHp}`,
    `Характеристики: ${stats}`,
    `Инвентарь: ${inventory}`,
    npcs ? `Знакомые:\n${npcs}` : '',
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
  const maxWords = options.maxWords ?? 180
  const style = options.style ?? 'мрачное тёмное фэнтези, плотная проза, без пафоса'
  const names = new Set(tools.map((tool) => tool.name))
  const toolNames = tools.map((tool) => tool.name).join(', ')

  const rules = [
    names.has('dice.roll')
      ? '- ПРОВЕРКА ОБЯЗАТЕЛЬНА. Если исход действия не гарантирован — драка, лазание, прыжок, скрытность, взлом, убеждение, выживание, — сначала вызови dice.roll и только потом опиши уже полученный результат. Не описывай успех или провал до броска.'
      : '- Ты не описываешь броски и числа: проверки в этой истории не используются.',
    ...(names.has('inventory.add')
      ? ['- Ты не создаёшь и не теряешь предметы в прозе: получение — inventory.add, потеря — inventory.remove.']
      : []),
    ...(names.has('character.update')
      ? ['- Урон и лечение применяй только через character.update. Никогда не пиши числа здоровья, «−3 hp», «10/18» в тексте.']
      : []),
    ...(names.has('npc.update') ? ['- Встреченных персонажей и их отношение к игроку сохраняй через npc.update.'] : []),
    ...(names.has('quest.log') ? ['- Цели, обещания и тайны веди через quest.log; выполненные задания закрывай статусом done или failed.'] : []),
    ...(names.has('world.flag') ? ['- Необратимые изменения мира (дверь открыта, стража поднята, ритуал начат) отмечай через world.flag.'] : []),
    ...(names.has('world.advance_time') ? ['- Если сцена занимает заметное время (сон, дорога, ожидание), вызывай world.advance_time.'] : []),
    '- Каждый ход ОБЯЗАН закончиться вызовом choices.offer с 3–4 конкретными вариантами действий. Ход без choices.offer считается ошибкой.',
    '- Важные имена, обещания и открытия сохраняй через facts.remember.',
    `Доступные инструменты: ${toolNames}.`,
    toolProtocol(tools),
    'Порядок работы: риск? → dice.roll (СЛ 10 легко, 15 трудно, 20 почти невозможно) → другие изменения → проза → choices.offer.',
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
