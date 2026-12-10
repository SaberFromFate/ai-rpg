//! Local library: books, campaigns and the turn history live in one SQLite
//! file inside the app data directory. WAL mode + `user_version` migrations
//! keep writes crash-safe and make future schema changes explicit.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

pub struct Db(pub Mutex<Connection>);

const SCHEMA_VERSION: i64 = 8;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn default_book_mode() -> String {
    "plot".to_string()
}

fn default_adherence() -> f64 {
    0.7
}

fn default_reasoning() -> bool {
    true
}

fn db_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Не удалось найти папку данных: {error}"))?;
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("Не удалось создать папку данных: {error}"))?;
    Ok(directory.join("airpg.sqlite3"))
}

pub fn open(app: &AppHandle) -> Result<Connection, String> {
    let path = db_path(app)?;
    let connection = Connection::open(&path)
        .map_err(|error| format!("Не удалось открыть базу {}: {error}", path.display()))?;
    connection
        .execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|error| error.to_string())?;
    migrate(&connection)?;
    Ok(connection)
}

fn migrate(connection: &Connection) -> Result<(), String> {
    let version: i64 = connection
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    if version >= SCHEMA_VERSION {
        return Ok(());
    }

    if version < 1 {
        migrate_v1(connection)?;
    }
    if version < 2 {
        migrate_v2(connection)?;
    }
    if version < 3 {
        migrate_v3(connection)?;
    }
    if version < 4 {
        migrate_v4(connection)?;
    }
    if version < 5 {
        migrate_v5(connection)?;
    }
    if version < 6 {
        migrate_v6(connection)?;
    }
    if version < 7 {
        migrate_v7(connection)?;
    }
    if version < 8 {
        migrate_v8(connection)?;
    }
    Ok(())
}

