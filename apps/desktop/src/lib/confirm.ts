import { confirm } from '@tauri-apps/plugin-dialog'

/**
 * Native confirmation dialog with a browser fallback. WebView2 can swallow
 * `window.confirm`, so destructive actions must use the dialog plugin.
 */
export async function askConfirm(message: string, title: string): Promise<boolean> {
  try {
    return await confirm(message, { title, kind: 'warning' })
  } catch {
    return window.confirm(message)
  }
}
