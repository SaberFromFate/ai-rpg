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
    let arguments = arguments_final(call.get("arguments"));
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

/// OpenAI expects tool arguments as a JSON string, but some local servers and
/// templates send an object or an already-encoded value. Empty input stays
/// empty: a streaming server may open a call with `"arguments": ""`, and adding
/// serialized quotes there would corrupt the accumulated JSON.
fn arguments_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

/// Final form of a complete call: an empty argument object is `{}`.
fn arguments_final(value: Option<&Value>) -> String {
    let text = arguments_text(value);
    if text.trim().is_empty() {
        "{}".to_string()
    } else {
        text
    }
}

/// One streaming `function.arguments` fragment (see `arguments_text`).
fn arguments_delta(value: Option<&Value>) -> String {
    arguments_text(value)
}

/// OpenAI requires `{"type":"function","function":{"name":…}}`; the engine uses
/// the shorter `{"name":…}` form internally for a forced tool.
fn normalize_tool_choice(value: Value) -> Value {
    if value.get("type").is_some() {
        return value;
    }
    match value.get("name").and_then(Value::as_str) {
        Some(name) if !name.is_empty() => json!({
            "type": "function",
            "function": { "name": name }
        }),
        _ => value,
    }
}

/// Reads either the nested OpenAI shape or the flat `{name, arguments}` shape
/// used by several templates.
fn tool_call_from_value(value: &Value, index: usize) -> Option<ToolCall> {
    let function = value.get("function").unwrap_or(value);
    let name = function.get("name").and_then(Value::as_str)?.trim();
    if name.is_empty() {
        return None;
    }
    let id = value
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("call_{index}"));
    Some(ToolCall {
        id,
        name: name.to_string(),
        arguments: arguments_final(function.get("arguments")),
    })
}

/// Models whose template has no native tool channel often imitate the call as
/// `choices.offer({...})` or `dice.roll({...})`. Lift those calls out too so the
/// engine can execute them instead of showing protocol noise to the player.
fn extract_inline_tool_calls(text: &str) -> (String, Vec<ToolCall>) {
    let mut cleaned = String::with_capacity(text.len());
    let mut calls: Vec<ToolCall> = Vec::new();
    let bytes = text.as_bytes();
    let mut cursor = 0usize;

    while cursor < bytes.len() {
        let Some(relative) = text[cursor..].find('(') else {
            break;
        };
        let open = cursor + relative;
        let mut name_start = open;
        while name_start > cursor {
            let byte = bytes[name_start - 1];
            if byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'.' {
                name_start -= 1;
            } else {
                break;
            }
        }
        let name = &text[name_start..open];
        if name.is_empty() || !name.contains('.') || name.starts_with('.') || name.ends_with('.') {
            cleaned.push_str(&text[cursor..=open]);
            cursor = open + 1;
            continue;
        }

        let mut depth = 0usize;
        let mut in_string = false;
        let mut escaped = false;
        let mut close: Option<usize> = None;
        for (offset, character) in text[open..].char_indices() {
            if offset == 0 {
                if character == '(' {
                    depth = 1;
                }
                continue;
            }
            if in_string {
                if escaped {
                    escaped = false;
                } else if character == '\\' {
                    escaped = true;
                } else if character == '"' {
                    in_string = false;
                }
                continue;
            }
            match character {
                '"' => in_string = true,
                '(' => depth += 1,
                ')' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        close = Some(open + offset);
                        break;
                    }
                }
                _ => {}
            }
        }

        if let Some(close) = close {
            let inner = text[open + 1..close].trim();
            if let Ok(value) = serde_json::from_str::<Value>(inner) {
                cleaned.push_str(&text[cursor..name_start]);
                calls.push(ToolCall {
                    id: format!("call_{}", calls.len()),
                    name: name.to_string(),
                    arguments: value.to_string(),
                });
                cursor = close + 1;
                continue;
            }
        }

        cleaned.push_str(&text[cursor..=open]);
        cursor = open + 1;
    }

    cleaned.push_str(&text[cursor..]);
    (cleaned.trim().to_string(), calls)
}

