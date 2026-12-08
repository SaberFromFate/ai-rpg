//! Provider transport: OpenAI-compatible `/v1/models` and `/v1/chat/completions`.
//!
//! Everything goes through Rust on purpose: no CORS, no secrets in the webview,
//! and a single place that understands streaming and tool calls.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

const BODY_PREVIEW: usize = 600;
const RAW_LIMIT: usize = 256 * 1024;

/// Request ids that can be stopped from the interface. A cancelled stream is
/// dropped on the next chunk, so the local server stops generating immediately.
pub struct ChatState(pub Mutex<HashMap<String, Arc<AtomicBool>>>);

impl ChatState {
    pub fn new() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
}

fn register_cancel(state: &ChatState, request_id: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut map) = state.0.lock() {
        map.insert(request_id.to_string(), flag.clone());
    }
    flag
}

fn release_cancel(state: &ChatState, request_id: &str) {
    if let Ok(mut map) = state.0.lock() {
        map.remove(request_id);
    }
}

/// Removes the cancel flag on every exit path, including `?` early returns.
struct CancelGuard<'a> {
    state: &'a ChatState,
    request_id: String,
}

impl Drop for CancelGuard<'_> {
    fn drop(&mut self) {
        release_cancel(self.state, &self.request_id);
    }
}

#[tauri::command]
pub fn provider_cancel(state: State<'_, ChatState>, request_id: String) -> Result<bool, String> {
    let map = state.0.lock().map_err(|_| "Запросы заняты".to_string())?;
    match map.get(&request_id) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            Ok(true)
        }
        None => Ok(false),
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub base_url: String,
    #[serde(default)]
    pub api_key: Option<String>,
    pub model: String,
    #[serde(default = "default_temperature")]
    pub temperature: f32,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u32,
    /// Qwen3-style models spend the whole budget on reasoning unless disabled.
    #[serde(default)]
    pub disable_thinking: bool,
}

fn default_temperature() -> f32 {
    0.9
}

fn default_max_tokens() -> u32 {
    2048
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub tool_call_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub tool_calls: Vec<Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatOutcome {
    pub text: String,
    pub tool_calls: Vec<ToolCall>,
    pub finish_reason: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatDelta {
    request_id: String,
    text: String,
}

/// Converts one stored tool call into the OpenAI-compatible message shape.
/// Accepts both the flat engine form and an already-correct nested value.
fn normalize_tool_call(call: &Value, index: usize) -> Value {
    if call.get("type").is_some() {
        return call.clone();
    }
    let name = call.get("name").and_then(Value::as_str).unwrap_or_default();
    let arguments = call
        .get("arguments")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("{}");
    let id = call
        .get("id")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("call_{index}"));
    json!({
        "id": id,
        "type": "function",
        "function": { "name": name, "arguments": arguments }
    })
}

fn truncate(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= BODY_PREVIEW {
        return trimmed.to_string();
    }
    let cut: String = trimmed.chars().take(BODY_PREVIEW).collect();
    format!("{cut}…")
}

/// Accepts `192.168.1.10:11434`, `http://host:11434`, `https://api.openai.com/v1`
/// or even a full `.../v1/chat/completions` and returns a base URL ending in the API root.
pub fn normalize_base(raw: &str) -> Result<String, String> {
    let input = raw.trim();
    if input.is_empty() {
        return Err("Адрес провайдера не заполнен".to_string());
    }

    let mut url = input.trim_end_matches('/').to_string();
    for suffix in ["/chat/completions", "/completions", "/models"] {
        if let Some(stripped) = url.strip_suffix(suffix) {
            url = stripped.trim_end_matches('/').to_string();
        }
    }

    if !url.starts_with("http://") && !url.starts_with("https://") {
        url = format!("http://{url}");
    }

    let after_scheme = url.splitn(2, "://").nth(1).unwrap_or("");
    if after_scheme.is_empty() {
        return Err("В адресе нет хоста".to_string());
    }
    if !after_scheme.contains('/') {
        url.push_str("/v1");
    }

    Ok(url)
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|error| format!("Не удалось создать HTTP-клиент: {error}"))
}

fn with_auth(request: reqwest::RequestBuilder, api_key: &Option<String>) -> reqwest::RequestBuilder {
    match api_key.as_deref().map(str::trim).filter(|key| !key.is_empty()) {
        Some(key) => request.bearer_auth(key),
        None => request,
    }
}

