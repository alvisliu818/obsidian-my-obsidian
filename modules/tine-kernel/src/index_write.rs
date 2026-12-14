//! 索引写入面：旧内核 `SqliteIndex` + `fileFacts` 的 Rust 等价实现。
//!
//! 与 `index_db.rs`（只读查询）共用同一份 schema 和同一个 `.db`，但用独立的
//! `Connection`。写操作只在这个 `Mutex<IndexWriter>` 上串行，读查询仍走
//! `IndexDb`，所以长时间 `sync/rebuild` 不会把 UI 的查询卡住。
//!
//! 语义来源：`modules/md-editor/src/index/{sqliteSchema,sqliteIndex}.ts` 与
//! `modules/unified-search/src/daemon/daemonMain.ts`。

use crate::markdown_facts::{extract_file, hash_text, FileFacts};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

pub const SCHEMA_VERSION: &str = "4";
pub const META_SCHEMA_KEY: &str = "schema_version";
pub const META_BUILT_KEY: &str = "built_at";
pub const META_DV_IMPL_KEY: &str = "dv_impl";
/// 旧 daemon 与 Rust 的 `DV_PARSE_VERSION` 相同（都是宿主版本号），
/// 单靠 `dv_pages.version` 区分不了实现。这个 meta 标记只在 Rust 全量
/// 回填/重建成功后写入；没有它的旧行一律视为 stale。
pub const DV_IMPL_RUST: &str = "rust-v1";
pub const EXT_LIST_KEY: &str = "ext_list";
pub const MAX_FILE_BYTES: u64 = 2_000_000;
pub const EXT_MAX_BYTES: u64 = 2_000_000;

