#!/usr/bin/env node
/**
 * Headless demo of the turn engine.
 *
 *   npm run mock:llm      # mock, http://127.0.0.1:4317/v1
 *   npm run engine:demo
 *
 * Against a real OpenAI-compatible server:
 *
 *   $env:MOCK_LLM='http://host:port/v1'
 *   $env:MOCK_MODEL='model-id'
 *   $env:DISABLE_THINKING='1'      # for Qwen3-style reasoning models
 *   $env:DEMO_LOG='C:\path\demo.log'
 *   npm run engine:demo
 *
 * It plays two turns and prints the tool calls, the narration and the state.
 *
 * By default the turns run on the director engine (director decides the steps,
 * focused writer calls answer prose/dialogue commissions). Set
 * DEMO_ENGINE=classic to run the previous single-prompt engine instead.
 */

import { writeFileSync } from 'node:fs'
import {
  createInitialState,
  runDirectorTurn,
  runTurn,
  type ChatClient,
  type ChatMessage,
  type ChatRequest,
  type ChatResponse,
  type DirectorStep,
  type ToolCall,
} from '../packages/core/src/index'

const ENGINE = process.env.DEMO_ENGINE === 'classic' ? 'classic' : 'director'
const BASE = process.env.MOCK_LLM ?? 'http://127.0.0.1:4317/v1'
const MODEL = process.env.MOCK_MODEL ?? 'mock-storyteller'
const DISABLE_THINKING = process.env.DISABLE_THINKING === '1'
const MAX_TOKENS = Number(process.env.MAX_TOKENS ?? 700)
const ACTIONS = (process.env.DEMO_ACTIONS ?? 'Осмотреть лодку у берега|Вытащить верёвку из воды')
  .split('|')
  .map((action) => action.trim())
  .filter(Boolean)

const OUTPUT: string[] = []
function out(text: string) {
  process.stdout.write(text)
  OUTPUT.push(text)
}
function flush() {
  const path = process.env.DEMO_LOG
  if (path) writeFileSync(path, OUTPUT.join(''), 'utf8')
}

function toOpenAIMessages(messages: ChatMessage[]) {
  return messages.map((message) => {
    const output: Record<string, unknown> = { role: message.role, content: message.content }
    if (message.toolCallId) output.tool_call_id = message.toolCallId
    if (message.name) output.name = message.name
    if (message.toolCalls?.length) {
      output.tool_calls = message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      }))
    }
    return output
  })
}

class FetchClient implements ChatClient {
  tokens = 0
  calls = 0

  async chat({ messages, tools, temperature, maxTokens, toolChoice }: ChatRequest): Promise<ChatResponse> {
    this.calls += 1
    const response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: toOpenAIMessages(messages),
        tools,
        stream: true,
        temperature: temperature ?? 0.9,
        max_tokens: maxTokens ?? MAX_TOKENS,
        ...(toolChoice
          ? {
              tool_choice:
                typeof toolChoice === 'string'
                  ? toolChoice
                  : { type: 'function', function: { name: toolChoice.name } },
            }
          : {}),
        ...(DISABLE_THINKING ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      }),
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${await response.text()}`)
    }
    if (!response.body) throw new Error('Нет тела ответа')

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let text = ''
    let finishReason: string | null = null
    const calls = new Map<number, ToolCall>()

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')

        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') continue

        let payload
        try {
          payload = JSON.parse(data)
        } catch {
          continue
        }

        const choice = payload.choices?.[0]
        if (!choice) continue
        if (choice.finish_reason) finishReason = choice.finish_reason

        const delta = choice.delta ?? {}
        if (typeof delta.content === 'string' && delta.content) {
          text += delta.content
          this.tokens += 1
        }

        for (const [position, item] of (delta.tool_calls ?? []).entries()) {
          const index = item.index ?? position
          const call = calls.get(index) ?? { id: '', name: '', arguments: '' }
          if (item.id) call.id = item.id
          if (item.function?.name) call.name = item.function.name
          if (item.function?.arguments) call.arguments += item.function.arguments
          calls.set(index, call)
        }
      }
    }

    return {
      text,
      toolCalls: [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call),
      finishReason,
    }
  }
}

function seededRng(seed: number): () => number {
  let state = seed % 2147483647
  if (state <= 0) state += 2147483646
  return () => {
    state = (state * 16807) % 2147483647
    return (state - 1) / 2147483646
  }
}

async function main() {
  const client = new FetchClient()
  const rng = seededRng(7)

  out(`Провайдер: ${BASE}\nМодель: ${MODEL}\nДвижок: ${ENGINE}\nРазмышления: ${DISABLE_THINKING ? 'выключены' : 'как есть'}\n`)

  let state = createInitialState({
    location: 'Переправа через Тарн',
    character: {
      name: 'Эйра из Тарна',
      level: 3,
      hp: 14,
      maxHp: 18,
      stats: { Сила: 10, Ловкость: 16, Воля: 14, Харизма: 12 },
    },
    inventory: [
      { name: 'Фонарь', quantity: 1 },
      { name: 'Кинжал', quantity: 1 },
    ],
  })

  let history: ChatMessage[] = []

  for (const action of ACTIONS) {
    out(`\n${'='.repeat(74)}\nИГРОК: ${action}\n${'='.repeat(74)}\n`)

    const started = Date.now()
    const trace: DirectorStep[] = []
    const result =
      ENGINE === 'director'
        ? await runDirectorTurn({ client, state, history, playerAction: action, rng, onStep: (step) => trace.push(step) })
        : await runTurn({ client, state, history, playerAction: action, rng })
    const elapsed = ((Date.now() - started) / 1000).toFixed(1)

    history = [...history, ...result.messages]
    state = result.state

    out(`\nРаундов: ${result.rounds}, завершение: ${result.endedBy}, время: ${elapsed}s\n`)
    if (ENGINE === 'director') {
      const decisions = trace.filter((step) => step.kind === 'director').map((step) => step.command || '—')
      out(`  Ход режиссёра: ${decisions.join(' → ')}\n`)
    }
    for (const invocation of result.invocations) {
      const payload = invocation.ok ? invocation.result : invocation.error
      out(
        `  [${invocation.ok ? 'ok ' : 'err'}] ${invocation.name}(${invocation.arguments})\n` +
          `        → ${JSON.stringify(payload)}\n`,
      )
    }

    out(`\nПОВЕСТВОВАНИЕ:\n${result.narration || '(пусто)'}\n`)

    if (result.warnings.length > 0) {
      out('\nПРЕДУПРЕЖДЕНИЯ:\n')
      result.warnings.forEach((warning) => out(`  ! ${warning}\n`))
    }

    if (result.choices.length > 0) {
      out('\nВАРИАНТЫ:\n')
      result.choices.forEach((choice, index) => {
        out(`  ${index + 1}. ${choice.text}\n`)
      })
    } else {
      out('\nВАРИАНТЫ: (модель не предложила действий)\n')
    }

    const inventory = state.inventory.map((item) => `${item.name}×${item.quantity}`).join(', ') || '—'
    out(
      `\nСОСТОЯНИЕ: hp ${state.character.hp}/${state.character.maxHp} · инвентарь: ${inventory} · ход ${state.turn}\n`,
    )
  }

  out(`\nЗапросов к модели: ${client.calls}\n`)
}

main()
  .then(flush)
  .catch((error) => {
    out(`\nОшибка: ${error instanceof Error ? error.message : String(error)}\n`)
    flush()
    process.exit(1)
  })
