import { check, type Update } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'

export interface UpdateInfo {
  version: string
  date: string | null
  notes: string
}

/** The checked update is kept here: the plugin object is not serialisable. */
let pending: Update | null = null

export async function checkForUpdate(): Promise<UpdateInfo | null> {
  const update = await check()
  pending = update ?? null
  if (!update) return null
  return {
    version: update.version,
    date: update.date ?? null,
    notes: update.body ?? '',
  }
}

export async function installUpdate(
  onProgress: (downloaded: number, total: number) => void,
): Promise<void> {
  if (!pending) throw new Error('Сначала проверь обновления')
  let downloaded = 0
  let total = 0
  await pending.downloadAndInstall((event) => {
    if (event.event === 'Started') {
      total = event.data.contentLength ?? 0
      onProgress(0, total)
    } else if (event.event === 'Progress') {
      downloaded += event.data.chunkLength
      onProgress(downloaded, total)
    } else if (event.event === 'Finished') {
      onProgress(total || downloaded, total || downloaded)
    }
  })
}

export async function restartApp(): Promise<void> {
  await relaunch()
}