const TABLE_NAMES: [&str; 12] = [
    "meta",
    "files",
    "blocks",
    "props",
    "tags",
    "links",
    "refs",
    "page_props",
    "eff_refs",
    "cards",
    "supertags",
    "dv_pages",
];

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY, page TEXT NOT NULL DEFAULT '', mtime INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0, hash INTEGER NOT NULL DEFAULT 0, blocks INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS blocks (
  bkey TEXT PRIMARY KEY, block_id TEXT NOT NULL DEFAULT '', path TEXT NOT NULL,
  ord INTEGER NOT NULL, depth INTEGER NOT NULL DEFAULT 0, parent_key TEXT NOT NULL DEFAULT '',
  parent_id TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', marker TEXT,
  page TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_blocks_path ON blocks(path);
CREATE INDEX IF NOT EXISTS idx_blocks_id ON blocks(block_id);
CREATE INDEX IF NOT EXISTS idx_blocks_parent ON blocks(parent_key);
CREATE INDEX IF NOT EXISTS idx_blocks_page ON blocks(page);
CREATE TABLE IF NOT EXISTS props (bkey TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_props_bkey ON props(bkey);
CREATE INDEX IF NOT EXISTS idx_props_key ON props(key, value);
CREATE TABLE IF NOT EXISTS tags (bkey TEXT NOT NULL, tag TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_tags_bkey ON tags(bkey);
CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
CREATE TABLE IF NOT EXISTS links (bkey TEXT NOT NULL, target TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_links_bkey ON links(bkey);
CREATE INDEX IF NOT EXISTS idx_links_target ON links(target);
CREATE TABLE IF NOT EXISTS refs (bkey TEXT NOT NULL, target_id TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_refs_bkey ON refs(bkey);
CREATE INDEX IF NOT EXISTS idx_refs_target ON refs(target_id);
CREATE TABLE IF NOT EXISTS page_props (path TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_page_props_path ON page_props(path);
CREATE TABLE IF NOT EXISTS eff_refs (bkey TEXT NOT NULL, target TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_eff_refs_bkey ON eff_refs(bkey);
CREATE INDEX IF NOT EXISTS idx_eff_refs_target ON eff_refs(target);
CREATE TABLE IF NOT EXISTS cards (
  bkey TEXT PRIMARY KEY, path TEXT NOT NULL, block_id TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL DEFAULT '', answer TEXT NOT NULL DEFAULT '', marker TEXT,
  props_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_cards_path ON cards(path);
CREATE TABLE IF NOT EXISTS supertags (name TEXT PRIMARY KEY, path TEXT NOT NULL, props_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS ext_files (path TEXT PRIMARY KEY, mtime INTEGER NOT NULL, size INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS file_props (
  path TEXT NOT NULL, is_dir INTEGER NOT NULL DEFAULT 0, key TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (path, key)
);
CREATE INDEX IF NOT EXISTS idx_file_props_key_val ON file_props(key, value);
CREATE TABLE IF NOT EXISTS dv_pages (
  path TEXT PRIMARY KEY, mtime INTEGER NOT NULL, size INTEGER NOT NULL,
  version TEXT NOT NULL DEFAULT '', time INTEGER NOT NULL, data TEXT NOT NULL
);
"#;

const FTS_SQL: &str = r#"
CREATE VIRTUAL TABLE IF NOT EXISTS blocks_fts USING fts5(bkey UNINDEXED, path UNINDEXED, text);
CREATE VIRTUAL TABLE IF NOT EXISTS ext_fts USING fts5(bkey UNINDEXED, path UNINDEXED, text);
"#;

#[derive(Clone, Debug, Default)]
struct MetaEntry {
    path: String,
    mtime: i64,
    size: i64,
}

#[derive(Clone, Debug)]
struct FileRow {
    mtime: i64,
    size: i64,
    hash: i64,
    blocks: i64,
}

#[derive(Clone, Debug)]
pub struct WriteOutcome {
    pub data: Value,
    pub changed_paths: Option<Vec<String>>,
    pub version: u64,
}

#[derive(Clone, Debug, PartialEq)]
enum PatternSpec {
    Literal(String),
    Regex(String),
}

#[derive(Clone, Debug, Default)]
struct IgnoreRules {
    blacklist: Vec<PatternSpec>,
    whitelist: Vec<PatternSpec>,
    active: bool,
}

fn regex_meta_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\\^$.*+?()\[\]{}|]").unwrap())
}

fn wrapped_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^/(.+)/([a-z]*)$").unwrap())
}

fn compile_pattern(raw: &str) -> Option<PatternSpec> {
    let body = raw.trim();
    if body.is_empty() {
        return None;
    }
    if let Some(caps) = wrapped_re().captures(body) {
        let pattern = caps.get(1)?.as_str();
        let mut flags = caps.get(2)?.as_str().to_string();
        if !flags.contains('i') {
            flags.push('i');
        }
        flags = flags.chars().filter(|c| *c != 'g' && *c != 'y').collect();
        let mut prefix = String::new();
        for flag in flags.chars() {
            match flag {
                'i' => prefix.push_str("(?i)"),
                'm' => prefix.push_str("(?m)"),
                's' => prefix.push_str("(?s)"),
                _ => {}
            }
        }
        return Regex::new(&format!("{prefix}{pattern}"))
            .ok()
            .map(|_| PatternSpec::Regex(format!("{prefix}{pattern}")));
    }
    if !regex_meta_re().is_match(body) {
        return Some(PatternSpec::Literal(body.to_string()));
    }
    Regex::new(&format!("(?i){body}"))
        .ok()
        .map(|_| PatternSpec::Regex(format!("(?i){body}")))
}

fn compile_pattern_list(items: &[String]) -> Vec<PatternSpec> {
    items
        .iter()
        .filter_map(|item| compile_pattern(item))
        .collect()
}

impl IgnoreRules {
    fn from_config(raw: &Value) -> Self {
        let blacklist = raw
            .get("blacklist")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let whitelist = raw
            .get("whitelist")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let compiled_black = compile_pattern_list(&blacklist);
        Self {
            active: !compiled_black.is_empty(),
            blacklist: compiled_black,
            whitelist: compile_pattern_list(&whitelist),
        }
    }

    fn hit_literal(rel: &str, name: &str, literal: &str) -> bool {
        if name == literal {
            return true;
        }
        rel.split('/')
            .take_while(|segment| *segment != name)
            .any(|segment| segment == literal)
    }

    fn hit_path(rel: &str, name: &str, pattern: &str) -> bool {
        let Ok(re) = Regex::new(pattern) else {
            return false;
        };
        if re.is_match(rel) || re.is_match(name) {
            return true;
        }
        let segments: Vec<&str> = rel.split('/').collect();
        for segment in segments.iter().take(segments.len().saturating_sub(1)) {
            if re.is_match(segment) || re.is_match(&format!("/{segment}/")) {
                return true;
            }
        }
        false
    }

    fn patterns_hit(rel: &str, name: &str, patterns: &[PatternSpec]) -> bool {
        patterns.iter().any(|pattern| match pattern {
            PatternSpec::Literal(literal) => Self::hit_literal(rel, name, literal),
            PatternSpec::Regex(re) => Self::hit_path(rel, name, re),
        })
    }

    fn ignored(&self, rel: &str) -> bool {
        if !self.active {
            return false;
        }
        let name = rel.rsplit('/').next().unwrap_or(rel);
        if !self.whitelist.is_empty() && Self::patterns_hit(rel, name, &self.whitelist) {
            return false;
        }
        Self::patterns_hit(rel, name, &self.blacklist)
    }

    fn pruned(&self, rel: &str) -> bool {
        if !self.active || !self.whitelist.is_empty() {
            return false;
        }
        let name = rel.rsplit('/').next().unwrap_or(rel);
        Self::patterns_hit(rel, name, &self.blacklist)
    }
}

fn hidden_dir(name: &str) -> bool {
    matches!(
        name,
        ".obsidian" | ".trash" | ".git" | ".logseq-editor" | ".versions(SH)"
    )
}

fn is_indexable(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".canvas")
}

fn normalize_slashes(raw: &str) -> String {
    raw.replace('\\', "/")
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn read_text(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&bytes).to_string())
}

fn json_object_string(map: &BTreeMap<String, String>) -> String {
    serde_json::to_string(map).unwrap_or_else(|_| "{}".into())
}

fn count(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |row| row.get(0)).unwrap_or(-1)
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
        params![name],
        |row| row.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}

pub struct IndexWriter {
    conn: Connection,
    vault: PathBuf,
    vault_name: String,
    rules: IgnoreRules,
    ext_fts_enabled: bool,
    ext_fts_rebuild_pending: bool,
    version: u64,
    fts: bool,
    open_exe: String,
    progress_hook: Option<Arc<dyn Fn(u64, u64) + Send + Sync>>,
}

impl IndexWriter {
    pub fn open(
        db_path: &str,
        vault: &str,
        index_ignore: Option<&str>,
        ext_fts_enabled: bool,
    ) -> Result<Self, String> {
        let conn = Connection::open(db_path).map_err(|error| format!("open index db: {error}"))?;
        conn.execute_batch(
            "PRAGMA busy_timeout=5000;
             PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             PRAGMA mmap_size=268435456;",
        )
        .map_err(|error| format!("prepare index db: {error}"))?;
        let rules = index_ignore
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .map(|value| IgnoreRules::from_config(&value))
            .unwrap_or_default();
        let mut writer = Self {
            conn,
            vault: PathBuf::from(vault),
            vault_name: Path::new(vault)
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default(),
            rules,
            ext_fts_enabled,
            ext_fts_rebuild_pending: false,
            version: 0,
            fts: false,
            open_exe: String::new(),
            progress_hook: None,
        };
        writer.ensure_schema()?;
        Ok(writer)
    }

    fn ensure_schema(&mut self) -> Result<(), String> {
        let version: Option<String> = if table_exists(&self.conn, "meta") {
            self.conn
                .query_row(
                    "SELECT value FROM meta WHERE key = ?",
                    params![META_SCHEMA_KEY],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| format!("read schema version: {error}"))?
        } else {
            None
        };
        if version.as_deref() != Some(SCHEMA_VERSION) {
            self.drop_vault_tables();
            self.conn
                .execute_batch(SCHEMA_SQL)
                .map_err(|error| format!("create schema: {error}"))?;
            self.conn
                .execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
                    params![META_SCHEMA_KEY, SCHEMA_VERSION],
                )
                .map_err(|error| format!("set schema version: {error}"))?;
        } else {
            self.conn
                .execute_batch(SCHEMA_SQL)
                .map_err(|error| format!("ensure schema: {error}"))?;
        }
        self.apply_fts();
        Ok(())
    }

    fn drop_vault_tables(&self) {
        for table in TABLE_NAMES {
            let _ = self
                .conn
                .execute_batch(&format!("DROP TABLE IF EXISTS {table};"));
        }
        let _ = self.conn.execute_batch("DROP TABLE IF EXISTS blocks_fts;");
    }

    fn apply_fts(&mut self) {
        let fts = self.conn.execute_batch(FTS_SQL).is_ok();
        self.fts = fts;
        if !fts {
            return;
        }
        let empty = count(&self.conn, "SELECT COUNT(*) FROM blocks_fts") <= 0;
        let blocks = count(&self.conn, "SELECT COUNT(*) FROM blocks");
        if empty && blocks > 0 {
            let _ = self.conn.execute(
                "INSERT INTO blocks_fts (bkey, path, text) SELECT bkey, path, text FROM blocks",
                [],
            );
        }
    }

    pub fn version(&self) -> u64 {
        self.version
    }

    pub fn set_progress_hook(&mut self, hook: Arc<dyn Fn(u64, u64) + Send + Sync>) {
        self.progress_hook = Some(hook);
    }

    pub fn set_open_exe(&mut self, exe: &str) {
        if !exe.trim().is_empty() {
            self.open_exe = exe.trim().to_string();
        }
    }

    fn emit_progress(&self, done: u64, total: u64) {
        if let Some(hook) = &self.progress_hook {
            hook(done, total);
        }
    }

    pub fn bump_version(&mut self) {
        self.version += 1;
    }

    pub fn open_host(&mut self) -> WriteOutcome {
        let mut exe = self.open_exe.clone();
        let mut via = if exe.is_empty() { "" } else { "setConfig" };
        if exe.is_empty() {
            exe = resolve_obsidian_exe();
            if !exe.is_empty() {
                via = "registry";
            }
        }
        if exe.is_empty() {
            eprintln!("[tine-kernel] open failed: no exe source");
            return WriteOutcome {
                data: json!({ "ok": false, "via": "none", "exe": "" }),
                changed_paths: None,
                version: self.version,
            };
        }
        let name = if self.vault_name.trim().is_empty() {
            self.vault
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default()
        } else {
            self.vault_name.clone()
        };
        let url = format!(
            "obsidian://open?vault={}",
            percent_encoding::utf8_percent_encode(&name, percent_encoding::NON_ALPHANUMERIC)
        );
        let spawned = open_detached(&exe, &url);
        WriteOutcome {
            data: json!({
                "ok": spawned.is_ok(),
                "via": via,
                "exe": exe,
            }),
            changed_paths: None,
            version: self.version,
        }
    }

    pub fn host_quit_event() -> Value {
        json!({ "ev": "quitApp" })
    }

    /// 托盘菜单/全局热键用：把一条 `obsidian://` URL 交给前台 Obsidian 处理。
    ///
    /// 内核不知道用户在哪个页面，所以这里只负责把「生成块链接文件」这件事
    /// 转给宿主（插件注册了 `tine-block-link` 协议）。
    pub fn open_url(&mut self, url: &str) -> WriteOutcome {
        let mut exe = self.open_exe.clone();
        let mut via = if exe.is_empty() { "" } else { "setConfig" };
        if exe.is_empty() {
            exe = resolve_obsidian_exe();
            if !exe.is_empty() {
                via = "registry";
            }
        }
        if exe.is_empty() {
            eprintln!("[tine-kernel] open url failed: no exe source");
            return WriteOutcome {
                data: json!({ "ok": false, "via": "none", "exe": "", "url": url }),
                changed_paths: None,
                version: self.version,
            };
        }
        let spawned = open_detached(&exe, url);
        WriteOutcome {
            data: json!({
                "ok": spawned.is_ok(),
                "via": via,
                "exe": exe,
                "url": url,
            }),
            changed_paths: None,
            version: self.version,
        }
    }

    pub fn set_config(&mut self, body: &Value) -> WriteOutcome {
        let exe = body
            .get("obsidianExe")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if !exe.is_empty() {
            self.open_exe = exe;
        }
        let pushed_name = body
            .get("vaultName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if !pushed_name.is_empty() {
            self.vault_name = pushed_name;
        }
        if let Some(ignore) = body.get("indexIgnore") {
            self.rules = IgnoreRules::from_config(ignore);
        }
        if let Some(enabled) = body.get("extFtsEnabled").and_then(Value::as_bool) {
            if enabled != self.ext_fts_enabled {
                self.ext_fts_enabled = enabled;
                if enabled {
                    self.ext_fts_rebuild_pending = true;
                    let _ = self.sync_ext();
                } else {
                    let _ = self.conn.execute("DELETE FROM ext_fts", []);
                }
            }
        }
        WriteOutcome {
            data: json!({
                "ok": true,
                "obsidianExe": if self.open_exe.is_empty() { Value::Null } else { json!(self.open_exe) },
                "vaultName": self.vault_name,
            }),
            changed_paths: None,
            version: self.version,
        }
    }

    fn list_files(&self) -> Vec<MetaEntry> {
        let mut out = Vec::new();
        let root = self.vault.clone();
        self.walk_vault(&root, "", &mut out);
        out.sort_by(|a, b| a.path.cmp(&b.path));
        out
    }

    fn walk_vault(&self, dir: &Path, rel: &str, out: &mut Vec<MetaEntry>) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        let mut children = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let child_rel = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_dir() {
                if hidden_dir(&name) || self.rules.pruned(&child_rel) {
                    continue;
                }
                children.push((entry.path(), child_rel));
            } else if file_type.is_file() && is_indexable(&name) {
                if self.rules.ignored(&child_rel) {
                    continue;
                }
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                out.push(MetaEntry {
                    path: child_rel,
                    mtime: mtime_ms(&meta),
                    size: meta.len() as i64,
                });
            }
        }
        children.sort_by(|a, b| a.1.cmp(&b.1));
        for (path, child_rel) in children {
            self.walk_vault(&path, &child_rel, out);
        }
    }

    fn stat_file(&self, rel: &str) -> Option<MetaEntry> {
        if !is_indexable(rel) || self.rules.ignored(&normalize_slashes(rel)) {
            return None;
        }
        let segs: Vec<&str> = rel.split('/').collect();
        if segs
            .iter()
            .any(|segment| segment.starts_with('.') || hidden_dir(segment))
        {
            return None;
        }
        let path = self.vault.join(rel);
        let meta = fs::metadata(path).ok()?;
        if !meta.is_file() {
            return None;
        }
        Some(MetaEntry {
            path: rel.to_string(),
            mtime: mtime_ms(&meta),
            size: meta.len() as i64,
        })
    }

    fn indexed_rows(&self) -> HashMap<String, FileRow> {
        let mut out = HashMap::new();
        let Ok(mut stmt) = self
            .conn
            .prepare("SELECT path, mtime, size, hash, blocks FROM files")
        else {
            return out;
        };
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                FileRow {
                    mtime: row.get(1)?,
                    size: row.get(2)?,
                    hash: row.get(3)?,
                    blocks: row.get(4)?,
                },
            ))
        });
        if let Ok(rows) = rows {
            for row in rows.flatten() {
                out.insert(row.0, row.1);
            }
        }
        out
    }

    fn delete_file_in_tx(
        tx: &rusqlite::Transaction<'_>,
        path: &str,
        fts: bool,
    ) -> rusqlite::Result<()> {
        let owned = "SELECT bkey FROM blocks WHERE path = ?";
        if fts {
            tx.execute(
                &format!("DELETE FROM blocks_fts WHERE bkey IN ({owned})"),
                params![path],
            )?;
        }
        for sql in [
            format!("DELETE FROM props WHERE bkey IN ({owned})"),
            format!("DELETE FROM tags WHERE bkey IN ({owned})"),
            format!("DELETE FROM links WHERE bkey IN ({owned})"),
            format!("DELETE FROM refs WHERE bkey IN ({owned})"),
            format!("DELETE FROM eff_refs WHERE bkey IN ({owned})"),
        ] {
            tx.execute(&sql, params![path])?;
        }
        tx.execute("DELETE FROM cards WHERE path = ?", params![path])?;
        tx.execute("DELETE FROM supertags WHERE path = ?", params![path])?;
        tx.execute("DELETE FROM blocks WHERE path = ?", params![path])?;
        tx.execute("DELETE FROM page_props WHERE path = ?", params![path])?;
        tx.execute("DELETE FROM files WHERE path = ?", params![path])?;
        Ok(())
    }

    fn insert_file_in_tx(
        tx: &rusqlite::Transaction<'_>,
        facts: &FileFacts,
        meta: &MetaEntry,
        hash: u32,
        fts: bool,
        dv_json: Option<&str>,
    ) -> rusqlite::Result<()> {
        for block in &facts.blocks {
            tx.execute(
                "INSERT INTO blocks (bkey, block_id, path, ord, depth, parent_key, parent_id, text, marker, page) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    block.bkey,
                    block.id,
                    facts.path,
                    block.ord as i64,
                    block.depth as i64,
                    block.parent_key,
                    block.parent_id,
                    block.text,
                    block.marker,
                    facts.page
                ],
            )?;
            for (key, value) in &block.block_props {
                tx.execute(
                    "INSERT INTO props (bkey, key, value) VALUES (?, ?, ?)",
                    params![block.bkey, key, value],
                )?;
            }
            for tag in &block.tags {
                tx.execute(
                    "INSERT INTO tags (bkey, tag) VALUES (?, ?)",
                    params![block.bkey, tag],
                )?;
            }
            for link in &block.links {
                tx.execute(
                    "INSERT INTO links (bkey, target) VALUES (?, ?)",
                    params![block.bkey, link],
                )?;
            }
            for reference in &block.refs {
                tx.execute(
                    "INSERT INTO refs (bkey, target_id) VALUES (?, ?)",
                    params![block.bkey, reference],
                )?;
            }
        }
        for (key, value) in &facts.page_props {
            tx.execute(
                "INSERT INTO page_props (path, key, value) VALUES (?, ?, ?)",
                params![facts.path, key, value],
            )?;
        }
        let mut refs_by_key: HashMap<String, Vec<String>> = HashMap::new();
        for block in &facts.blocks {
            let inherited = if block.parent_key.is_empty() {
                Vec::new()
            } else {
                refs_by_key
                    .get(&block.parent_key)
                    .cloned()
                    .unwrap_or_default()
            };
            let mut effective = inherited;
            for link in &block.links {
                if !effective.contains(link) {
                    effective.push(link.clone());
                }
            }
            for tag in &block.tags {
                if !effective.contains(tag) {
                    effective.push(tag.clone());
                }
            }
            if !facts.page.is_empty() && !effective.contains(&facts.page) {
                effective.push(facts.page.clone());
            }
            refs_by_key.insert(block.bkey.clone(), effective.clone());
            for target in effective {
                tx.execute(
                    "INSERT INTO eff_refs (bkey, target) VALUES (?, ?)",
                    params![block.bkey, target],
                )?;
            }
            if block.is_card {
                tx.execute(
                    "INSERT INTO cards (bkey, path, block_id, question, answer, marker, props_json) \
                     VALUES (?, ?, ?, ?, ?, ?, ?)",
                    params![
                        block.bkey,
                        facts.path,
                        block.id,
                        block.text,
                        block.answer,
                        block.marker,
                        json_object_string(&block.block_props)
                    ],
                )?;
            }
        }
        if let Some(supertag) = supertag_def(&facts.page, &facts.path, &facts.page_props) {
            tx.execute(
                "INSERT OR REPLACE INTO supertags (name, path, props_json) VALUES (?, ?, ?)",
                params![supertag.0, supertag.1, supertag.2],
            )?;
        }
        if fts {
            for block in &facts.blocks {
                tx.execute(
                    "INSERT INTO blocks_fts (bkey, path, text) VALUES (?, ?, ?)",
                    params![block.bkey, facts.path, block.text],
                )?;
            }
        }
        tx.execute(
            "INSERT OR REPLACE INTO files (path, page, mtime, size, hash, blocks) VALUES (?, ?, ?, ?, ?, ?)",
            params![
                facts.path,
                facts.page,
                meta.mtime,
                meta.size,
                hash as i64,
                facts.blocks.len() as i64
            ],
        )?;
        if let Some(data) = dv_json {
            tx.execute(
                "INSERT OR REPLACE INTO dv_pages (path, mtime, size, version, time, data) VALUES (?, ?, ?, ?, ?, ?)",
                params![
                    facts.path,
                    meta.mtime,
                    meta.size,
                    crate::dataview::DV_PARSE_VERSION,
                    now_ms(),
                    data
                ],
            )?;
        }
        Ok(())
    }

    fn write_file(
        &mut self,
        facts: &FileFacts,
        meta: &MetaEntry,
        hash: u32,
        dv_json: Option<&str>,
    ) -> Result<(), String> {
        let fts = self.fts;
        let tx = self
            .conn
            .transaction()
            .map_err(|error| format!("begin write tx: {error}"))?;
        Self::delete_file_in_tx(&tx, &facts.path, fts)
            .map_err(|error| format!("delete rows {}: {error}", facts.path))?;
        Self::insert_file_in_tx(&tx, facts, meta, hash, fts, dv_json)
            .map_err(|error| format!("insert rows {}: {error}", facts.path))?;
        tx.commit()
            .map_err(|error| format!("commit {}: {error}", facts.path))
    }

    fn delete_file(&mut self, path: &str) -> Result<(), String> {
        let fts = self.fts;
        let tx = self
            .conn
            .transaction()
            .map_err(|error| format!("begin delete tx: {error}"))?;
        Self::delete_file_in_tx(&tx, path, fts)
            .map_err(|error| format!("delete rows {path}: {error}"))?;
        tx.execute("DELETE FROM dv_pages WHERE path = ?", params![path])
            .map_err(|error| format!("delete dv {path}: {error}"))?;
        tx.commit()
            .map_err(|error| format!("commit delete {path}: {error}"))
    }

    fn read_and_write(&mut self, meta: &MetaEntry) -> Result<bool, String> {
        if meta.size as u64 > MAX_FILE_BYTES {
            return Ok(false);
        }
        let Some(content) = read_text(&self.vault.join(&meta.path)) else {
            return Ok(false);
        };
        let facts = extract_file(&meta.path, &content);
        let dv_json = if meta.path.to_ascii_lowercase().ends_with(".md") {
            crate::dataview::page_json(&meta.path, &content, meta.mtime, meta.mtime, meta.size).ok()
        } else {
            None
        };
        self.write_file(&facts, meta, hash_text(&content), dv_json.as_deref())?;
        Ok(true)
    }

    fn base_stats(&self) -> Value {
        let files = count(&self.conn, "SELECT COUNT(*) FROM files");
        let blocks = count(&self.conn, "SELECT COUNT(*) FROM blocks");
        let tags = count(&self.conn, "SELECT COUNT(*) FROM tags");
        let links = count(&self.conn, "SELECT COUNT(*) FROM links");
        let refs = count(&self.conn, "SELECT COUNT(*) FROM refs");
        let cards = count(&self.conn, "SELECT COUNT(*) FROM cards");
        let eff_refs = count(&self.conn, "SELECT COUNT(*) FROM eff_refs");
        let ext_files = count(&self.conn, "SELECT COUNT(*) FROM ext_files");
        json!({
            "files": files,
            "blocks": blocks,
            "tags": tags,
            "links": links,
            "refs": refs,
            "cards": cards,
            "effRefs": eff_refs,
            "extFiles": ext_files,
            "ftsEnabled": self.fts,
            "freelistMB": self.freelist_mb(),
        })
    }

    fn freelist_mb(&self) -> i64 {
        let page_size: i64 = self
            .conn
            .query_row("PRAGMA page_size", [], |row| row.get(0))
            .unwrap_or(-1);
        let freelist: i64 = self
            .conn
            .query_row("PRAGMA freelist_count", [], |row| row.get(0))
            .unwrap_or(-1);
        if page_size > 0 && freelist >= 0 {
            ((freelist.saturating_mul(page_size)) as f64 / 1024.0 / 1024.0).round() as i64
        } else {
            -1
        }
    }

    fn with_stats(&self, extra: Value, elapsed_ms: i64) -> Value {
        let mut base = self.base_stats();
        if let (Some(object), Some(extra)) = (base.as_object_mut(), extra.as_object()) {
            for (key, value) in extra {
                object.insert(key.clone(), value.clone());
            }
        }
        if let Some(object) = base.as_object_mut() {
            object.insert("ms".into(), json!(elapsed_ms));
            object.insert("bytes".into(), json!(0));
            object.insert("persisted".into(), json!(false));
        }
        base
    }

    /// 已有文件的 dv_pages 新鲜度表（只认当前 DV_PARSE_VERSION 且由
    /// Rust 写入的行）。
    fn dv_rows_current(&self) -> HashMap<String, (i64, i64)> {
        let mut out = HashMap::new();
        let rust_impl = self
            .conn
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                params![META_DV_IMPL_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
            .as_deref()
            == Some(DV_IMPL_RUST);
        if !rust_impl {
            return out;
        }
        let Ok(mut stmt) = self
            .conn
            .prepare("SELECT path, mtime, size FROM dv_pages WHERE version = ?1")
        else {
            return out;
        };
        let Ok(rows) = stmt.query_map(params![crate::dataview::DV_PARSE_VERSION], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, i64>(1)?, row.get::<_, i64>(2)?),
            ))
        }) else {
            return out;
        };
        for row in rows.flatten() {
            out.insert(row.0, row.1);
        }
        out
    }

    /// 升级到 Rust 原生 Dataview 后，存量文件不会走 `read_and_write`；
    /// 这里只为「块索引未变但 dv_pages 缺失/过期」的 md 批量补页。
    fn backfill_dv_batch(&mut self, files: &[MetaEntry]) -> Result<(usize, Vec<String>), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|error| format!("begin dv backfill tx: {error}"))?;
        let mut written = 0usize;
        let mut paths = Vec::new();
        let mut skipped: Vec<String> = Vec::new();
        for meta in files {
            if !meta.path.to_ascii_lowercase().ends_with(".md") || meta.size as u64 > MAX_FILE_BYTES
            {
                continue;
            }
            let Some(content) = read_text(&self.vault.join(&meta.path)) else {
                skipped.push(meta.path.clone());
                continue;
            };
            let data = match crate::dataview::page_json(
                &meta.path, &content, meta.mtime, meta.mtime, meta.size,
            ) {
                Ok(data) => data,
                Err(error) => {
                    eprintln!("[tine-kernel] dv backfill {}: {error}", meta.path);
                    skipped.push(meta.path.clone());
                    continue;
                }
            };
            tx.execute(
                "INSERT OR REPLACE INTO dv_pages (path, mtime, size, version, time, data) VALUES (?, ?, ?, ?, ?, ?)",
                params![
                    meta.path,
                    meta.mtime,
                    meta.size,
                    crate::dataview::DV_PARSE_VERSION,
                    now_ms(),
                    data
                ],
            )
            .map_err(|error| format!("write dv backfill {}: {error}", meta.path))?;
            written += 1;
            paths.push(meta.path.clone());
        }
        tx.commit()
            .map_err(|error| format!("commit dv backfill: {error}"))?;
        for path in &skipped {
            eprintln!("[tine-kernel] dv backfill skipped {path}");
        }
        Ok((written, paths))
    }

    pub fn sync(&mut self) -> Result<WriteOutcome, String> {
        let started = now_ms();
        let files = self.list_files();
        let indexed = self.indexed_rows();
        let by_path: HashMap<String, MetaEntry> = files
            .iter()
            .map(|file| (file.path.clone(), file.clone()))
            .collect();
        let mut added = 0i64;
        let mut changed = 0i64;
        let mut removed = 0i64;
        let mut unchanged = 0i64;
        let mut dv_backfilled = 0i64;
        let mut dv_backfill: Vec<MetaEntry> = Vec::new();
        let mut skipped: Vec<String> = Vec::new();
        let mut changed_paths: Vec<String> = Vec::new();
        let dv_current = self.dv_rows_current();
        let pending_total = files
            .iter()
            .filter(|file| {
                indexed
                    .get(&file.path)
                    .map(|row| row.mtime != file.mtime || row.size != file.size)
                    .unwrap_or(true)
            })
            .count() as u64;
        let mut processed = 0u64;

        for (path, _row) in &indexed {
            if !by_path.contains_key(path) {
                self.delete_file(path)?;
                removed += 1;
                changed_paths.push(path.clone());
            }
        }
        for file in &files {
            let row = indexed.get(&file.path);
            let block_same = row
                .map(|row| row.mtime == file.mtime && row.size == file.size)
                .unwrap_or(false);
            let dv_missing = file.path.to_ascii_lowercase().ends_with(".md")
                && dv_current.get(&file.path) != Some(&(file.mtime, file.size));
            if block_same {
                unchanged += 1;
                if dv_missing {
                    dv_backfill.push(file.clone());
                }
                continue;
            }
            if row.is_some() {
                changed += 1;
            } else {
                added += 1;
            }
            match self.read_and_write(file) {
                Ok(true) => changed_paths.push(file.path.clone()),
                Ok(false) => skipped.push(file.path.clone()),
                Err(error) => {
                    skipped.push(file.path.clone());
                    eprintln!("[tine-kernel] sync index {}: {error}", file.path);
                }
            }
            processed += 1;
            if processed % 25 == 0 || processed == pending_total {
                self.emit_progress(processed, pending_total);
            }
        }
        for chunk in dv_backfill.chunks(200) {
            match self.backfill_dv_batch(chunk) {
                Ok((written, paths)) => {
                    dv_backfilled += written as i64;
                    changed_paths.extend(paths);
                }
                Err(error) => {
                    for file in chunk {
                        skipped.push(file.path.clone());
                    }
                    eprintln!("[tine-kernel] sync dv backfill: {error}");
                }
            }
        }
        // 全部文件都已过一遍（缺失的 dv 页已批量补齐），从这一轮起
        // dv_pages 的当前版本行可以当权威缓存用。
        let _ = self.conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
            params![META_DV_IMPL_KEY, DV_IMPL_RUST],
        );
        if added + changed + removed + dv_backfilled > 0 {
            let _ = self.conn.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
                params![META_BUILT_KEY, now_ms().to_string()],
            );
        }
        let changed_paths = if changed_paths.len() > 2000 {
            Some(changed_paths[..2000].to_vec())
        } else {
            Some(changed_paths)
        };
        let extra = json!({
            "added": added,
            "changed": changed,
            "removed": removed,
            "unchanged": unchanged,
            "dvBackfilled": dv_backfilled,
            "fullRebuild": false,
            "skipped": skipped,
            "changedPaths": changed_paths.clone(),
        });
        Ok(WriteOutcome {
            data: self.with_stats(extra, now_ms() - started),
            changed_paths,
            version: self.version + 1,
        })
    }

    pub fn rebuild(&mut self) -> Result<WriteOutcome, String> {
        let started = now_ms();
        self.drop_vault_tables();
        self.conn
            .execute_batch(SCHEMA_SQL)
            .map_err(|error| format!("rebuild schema: {error}"))?;
        self.conn
            .execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
                params![META_SCHEMA_KEY, SCHEMA_VERSION],
            )
            .map_err(|error| format!("rebuild schema version: {error}"))?;
        self.apply_fts();
        let files = self.list_files();
        let mut skipped = Vec::new();
        let mut added = 0i64;
        let total = files.len() as u64;
        for (index, file) in files.iter().enumerate() {
            match self.read_and_write(file) {
                Ok(true) => added += 1,
                Ok(false) => skipped.push(file.path.clone()),
                Err(error) => {
                    skipped.push(file.path.clone());
                    eprintln!("[tine-kernel] rebuild index {}: {error}", file.path);
                }
            }
            let done = index as u64 + 1;
            if done % 25 == 0 || done == total {
                self.emit_progress(done, total);
            }
        }
        let _ = self.conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
            params![META_DV_IMPL_KEY, DV_IMPL_RUST],
        );
        let _ = self.conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
            params![META_BUILT_KEY, now_ms().to_string()],
        );
        let extra = json!({
            "added": added,
            "changed": 0,
            "removed": 0,
            "unchanged": 0,
            "fullRebuild": true,
            "skipped": skipped,
        });
        Ok(WriteOutcome {
            data: self.with_stats(extra, now_ms() - started),
            changed_paths: None,
            version: self.version + 1,
        })
    }

    pub fn turbo(&mut self, mode: &str) -> Result<WriteOutcome, String> {
        let _ = self.conn.execute_batch("PRAGMA synchronous=OFF;");
        let result = if mode == "sync" {
            self.sync()
        } else {
            self.rebuild()
        };
        let _ = self.conn.execute_batch("PRAGMA synchronous=NORMAL;");
        result
    }

    pub fn upsert(&mut self, paths: &[String]) -> Result<WriteOutcome, String> {
        let started = now_ms();
        let mut written = Vec::new();
        let mut forgotten = Vec::new();
        let mut skipped = Vec::new();

        // 先把所有路径的 stat/解析做完，再一次性开事务；大文件跳过但不清旧行。
        struct Pending {
            meta: MetaEntry,
            facts: FileFacts,
            hash: u32,
            dv_json: Option<String>,
        }
        let mut pending = Vec::new();
        let indexed = self.indexed_rows();
        for raw in paths {
            let path = normalize_slashes(raw);
            let Some(meta) = self.stat_file(&path) else {
                if !path.is_empty() {
                    forgotten.push(path);
                }
                continue;
            };
            if let Some(row) = indexed.get(&path) {
                if row.mtime == meta.mtime && row.size == meta.size {
                    continue;
                }
            }
            if meta.size as u64 > MAX_FILE_BYTES {
                skipped.push(path);
                continue;
            }
            let Some(content) = read_text(&self.vault.join(&path)) else {
                forgotten.push(path);
                continue;
            };
            let facts = extract_file(&path, &content);
            let dv_json = if path.to_ascii_lowercase().ends_with(".md") {
                crate::dataview::page_json(&path, &content, meta.mtime, meta.mtime, meta.size).ok()
            } else {
                None
            };
            pending.push(Pending {
                meta,
                facts,
                hash: hash_text(&content),
                dv_json,
            });
        }

        let fts = self.fts;
        let tx = self
            .conn
            .transaction()
            .map_err(|error| format!("begin upsert tx: {error}"))?;
        for path in &forgotten {
            Self::delete_file_in_tx(&tx, path, fts)
                .map_err(|error| format!("forget {path}: {error}"))?;
            tx.execute("DELETE FROM dv_pages WHERE path = ?", params![path])
                .map_err(|error| format!("forget dv {path}: {error}"))?;
        }
        for item in &pending {
            Self::delete_file_in_tx(&tx, &item.facts.path, fts)
                .map_err(|error| format!("upsert delete {}: {error}", item.facts.path))?;
            Self::insert_file_in_tx(
                &tx,
                &item.facts,
                &item.meta,
                item.hash,
                fts,
                item.dv_json.as_deref(),
            )
            .map_err(|error| format!("upsert insert {}: {error}", item.facts.path))?;
            written.push(item.facts.path.clone());
        }
        tx.commit()
            .map_err(|error| format!("commit upsert: {error}"))?;

        if !written.is_empty() || !forgotten.is_empty() {
            let _ = self.conn.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
                params![META_BUILT_KEY, now_ms().to_string()],
            );
        }
        let changed_paths = written
            .iter()
            .chain(forgotten.iter())
            .cloned()
            .collect::<Vec<_>>();
        let data = json!({
            "files": written.len() + forgotten.len(),
            "written": written,
            "forgotten": forgotten,
            "skipped": skipped,
            "changedPaths": changed_paths,
            "ms": now_ms() - started,
        });
        Ok(WriteOutcome {
            data,
            changed_paths: Some(changed_paths),
            version: self.version + 1,
        })
    }

    pub fn delete(&mut self, paths: &[String]) -> Result<WriteOutcome, String> {
        let fts = self.fts;
        let tx = self
            .conn
            .transaction()
            .map_err(|error| format!("begin delete tx: {error}"))?;
        let mut normalized = Vec::new();
        for raw in paths {
            let path = normalize_slashes(raw);
            Self::delete_file_in_tx(&tx, &path, fts)
                .map_err(|error| format!("delete {path}: {error}"))?;
            tx.execute("DELETE FROM dv_pages WHERE path = ?", params![path])
                .map_err(|error| format!("delete dv {path}: {error}"))?;
            normalized.push(path);
        }
        tx.commit()
            .map_err(|error| format!("commit delete: {error}"))?;
        let data = json!({ "files": normalized.len() });
        Ok(WriteOutcome {
            data,
            changed_paths: Some(normalized),
            version: self.version + 1,
        })
    }

    pub fn vacuum(&mut self) -> Result<WriteOutcome, String> {
        let started = now_ms();
        self.conn
            .execute_batch("VACUUM;")
            .map_err(|error| format!("vacuum: {error}"))?;
        Ok(WriteOutcome {
            data: json!({ "ms": now_ms() - started }),
            changed_paths: None,
            version: self.version + 1,
        })
    }

    fn ext_candidates(&self) -> Vec<MetaEntry> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM meta WHERE key = ?",
                params![EXT_LIST_KEY],
                |row| row.get(0),
            )
            .optional()
            .ok()
            .flatten();
        raw.and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| value.as_array().cloned())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        let path = item.get("path").and_then(Value::as_str)?;
                        Some(MetaEntry {
                            path: normalize_slashes(path),
                            mtime: item.get("mtime").and_then(Value::as_i64).unwrap_or(0),
                            size: 0,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn set_ext(&mut self, files: &Value) -> Result<WriteOutcome, String> {
        let list = files
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|item| {
                let path = item.get("path").and_then(Value::as_str)?;
                Some(json!({
                    "path": normalize_slashes(path),
                    "mtime": item.get("mtime").and_then(Value::as_i64).unwrap_or(0),
                }))
            })
            .collect::<Vec<_>>();
        self.conn
            .execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
                params![
                    EXT_LIST_KEY,
                    serde_json::to_string(&list).unwrap_or_else(|_| "[]".into())
                ],
            )
            .map_err(|error| format!("store ext list: {error}"))?;
        let (files, updated, removed) = self.sync_ext()?;
        Ok(WriteOutcome {
            data: json!({ "files": files, "updated": updated, "removed": removed }),
            changed_paths: None,
            version: self.version + 1,
        })
    }

    fn delete_ext_rows(&self, path: &str) -> rusqlite::Result<()> {
        self.conn
            .execute("DELETE FROM ext_files WHERE path = ?", params![path])?;
        if self.fts {
            self.conn
                .execute("DELETE FROM ext_fts WHERE path = ?", params![path])?;
        }
        Ok(())
    }

    pub fn sync_ext(&mut self) -> Result<(usize, usize, usize), String> {
        if !self.ext_fts_enabled && self.fts {
            let _ = self.conn.execute("DELETE FROM ext_fts", []);
        }
        let cands = self.ext_candidates();
        let keep: HashMap<String, MetaEntry> = cands
            .iter()
            .map(|entry| (entry.path.clone(), entry.clone()))
            .collect();
        let mut known: HashMap<String, (i64, i64)> = HashMap::new();
        if let Ok(mut stmt) = self.conn.prepare("SELECT path, mtime, size FROM ext_files") {
            if let Ok(rows) = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (row.get::<_, i64>(1)?, row.get::<_, i64>(2)?),
                ))
            }) {
                for row in rows.flatten() {
                    known.insert(row.0, row.1);
                }
            }
        }
        let mut updated = 0usize;
        let mut removed = 0usize;
        for path in known.keys().cloned().collect::<Vec<_>>() {
            if !keep.contains_key(&path) {
                let _ = self.delete_ext_rows(&path);
                known.remove(&path);
                removed += 1;
            }
        }
        for (path, cand) in &keep {
            let Ok(meta) = fs::metadata(&cand.path) else {
                if known.remove(path).is_some() {
                    let _ = self.delete_ext_rows(path);
                    removed += 1;
                }
                continue;
            };
            if !meta.is_file() || meta.len() > EXT_MAX_BYTES {
                if known.remove(path).is_some() {
                    let _ = self.delete_ext_rows(path);
                    removed += 1;
                }
                continue;
            }
            let mtime = mtime_ms(&meta);
            let size = meta.len() as i64;
            if !self.ext_fts_rebuild_pending {
                if let Some((known_mtime, known_size)) = known.get(path) {
                    if *known_mtime == mtime && *known_size == size {
                        continue;
                    }
                }
            }
            let Some(content) = read_text(Path::new(path)) else {
                continue;
            };
            let _ = self.delete_ext_rows(path);
            self.conn
                .execute(
                    "INSERT OR REPLACE INTO ext_files (path, mtime, size) VALUES (?, ?, ?)",
                    params![path, mtime, size],
                )
                .map_err(|error| format!("ext_files {path}: {error}"))?;
            if self.ext_fts_enabled && self.fts {
                self.conn
                    .execute(
                        "INSERT INTO ext_fts (bkey, path, text) VALUES (?, ?, ?)",
                        params![format!("ext:{path}"), path, content],
                    )
                    .map_err(|error| format!("ext_fts {path}: {error}"))?;
            }
            known.insert(path.clone(), (mtime, size));
            updated += 1;
        }
        self.ext_fts_rebuild_pending = false;
        Ok((known.len(), updated, removed))
    }

    pub fn ext_search(
        &self,
        tokens: &[String],
        not: &[String],
        limit: usize,
    ) -> Result<Value, String> {
        let limit = limit.clamp(1, 200);
        if !self.ext_fts_enabled || !self.fts {
            return self.ext_search_fallback(tokens, not, limit);
        }
        let fetch = (limit * 6).min(2000);
        let mut base: Option<BTreeMap<String, (String, String)>> = None;
        for token in tokens {
            let mut hits = BTreeMap::new();
            if token.chars().count() >= 3 {
                let query = serde_json::to_string(token).unwrap_or_default();
                let query = query.trim_matches('"').replace('"', "\"\"");
                let mut stmt = self
                    .conn
                    .prepare("SELECT bkey, path, text FROM ext_fts WHERE ext_fts MATCH ? LIMIT ?")
                    .map_err(|error| format!("ext fts: {error}"))?;
                let mut rows = stmt
                    .query_map(params![query, fetch as i64], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            (row.get::<_, String>(1)?, row.get::<_, String>(2)?),
                        ))
                    })
                    .map_err(|error| format!("ext fts rows: {error}"))?;
                for row in rows.by_ref().flatten() {
                    hits.insert(row.0, row.1);
                }
                drop(rows);
                drop(stmt);
            } else {
                let like = format!("%{}%", token.replace('%', "\\%").replace('_', "\\_"));
                let mut stmt = self
                    .conn
                    .prepare("SELECT bkey, path, text FROM ext_fts WHERE text LIKE ? ESCAPE '\\' LIMIT ?")
                    .map_err(|error| format!("ext like: {error}"))?;
                let mut rows = stmt
                    .query_map(params![like, fetch as i64], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            (row.get::<_, String>(1)?, row.get::<_, String>(2)?),
                        ))
                    })
                    .map_err(|error| format!("ext like rows: {error}"))?;
                for row in rows.by_ref().flatten() {
                    hits.insert(row.0, row.1);
                }
                drop(rows);
                drop(stmt);
            }
            if let Some(existing) = base.as_mut() {
                existing.retain(|key, _| hits.contains_key(key));
            } else {
                base = Some(hits);
            }
            if base.as_ref().map(BTreeMap::is_empty).unwrap_or(true) {
                return Ok(json!([]));
            }
        }
        let mut rows: Vec<(String, String)> = base.unwrap_or_default().into_values().collect();
        for excluded in not {
            let lower = excluded.to_lowercase();
            rows.retain(|(_, text)| !text.to_lowercase().contains(&lower));
        }
        rows.truncate(limit);
        Ok(json!(rows
            .into_iter()
            .map(|(path, text)| json!({ "path": path, "text": text }))
            .collect::<Vec<_>>()))
    }

    fn ext_search_fallback(
        &self,
        tokens: &[String],
        not: &[String],
        limit: usize,
    ) -> Result<Value, String> {
        let lower = tokens
            .iter()
            .map(|token| token.to_lowercase())
            .collect::<Vec<_>>();
        if lower.is_empty() {
            return Ok(json!([]));
        }
        let not_lower = not
            .iter()
            .map(|item| item.to_lowercase())
            .collect::<Vec<_>>();
        let mut out = Vec::new();
        for cand in self.ext_candidates() {
            let Ok(meta) = fs::metadata(&cand.path) else {
                continue;
            };
            if !meta.is_file() || meta.len() > EXT_MAX_BYTES {
                continue;
            }
            let Some(content) = read_text(Path::new(&cand.path)) else {
                continue;
            };
            let lc = content.to_lowercase();
            if !lower.iter().all(|token| lc.contains(token)) {
                continue;
            }
            if not_lower.iter().any(|token| lc.contains(token)) {
                continue;
            }
            out.push(json!({ "path": cand.path, "text": content }));
            if out.len() >= limit {
                break;
            }
        }
        Ok(json!(out))
    }

    pub fn dv_page(&self, path: &str, version: &str) -> Result<Value, String> {
        let row = self
            .conn
            .query_row(
                "SELECT d.version, d.time, d.data FROM dv_pages d \
                 JOIN files f ON f.path = d.path \
                 WHERE d.path = ?1 AND d.version = ?2 AND d.mtime = f.mtime AND d.size = f.size \
                   AND EXISTS (SELECT 1 FROM meta WHERE key = ?3 AND value = ?4)",
                params![path, version, META_DV_IMPL_KEY, DV_IMPL_RUST],
                |row| {
                    Ok(json!({
                        "version": row.get::<_, String>(0)?,
                        "time": row.get::<_, i64>(1)?,
                        "data": row.get::<_, String>(2)?,
                    }))
                },
            )
            .optional()
            .map_err(|error| format!("dv page {path}: {error}"))?;
        Ok(row.unwrap_or(Value::Null))
    }

    pub fn stats(&self) -> Value {
        self.base_stats()
    }
}

