import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export interface GpuInfo {
  name: string
  vramGb: number
}

export interface HardwareInfo {
  os: string
  arch: string
  cpu: string
  cores: number
  ramGb: number
  gpus: GpuInfo[]
  totalVramGb: number
}

export interface EngineInfo {
  engine: 'llama' | 'ik'
  installed: boolean
  path: string | null
  running: boolean
  port: number | null
}

export interface ModelSuggestion {
  id: string
  name: string
  params: string
  quant: string
  sizeGb: number
  url: string
  note: string
  fits: boolean
  recommended: boolean
  /** Mixture-of-experts: inactive experts can stay in RAM while active layers use the GPU. */
  moe: boolean
  /** Active parameters per token for MoE models. */
  active: string
}

export interface LocalModel {
  file: string
  path: string
  sizeGb: number
}

export interface DownloadProgress {
  kind: 'engine' | 'model'
  name: string
  received: number
  total: number
}

export async function hardwareInfo(): Promise<HardwareInfo> {
  return invoke<HardwareInfo>('hardware_info')
}

export async function engineInfo(engine: 'llama' | 'ik'): Promise<EngineInfo> {
  return invoke<EngineInfo>('engine_info', { engine })
}

export async function engineInstall(engine: 'llama' | 'ik'): Promise<EngineInfo> {
  return invoke<EngineInfo>('engine_install', { engine })
}

export async function engineDelete(engine: 'llama' | 'ik'): Promise<void> {
  await invoke('engine_delete', { engine })
}

export async function modelCatalog(): Promise<ModelSuggestion[]> {
  return invoke<ModelSuggestion[]>('model_catalog')
}

export async function modelDownload(url: string, fileName: string): Promise<LocalModel> {
  return invoke<LocalModel>('model_download', { url, fileName })
}

export async function modelList(): Promise<LocalModel[]> {
  return invoke<LocalModel[]>('model_list')
}

export async function modelDelete(file: string): Promise<void> {
  await invoke('model_delete', { file })
}

export async function engineStart(options: {
  engine: 'llama' | 'ik'
  modelPath: string
  port: number
  context: number
  gpuLayers: number
}): Promise<string> {
  return invoke<string>('engine_start', options)
}

export async function engineStop(): Promise<void> {
  await invoke('engine_stop')
}

export async function engineStatus(): Promise<Record<string, string> | null> {
  return invoke<Record<string, string> | null>('engine_status')
}

export async function onDownloadProgress(
  handler: (progress: DownloadProgress) => void,
): Promise<() => void> {
  return listen<DownloadProgress>('download:progress', (event) => handler(event.payload))
}

export function formatGb(value: number): string {
  return `${value.toFixed(1)} GB`
}
