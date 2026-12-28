import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'

export interface PlatformInfo {
  os: string
  arch: string
  version: string
}

export interface ProviderConfig {
  baseUrl: string
  apiKey?: string | null
  model: string
  temperature: number
  maxTokens: number
  disableThinking?: boolean
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCallId?: string
  name?: string
  toolCalls?: unknown[]
}

export interface ToolCall {
  id: string
  name: string
  arguments: string
}

export interface ChatOutcome {
  text: string
  toolCalls: ToolCall[]
  finishReason: string | null
}

/**
 * Every IPC call is wrapped: the UI must stay usable (in a browser preview,
 * for instance) even when the Rust side is not there.
 */
export async function getPlatformInfo(): Promise<PlatformInfo | null> {
  try {
    return await invoke<PlatformInfo>('cmd_platform_info')
  } catch {
    return null
  }
}

export async function ping(): Promise<string | null> {
  try {
    return await invoke<string>('cmd_ping')
  } catch {
    return null
  }
}

/** Rebuilds the native menu in the given language. */
export async function setMenuLanguage(lang: string): Promise<void> {
  try {
    await invoke('set_menu_language', { lang })
  } catch {
    /* no Rust side — nothing to rebuild */
  }
}

/** Opens the WebView devtools; a no-op in release builds. */
export async function openDevTools(): Promise<void> {
  try {
    await invoke('cmd_open_devtools')
  } catch {
    /* no Rust side */
  }
}

export async function listModels(baseUrl: string, apiKey: string | null): Promise<string[]> {
  return invoke<string[]>('provider_list_models', { baseUrl, apiKey })
}

export type ToolChoice = 'auto' | 'none' | 'required' | { name: string }

/** Stops a streamed completion on the Rust side. */
export async function cancelChat(requestId: string): Promise<boolean> {
  try {
    return await invoke<boolean>('provider_cancel', { requestId })
  } catch {
    return false
  }
}

export async function chat(
  requestId: string,
  config: ProviderConfig,
  messages: ChatMessage[],
  tools?: unknown[],
  toolChoice?: ToolChoice,
  temperature?: number,
  maxTokens?: number,
): Promise<ChatOutcome> {
  const choice = toolChoice
    ? typeof toolChoice === 'string'
      ? toolChoice
      : { type: 'function', function: { name: toolChoice.name } }
    : null
  return invoke<ChatOutcome>('provider_chat', {
    requestId,
    config,
    messages,
    tools,
    toolChoice: choice,
    temperature: temperature ?? null,
    maxTokens: maxTokens ?? null,
  })
}

/** Returns true when the provider actually emits tool calls. */
export async function probeTools(config: ProviderConfig): Promise<boolean> {
  return invoke<boolean>('provider_probe_tools', { config })
}

export async function saveSecret(providerId: string, secret: string): Promise<void> {
  await invoke('secret_set', { providerId, secret })
}

export async function loadSecret(providerId: string): Promise<string | null> {
  try {
    return await invoke<string | null>('secret_get', { providerId })
  } catch {
    return null
  }
}

export async function deleteSecret(providerId: string): Promise<void> {
  try {
    await invoke('secret_delete', { providerId })
  } catch {
    /* nothing to delete */
  }
}

/** Subscribes to streamed chat text; returns the unsubscribe function. */
export async function onChatDelta(handler: (requestId: string, text: string) => void): Promise<() => void> {
  const stop = await listen<{ requestId: string; text: string }>('chat:delta', (event) => {
    handler(event.payload.requestId, event.payload.text)
  })
  return stop
}

export function isMacPlatform(os: string | null | undefined): boolean {
  return os === 'macos'
}
