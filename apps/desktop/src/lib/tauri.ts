import { invoke } from '@tauri-apps/api/core'

export interface PlatformInfo {
  os: string
  arch: string
  version: string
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

export function isMacPlatform(os: string | null | undefined): boolean {
  return os === 'macos'
}