#[tauri::command]
pub async fn provider_list_models(base_url: String, api_key: Option<String>) -> Result<Vec<String>, String> {
    let base = normalize_base(&base_url)?;
    let response = with_auth(client()?.get(format!("{base}/models")), &api_key)
        .send()
        .await
        .map_err(|error| format!("Не удалось подключиться к {base}: {error}"))?;

    let status = response.status();
    let body = response.text().await.map_err(|error| error.to_string())?;

    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), truncate(&body)));
    }

    let value: Value = serde_json::from_str(&body)
        .map_err(|error| format!("Ответ не похож на JSON: {error}. Начало: {}", truncate(&body)))?;

    let mut models: Vec<String> = value
        .get("data")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("id").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    models.sort();
    models.dedup();

    if models.is_empty() {
        return Err(format!(
            "Сервер ответил, но моделей в ответе нет. Начало ответа: {}",
            truncate(&body)
        ));
    }

    Ok(models)
}

/// Streams a chat completion. Text arrives through the `chat:delta` event,
/// tool calls are accumulated and returned when the stream ends.
#[tauri::command]
pub async fn provider_chat(
    app: AppHandle,
    state: State<'_, ChatState>,
    request_id: String,
    config: ProviderConfig,
    messages: Vec<ChatMessage>,
    tools: Option<Vec<Value>>,
    tool_choice: Option<Value>,
) -> Result<ChatOutcome, String> {
    let base = normalize_base(&config.base_url)?;
    let cancel = register_cancel(&state, &request_id);
    let _cancel_guard = CancelGuard {
        state: &*state,
        request_id: request_id.clone(),
    };

    let messages_json: Vec<Value> = messages
        .iter()
        .map(|message| {
            let mut value = json!({ "role": message.role, "content": message.content });
            if let Some(tool_call_id) = &message.tool_call_id {
                value["tool_call_id"] = json!(tool_call_id);
            }
            if let Some(name) = &message.name {
                value["name"] = json!(name);
            }
            if !message.tool_calls.is_empty() {
                // The engine stores calls as `{id,name,arguments}`; OpenAI-compatible
                // servers require the nested `{id,type,function:{name,arguments}}` shape.
                let normalized: Vec<Value> = message
                    .tool_calls
                    .iter()
                    .enumerate()
                    .map(|(index, call)| normalize_tool_call(call, index))
                    .collect();
                value["tool_calls"] = Value::Array(normalized);
            }
            value
        })
        .collect();

    let mut body = json!({
        "model": config.model,
        "messages": messages_json,
        "temperature": config.temperature,
        "max_tokens": config.max_tokens,
        "stream": true,
    });

    if let Some(tools) = tools.filter(|items| !items.is_empty()) {
        body["tools"] = Value::Array(tools);
        body["tool_choice"] = json!("auto");
    }

    if let Some(choice) = tool_choice {
        body["tool_choice"] = choice;
    }

    if config.disable_thinking {
        body["chat_template_kwargs"] = json!({ "enable_thinking": false });
    }

    let response = with_auth(
        client()?.post(format!("{base}/chat/completions")).json(&body),
        &config.api_key,
    )
    .send()
    .await
    .map_err(|error| format!("Не удалось подключиться к {base}: {error}"))?;

    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(format!("HTTP {}: {}", status.as_u16(), truncate(&text)));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    let mut raw = String::new();
    let mut text = String::new();
    let mut calls: BTreeMap<usize, ToolCall> = BTreeMap::new();
    let mut finish_reason: Option<String> = None;

    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            return Err("Запрос отменён".to_string());
        }
        let bytes = chunk.map_err(|error| format!("Обрыв потока: {error}"))?;
        let part = String::from_utf8_lossy(&bytes);
        if raw.len() < RAW_LIMIT {
            raw.push_str(&part);
        }
        buffer.push_str(&part);

        while let Some(newline) = buffer.find('\n') {
            let line = buffer[..newline].trim().to_string();
            buffer.drain(..=newline);

            let Some(data) = line.strip_prefix("data:") else {
                continue;
            };
            let data = data.trim();
            if data.is_empty() || data == "[DONE]" {
                continue;
            }

            let value: Value = match serde_json::from_str(data) {
                Ok(value) => value,
                Err(_) => continue,
            };

            if let Some(error) = value.get("error") {
                return Err(format!("Ошибка провайдера: {}", truncate(&error.to_string())));
            }

            let Some(choice) = value.get("choices").and_then(|choices| choices.get(0)) else {
                continue;
            };

            if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
                finish_reason = Some(reason.to_string());
            }

            let Some(delta) = choice.get("delta") else {
                continue;
            };

            if let Some(piece) = delta.get("content").and_then(Value::as_str) {
                if !piece.is_empty() {
                    text.push_str(piece);
                    let _ = app.emit(
                        "chat:delta",
                        ChatDelta {
                            request_id: request_id.clone(),
                            text: piece.to_string(),
                        },
                    );
                }
            }

            if let Some(tool_calls) = delta.get("tool_calls").and_then(Value::as_array) {
                for item in tool_calls {
                    let index = item.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                    let slot = calls.entry(index).or_default();
                    if let Some(id) = item.get("id").and_then(Value::as_str) {
                        if !id.is_empty() {
                            slot.id = id.to_string();
                        }
                    }
                    if let Some(function) = item.get("function") {
                        if let Some(name) = function.get("name").and_then(Value::as_str) {
                            if !name.is_empty() {
                                slot.name = name.to_string();
                            }
                        }
                        if let Some(arguments) = function.get("arguments").and_then(Value::as_str) {
                            slot.arguments.push_str(arguments);
                        }
                    }
                }
            }
        }
    }

    // Some servers ignore `stream: true` and answer with a single JSON body.
    if text.is_empty() && calls.is_empty() {
        if let Ok(value) = serde_json::from_str::<Value>(&raw) {
            if let Some(choice) = value.get("choices").and_then(|choices| choices.get(0)) {
                if let Some(message) = choice.get("message") {
                    if let Some(content) = message.get("content").and_then(Value::as_str) {
                        text.push_str(content);
                    }
                    if let Some(items) = message.get("tool_calls").and_then(Value::as_array) {
                        for item in items {
                            let function = item.get("function");
                            calls.insert(
                                calls.len(),
                                ToolCall {
                                    id: item
                                        .get("id")
                                        .and_then(Value::as_str)
                                        .unwrap_or_default()
                                        .to_string(),
                                    name: function
                                        .and_then(|f| f.get("name"))
                                        .and_then(Value::as_str)
                                        .unwrap_or_default()
                                        .to_string(),
                                    arguments: function
                                        .and_then(|f| f.get("arguments"))
                                        .and_then(Value::as_str)
                                        .unwrap_or("{}")
                                        .to_string(),
                                },
                            );
                        }
                    }
                }
                if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
                    finish_reason = Some(reason.to_string());
                }
            }
            if text.is_empty() && calls.is_empty() {
                return Err(format!("Провайдер вернул пустой ответ: {}", truncate(&raw)));
            }
        }
    }

    // llama.cpp usually returns an id, but not every OpenAI-compatible server
    // does; without one the `tool` reply cannot be matched back on the next round.
    calls.retain(|_, call| !call.name.is_empty());
    for (index, call) in calls.iter_mut() {
        if call.id.is_empty() {
            call.id = format!("call_{index}");
        }
        if call.arguments.trim().is_empty() {
            call.arguments = "{}".to_string();
        }
    }

    Ok(ChatOutcome {
        text,
        tool_calls: calls.into_values().collect(),
        finish_reason,
    })
}

