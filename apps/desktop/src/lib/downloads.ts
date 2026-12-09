import { listen } from '@tauri-apps/api/event'
import {
  downloadCancel,
  engineInstall,
  modelDownload,
  type DownloadProgress,
  type EngineInfo,
  type EngineVariant,
  type LocalModel,
} from './localEngine'

export interface DownloadEntry extends DownloadProgress {
  key: string
  /** Wall-clock start, used for the speed when the server sends no length. */
  startedAt: number
  updatedAt: number
}

interface DownloadSnapshot {
  entries: DownloadEntry[]
}

const listeners = new Set<() => void>()
let entries: Record<string, DownloadEntry> = {}
let snapshot: DownloadSnapshot = { entries: [] }
let watching = false
let finishedAt = 0
const pendingCancels = new Set<string>()
const engineJobs = new Map<string, Promise<EngineInfo | null>>()

/** Rebuilds one frozen snapshot, so `useSyncExternalStore` stays stable. */
function commit(): void {
  const list = Object.values(entries).sort((a, b) => a.startedAt - b.startedAt)
  snapshot = { entries: list }
  for (const listener of listeners) listener()
}

function keyOf(kind: string, name: string): string {
  return `${kind}:${name}`
}

function upsert(progress: DownloadProgress): void {
  const key = keyOf(progress.kind, progress.name)
  const previous = entries[key]
  entries = {
    ...entries,
    [key]: {
      ...progress,
      key,
      startedAt: previous?.startedAt ?? Date.now(),
      updatedAt: Date.now(),
    },
  }
  if (progress.status === 'active' && pendingCancels.has(key)) {
    void downloadCancel(progress.kind, progress.name)
  } else if (progress.status !== 'active') {
    pendingCancels.delete(key)
    if (progress.status === 'done') finishedAt = Date.now()
  }
  commit()
}

/** Timestamp of the latest finished transfer, used to drop stale caches. */
export function downloadsFinishedAt(): number {
  return finishedAt
}

function markFailed(kind: 'engine' | 'model', name: string, message: string): void {
  upsert({
    kind,
    name,
    received: 0,
    total: 0,
    speedBps: 0,
    etaSecs: 0,
    status: 'error',
    message,
  })
}

/**
 * The download state lives in this module, not in a React component. Switching
 * settings tabs or windows unmounts `EnginePanel`, but the transfer keeps
 * running and its progress is still here when the panel comes back.
 */
export function ensureDownloads(): void {
  if (watching) return
  watching = true
  void listen<DownloadProgress>('download:progress', (event) => upsert(event.payload))
    .catch(() => {
      watching = false
    })
}

export function subscribeDownloads(listener: () => void): () => void {
  ensureDownloads()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function downloadSnapshot(): DownloadSnapshot {
  ensureDownloads()
  return snapshot
}

export function findDownload(kind: 'engine' | 'model', name: string): DownloadEntry | undefined {
  return entries[keyOf(kind, name)]
}

export function clearDownload(key: string): void {
  if (!entries[key]) return
  const next = { ...entries }
  delete next[key]
  entries = next
  commit()
}

/** Drops finished jobs; active and failed entries stay visible. */
export function pruneFinished(): void {
  const next: Record<string, DownloadEntry> = {}
  let changed = false
  for (const [key, entry] of Object.entries(entries)) {
    if (entry.status === 'done') {
      changed = true
      continue
    }
    next[key] = entry
  }
  if (!changed) return
  entries = next
  commit()
}

export async function cancelDownload(kind: 'engine' | 'model', name: string): Promise<void> {
  const key = keyOf(kind, name)
  pendingCancels.add(key)
  try {
    await downloadCancel(kind, name)
  } catch {
    /* already finished */
  }
}

export async function startModelDownload(
  url: string,
  fileName: string,
): Promise<LocalModel | null> {
  ensureDownloads()
  upsert({
    kind: 'model',
    name: fileName,
    received: 0,
    total: 0,
    speedBps: 0,
    etaSecs: 0,
    status: 'active',
    message: null,
  })
  try {
    return await modelDownload(url, fileName)
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : String(reason)
    // A cancel already set the final state through the event channel.
    const current = findDownload('model', fileName)
    if (!current || current.status === 'active') markFailed('model', fileName, message)
    return null
  }
}

/**
 * Installs a runtime in the background. Progress events carry the archive name,
 * so the panel can cancel whatever engine transfer is currently listed. The
 * promise is cached so a remounted panel can attach to the same install.
 */
export function startEngineInstall(variant: EngineVariant = 'auto'): Promise<EngineInfo | null> {
  ensureDownloads()
  const existing = engineJobs.get('llama')
  if (existing) return existing
  const job = (async () => {
    try {
      return await engineInstall(variant)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      const active = downloadSnapshot().entries.find(
        (entry) => entry.kind === 'engine' && entry.status === 'active',
      )
      if (active) markFailed('engine', active.name, message)
      return null
    }
  })()
  engineJobs.set('llama', job)
  void job.finally(() => {
    if (engineJobs.get('llama') === job) engineJobs.delete('llama')
    finishedAt = Date.now()
  })
  return job
}

export function engineInstallJob(): Promise<EngineInfo | null> | undefined {
  return engineJobs.get('llama')
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '—'
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s`
  if (bytesPerSecond >= 1024) return `${(bytesPerSecond / 1024).toFixed(0)} KB/s`
  return `${Math.round(bytesPerSecond)} B/s`
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—'
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

export function percentOf(entry: Pick<DownloadProgress, 'received' | 'total'>): number {
  if (!entry.total) return 0
  return Math.min(100, Math.round((entry.received / entry.total) * 100))
}

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(0)} MB`
  return `${(value / 1024).toFixed(0)} KB`
}
