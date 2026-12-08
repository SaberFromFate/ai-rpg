//! Local model runtime: hardware probe, llama.cpp install, model suggestions and
//! a managed `llama-server` process.
//!
//! The point is to let a player run the game without touching a terminal: the app
//! downloads a prebuilt llama.cpp, suggests GGUF models that fit the machine and
//! starts the OpenAI-compatible server itself.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

const USER_AGENT: &str = "ai-rpg-local-engine";
const LLAMA_REPO: &str = "ggml-org/llama.cpp";

pub struct EngineState(pub Mutex<Option<EngineHandle>>);

pub struct EngineHandle {
    pub child: Child,
    pub port: u16,
    pub engine: String,
    pub model: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub name: String,
    pub vram_gb: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    pub os: String,
    pub arch: String,
    pub cpu: String,
    pub cores: usize,
    pub ram_gb: f64,
    pub gpus: Vec<GpuInfo>,
    pub total_vram_gb: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub engine: String,
    pub installed: bool,
    pub path: Option<String>,
    pub running: bool,
    pub port: Option<u16>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub kind: String,
    pub name: String,
    pub received: u64,
    pub total: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSuggestion {
    pub id: String,
    pub name: String,
    pub params: String,
    pub quant: String,
    pub size_gb: f64,
    pub url: String,
    pub note: String,
    /// True when the model comfortably fits RAM or VRAM.
    pub fits: bool,
    pub recommended: bool,
    /// Mixture-of-experts model: only a few experts are active per token, so
    /// the inactive experts can stay in RAM while active layers use the GPU.
    pub moe: bool,
    /// Active parameters per token for MoE models ("3B"), otherwise empty.
    pub active: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    pub file: String,
    pub path: String,
    pub size_gb: f64,
}

fn app_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Не удалось найти папку данных: {error}"))?;
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn runtime_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app_dir(app)?.join("runtime");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app_dir(app)?.join("models");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|error| format!("HTTP-клиент: {error}"))
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn find_file(root: &Path, name: &str) -> Option<PathBuf> {
    if !root.exists() {
        return None;
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(directory) = stack.pop() {
        let entries = std::fs::read_dir(&directory).ok()?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path
                .file_name()
                .and_then(|value| value.to_str())
                .map(|value| value.eq_ignore_ascii_case(name))
                .unwrap_or(false)
            {
                return Some(path);
            }
        }
    }
    None
}