/// First balanced JSON object in a string, ignoring braces inside quotes.
fn first_json_object(text: &str) -> Option<Value> {
    let start = text.find('{')?;
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (offset, character) in text[start..].char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if character == '\\' {
                escaped = true;
            } else if character == '"' {
                in_string = false;
            }
            continue;
        }
        match character {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    let slice = &text[start..start + offset + 1];
                    return serde_json::from_str::<Value>(slice).ok();
                }
            }
            _ => {}
        }
    }
    None
}

/// Hermes and Qwen templates sometimes put calls in the content as
/// `<tool_call>{"name":…,"arguments":…}</tool_call>` instead of `tool_calls`.
/// Extract them so such models are not silently played as narration-only.
/// A truncated stream often leaves the block unclosed: the call is salvaged and
/// the tag is removed from the prose either way.
fn extract_text_tool_calls(text: &str) -> (String, Vec<ToolCall>) {
    let mut cleaned = String::with_capacity(text.len());
    let mut calls: Vec<ToolCall> = Vec::new();
    let mut rest = text;

    while let Some(start) = rest.find("<tool_call>") {
        cleaned.push_str(&rest[..start]);
        let after = &rest[start + "<tool_call>".len()..];
        let (payload, consumed) = match after.find("</tool_call>") {
            Some(end) => (after[..end].trim().to_string(), end + "</tool_call>".len()),
            None => (after.trim().to_string(), after.len()),
        };
        let payload = payload
            .trim_start_matches("```json")
            .trim_start_matches("```")
            .trim_end_matches("```")
            .trim();
        let mut values: Vec<Value> = Vec::new();
        if let Ok(value) = serde_json::from_str::<Value>(payload) {
            if let Some(items) = value.get("tool_calls").and_then(Value::as_array) {
                values.extend(items.iter().cloned());
            } else {
                values.push(value);
            }
        } else if let Some(value) = first_json_object(payload) {
            values.push(value);
        } else {
            // Some templates put several calls, one JSON object per line.
            for line in payload.lines() {
                if let Ok(value) = serde_json::from_str::<Value>(line.trim()) {
                    values.push(value);
                }
            }
        }
        for value in values {
            if let Some(call) = tool_call_from_value(&value, calls.len()) {
                calls.push(call);
            }
        }
        rest = &after[consumed..];
    }
    cleaned.push_str(rest);
    // A stray tag without a payload must never reach the reader.
    let cleaned = cleaned
        .replace("<tool_call>", "")
        .replace("</tool_call>", "");
    let (cleaned, inline) = extract_inline_tool_calls(&cleaned);
    calls.extend(inline);
    (cleaned.trim().to_string(), calls)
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
    let http = client()?;

    // Providers disagree on the listing shape and on pagination: some return
    // every model at once, some cap the response at 20–50 and expose `has_more`
    // or page numbers. Ask for a large page and walk a few pages, stopping as
    // soon as a page adds nothing. Unknown query parameters are ignored by
    // OpenAI-compatible servers, so this is safe for them.
    let mut models: Vec<String> = Vec::new();
    let mut seen_pages: Vec<String> = Vec::new();
    let mut last_body = String::new();
    let mut empty_pages = 0u32;

    // Step 0 asks for the plain list; steps 1..8 add `page=N`. This covers both
    // 1-based and 0-based pagination without assuming which one the server uses.
    for step in 0..=8u32 {
        let page_text = step.to_string();
        let mut request = http.get(format!("{base}/models")).query(&[("limit", "1000")]);
        if step > 0 {
            request = request.query(&[("page", page_text.as_str())]);
        }
        let response = with_auth(request, &api_key).send().await;

        let response = match response {
            Ok(response) if response.status().is_success() => response,
            Ok(response) => {
                // Some servers reject unknown query parameters. Fall back to
                // the plain endpoint once, then stop paging.
                if step == 0 {
                    let plain = with_auth(http.get(format!("{base}/models")), &api_key)
                        .send()
                        .await
                        .map_err(|error| format!("Не удалось подключиться к {base}: {error}"))?;
                    let status = plain.status();
                    let body = plain.text().await.map_err(|error| error.to_string())?;
                    if !status.is_success() {
                        return Err(format!("HTTP {}: {}", status.as_u16(), truncate(&body)));
                    }
                    let value: Value = serde_json::from_str(&body).map_err(|error| {
                        format!("Ответ не похож на JSON: {error}. Начало: {}", truncate(&body))
                    })?;
                    models.extend(extract_model_ids(&value));
                    last_body = body;
                    break;
                }
                let status = response.status();
                let body = response.text().await.map_err(|error| error.to_string())?;
                return Err(format!("HTTP {}: {}", status.as_u16(), truncate(&body)));
            }
            Err(error) => {
                return Err(format!("Не удалось подключиться к {base}: {error}"));
            }
        };

        let body = response.text().await.map_err(|error| error.to_string())?;
        let value: Value = serde_json::from_str(&body)
            .map_err(|error| format!("Ответ не похож на JSON: {error}. Начало: {}", truncate(&body)))?;

        let page_ids = extract_model_ids(&value);
        let signature = page_ids.join("\u{1f}");
        let added = {
            let before = models.len();
            for id in &page_ids {
                if !models.contains(id) {
                    models.push(id.clone());
                }
            }
            models.len() > before
        };

        last_body = body;
        let repeated = page_ids.is_empty() || seen_pages.contains(&signature);
        if !repeated {
            seen_pages.push(signature);
        }
        if added {
            empty_pages = 0;
        } else {
            empty_pages += 1;
        }
        // Two consecutive pages with nothing new mean the pagination ended.
        if empty_pages >= 2 {
            break;
        }
    }

    models.sort();
    models.dedup();

    if models.is_empty() {
        return Err(format!(
            "Сервер ответил, но моделей в ответе нет. Начало ответа: {}",
            truncate(&last_body)
        ));
    }

    Ok(models)
}