/// Capability probe: asks the model to call a trivial tool once and reports
/// whether the provider actually supports tool calling.
#[tauri::command]
pub async fn provider_probe_tools(config: ProviderConfig) -> Result<bool, String> {
    let base = normalize_base(&config.base_url)?;

    let mut body = json!({
        "model": config.model,
        "messages": [
            { "role": "system", "content": "You are a capability probe. Use the provided tool." },
            { "role": "user", "content": "Call the ping tool with value 1. Do not answer with text." }
        ],
        "tools": [{
            "type": "function",
            "function": {
                "name": "ping",
                "description": "Health probe",
                "parameters": {
                    "type": "object",
                    "properties": { "value": { "type": "integer" } },
                    "required": ["value"]
                }
            }
        }],
        "tool_choice": "auto",
        "temperature": 0.0,
        "max_tokens": 512,
        "stream": false
    });

    if config.disable_thinking {
        body["chat_template_kwargs"] = json!({ "enable_thinking": false });
    }

    let response = with_auth(
        client()?.post(format!("{base}/chat/completions")).json(&body),
        &config.api_key,
    )
    .send()
    .await
    .map_err(|error| format!("Не удалось подключиться к {base}: {error}"))?;

    let status = response.status();
    let raw = response.text().await.map_err(|error| error.to_string())?;

    if !status.is_success() {
        let lower = raw.to_lowercase();
        // A 400/404 that mentions tools is a capability answer, not a failure.
        if (status.as_u16() == 400 || status.as_u16() == 404)
            && (lower.contains("tool") || lower.contains("function"))
        {
            return Ok(false);
        }
        return Err(format!("HTTP {}: {}", status.as_u16(), truncate(&raw)));
    }

    let value: Value = serde_json::from_str(&raw)
        .map_err(|error| format!("Ответ не похож на JSON: {error}. Начало: {}", truncate(&raw)))?;

    let has_calls = value
        .get("choices")
        .and_then(|choices| choices.get(0))
        .and_then(|choice| choice.get("message"))
        .and_then(|message| message.get("tool_calls"))
        .and_then(Value::as_array)
        .map(|items| !items.is_empty())
        .unwrap_or(false);

    Ok(has_calls)
}