/// Spawns a helper process without flashing a console window on Windows.
fn hidden_command(program: &str) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn command_output(program: &str, args: &[&str]) -> Option<String> {
    let output = hidden_command(program).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn nvidia_gpus() -> Vec<GpuInfo> {
    let Some(text) = command_output(
        "nvidia-smi",
        &[
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ],
    ) else {
        return Vec::new();
    };
    text.lines()
        .filter_map(|line| {
            let mut parts = line.split(',').map(str::trim);
            let name = parts.next()?.to_string();
            let memory = parts.next()?.parse::<f64>().ok()?;
            if name.is_empty() {
                return None;
            }
            Some(GpuInfo {
                name,
                vram_gb: (memory / 1024.0 * 10.0).round() / 10.0,
            })
        })
        .collect()
}

#[cfg(target_os = "windows")]
fn fallback_gpus() -> Vec<GpuInfo> {
    let script = "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress";
    let Some(text) = command_output("powershell", &["-NoProfile", "-Command", script]) else {
        return Vec::new();
    };
    let value: Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(_) => return Vec::new(),
    };
    let items = match value {
        Value::Array(items) => items,
        item => vec![item],
    };
    items
        .into_iter()
        .filter_map(|item| {
            let name = item.get("Name").and_then(Value::as_str)?.trim().to_string();
            if name.is_empty() {
                return None;
            }
            let bytes = item.get("AdapterRAM").and_then(Value::as_u64).unwrap_or(0);
            let vram = bytes as f64 / 1024.0 / 1024.0 / 1024.0;
            Some(GpuInfo {
                name,
                vram_gb: (vram * 10.0).round() / 10.0,
            })
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn fallback_gpus() -> Vec<GpuInfo> {
    let Some(text) = command_output("system_profiler", &["SPDisplaysDataType"]) else {
        return Vec::new();
    };
    let mut gpus = Vec::new();
    let mut name: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Chipset Model:") {
            name = Some(rest.trim().to_string());
        }
        if let Some(rest) = trimmed.strip_prefix("VRAM (Total):") {
            let vram = rest
                .split_whitespace()
                .next()
                .and_then(|value| value.parse::<f64>().ok())
                .unwrap_or(0.0);
            let unit = if rest.contains("GB") { 1.0 } else { 1.0 / 1024.0 };
            gpus.push(GpuInfo {
                name: name.clone().unwrap_or_else(|| "GPU".to_string()),
                vram_gb: (vram * unit * 10.0).round() / 10.0,
            });
        }
    }
    if gpus.is_empty() {
        if let Some(name) = name {
            gpus.push(GpuInfo { name, vram_gb: 0.0 });
        }
    }
    gpus
}

#[cfg(target_os = "linux")]
fn fallback_gpus() -> Vec<GpuInfo> {
    let Some(text) = command_output("lspci", &[]) else {
        return Vec::new();
    };
    text.lines()
        .filter(|line| {
            let lower = line.to_lowercase();
            lower.contains("vga") || lower.contains("3d controller") || lower.contains("display")
        })
        .map(|line| {
            let name = line
                .split_once(": ")
                .map(|(_, value)| value)
                .unwrap_or(line)
                .trim()
                .to_string();
            GpuInfo { name, vram_gb: 0.0 }
        })
        .collect()
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn fallback_gpus() -> Vec<GpuInfo> {
    Vec::new()
}

/// Hardware probing shells out to `nvidia-smi` / PowerShell / lspci, so it must
/// never run on the UI thread: a blocked main thread freezes the whole window.
fn probe_hardware() -> HardwareInfo {
    let mut system = sysinfo::System::new_all();
    system.refresh_all();
    let cpu = system
        .cpus()
        .first()
        .map(|cpu| cpu.brand().trim().to_string())
        .unwrap_or_else(|| "Unknown CPU".to_string());
    let cores = system.cpus().len();
    let ram_gb = (system.total_memory() as f64 / 1024.0 / 1024.0 / 1024.0 * 10.0).round() / 10.0;

    let mut gpus = nvidia_gpus();
    if gpus.is_empty() {
        gpus = fallback_gpus();
    }
    let total_vram_gb = (gpus.iter().map(|gpu| gpu.vram_gb).sum::<f64>() * 10.0).round() / 10.0;

    HardwareInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        cpu,
        cores,
        ram_gb,
        gpus,
        total_vram_gb,
    }
}

#[tauri::command]
pub async fn hardware_info() -> Result<HardwareInfo, String> {
    tauri::async_runtime::spawn_blocking(probe_hardware)
        .await
        .map_err(|error| format!("Проверка железа: {error}"))
}

async fn download(
    app: &AppHandle,
    kind: &str,
    name: &str,
    url: &str,
    destination: &Path,
) -> Result<(), String> {
    let response = http_client()?
        .get(url)
        .send()
        .await
        .map_err(|error| format!("Не удалось скачать {name}: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("{name}: HTTP {}", response.status().as_u16()));
    }
    let total = response.content_length().unwrap_or(0);
    let mut file = File::create(destination).map_err(|error| error.to_string())?;
    let mut received: u64 = 0;
    let mut stream = response.bytes_stream();
    let mut last_emit = std::time::Instant::now();

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|error| format!("Обрыв загрузки: {error}"))?;
        file.write_all(&bytes).map_err(|error| error.to_string())?;
        received += bytes.len() as u64;
        if last_emit.elapsed().as_millis() > 200 {
            last_emit = std::time::Instant::now();
            let _ = app.emit(
                "download:progress",
                DownloadProgress {
                    kind: kind.to_string(),
                    name: name.to_string(),
                    received,
                    total,
                },
            );
        }
    }
    let _ = app.emit(
        "download:progress",
        DownloadProgress {
            kind: kind.to_string(),
            name: name.to_string(),
            received,
            total: total.max(received),
        },
    );
    Ok(())
}