/// Extracts identifiers from the listing shapes used in the wild: `data[]`,
/// `models[]`, `items[]`, a bare array, and objects nested under `id`/`name`.
fn extract_model_ids(value: &Value) -> Vec<String> {
    let array = value
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| value.get("models").and_then(Value::as_array))
        .or_else(|| value.get("items").and_then(Value::as_array))
        .or_else(|| value.get("result").and_then(Value::as_array))
        .or_else(|| value.as_array());

    let Some(items) = array else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            if let Some(id) = item.as_str() {
                return Some(id.to_string());
            }
            for key in ["id", "name", "model"] {
                if let Some(id) = item.get(key).and_then(Value::as_str) {
                    if !id.trim().is_empty() {
                        return Some(id.to_string());
                    }
                }
            }
            None
        })
        .collect()
}

/// Reconciles streamed deltas with the closing `choices[0].message.content`.
///
/// Some gateways (GLM via zveno among them) stream only the beginning of the
/// answer as deltas and put the finished text into the closing message. A
/// closing message that is longer than the streamed text and continues it is
/// therefore authoritative. Returns the newly appended suffix, if any.
fn merge_final_content(streamed: &mut String, content: &str) -> String {
    if content.is_empty() {
        return String::new();
    }
    if streamed.is_empty() {
        streamed.push_str(content);
        return content.to_string();
    }
    if content.len() <= streamed.len() {
        return String::new();
    }
    if content.starts_with(streamed.as_str()) {
        let suffix = content[streamed.len()..].to_string();
        *streamed = content.to_string();
        return suffix;
    }
    // The closing message is the complete answer even if the streamed deltas
    // differed from it (for example, a gateway trimmed leading whitespace).
    *streamed = content.to_string();
    String::new()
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
    temperature: Option<f64>,
    max_tokens: Option<u32>,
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
        body["tool_choice"] = normalize_tool_choice(choice);
    }

    // Per-call overrides: the director decides at a low temperature with a
    // short answer, focused writer calls use the provider defaults.
    if let Some(temperature) = temperature {
        body["temperature"] = json!(temperature);
    }
    if let Some(max_tokens) = max_tokens {
        body["max_tokens"] = json!(max_tokens);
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
    let mut final_message: Option<Value> = None;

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

            // Some OpenAI-compatible gateways (GLM via zveno among them) close
            // the stream with a non-standard `choices[0].message` that repeats
            // the complete content and tool calls. Keep it as a fallback for
            // servers that only put the final answer there.
            if let Some(message) = choice.get("message") {
                if message.is_object() {
                    final_message = Some(message.clone());
                }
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
                        if let Some(arguments) = function.get("arguments") {
                            slot.arguments.push_str(&arguments_delta(Some(arguments)));
                        }
                    }
                }
            }
        }
    }

    // A closing `message` is authoritative for servers that stream only a prefix
    // of the text (or stream tool calls as empty deltas and fill the arguments
    // at the end). Reasoning lives in a separate `reasoning_content` field and
    // never merges into the scene text.
    if let Some(message) = final_message {
        let mut appended = String::new();
        if let Some(content) = message.get("content").and_then(Value::as_str) {
            appended = merge_final_content(&mut text, content);
        }
        if !appended.is_empty() {
            let _ = app.emit(
                "chat:delta",
                ChatDelta {
                    request_id: request_id.clone(),
                    text: appended,
                },
            );
        }
        if let Some(items) = message.get("tool_calls").and_then(Value::as_array) {
            if calls.is_empty() {
                for (index, item) in items.iter().enumerate() {
                    if let Some(call) = tool_call_from_value(item, index) {
                        calls.insert(index, call);
                    }
                }
            } else {
                for (index, item) in items.iter().enumerate() {
                    let Some(call) = tool_call_from_value(item, index) else {
                        continue;
                    };
                    let Some(slot) = calls.get_mut(&index) else {
                        calls.insert(index, call);
                        continue;
                    };
                    if slot.name.is_empty() {
                        slot.name = call.name;
                    }
                    if slot.id.is_empty() {
                        slot.id = call.id;
                    }
                    if slot.arguments.trim().is_empty() {
                        slot.arguments = call.arguments;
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
                        for (index, item) in items.iter().enumerate() {
                            if let Some(call) = tool_call_from_value(item, index) {
                                calls.insert(calls.len(), call);
                            }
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

    // Templates that cannot use the native tool channel still emit the same
    // call as text. Lift those calls out of the prose and execute them.
    let (clean_text, text_calls) = extract_text_tool_calls(&text);
    if !text_calls.is_empty() {
        text = clean_text;
        let offset = calls.len();
        for (index, call) in text_calls.into_iter().enumerate() {
            calls.insert(offset + index, call);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lifts_hermes_text_tool_calls_out_of_prose() {
        let raw = "Ты входишь в зал.\n<tool_call>{\"name\":\"dice.roll\",\"arguments\":{\"stat\":\"Сила\",\"dc\":12}}</tool_call>";
        let (text, calls) = extract_text_tool_calls(raw);
        assert_eq!(text, "Ты входишь в зал.");
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "dice.roll");
        assert!(calls[0].arguments.contains("Сила"));
    }

    #[test]
    fn accepts_object_arguments() {
        let value = serde_json::json!({
            "function": { "name": "choices.offer", "arguments": { "options": ["a", "b"] } }
        });
        let call = tool_call_from_value(&value, 0).expect("call");
        assert_eq!(call.name, "choices.offer");
        assert!(call.arguments.contains("options"));
    }

    #[test]
    fn lifts_inline_function_style_calls() {
        let raw = "Ты выходишь к реке.\nchoices.offer({\n  \"options\": [{\"text\": \"A\"}, {\"text\": \"B\"}]\n})";
        let (text, calls) = extract_text_tool_calls(raw);
        assert_eq!(text, "Ты выходишь к реке.");
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "choices.offer");
        assert!(calls[0].arguments.contains("\"A\""));
    }

    #[test]
    fn salvages_an_unclosed_tool_call() {
        // A local model can stop mid-call: the tag must never reach the prose.
        let raw = "Ты ждёшь у стены.\n<tool_call>{\"name\":\"choices.offer\",\"arguments\":{\"options\":[{\"text\":\"Ждать\"}]}}";
        let (text, calls) = extract_text_tool_calls(raw);
        assert_eq!(text, "Ты ждёшь у стены.");
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "choices.offer");
    }

    #[test]
    fn drops_a_truncated_tool_call_payload() {
        let raw = "Ты ждёшь у стены.\n<tool_call>{\"name\":\"dice.roll\",\"argum";
        let (text, calls) = extract_text_tool_calls(raw);
        assert_eq!(text, "Ты ждёшь у стены.");
        assert!(calls.is_empty());
        assert!(!text.contains("tool_call"));
    }

    #[test]
    fn keeps_empty_argument_chunks_empty() {
        // GLM opens each streamed call with `"arguments": ""`; prepending a
        // serialized empty string turns the accumulated JSON into `""{…}`.
        assert_eq!(arguments_delta(Some(&json!(""))), "");
        assert_eq!(arguments_delta(Some(&json!("{\"location\":"))), "{\"location\":");
        assert_eq!(arguments_delta(None), "");
    }

    #[test]
    fn empty_chunks_accumulate_into_valid_json() {
        let mut accumulated = String::new();
        for chunk in ["", "{\"location\":", "\"Старая часовня\"", "}"] {
            accumulated.push_str(&arguments_delta(Some(&json!(chunk))));
        }
        let parsed: Value = serde_json::from_str(&accumulated).expect("valid JSON");
        assert_eq!(parsed["location"], "Старая часовня");
    }

    #[test]
    fn empty_final_arguments_become_an_object() {
        let value = json!({ "function": { "name": "inventory.list", "arguments": "" } });
        let call = tool_call_from_value(&value, 0).expect("call");
        assert_eq!(call.arguments, "{}");
        assert_eq!(arguments_final(None), "{}");
    }

    #[test]
    fn converts_short_forced_tool_choice_to_openai_shape() {
        let choice = normalize_tool_choice(json!({ "name": "choices.offer" }));
        assert_eq!(choice["type"], "function");
        assert_eq!(choice["function"]["name"], "choices.offer");
        assert_eq!(normalize_tool_choice(json!("required")), json!("required"));
    }

    #[test]
    fn closing_message_extends_a_truncated_stream() {
        // GLM via zveno: deltas stop mid-word, the closing message has the full text.
        let mut streamed = String::from("Затылок гудит тупой боль");
        let suffix = merge_final_content(
            &mut streamed,
            "Затылок гудит тупой болью, когда ты поднимаешь голову.",
        );
        assert_eq!(streamed, "Затылок гудит тупой болью, когда ты поднимаешь голову.");
        assert_eq!(suffix, "ю, когда ты поднимаешь голову.");
    }

    #[test]
    fn closing_message_fills_empty_stream_and_wins_when_longer() {
        let mut empty = String::new();
        assert_eq!(merge_final_content(&mut empty, "Полный текст."), "Полный текст.");
        assert_eq!(empty, "Полный текст.");

        // A shorter closing message never truncates what was already streamed.
        let mut streamed = String::from("Полный текст уже здесь.");
        assert_eq!(merge_final_content(&mut streamed, "Полный текст"), "");
        assert_eq!(streamed, "Полный текст уже здесь.");

        // A longer closing message is the complete answer even when the deltas
        // were a slightly different prefix.
        let mut other = String::from("Начало.");
        assert_eq!(merge_final_content(&mut other, "Совсем другой, полный ответ."), "");
        assert_eq!(other, "Совсем другой, полный ответ.");
    }
}
