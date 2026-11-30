import type { ChatMessage } from './chat'
import type { ToolDefinition } from './chat'
import type { GameState } from './types'

export interface PromptOptions {
  language?: string
  style?: string
  maxWords?: number
}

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

  return [
    `Ход: ${state.turn}`,
    `Место: ${state.location}`,
    `Персонаж: ${character.name}, уровень ${character.level}`,
    `Здоровье: ${character.hp}/${character.maxHp}`,
    `Характеристики: ${stats}`,
    `Инвентарь: ${inventory}`,
    facts ? `Известные факты:\n${facts}` : 'Известных фактов пока нет.',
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
  const toolNames = tools.map((tool) => tool.name).join(', ')

  return [
    'Ты — ведущий повествовательной ролевой игры. Ты пишешь одну сцену за ход.',
    `Язык повествования: ${language}. Стиль: ${style}.`,
    'Повествование — от второго лица («ты»), без списков и без мета-комментариев.',
    `Объём: ${maxWords} слов или меньше.`,
    '',
    'ПРАВИЛА МИРА:',
    '- Ты не придумываешь результаты проверок. Перед описанием рискованного действия вызови dice.roll и опиши уже полученный результат.',
    '- Ты не создаёшь и не теряешь предметы в прозе: получение — inventory.add, потеря — inventory.remove.',
    '- Урон и лечение применяй только через character.update. Никогда не пиши числа здоровья, «−3 hp», «10/18» в тексте.',
    '- Каждый ход ОБЯЗАН закончиться вызовом choices.offer с 3–4 конкретными вариантами действий. Ход без choices.offer считается ошибкой.',
    '- Важные имена, обещания и открытия сохраняй через facts.remember.',
    `Доступные инструменты: ${toolNames}.`,
    'Порядок работы: проверки и изменения (dice.roll, character.update, inventory.*) → проза → choices.offer.',
    'Не выводи вызовы инструментов, JSON и служебные пометки в тексте сцены — интерфейс покажет их отдельно.',
    'Не перечисляй варианты действий в прозе: их передаёт choices.offer.',
    'Если инструмент вернул ошибку — не повторяй его вслепую, а измени описание или аргументы.',
    '',
    'ПРИМЕР ХОДА:',
    'Игрок: «Перепрыгиваю расщелину».',
    'Ты: dice.roll({"stat":"Ловкость","dc":12,"reason":"перепрыгнуть расщелину"}) → инструмент вернул total 4, success false.',
    'Ты: character.update({"hpDelta":-4}) — если падение ранит персонажа.',
    'Ты (проза): «Ноги скользят по камню, ты срываешься вниз и всем весом впечатываешься в выступ. Рёбра отзываются болью».',
    'Ты: choices.offer({"options":[...4 варианта]}) — конец хода.',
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