fn unzip(archive: &Path, target: &Path) -> Result<(), String> {
    let file = File::open(archive).map_err(|error| error.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|error| error.to_string())?;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(|error| error.to_string())?;
        let Some(relative) = entry.enclosed_name() else {
            continue;
        };
        let output = target.join(relative);
        if entry.is_dir() {
            std::fs::create_dir_all(&output).map_err(|error| error.to_string())?;
            continue;
        }
        if let Some(parent) = output.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let mut out = File::create(&output).map_err(|error| error.to_string())?;
        std::io::copy(&mut entry, &mut out).map_err(|error| error.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Some(mode) = entry.unix_mode() {
                let _ = std::fs::set_permissions(
                    &output,
                    std::fs::Permissions::from_mode(mode | 0o755),
                );
            }
        }
    }
    Ok(())
}

fn untar_gz(archive: &Path, target: &Path) -> Result<(), String> {
    let file = File::open(archive).map_err(|error| error.to_string())?;
    let decoder = flate2::read::GzDecoder::new(BufReader::new(file));
    let mut tar = tar::Archive::new(decoder);
    tar.unpack(target).map_err(|error| error.to_string())
}

fn extract(archive: &Path, target: &Path) -> Result<(), String> {
    std::fs::create_dir_all(target).map_err(|error| error.to_string())?;
    let name = archive
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_lowercase();
    if name.ends_with(".zip") {
        unzip(archive, target)
    } else if name.ends_with(".tar.gz") {
        untar_gz(archive, target)
    } else {
        Err(format!("Неизвестный формат архива: {name}"))
    }
}

fn asset_suffix(has_gpu: bool) -> &'static str {
    #[cfg(target_os = "windows")]
    {
        if has_gpu {
            "bin-win-vulkan-x64.zip"
        } else {
            "bin-win-cpu-x64.zip"
        }
    }
    #[cfg(target_os = "linux")]
    {
        if has_gpu {
            "bin-ubuntu-vulkan-x64.tar.gz"
        } else {
            "bin-ubuntu-x64.tar.gz"
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = has_gpu;
        if std::env::consts::ARCH == "aarch64" {
            "bin-macos-arm64.tar.gz"
        } else {
            "bin-macos-x64.tar.gz"
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        let _ = has_gpu;
        ""
    }
}

#[derive(Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    assets: Vec<GitHubAsset>,
}

async fn install_llama(app: &AppHandle) -> Result<EngineInfo, String> {
    let suffix = asset_suffix(!probe_hardware().gpus.is_empty());
    if suffix.is_empty() {
        return Err("Для этой платформы нет готовой сборки llama.cpp".to_string());
    }

    let releases: Vec<GitHubRelease> = http_client()?
        .get(format!(
            "https://api.github.com/repos/{LLAMA_REPO}/releases?per_page=1"
        ))
        .send()
        .await
        .map_err(|error| format!("GitHub: {error}"))?
        .json()
        .await
        .map_err(|error| format!("GitHub: {error}"))?;
    let release = releases
        .first()
        .ok_or_else(|| "У llama.cpp нет релизов".to_string())?;
    let asset = release
        .assets
        .iter()
        .find(|asset| asset.name.contains(suffix))
        .ok_or_else(|| format!("В релизе {} нет сборки {suffix}", release.tag_name))?;

    let runtime = runtime_dir(app)?;
    let engine_dir = runtime.join("llama.cpp");
    if engine_dir.exists() {
        let _ = std::fs::remove_dir_all(&engine_dir);
    }
    std::fs::create_dir_all(&engine_dir).map_err(|error| error.to_string())?;

    let archive = runtime.join(&asset.name);
    download(app, "engine", &asset.name, &asset.browser_download_url, &archive).await?;
    extract(&archive, &engine_dir)?;
    let _ = std::fs::remove_file(&archive);

    let server = find_file(&engine_dir, &exe("llama-server"))
        .ok_or_else(|| "В архиве не найден llama-server".to_string())?;

    Ok(EngineInfo {
        engine: "llama".to_string(),
        installed: true,
        path: Some(server.to_string_lossy().to_string()),
        running: false,
        port: None,
    })
}