fn resolve_obsidian_exe() -> String {
    #[cfg(windows)]
    {
        let mut command = std::process::Command::new("reg.exe");
        command.args([
            "query",
            "HKCU\\Software\\Classes\\obsidian\\shell\\open\\command",
            "/ve",
        ]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        if let Ok(output) = command.output() {
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                if let Some(start) = line.find('"') {
                    if let Some(length) = line[start + 1..].find('"') {
                        let candidate = &line[start + 1..start + 1 + length];
                        if candidate.to_ascii_lowercase().ends_with(".exe") {
                            return candidate.to_string();
                        }
                    }
                }
                if let Some(token) = line.split_whitespace().find(|part| {
                    part.to_ascii_lowercase().contains("obsidian")
                        && part.to_ascii_lowercase().ends_with(".exe")
                }) {
                    return token.trim_matches('"').to_string();
                }
            }
        }
    }
    String::new()
}

fn open_detached(exe: &str, url: &str) -> Result<(), String> {
    let mut command = std::process::Command::new(exe);
    command.arg(url).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x00000008); // DETACHED_PROCESS
        command.stdout(std::process::Stdio::null());
        command.stderr(std::process::Stdio::null());
    }
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("open obsidian: {error}"))
}

fn parse_tag(raw: &str) -> String {
    let mut text = raw.trim().trim_start_matches('#').trim().to_string();
    if let Some(inner) = text
        .strip_prefix("[[")
        .and_then(|inner| inner.strip_suffix("]]"))
    {
        text = inner.to_string();
    }
    let mut target = text.split('|').next().unwrap_or("").trim().to_string();
    if let Some(hash) = target.find('#') {
        if hash > 0 {
            target.truncate(hash);
        }
    }
    let lower = target.to_ascii_lowercase();
    for ext in [".md", ".canvas"] {
        if lower.ends_with(ext) {
            target.truncate(target.len() - ext.len());
            break;
        }
    }
    if let Some(pos) = target.rfind(['/', '\\']) {
        target = target[pos + 1..].to_string();
    }
    target.to_lowercase()
}

/// `supertagDefFrom(facts.page, facts.pageProps)` 的 Rust 版：
/// 页面属性除 id/collapsed/style/extends 外都是模板字段。
fn supertag_def(
    name: &str,
    path: &str,
    props: &BTreeMap<String, String>,
) -> Option<(String, String, String)> {
    let mut fields = Vec::new();
    for (key, value) in props {
        if matches!(key.as_str(), "id" | "collapsed" | "style" | "extends") || key.is_empty() {
            continue;
        }
        fields.push(json!({ "key": key, "defaultValue": value }));
    }
    let parents = props
        .get("extends")
        .map(|raw| {
            raw.split(|c: char| c.is_whitespace() || c == ',')
                .map(parse_tag)
                .filter(|item| !item.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if fields.is_empty() && parents.is_empty() {
        return None;
    }
    let props_json = json!({ "fields": fields, "parents": parents });
    Some((
        parse_tag(name),
        path.to_string(),
        serde_json::to_string(&props_json).unwrap_or_else(|_| "{}".into()),
    ))
}
