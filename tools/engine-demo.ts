#!/usr/bin/env node
/**
 * Headless demo of the turn engine against the mock provider.
 *
 *   npm run mock:llm      # terminal 1
 *   npm run engine:demo   # terminal 2
 *
 * It plays two turns, prints the tool calls the model made, the narration and
 * the resulting state, so the engine can be verified without the UI or a real model.
 */

import {
  createInitialState,
  runTurn,
  type ChatClient,
  type ChatMessage,
  type ChatRequest,
  type ChatResponse,
  type ToolCall,
} from '../packages/core/src/index'

const BASE = process.env.MOCK_LLM ?? 'http://127.0.0.1:4317/v1'
const MODEL = process.env.MOCK_MODEL ?? 'mock-storyteller'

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
  async chat({ messages, tools, temperature, maxTokens }: ChatRequest): Promise<ChatResponse> {
    const response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: toOpenAIMessages(messages),
        tools,
        stream: true,
        temperature: temperature ?? 0.9,
        max_tokens: maxTokens ?? 512,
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
        if (typeof delta.content === 'string' && delta.content) text += delta.content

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

  for (const action of ['Осмотреть лодку у берега', 'Вытащить верёвку из воды']) {
    process.stdout.write(`\n${'='.repeat(74)}\nИГРОК: ${action}\n`)
    process.stdout.write(`${'='.repeat(74)}\n`)

    const result = await runTurn({ client, state, history, playerAction: action, rng })
    history = [...history, ...result.messages]
    state = result.state

    process.stdout.write(`\nМодель сделала ${result.rounds} раунд(а), завершение: ${result.endedBy}\n\n`)
    for (const invocation of result.invocations) {
      const payload = invocation.ok ? invocation.result : invocation.error
      process.stdout.write(
        `  [${invocation.ok ? 'ok ' : 'err'}] ${invocation.name}(${invocation.arguments})\n` +
          `        → ${JSON.stringify(payload)}\n`,
      )
    }

    process.stdout.write(`\nПОВЕСТВОВАНИЕ:\n${result.narration || '(пусто)'}\n`)

    if (result.choices.length > 0) {
      process.stdout.write('\nВАРИАНТЫ:\n')
      result.choices.forEach((choice, index) => {
        process.stdout.write(`  ${index + 1}. ${choice.text}\n`)
      })
    }

    const inventory = state.inventory.map((item) => `${item.name}×${item.quantity}`).join(', ') || '—'
    process.stdout.write(
      `\nСОСТОЯНИЕ: hp ${state.character.hp}/${state.character.maxHp} · инвентарь: ${inventory} · ход ${state.turn}\n`,
    )
  }
}

main().catch((error) => {
  process.stderr.write(`\nОшибка: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