/// ik_llama.cpp publishes source only. Build it when the toolchain is present.
fn install_ik(app: &AppHandle) -> Result<EngineInfo, String> {
    let runtime = runtime_dir(app)?;
    let source = runtime.join("ik_llama.cpp");
    if !source.exists() {
        let status = hidden_command("git")
            .args([
                "clone",
                "--depth",
                "1",
                "https://github.com/ikawrakow/ik_llama.cpp.git",
            ])
            .arg(&source)
            .status()
            .map_err(|error| format!("Нужен git: {error}"))?;
        if !status.success() {
            return Err("git clone завершился с ошибкой".to_string());
        }
    }

    let configure = hidden_command("cmake")
        .current_dir(&source)
        .args(["-B", "build", "-DCMAKE_BUILD_TYPE=Release"])
        .status()
        .map_err(|error| format!("Нужен cmake и компилятор C++: {error}"))?;
    if !configure.success() {
        return Err("cmake не смог настроить сборку ik_llama.cpp".to_string());
    }
    let build = hidden_command("cmake")
        .current_dir(&source)
        .args(["--build", "build", "--config", "Release", "-j"])
        .status()
        .map_err(|error| format!("Сборка ik_llama.cpp: {error}"))?;
    if !build.success() {
        return Err("Сборка ik_llama.cpp завершилась с ошибкой".to_string());
    }

    let server = find_file(&source, &exe("llama-server"))
        .ok_or_else(|| "После сборки не найден llama-server".to_string())?;
    Ok(EngineInfo {
        engine: "ik".to_string(),
        installed: true,
        path: Some(server.to_string_lossy().to_string()),
        running: false,
        port: None,
    })
}

fn engine_root(app: &AppHandle, engine: &str) -> Option<PathBuf> {
    let runtime = runtime_dir(app).ok()?;
    Some(if engine == "ik" {
        runtime.join("ik_llama.cpp")
    } else {
        runtime.join("llama.cpp")
    })
}

fn engine_server(app: &AppHandle, engine: &str) -> Option<PathBuf> {
    let root = engine_root(app, engine)?;
    find_file(&root, &exe("llama-server"))
}

#[tauri::command]
pub async fn engine_install(app: AppHandle, engine: String) -> Result<EngineInfo, String> {
    if engine == "ik" {
        install_ik(&app)
    } else {
        install_llama(&app).await
    }
}

#[tauri::command]
pub async fn engine_info(
    app: AppHandle,
    state: State<'_, EngineState>,
    engine: String,
) -> Result<EngineInfo, String> {
    let running = state.0.lock().ok().and_then(|guard| {
        guard
            .as_ref()
            .filter(|handle| handle.engine == engine)
            .map(|handle| handle.port)
    });

    // Scanning a source-built runtime can touch thousands of files, so keep it
    // away from the UI thread (the settings tab must not freeze on open).
    let scan_app = app.clone();
    let scan_engine = engine.clone();
    let path = tauri::async_runtime::spawn_blocking(move || engine_server(&scan_app, &scan_engine))
        .await
        .map_err(|error| format!("Поиск движка: {error}"))?;

    Ok(EngineInfo {
        engine,
        installed: path.is_some(),
        path: path.map(|value| value.to_string_lossy().to_string()),
        running: running.is_some(),
        port: running,
    })
}