fn migrate_v1(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS books (
               id          TEXT PRIMARY KEY,
               title       TEXT NOT NULL,
               author      TEXT,
               format      TEXT NOT NULL,
               source_path TEXT,
               chapter_count INTEGER NOT NULL,
               words       INTEGER NOT NULL,
               chars       INTEGER NOT NULL,
               added_at    INTEGER NOT NULL
             );

             CREATE TABLE IF NOT EXISTS book_chapters (
               book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
               idx     INTEGER NOT NULL,
               title   TEXT NOT NULL,
               body    TEXT NOT NULL,
               words   INTEGER NOT NULL,
               PRIMARY KEY (book_id, idx)
             );

             CREATE TABLE IF NOT EXISTS reading_progress (
               book_id    TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
               chapter    INTEGER NOT NULL DEFAULT 0,
               scroll     REAL NOT NULL DEFAULT 0,
               updated_at INTEGER NOT NULL
             );

             CREATE TABLE IF NOT EXISTS campaigns (
               id           TEXT PRIMARY KEY,
               title        TEXT NOT NULL,
               mode         TEXT NOT NULL,
               book_id      TEXT REFERENCES books(id) ON DELETE SET NULL,
               premise      TEXT,
               chapter      INTEGER NOT NULL DEFAULT 0,
               state_json   TEXT NOT NULL,
               choices_json TEXT NOT NULL DEFAULT '[]',
               provider_id  TEXT,
               created_at   INTEGER NOT NULL,
               updated_at   INTEGER NOT NULL
             );

             CREATE TABLE IF NOT EXISTS turns (
               id          TEXT PRIMARY KEY,
               campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
               idx         INTEGER NOT NULL,
               action      TEXT NOT NULL,
               narration   TEXT NOT NULL,
               choices_json TEXT NOT NULL DEFAULT '[]',
               raw         TEXT,
               created_at  INTEGER NOT NULL
             );

             CREATE INDEX IF NOT EXISTS idx_turns_campaign ON turns(campaign_id, idx);
             PRAGMA user_version = 1;
             COMMIT;",
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Module switches per campaign and the tool transcript of every turn.
fn migrate_v2(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "BEGIN;
             ALTER TABLE campaigns ADD COLUMN modules_json TEXT NOT NULL
               DEFAULT '{\"dice\":true,\"stats\":true,\"inventory\":true,\"world\":true}';
             ALTER TABLE turns ADD COLUMN tools_json TEXT NOT NULL DEFAULT '[]';
             ALTER TABLE turns ADD COLUMN warnings_json TEXT NOT NULL DEFAULT '[]';
             PRAGMA user_version = 2;
             COMMIT;",
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Book campaigns get a plot mode and a reading cursor inside the chapter.
/// The cursor is what lets the model see only the next beat instead of the
/// whole chapter, so it cannot spoil or shortcut the story.
fn migrate_v3(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "BEGIN;
             ALTER TABLE campaigns ADD COLUMN book_mode TEXT NOT NULL DEFAULT 'plot';
             ALTER TABLE campaigns ADD COLUMN book_cursor INTEGER NOT NULL DEFAULT 0;
             PRAGMA user_version = 3;
             COMMIT;",
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// A book can optionally be sent to the model once to extract its world,
/// characters and tone. Campaigns also remember which book character the
/// player replaced with their own hero.
fn migrate_v4(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "BEGIN;
             ALTER TABLE books ADD COLUMN profile_json TEXT;
             ALTER TABLE campaigns ADD COLUMN cast_json TEXT NOT NULL DEFAULT '[]';
             PRAGMA user_version = 4;
             COMMIT;",
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Campaigns now remember how strictly they follow the book and may start with
/// a model-written opening scene instead of an empty page.
fn migrate_v5(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "BEGIN;
             ALTER TABLE campaigns ADD COLUMN book_adherence REAL NOT NULL DEFAULT 0.7;
             ALTER TABLE campaigns ADD COLUMN opening TEXT;
             PRAGMA user_version = 5;
             COMMIT;",
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Per-campaign model settings: the provider is part of the campaign setup, not
/// a global toggle, and reasoning can be switched from the game window. This is
/// also the hook the 0.4 multiplayer work needs: every participant can carry
/// their own provider and reasoning choice.
fn migrate_v6(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "BEGIN;
             ALTER TABLE campaigns ADD COLUMN reasoning INTEGER NOT NULL DEFAULT 1;
             PRAGMA user_version = 6;
             COMMIT;",
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Each turn stores the state after it, so the player can return to any earlier
/// point without replaying the model. Older turns have no snapshot; the UI
/// reports that instead of silently restoring a wrong state.
fn migrate_v7(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "BEGIN;
             ALTER TABLE turns ADD COLUMN state_json TEXT;
             ALTER TABLE turns ADD COLUMN book_cursor INTEGER;
             PRAGMA user_version = 7;
             COMMIT;",
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// The creation snapshot is what makes “duplicate campaign” and “regenerate
/// from the start” exact. Campaigns created before 0.3.7 fall back to their
/// earliest turn snapshot, which is the closest available starting point.
fn migrate_v8(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "BEGIN;
             ALTER TABLE campaigns ADD COLUMN initial_state_json TEXT;
             ALTER TABLE campaigns ADD COLUMN initial_choices_json TEXT NOT NULL DEFAULT '[]';
             UPDATE campaigns SET initial_state_json = (
               SELECT t.state_json FROM turns t
               WHERE t.campaign_id = campaigns.id AND t.state_json IS NOT NULL
               ORDER BY t.idx LIMIT 1
             ) WHERE initial_state_json IS NULL;
             UPDATE campaigns SET initial_state_json = state_json
             WHERE initial_state_json IS NULL;
             PRAGMA user_version = 8;
             COMMIT;",
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/* ----------------------------- models ----------------------------- */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolModules {
    pub dice: bool,
    pub stats: bool,
    pub inventory: bool,
    pub world: bool,
}

impl Default for ToolModules {
    fn default() -> Self {
        Self {
            dice: true,
            stats: true,
            inventory: true,
            world: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookCharacter {
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookProfile {
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub world: String,
    #[serde(default)]
    pub tone: String,
    #[serde(default)]
    pub rules: String,
    #[serde(default)]
    pub characters: Vec<BookCharacter>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CastMember {
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub description: String,
    /// Book hero this player character replaces; empty when playing the hero.
    #[serde(default)]
    pub replaces: String,
    #[serde(default)]
    pub player: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSummary {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
    pub chapters: i64,
    pub words: i64,
    pub chars: i64,
    pub added_at: i64,
    pub progress_chapter: Option<i64>,
    pub progress_scroll: Option<f64>,
    /// A model-generated profile exists and can guide plot/universe campaigns.
    pub has_profile: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookChapterMeta {
    pub idx: i64,
    pub title: String,
    pub words: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookDetail {
    pub book: BookSummary,
    pub chapters: Vec<BookChapterMeta>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookText {
    pub idx: i64,
    pub title: String,
    pub body: String,
    pub chapters: i64,
}

/// One canon beat for plot-driven campaigns. `before` is already-played text
/// for continuity, `fragment` is the only part the model may adapt this turn.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookScene {
    pub chapter: i64,
    pub chapters: i64,
    pub title: String,
    pub before: String,
    pub fragment: String,
    /// Canon ahead of the current beat. The model knows it to steer the plot,
    /// while the interface never shows it to the player.
    pub future: String,
    pub cursor: i64,
    pub next_cursor: i64,
    pub chars: i64,
    pub chapter_end: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CampaignSummary {
    pub id: String,
    pub title: String,
    pub mode: String,
    pub book_id: Option<String>,
    pub book_title: Option<String>,
    pub premise: Option<String>,
    pub chapter: i64,
    /// `plot` follows the book, `universe` only borrows its world.
    pub book_mode: String,
    /// Character offset inside the current chapter that the story has reached.
    pub book_cursor: i64,
    /// 0..1: how strictly plot campaigns follow the book.
    pub book_adherence: f64,
    /// Model-written opening scene, shown before the first player turn.
    pub opening: Option<String>,
    /// Provider chosen when the campaign was created (or last changed).
    pub provider_id: Option<String>,
    /// Whether the model may spend tokens on hidden reasoning.
    pub reasoning: bool,
    pub modules: ToolModules,
    /// Player character and the book hero they replace.
    pub cast: Vec<CastMember>,
    pub turns: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecord {
    pub idx: i64,
    pub action: String,
    pub narration: String,
    pub choices: Value,
    pub tools: Value,
    pub warnings: Value,
    pub raw: Option<String>,
    pub created_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CampaignDetail {
    pub campaign: CampaignSummary,
    pub state: Value,
    pub choices: Value,
    pub turns: Vec<TurnRecord>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub books: Vec<BookSummary>,
    pub campaigns: Vec<CampaignSummary>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewCampaign {
    pub title: String,
    pub mode: String,
    pub book_id: Option<String>,
    pub premise: Option<String>,
    #[serde(default = "default_book_mode")]
    pub book_mode: String,
    #[serde(default = "default_adherence")]
    pub book_adherence: f64,
    #[serde(default)]
    pub opening: Option<String>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default = "default_reasoning")]
    pub reasoning: bool,
    pub state: Value,
    pub choices: Value,
    #[serde(default)]
    pub modules: ToolModules,
    #[serde(default)]
    pub cast: Vec<CastMember>,
}

/* ----------------------------- rows ----------------------------- */

fn book_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<BookSummary> {
    Ok(BookSummary {
        id: row.get("id")?,
        title: row.get("title")?,
        author: row.get("author")?,
        format: row.get("format")?,
        chapters: row.get("chapter_count")?,
        words: row.get("words")?,
        chars: row.get("chars")?,
        added_at: row.get("added_at")?,
        progress_chapter: row.get("progress_chapter").unwrap_or(None),
        progress_scroll: row.get("progress_scroll").unwrap_or(None),
        has_profile: row.get("has_profile").unwrap_or(false),
    })
}

fn campaign_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<CampaignSummary> {
    Ok(CampaignSummary {
        id: row.get("id")?,
        title: row.get("title")?,
        mode: row.get("mode")?,
        book_id: row.get("book_id")?,
        book_title: row.get("book_title").unwrap_or(None),
        premise: row.get("premise")?,
        chapter: row.get("chapter")?,
        book_mode: row.get("book_mode").unwrap_or_else(|_| default_book_mode()),
        book_cursor: row.get("book_cursor").unwrap_or(0),
        book_adherence: row.get("book_adherence").unwrap_or(0.7),
        opening: row.get("opening").unwrap_or(None),
        provider_id: row.get("provider_id").unwrap_or(None),
        reasoning: row
            .get::<_, i64>("reasoning")
            .map(|value| value != 0)
            .unwrap_or(true),
        modules: row
            .get::<_, String>("modules_json")
            .ok()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        cast: row
            .get::<_, String>("cast_json")
            .ok()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        turns: row.get("turn_count").unwrap_or(0),
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

const BOOK_SELECT: &str =
    "SELECT b.id, b.title, b.author, b.format, b.chapter_count, b.words, b.chars,
        b.added_at, p.chapter AS progress_chapter, p.scroll AS progress_scroll,
        (b.profile_json IS NOT NULL) AS has_profile
   FROM books b LEFT JOIN reading_progress p ON p.book_id = b.id";

const CAMPAIGN_SELECT: &str =
    "SELECT c.id, c.title, c.mode, c.book_id, b.title AS book_title, c.premise,
        c.chapter, c.book_mode, c.book_cursor, c.book_adherence, c.opening, c.provider_id,
        c.reasoning, c.modules_json, c.cast_json, c.created_at, c.updated_at,
        (SELECT COUNT(*) FROM turns t WHERE t.campaign_id = c.id) AS turn_count
   FROM campaigns c LEFT JOIN books b ON b.id = c.book_id";

/* ----------------------------- commands ----------------------------- */

#[tauri::command]
pub fn library_snapshot(db: State<'_, Db>) -> Result<Snapshot, String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;

    let mut books_stmt = connection
        .prepare(&format!("{BOOK_SELECT} ORDER BY b.added_at DESC"))
        .map_err(|error| error.to_string())?;
    let books = books_stmt
        .query_map([], book_row)
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;

    let mut campaigns_stmt = connection
        .prepare(&format!("{CAMPAIGN_SELECT} ORDER BY c.updated_at DESC"))
        .map_err(|error| error.to_string())?;
    let campaigns = campaigns_stmt
        .query_map([], campaign_row)
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;

    Ok(Snapshot { books, campaigns })
}

#[tauri::command]
pub fn book_import(db: State<'_, Db>, path: String) -> Result<BookSummary, String> {
    let file = std::path::PathBuf::from(&path);
    let bytes =
        std::fs::read(&file).map_err(|error| format!("Не удалось прочитать файл: {error}"))?;
    let parsed = crate::books::parse(&file, &bytes)?;

    let id = new_id();
    let added_at = now_ms();
    let format = file
        .extension()
        .map(|value| value.to_string_lossy().to_lowercase())
        .unwrap_or_else(|| "txt".to_string());
    let words: i64 = parsed
        .chapters
        .iter()
        .map(|chapter| chapter.body.split_whitespace().count() as i64)
        .sum();
    let chars: i64 = parsed
        .chapters
        .iter()
        .map(|chapter| chapter.body.chars().count() as i64)
        .sum();
    let title = parsed.title.clone();

    let mut connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "INSERT INTO books (id, title, author, format, source_path, chapter_count, words, chars, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                title,
                parsed.author,
                format,
                path,
                parsed.chapters.len() as i64,
                words,
                chars,
                added_at
            ],
        )
        .map_err(|error| error.to_string())?;

    for (index, chapter) in parsed.chapters.iter().enumerate() {
        transaction
            .execute(
                "INSERT INTO book_chapters (book_id, idx, title, body, words) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    id,
                    index as i64,
                    chapter.title,
                    chapter.body,
                    chapter.body.split_whitespace().count() as i64
                ],
            )
            .map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;

    let book = connection
        .query_row(
            &format!("{BOOK_SELECT} WHERE b.id = ?1"),
            params![id],
            book_row,
        )
        .map_err(|error| error.to_string())?;
    Ok(book)
}

#[tauri::command]
pub fn book_detail(db: State<'_, Db>, book_id: String) -> Result<BookDetail, String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let book = connection
        .query_row(
            &format!("{BOOK_SELECT} WHERE b.id = ?1"),
            params![book_id],
            book_row,
        )
        .map_err(|error| format!("Книга не найдена: {error}"))?;

    let mut statement = connection
        .prepare("SELECT idx, title, words FROM book_chapters WHERE book_id = ?1 ORDER BY idx")
        .map_err(|error| error.to_string())?;
    let chapters = statement
        .query_map(params![book_id], |row| {
            Ok(BookChapterMeta {
                idx: row.get(0)?,
                title: row.get(1)?,
                words: row.get(2)?,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;

    Ok(BookDetail { book, chapters })
}

#[tauri::command]
pub fn book_chapter(db: State<'_, Db>, book_id: String, idx: i64) -> Result<BookText, String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let chapters: i64 = connection
        .query_row(
            "SELECT chapter_count FROM books WHERE id = ?1",
            params![book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("Книга не найдена: {error}"))?;
    let clamped = idx.clamp(0, (chapters - 1).max(0));

    let (title, body) = connection
        .query_row(
            "SELECT title, body FROM book_chapters WHERE book_id = ?1 AND idx = ?2",
            params![book_id, clamped],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .map_err(|error| format!("Глава не найдена: {error}"))?;

    Ok(BookText {
        idx: clamped,
        title,
        body,
        chapters,
    })
}

/// Returns the next canon beat without revealing anything past it.
///
/// `cursor` is a character offset in the chapter. The model receives played
/// text (`before`) for continuity and one `fragment` to dramatise. Whatever
/// happens after the fragment stays hidden until the next turn, which is what
/// keeps an LLM from racing to the chapter's ending.
#[tauri::command]
pub fn book_scene(
    db: State<'_, Db>,
    book_id: String,
    chapter: i64,
    cursor: i64,
    back: i64,
    ahead: i64,
    plot_ahead: Option<i64>,
) -> Result<BookScene, String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let chapters: i64 = connection
        .query_row(
            "SELECT chapter_count FROM books WHERE id = ?1",
            params![book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("Книга не найдена: {error}"))?;
    let clamped = chapter.clamp(0, (chapters - 1).max(0));

    let (title, body): (String, String) = connection
        .query_row(
            "SELECT title, body FROM book_chapters WHERE book_id = ?1 AND idx = ?2",
            params![book_id, clamped],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| format!("Глава не найдена: {error}"))?;

    let (before, fragment, future, next_cursor, total, chapter_end) =
        scene_slice(&body, cursor, back, ahead, plot_ahead.unwrap_or(0));

    Ok(BookScene {
        chapter: clamped,
        chapters,
        title,
        before,
        fragment,
        future,
        cursor: cursor.clamp(0, total),
        next_cursor,
        chars: total,
        chapter_end,
    })
}

/// Pure canon slicer: played text, the next beat, the canon after it, and how
/// far the cursor moves. `future` is for the model only; the UI never renders it.
fn scene_slice(
    body: &str,
    cursor: i64,
    back: i64,
    ahead: i64,
    plot_ahead: i64,
) -> (String, String, String, i64, i64, bool) {
    let chars: Vec<char> = body.chars().collect();
    let total = chars.len() as i64;
    let cursor = cursor.clamp(0, total);
    let back = back.max(0);
    let ahead = ahead.max(200);

    let before_start = (cursor - back).max(0);
    let before: String = chars[before_start as usize..cursor as usize]
        .iter()
        .collect();

    let window_end = (cursor + ahead).min(total);
    let window: String = chars[cursor as usize..window_end as usize].iter().collect();
    let chapter_end = window_end >= total;

    // Prefer to stop on a paragraph boundary so a beat does not end mid-sentence.
    let mut fragment = window.trim_end().to_string();
    if !chapter_end {
        if let Some(index) = fragment.rfind("\n\n") {
            if index > fragment.len() / 3 {
                fragment.truncate(index);
            }
        }
    }
    let fragment = fragment.trim_end().to_string();
    let fragment_empty = fragment.is_empty();
    let next_cursor = cursor + fragment.chars().count() as i64;

    let future_start = (next_cursor as usize).min(chars.len());
    let future_end = (future_start + plot_ahead.max(0) as usize).min(chars.len());
    let future: String = chars[future_start..future_end].iter().collect();

    (
        before,
        fragment,
        future,
        next_cursor,
        total,
        chapter_end && fragment_empty,
    )
}

/// Merges several books into one virtual book, preserving the given order.
/// Chapters keep their own titles, prefixed with the source book.
#[tauri::command]
pub fn book_merge(
    db: State<'_, Db>,
    book_ids: Vec<String>,
    title: Option<String>,
) -> Result<BookSummary, String> {
    if book_ids.len() < 2 {
        return Err("Для объединения нужны минимум две книги".to_string());
    }

    let mut connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;

    let mut source_titles: Vec<String> = Vec::new();
    let mut chapters: Vec<(String, String)> = Vec::new();

    for book_id in &book_ids {
        let source_title: String = transaction
            .query_row(
                "SELECT title FROM books WHERE id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("Книга не найдена: {error}"))?;
        let mut statement = transaction
            .prepare("SELECT title, body FROM book_chapters WHERE book_id = ?1 ORDER BY idx")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![book_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?;
        for (chapter_title, body) in rows {
            if body.trim().is_empty() {
                continue;
            }
            chapters.push((format!("{source_title} — {chapter_title}"), body));
        }
        source_titles.push(source_title);
    }
    drop(transaction);

    if chapters.is_empty() {
        return Err("В выбранных книгах нет текста".to_string());
    }

    let merged_title = title
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| source_titles.join(" + "));
    let id = new_id();
    let words: i64 = chapters
        .iter()
        .map(|(_, body)| body.split_whitespace().count() as i64)
        .sum();
    let chars: i64 = chapters
        .iter()
        .map(|(_, body)| body.chars().count() as i64)
        .sum();

    let mut connection = connection;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "INSERT INTO books (id, title, author, format, source_path, chapter_count, words, chars, added_at)
             VALUES (?1, ?2, NULL, 'merged', NULL, ?3, ?4, ?5, ?6)",
            params![
                id,
                merged_title,
                chapters.len() as i64,
                words,
                chars,
                now_ms()
            ],
        )
        .map_err(|error| error.to_string())?;
    for (index, (chapter_title, body)) in chapters.iter().enumerate() {
        transaction
            .execute(
                "INSERT INTO book_chapters (book_id, idx, title, body, words) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    id,
                    index as i64,
                    chapter_title,
                    body,
                    body.split_whitespace().count() as i64
                ],
            )
            .map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;

    connection
        .query_row(
            &format!("{BOOK_SELECT} WHERE b.id = ?1"),
            params![id],
            book_row,
        )
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn book_delete(db: State<'_, Db>, book_id: String) -> Result<(), String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    connection
        .execute("DELETE FROM books WHERE id = ?1", params![book_id])
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn book_progress(
    db: State<'_, Db>,
    book_id: String,
    chapter: i64,
    scroll: f64,
) -> Result<(), String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    connection
        .execute(
            "INSERT INTO reading_progress (book_id, chapter, scroll, updated_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(book_id) DO UPDATE SET chapter = excluded.chapter, scroll = excluded.scroll, updated_at = excluded.updated_at",
            params![book_id, chapter, scroll, now_ms()],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn book_profile_get(db: State<'_, Db>, book_id: String) -> Result<Option<BookProfile>, String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let raw: Option<String> = connection
        .query_row(
            "SELECT profile_json FROM books WHERE id = ?1",
            params![book_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .flatten();
    Ok(raw.and_then(|json| serde_json::from_str(&json).ok()))
}

#[tauri::command]
pub fn book_profile_set(
    db: State<'_, Db>,
    book_id: String,
    profile: BookProfile,
) -> Result<(), String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    connection
        .execute(
            "UPDATE books SET profile_json = ?2 WHERE id = ?1",
            params![
                book_id,
                serde_json::to_string(&profile).map_err(|error| error.to_string())?
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn book_profile_delete(db: State<'_, Db>, book_id: String) -> Result<(), String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    connection
        .execute(
            "UPDATE books SET profile_json = NULL WHERE id = ?1",
            params![book_id],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn all_book_text(connection: &Connection, book_id: &str) -> Result<String, String> {
    let mut statement = connection
        .prepare("SELECT body FROM book_chapters WHERE book_id = ?1 ORDER BY idx")
        .map_err(|error| error.to_string())?;
    let chapters = statement
        .query_map(params![book_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    Ok(chapters.join("\n\n"))
}

fn is_name_stopword(word: &str) -> bool {
    const WORDS: &[&str] = &[
        "the",
        "a",
        "an",
        "and",
        "or",
        "but",
        "if",
        "then",
        "when",
        "where",
        "who",
        "what",
        "why",
        "how",
        "he",
        "she",
        "they",
        "we",
        "you",
        "i",
        "it",
        "his",
        "her",
        "their",
        "our",
        "your",
        "my",
        "this",
        "that",
        "these",
        "those",
        "there",
        "here",
        "chapter",
        "part",
        "book",
        "act",
        "scene",
        "mr",
        "mrs",
        "miss",
        "sir",
        "lord",
        "lady",
        "он",
        "она",
        "они",
        "оно",
        "мы",
        "вы",
        "я",
        "ты",
        "но",
        "и",
        "а",
        "или",
        "если",
        "когда",
        "где",
        "кто",
        "что",
        "как",
        "это",
        "тот",
        "эта",
        "эти",
        "там",
        "здесь",
        "глава",
        "часть",
        "книга",
        "господин",
        "госпожа",
        "мистер",
        "миссис",
    ];
    WORDS.contains(&word)
}

/// Heuristic fallback: frequent capitalised names, used when the model profile
/// has not been extracted yet. The UI lets the player type any other name.
fn extract_characters(text: &str) -> Vec<BookCharacter> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut word = String::new();
    let mut words: Vec<String> = Vec::new();

    let flush_word = |word: &mut String, words: &mut Vec<String>| {
        if !word.is_empty() {
            words.push(std::mem::take(word));
        }
    };

    for ch in text.chars() {
        if ch.is_alphabetic() || ch == '\'' || ch == '-' {
            word.push(ch);
        } else {
            flush_word(&mut word, &mut words);
            if matches!(
                ch,
                '.' | '!'
                    | '?'
                    | '\n'
                    | '\r'
                    | ':'
                    | ';'
                    | '…'
                    | '—'
                    | '–'
                    | '"'
                    | '«'
                    | '»'
                    | '('
                    | ')'
            ) {
                words.push(String::new());
            }
        }
    }
    flush_word(&mut word, &mut words);

    let mut sequence: Vec<String> = Vec::new();
    let flush_sequence = |sequence: &mut Vec<String>, counts: &mut HashMap<String, usize>| {
        if !sequence.is_empty() {
            let key = sequence.join(" ");
            if key.chars().count() <= 48 {
                *counts.entry(key).or_insert(0) += 1;
            }
            sequence.clear();
        }
    };

    for token in words {
        if token.is_empty() {
            flush_sequence(&mut sequence, &mut counts);
            continue;
        }
        let lower = token.to_lowercase();
        let uppercase = token
            .chars()
            .next()
            .map(|ch| ch.is_uppercase())
            .unwrap_or(false);
        if !uppercase || is_name_stopword(&lower) || token.chars().count() < 2 {
            flush_sequence(&mut sequence, &mut counts);
            continue;
        }
        sequence.push(token);
        if sequence.len() >= 3 {
            flush_sequence(&mut sequence, &mut counts);
        }
    }
    flush_sequence(&mut sequence, &mut counts);

    let mut ranked: Vec<(String, usize)> = counts
        .into_iter()
        .filter(|(name, count)| *count >= 3 && name.chars().count() >= 3)
        .collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    ranked
        .into_iter()
        .take(16)
        .map(|(name, _)| BookCharacter {
            name,
            role: String::new(),
            description: String::new(),
        })
        .collect()
}

#[tauri::command]
pub async fn book_characters(
    db: State<'_, Db>,
    book_id: String,
) -> Result<Vec<BookCharacter>, String> {
    // This scans the whole book on a fallback path, so it must not run on the
    // UI thread. The async command keeps the window responsive on big novels.
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let profile: Option<String> = connection
        .query_row(
            "SELECT profile_json FROM books WHERE id = ?1",
            params![book_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .flatten();
    if let Some(profile) = profile.and_then(|json| serde_json::from_str::<BookProfile>(&json).ok())
    {
        if !profile.characters.is_empty() {
            return Ok(profile.characters);
        }
    }
    let text = all_book_text(&connection, &book_id)?;
    let sample: String = text.chars().take(500_000).collect();
    drop(connection);
    Ok(extract_characters(&sample))
}

#[tauri::command]
pub fn campaign_create(db: State<'_, Db>, input: NewCampaign) -> Result<CampaignSummary, String> {
    if input.title.trim().is_empty() {
        return Err("Название кампании не может быть пустым".to_string());
    }
    let referential_error = match (&input.mode[..], &input.book_id) {
        ("book", None) => Some("Для режима «по книге» нужна книга"),
        _ => None,
    };
    if let Some(message) = referential_error {
        return Err(message.to_string());
    }

    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let id = new_id();
    let timestamp = now_ms();
    connection
        .execute(
            "INSERT INTO campaigns (id, title, mode, book_id, premise, chapter, book_mode, book_cursor, book_adherence, opening, provider_id, reasoning, state_json, choices_json, modules_json, cast_json, initial_state_json, initial_choices_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, 0, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?11, ?12, ?15, ?15)",
            params![
                id,
                input.title.trim(),
                input.mode,
                input.book_id,
                input.premise,
                input.book_mode,
                input.book_adherence.clamp(0.0, 1.0),
                input.opening,
                input.provider_id,
                input.reasoning as i64,
                serde_json::to_string(&input.state).unwrap_or_else(|_| "{}".to_string()),
                serde_json::to_string(&input.choices).unwrap_or_else(|_| "[]".to_string()),
                serde_json::to_string(&input.modules).unwrap_or_else(|_| "{}".to_string()),
                serde_json::to_string(&input.cast).unwrap_or_else(|_| "[]".to_string()),
                timestamp
            ],
        )
        .map_err(|error| error.to_string())?;

    connection
        .query_row(
            &format!("{CAMPAIGN_SELECT} WHERE c.id = ?1"),
            params![id],
            campaign_row,
        )
        .map_err(|error| error.to_string())
}

struct CampaignCopySource {
    title: String,
    mode: String,
    book_id: Option<String>,
    premise: Option<String>,
    book_mode: String,
    book_adherence: f64,
    opening: Option<String>,
    provider_id: Option<String>,
    reasoning: i64,
    modules_json: String,
    cast_json: String,
    initial_state_json: Option<String>,
    state_json: String,
    initial_choices_json: String,
    choices_json: String,
}

/// Turns any snapshot into a playable starting state. Legacy campaigns only
/// have their earliest turn snapshot, so this removes that first turn's XP and
/// puts the hero back at full health.
fn starter_snapshot(raw: &str) -> String {
    let mut value: Value = serde_json::from_str(raw).unwrap_or(Value::Null);
    if let Some(object) = value.as_object_mut() {
        object.insert("turn".to_string(), Value::from(0));
        if let Some(character) = object.get_mut("character").and_then(Value::as_object_mut) {
            character.insert("xp".to_string(), Value::from(0));
            if let Some(max_hp) = character.get("maxHp").cloned() {
                character.insert("hp".to_string(), max_hp);
            }
        }
    }
    serde_json::to_string(&value).unwrap_or_else(|_| raw.to_string())
}

/// Duplicates a campaign from its creation snapshot: same world, character and
/// opening, zero turns.
#[tauri::command]
pub fn campaign_duplicate(
    db: State<'_, Db>,
    campaign_id: String,
    title: Option<String>,
) -> Result<CampaignSummary, String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let source = connection
        .query_row(
            "SELECT title, mode, book_id, premise, book_mode, book_adherence, opening,
                    provider_id, reasoning, modules_json, cast_json, initial_state_json,
                    state_json, initial_choices_json, choices_json
               FROM campaigns WHERE id = ?1",
            params![campaign_id],
            |row| {
                Ok(CampaignCopySource {
                    title: row.get(0)?,
                    mode: row.get(1)?,
                    book_id: row.get(2)?,
                    premise: row.get(3)?,
                    book_mode: row.get(4)?,
                    book_adherence: row.get(5)?,
                    opening: row.get(6)?,
                    provider_id: row.get(7)?,
                    reasoning: row.get(8)?,
                    modules_json: row.get(9)?,
                    cast_json: row.get(10)?,
                    initial_state_json: row.get(11)?,
                    state_json: row.get(12)?,
                    initial_choices_json: row.get(13)?,
                    choices_json: row.get(14)?,
                })
            },
        )
        .map_err(|error| format!("Кампания не найдена: {error}"))?;

    let state_json = starter_snapshot(
        source
            .initial_state_json
            .as_deref()
            .unwrap_or(&source.state_json),
    );
    let choices_json = if source.initial_choices_json.trim().is_empty() {
        source.choices_json
    } else {
        source.initial_choices_json
    };
    let title = title
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("{} (копия)", source.title));

    let id = new_id();
    let timestamp = now_ms();
    connection
        .execute(
            "INSERT INTO campaigns (id, title, mode, book_id, premise, chapter, book_mode, book_cursor, book_adherence, opening, provider_id, reasoning, state_json, choices_json, modules_json, cast_json, initial_state_json, initial_choices_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, 0, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?11, ?12, ?15, ?15)",
            params![
                id,
                title,
                source.mode,
                source.book_id,
                source.premise,
                source.book_mode,
                source.book_adherence,
                source.opening,
                source.provider_id,
                source.reasoning,
                state_json,
                choices_json,
                source.modules_json,
                source.cast_json,
                timestamp
            ],
        )
        .map_err(|error| error.to_string())?;

    connection
        .query_row(
            &format!("{CAMPAIGN_SELECT} WHERE c.id = ?1"),
            params![id],
            campaign_row,
        )
        .map_err(|error| error.to_string())
}

/// Returns a campaign to its creation snapshot and deletes every turn. Used by
/// “regenerate the last turn” when the last turn is also the first one.
#[tauri::command]
pub fn campaign_restart(db: State<'_, Db>, campaign_id: String) -> Result<CampaignDetail, String> {
    let mut connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let (initial_state, state_json, initial_choices): (Option<String>, String, String) = connection
        .query_row(
            "SELECT initial_state_json, state_json, initial_choices_json FROM campaigns WHERE id = ?1",
            params![campaign_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| format!("Кампания не найдена: {error}"))?;
    let state_json = starter_snapshot(initial_state.as_deref().unwrap_or(&state_json));

    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "DELETE FROM turns WHERE campaign_id = ?1",
            params![campaign_id],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE campaigns SET state_json = ?2, choices_json = ?3,
                chapter = 0, book_cursor = 0, updated_at = ?4 WHERE id = ?1",
            params![campaign_id, state_json, initial_choices, now_ms()],
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;

    campaign_detail_impl(&connection, &campaign_id)
}

#[tauri::command]
pub fn campaign_detail(db: State<'_, Db>, campaign_id: String) -> Result<CampaignDetail, String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    campaign_detail_impl(&connection, &campaign_id)
}

fn campaign_detail_impl(
    connection: &Connection,
    campaign_id: &str,
) -> Result<CampaignDetail, String> {
    let campaign = connection
        .query_row(
            &format!("{CAMPAIGN_SELECT} WHERE c.id = ?1"),
            params![campaign_id],
            campaign_row,
        )
        .map_err(|error| format!("Кампания не найдена: {error}"))?;

    let (state_json, choices_json): (String, String) = connection
        .query_row(
            "SELECT state_json, choices_json FROM campaigns WHERE id = ?1",
            params![campaign_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| error.to_string())?;

    let mut statement = connection
        .prepare(
            "SELECT idx, action, narration, choices_json, tools_json, warnings_json, raw, created_at
               FROM turns WHERE campaign_id = ?1 ORDER BY idx",
        )
        .map_err(|error| error.to_string())?;
    let turns = statement
        .query_map(params![campaign_id], |row| {
            let choices: String = row.get(3)?;
            let tools: String = row.get(4)?;
            let warnings: String = row.get(5)?;
            Ok(TurnRecord {
                idx: row.get(0)?,
                action: row.get(1)?,
                narration: row.get(2)?,
                choices: serde_json::from_str(&choices).unwrap_or(Value::Array(vec![])),
                tools: serde_json::from_str(&tools).unwrap_or(Value::Array(vec![])),
                warnings: serde_json::from_str(&warnings).unwrap_or(Value::Array(vec![])),
                raw: row.get(6)?,
                created_at: row.get(7)?,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;

    Ok(CampaignDetail {
        campaign,
        state: serde_json::from_str(&state_json).unwrap_or(Value::Null),
        choices: serde_json::from_str(&choices_json).unwrap_or(Value::Array(vec![])),
        turns,
    })
}

#[tauri::command]
pub fn campaign_save(
    db: State<'_, Db>,
    campaign_id: String,
    state: Value,
    choices: Value,
    chapter: Option<i64>,
    book_cursor: Option<i64>,
    modules: Option<ToolModules>,
) -> Result<(), String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let modules_json = modules
        .as_ref()
        .map(|value| serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string()));
    connection
        .execute(
            "UPDATE campaigns SET state_json = ?2, choices_json = ?3,
                chapter = COALESCE(?4, chapter),
                modules_json = COALESCE(?5, modules_json),
                book_cursor = COALESCE(?7, book_cursor), updated_at = ?6
              WHERE id = ?1",
            params![
                campaign_id,
                serde_json::to_string(&state).unwrap_or_else(|_| "{}".to_string()),
                serde_json::to_string(&choices).unwrap_or_else(|_| "[]".to_string()),
                chapter,
                modules_json,
                now_ms(),
                book_cursor
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Changes the model setup of an existing campaign. `None` leaves a field as is;
/// passing a provider id switches the campaign to that provider from now on.
#[tauri::command]
pub fn campaign_meta_update(
    db: State<'_, Db>,
    campaign_id: String,
    provider_id: Option<String>,
    reasoning: Option<bool>,
) -> Result<(), String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    connection
        .execute(
            "UPDATE campaigns SET
                provider_id = CASE WHEN ?2 = '' THEN NULL ELSE COALESCE(?2, provider_id) END,
                reasoning = COALESCE(?3, reasoning), updated_at = ?4
              WHERE id = ?1",
            params![
                campaign_id,
                provider_id,
                reasoning.map(|value| value as i64),
                now_ms()
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn campaign_delete(db: State<'_, Db>, campaign_id: String) -> Result<(), String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    connection
        .execute("DELETE FROM campaigns WHERE id = ?1", params![campaign_id])
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Saves the model-written opening scene. It is shown until the first turn and
/// never overwrites the user's premise.
#[tauri::command]
pub fn campaign_opening_set(
    db: State<'_, Db>,
    campaign_id: String,
    opening: String,
) -> Result<(), String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    connection
        .execute(
            "UPDATE campaigns SET opening = ?2, updated_at = ?3 WHERE id = ?1",
            params![campaign_id, opening, now_ms()],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Removes the last turn. Used when a cancelled generation managed to persist
/// before the interface noticed the cancel.
#[tauri::command]
pub fn turn_delete_last(db: State<'_, Db>, campaign_id: String) -> Result<Option<i64>, String> {
    let connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let last: Option<i64> = connection
        .query_row(
            "SELECT MAX(idx) FROM turns WHERE campaign_id = ?1",
            params![campaign_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .flatten();
    if let Some(idx) = last {
        connection
            .execute(
                "DELETE FROM turns WHERE campaign_id = ?1 AND idx = ?2",
                params![campaign_id, idx],
            )
            .map_err(|error| error.to_string())?;
        connection
            .execute(
                "UPDATE campaigns SET updated_at = ?2 WHERE id = ?1",
                params![campaign_id, now_ms()],
            )
            .map_err(|error| error.to_string())?;
    }
    Ok(last)
}

#[tauri::command]
pub fn turn_append(
    db: State<'_, Db>,
    campaign_id: String,
    action: String,
    narration: String,
    choices: Value,
    tools: Value,
    warnings: Value,
    raw: Option<String>,
    state: Option<Value>,
    book_cursor: Option<i64>,
) -> Result<TurnRecord, String> {
    let mut connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    append_turn(
        &mut connection,
        &campaign_id,
        action,
        narration,
        choices,
        tools,
        warnings,
        raw,
        state,
        book_cursor,
    )
}

/// Appends a turn inside a transaction: the index is derived from the current
/// maximum, so two quick saves cannot collide on the same number.
fn append_turn(
    connection: &mut Connection,
    campaign_id: &str,
    action: String,
    narration: String,
    choices: Value,
    tools: Value,
    warnings: Value,
    raw: Option<String>,
    state: Option<Value>,
    book_cursor: Option<i64>,
) -> Result<TurnRecord, String> {
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;

    let idx: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(idx) + 1, 0) FROM turns WHERE campaign_id = ?1",
            params![campaign_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let id = new_id();
    let created_at = now_ms();
    let choices_json = serde_json::to_string(&choices).unwrap_or_else(|_| "[]".to_string());
    let tools_json = serde_json::to_string(&tools).unwrap_or_else(|_| "[]".to_string());
    let warnings_json = serde_json::to_string(&warnings).unwrap_or_else(|_| "[]".to_string());
    let state_json = state
        .as_ref()
        .and_then(|value| serde_json::to_string(value).ok());

    transaction
        .execute(
            "INSERT INTO turns (id, campaign_id, idx, action, narration, choices_json, tools_json, warnings_json, raw, state_json, book_cursor, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                id,
                campaign_id,
                idx,
                action,
                narration,
                choices_json,
                tools_json,
                warnings_json,
                raw,
                state_json,
                book_cursor,
                created_at
            ],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE campaigns SET updated_at = ?2 WHERE id = ?1",
            params![campaign_id, created_at],
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;

    Ok(TurnRecord {
        idx,
        action,
        narration,
        choices,
        tools,
        warnings,
        raw,
        created_at,
    })
}

/// Moves the campaign back to the state immediately after turn `idx`: later
/// turns are deleted and the saved snapshot becomes current again.
#[tauri::command]
pub fn campaign_rewind(
    db: State<'_, Db>,
    campaign_id: String,
    idx: i64,
) -> Result<CampaignDetail, String> {
    let mut connection = db.0.lock().map_err(|_| "База занята".to_string())?;
    let row: Option<(Option<String>, String, Option<i64>)> = connection
        .query_row(
            "SELECT state_json, choices_json, book_cursor FROM turns WHERE campaign_id = ?1 AND idx = ?2",
            params![campaign_id, idx],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let (state_json, choices_json, book_cursor) =
        row.ok_or_else(|| "Этот ход не найден в истории".to_string())?;
    let state_json = state_json.ok_or_else(|| {
        "Для этого хода нет снимка состояния: откат работает для ходов, созданных в 0.3.5 и позже."
            .to_string()
    })?;
    serde_json::from_str::<Value>(&state_json).map_err(|error| error.to_string())?;

    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "DELETE FROM turns WHERE campaign_id = ?1 AND idx > ?2",
            params![campaign_id, idx],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE campaigns SET state_json = ?2, choices_json = ?3, book_cursor = COALESCE(?4, book_cursor), updated_at = ?5 WHERE id = ?1",
            params![campaign_id, state_json, choices_json, book_cursor, now_ms()],
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;

    campaign_detail_impl(&connection, &campaign_id)
}

// `OptionalExtension` is used by the row helpers above through `get`.
#[allow(dead_code)]
fn _assert_optional_extension(connection: &Connection) -> Option<i64> {
    connection
        .query_row("SELECT 1", [], |row| row.get(0))
        .optional()
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch("PRAGMA foreign_keys = ON;")
            .unwrap();
        migrate(&connection).unwrap();
        connection
    }

    fn seed_campaign(connection: &Connection) -> String {
        let id = "campaign-1".to_string();
        connection
            .execute(
                "INSERT INTO campaigns (id, title, mode, state_json, choices_json, created_at, updated_at)
                 VALUES (?1, 'Test', 'original', '{}', '[]', 1, 1)",
                params![id],
            )
            .unwrap();
        id
    }

    #[test]
    fn starter_snapshot_resets_progress_but_keeps_setup() {
        let raw = r#"{"turn":7,"character":{"name":"Райдер","xp":40,"hp":2,"maxHp":20},"inventory":[{"name":"винтовка","quantity":1}],"location":"лагерь"}"#;
        let state: Value = serde_json::from_str(&starter_snapshot(raw)).unwrap();
        assert_eq!(state["turn"], 0);
        assert_eq!(state["character"]["xp"], 0);
        assert_eq!(state["character"]["hp"], 20);
        assert_eq!(state["location"], "лагерь");
        assert_eq!(state["inventory"][0]["name"], "винтовка");
    }

    #[test]
    fn schema_has_creation_snapshots() {
        let connection = memory();
        let columns: Vec<String> = connection
            .prepare("PRAGMA table_info(campaigns)")
            .unwrap()
            .query_map([], |row| row.get(1))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert!(columns.iter().any(|name| name == "initial_state_json"));
        assert!(columns.iter().any(|name| name == "initial_choices_json"));
    }

    #[test]
    fn canon_slice_never_leaks_future_text() {
        let chapter = format!(
            "{}\n\n{}\n\n{}",
            "Первый фрагмент ".repeat(60),
            "Второй фрагмент ".repeat(60),
            "РАЗВЯЗКА, которую знать рано ".repeat(60)
        );
        let (before, fragment, _future, next, _total, end) = scene_slice(&chapter, 0, 400, 900, 0);
        assert!(before.is_empty());
        assert!(fragment.chars().count() <= 900);
        assert!(!fragment.contains("РАЗВЯЗКА"));
        assert!(!end);
        assert!(next > 0);

        let (played, next_fragment, _future, next2, _total, _end) =
            scene_slice(&chapter, next, 400, 900, 0);
        assert!(!played.is_empty(), "played text gives continuity");
        assert!(next2 > next);
        assert!(!next_fragment.contains("РАЗВЯЗКА"));
    }

    #[test]
    fn future_is_separate_from_the_playable_beat() {
        let chapter = format!(
            "{}\n\n{}\n\n{}",
            "Начало сцены. ".repeat(80),
            "Середина сцены. ".repeat(80),
            "Будущая развязка. ".repeat(80)
        );
        let (_before, fragment, future, _next, _total, _end) =
            scene_slice(&chapter, 0, 0, 400, 10_000);
        assert!(!fragment.is_empty());
        assert!(!future.is_empty());
        assert!(future.contains("Будущая развязка"));
        assert!(!fragment.contains("Будущая развязка"));
    }

    #[test]
    fn canon_slice_reports_the_end_of_a_chapter() {
        let chapter = "Короткая глава.";
        let (_before, fragment, _future, next, total, end) = scene_slice(chapter, 0, 100, 1000, 0);
        assert_eq!(fragment, chapter);
        assert_eq!(next, total);
        // The beat itself is still playable; the end is reported once consumed.
        assert!(!end);

        let (_before, fragment, _future, next, total, end) =
            scene_slice(chapter, total, 100, 1000, 0);
        assert!(fragment.is_empty());
        assert_eq!(next, total);
        assert!(end);
    }

    #[test]
    fn turns_are_numbered_and_deleted_with_the_campaign() {
        let mut connection = memory();
        let campaign = seed_campaign(&connection);

        let first = append_turn(
            &mut connection,
            &campaign,
            "Действие".to_string(),
            "Проза".to_string(),
            serde_json::json!([{"text": "Дальше"}]),
            serde_json::json!([{"name": "dice.roll", "ok": true}]),
            serde_json::json!(["В прозе указано здоровье"]),
            None,
            Some(serde_json::json!({"turn": 1})),
            None,
        )
        .unwrap();
        let second = append_turn(
            &mut connection,
            &campaign,
            "Ещё".to_string(),
            "Ещё проза".to_string(),
            serde_json::json!([]),
            serde_json::json!([]),
            serde_json::json!([]),
            Some("raw".to_string()),
            Some(serde_json::json!({"turn": 2})),
            None,
        )
        .unwrap();

        assert_eq!(first.idx, 0);
        assert_eq!(second.idx, 1);

        let count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM turns WHERE campaign_id = ?1",
                params![campaign],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);

        connection
            .execute("DELETE FROM campaigns WHERE id = ?1", params![campaign])
            .unwrap();
        let left: i64 = connection
            .query_row("SELECT COUNT(*) FROM turns", [], |row| row.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn deleting_a_book_removes_its_chapters_and_progress() {
        let connection = memory();
        connection
            .execute(
                "INSERT INTO books (id, title, format, chapter_count, words, chars, added_at)
                 VALUES ('b1', 'Book', 'txt', 1, 10, 50, 1)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO book_chapters (book_id, idx, title, body, words) VALUES ('b1', 0, 'One', 'text', 1)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO reading_progress (book_id, chapter, scroll, updated_at) VALUES ('b1', 0, 0, 1)",
                [],
            )
            .unwrap();

        connection
            .execute("DELETE FROM books WHERE id = 'b1'", [])
            .unwrap();

        let chapters: i64 = connection
            .query_row("SELECT COUNT(*) FROM book_chapters", [], |row| row.get(0))
            .unwrap();
        let progress: i64 = connection
            .query_row("SELECT COUNT(*) FROM reading_progress", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(chapters, 0);
        assert_eq!(progress, 0);
    }

    #[test]
    fn migration_is_idempotent() {
        let connection = memory();
        migrate(&connection).unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }
}