/// Removes an installed runtime, stopping its server first. Model files and
/// campaigns are untouched.
#[tauri::command]
pub async fn engine_delete(
    app: AppHandle,
    state: State<'_, EngineState>,
    engine: String,
) -> Result<(), String> {
    if let Ok(mut guard) = state.0.lock() {
        if guard
            .as_ref()
            .map(|handle| handle.engine == engine)
            .unwrap_or(false)
        {
            if let Some(mut running) = guard.take() {
                let _ = running.child.kill();
                let _ = running.child.wait();
            }
        }
    }
    let root = engine_root(&app, &engine);
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(root) = root {
            if root.exists() {
                std::fs::remove_dir_all(&root).map_err(|error| error.to_string())?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("Удаление движка: {error}"))?
}

#[tauri::command]
pub async fn model_catalog() -> Result<Vec<ModelSuggestion>, String> {
    tauri::async_runtime::spawn_blocking(build_catalog)
        .await
        .map_err(|error| format!("Подбор моделей: {error}"))
}

fn build_catalog() -> Vec<ModelSuggestion> {
    let hardware = probe_hardware();
    // Dense models must fit into one memory pool. MoE models are different:
    // inactive experts can live in system RAM while active layers sit on the
    // GPU, so their budget is RAM + VRAM.
    let dense_capacity = hardware.ram_gb.max(hardware.total_vram_gb * 1.1);
    let moe_capacity = (hardware.ram_gb + hardware.total_vram_gb * 0.9).max(dense_capacity);
    let entries: Vec<(&str, &str, &str, &str, f64, &str, &str, bool, &str)> = vec![
        (
            "qwen2.5-1.5b",
            "Qwen2.5 1.5B Instruct",
            "1.5B",
            "Q4_K_M",
            1.1,
            "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf",
            "Самый лёгкий вариант: быстро даже на CPU, но сюжет проще.",
            false,
            "",
        ),
        (
            "qwen2.5-3b",
            "Qwen2.5 3B Instruct",
            "3B",
            "Q4_K_M",
            2.0,
            "https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf",
            "Компромисс для слабых машин и ноутбуков.",
            false,
            "",
        ),
        (
            "qwen2.5-7b",
            "Qwen2.5 7B Instruct",
            "7B",
            "Q4_K_M",
            4.4,
            "https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf",
            "Хороший баланс качества и скорости; нужен GPU или много RAM.",
            false,
            "",
        ),
        (
            "qwen3-8b",
            "Qwen3 8B",
            "8B",
            "Q4_K_M",
            5.1,
            "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
            "Сильнее в диалогах и инструментах, но любит рассуждения — выключи Reasoning.",
            false,
            "",
        ),
        (
            "llama31-8b",
            "Llama 3.1 8B Instruct",
            "8B",
            "Q4_K_M",
            4.6,
            "https://huggingface.co/bartowski/Meta-Llama-3.1-8B-Instruct-GGUF/resolve/main/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf",
            "Ровная английская проза; русский слабее Qwen.",
            false,
            "",
        ),
        (
            "mistral-nemo-12b",
            "Mistral Nemo 12B Instruct",
            "12B",
            "Q4_K_M",
            7.1,
            "https://huggingface.co/bartowski/Mistral-Nemo-Instruct-2407-GGUF/resolve/main/Mistral-Nemo-Instruct-2407-Q4_K_M.gguf",
            "Богаче язык, требует 8+ ГБ видеопамяти.",
            false,
            "",
        ),
        (
            "qwen2.5-14b",
            "Qwen2.5 14B Instruct",
            "14B",
            "Q4_K_M",
            8.4,
            "https://huggingface.co/bartowski/Qwen2.5-14B-Instruct-GGUF/resolve/main/Qwen2.5-14B-Instruct-Q4_K_M.gguf",
            "Заметно лучше держит длинную историю; нужна мощная видеокарта.",
            false,
            "",
        ),
        (
            "qwen1.5-moe-2.7b",
            "Qwen1.5 MoE A2.7B Chat",
            "14B",
            "Q4_K_M",
            8.8,
            "https://huggingface.co/RichardErkhov/Qwen_-_Qwen1.5-MoE-A2.7B-Chat-gguf/resolve/main/Qwen1.5-MoE-A2.7B-Chat.Q4_K_M.gguf",
            "MoE: 14B параметров, но всего 2.7B активны — быстро на слабой машине.",
            true,
            "2.7B",
        ),
        (
            "deepseek-v2-lite",
            "DeepSeek V2 Lite Chat",
            "16B",
            "Q4_K_M",
            9.7,
            "https://huggingface.co/mradermacher/DeepSeek-V2-Lite-Chat-GGUF/resolve/main/DeepSeek-V2-Lite-Chat.Q4_K_M.gguf",
            "MoE: 2.4B активных параметров, хороший русский; эксперты можно держать в RAM.",
            true,
            "2.4B",
        ),
        (
            "qwen3-30b-a3b",
            "Qwen3 30B A3B",
            "30B",
            "Q4_K_M",
            17.3,
            "https://huggingface.co/Qwen/Qwen3-30B-A3B-GGUF/resolve/main/Qwen3-30B-A3B-Q4_K_M.gguf",
            "MoE: 3B активных параметров. Сильная модель для 16+ ГБ RAM/VRAM; выключи Reasoning.",
            true,
            "3B",
        ),
        (
            "mixtral-8x7b",
            "Mixtral 8x7B Instruct",
            "47B",
            "Q4_K_M",
            24.6,
            "https://huggingface.co/TheBloke/Mixtral-8x7B-Instruct-v0.1-GGUF/resolve/main/mixtral-8x7b-instruct-v0.1.Q4_K_M.gguf",
            "MoE: 47B параметров при 13B активных. Нужно много RAM; часть экспертов уйдёт в память.",
            true,
            "13B",
        ),
    ];

    let mut best: Option<&str> = None;
    for (id, _, _, _, size, _, _, moe, _) in &entries {
        let capacity = if *moe { moe_capacity } else { dense_capacity };
        if !*moe && *size + 1.5 <= capacity {
            best = Some(id);
        }
    }

    entries
        .into_iter()
        .map(
            |(id, name, params, quant, size_gb, url, note, moe, active)| ModelSuggestion {
                id: id.to_string(),
                name: name.to_string(),
                params: params.to_string(),
                quant: quant.to_string(),
                size_gb,
                url: url.to_string(),
                note: note.to_string(),
                fits: size_gb + 1.5 <= if moe { moe_capacity } else { dense_capacity },
                recommended: best == Some(id),
                moe,
                active: active.to_string(),
            },
        )
        .collect()
}

#[tauri::command]
pub async fn model_download(
    app: AppHandle,
    url: String,
    file_name: String,
) -> Result<LocalModel, String> {
    let safe: String = file_name
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_') {
                character
            } else {
                '_'
            }
        })
        .collect();
    if !safe.to_lowercase().ends_with(".gguf") {
        return Err("Модель должна быть файлом .gguf".to_string());
    }
    let directory = models_dir(&app)?;
    let path = directory.join(&safe);
    let partial = directory.join(format!("{safe}.part"));
    download(&app, "model", &safe, &url, &partial).await?;
    std::fs::rename(&partial, &path).map_err(|error| error.to_string())?;
    let size = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
    Ok(LocalModel {
        file: safe,
        path: path.to_string_lossy().to_string(),
        size_gb: (size as f64 / 1024.0 / 1024.0 / 1024.0 * 10.0).round() / 10.0,
    })
}

#[tauri::command]
pub fn model_list(app: AppHandle) -> Vec<LocalModel> {
    let Ok(directory) = models_dir(&app) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut models: Vec<LocalModel> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("gguf") {
                return None;
            }
            let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
            Some(LocalModel {
                file: path.file_name()?.to_string_lossy().to_string(),
                path: path.to_string_lossy().to_string(),
                size_gb: (size as f64 / 1024.0 / 1024.0 / 1024.0 * 10.0).round() / 10.0,
            })
        })
        .collect();
    models.sort_by(|a, b| a.file.cmp(&b.file));
    models
}

#[tauri::command]
pub async fn model_delete(app: AppHandle, file: String) -> Result<(), String> {
    let path = models_dir(&app)?.join(file);
    tauri::async_runtime::spawn_blocking(move || {
        if path.exists() {
            std::fs::remove_file(path).map_err(|error| error.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("Удаление модели: {error}"))?
}

fn port_free(port: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

#[tauri::command]
pub async fn engine_start(
    app: AppHandle,
    engine: String,
    model_path: String,
    port: u16,
    context: u32,
    gpu_layers: u32,
) -> Result<String, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_server(&handle, engine, model_path, port, context, gpu_layers)
    })
    .await
    .map_err(|error| format!("Запуск сервера: {error}"))?
}

fn start_server(
    app: &AppHandle,
    engine: String,
    model_path: String,
    port: u16,
    context: u32,
    gpu_layers: u32,
) -> Result<String, String> {
    let state = app.state::<EngineState>();
    let mut guard = state.0.lock().map_err(|_| "Движок занят".to_string())?;
    if let Some(mut running) = guard.take() {
        let _ = running.child.kill();
    }
    if !port_free(port) {
        return Err(format!("Порт {port} занят"));
    }
    let server = engine_server(app, &engine)
        .ok_or_else(|| "Движок не установлен".to_string())?;
    if !Path::new(&model_path).exists() {
        return Err("Файл модели не найден".to_string());
    }

    let log_path = app_dir(app)?.join("llama-server.log");
    let log = File::create(&log_path).map_err(|error| error.to_string())?;
    let log_err = log.try_clone().map_err(|error| error.to_string())?;

    let mut command = Command::new(&server);
    command
        .args([
            "-m",
            &model_path,
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "-c",
            &context.to_string(),
            "-ngl",
            &gpu_layers.to_string(),
            "--jinja",
        ])
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .stdin(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("Не удалось запустить llama-server: {error}"))?;

    // Wait for the HTTP port: the caller adds the provider right after this and
    // would otherwise hit a dead port for the first few seconds.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    let mut ready = false;
    while std::time::Instant::now() < deadline {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            ready = true;
            break;
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    if !ready {
        let _ = child.kill();
        return Err(format!(
            "llama-server не поднялся за 60 секунд. Лог: {}",
            log_path.display()
        ));
    }

    *guard = Some(EngineHandle {
        child,
        port,
        engine,
        model: model_path,
    });

    Ok(format!("http://127.0.0.1:{port}/v1"))
}

#[tauri::command]
pub fn engine_stop(state: State<'_, EngineState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "Движок занят".to_string())?;
    if let Some(mut running) = guard.take() {
        let _ = running.child.kill();
        let _ = running.child.wait();
    }
    Ok(())
}

#[tauri::command]
pub fn engine_status(state: State<'_, EngineState>) -> Option<BTreeMap<String, String>> {
    let guard = state.0.lock().ok()?;
    let handle = guard.as_ref()?;
    let mut map = BTreeMap::new();
    map.insert("engine".to_string(), handle.engine.clone());
    map.insert("model".to_string(), handle.model.clone());
    map.insert("port".to_string(), handle.port.to_string());
    Some(map)
}
