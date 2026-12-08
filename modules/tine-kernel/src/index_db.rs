//! 旧索引内核（MyKernel.cjs）的 SQLite 查询面，直接开同一份 `.db`。
//!
//! 这一层只做读：`stats` 与 `query` 的 14 个查询名。写入/同步（sync、
//! rebuild、upsert、props、dv）后续按旧内核的 `md-editor/src/index` 写入
//! 管道移植；schema 不迁移，旧库可直接打开。
//!
//! 返回形状对齐 `modules/unified-search/src/daemon/daemonMain.ts` 的
//! `Queries` 与 `KernelOp`：客户端不需要改 JSON 解析。

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

pub struct IndexDb {
    conn: Connection,
}

fn text(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<String> {
    Ok(row.get::<_, Option<String>>(index)?.unwrap_or_default())
}

fn nullable_text(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<Option<String>> {
    row.get::<_, Option<String>>(index)
}

fn split_unit(value: Option<String>) -> Vec<String> {
    value
        .unwrap_or_default()
        .split('\u{1}')
        .filter(|item| !item.is_empty())
        .map(str::to_string)
        .collect()
}

fn props_from_json(value: Option<String>) -> Value {
    match value {
        Some(raw) if !raw.is_empty() => {
            serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| json!({}))
        }
        _ => json!({}),
    }
}

/// 与旧内核 `BLOCK_SQL` 同一条 JOIN 水化语句：tags/links/props 一次取回，
/// 避免逐块 N+1。`char(1)` 是旧内核约定的分隔符，不会撞逗号。
const BLOCK_SQL: &str = "
SELECT b.bkey, b.block_id, b.path, b.ord, b.depth, b.parent_id, b.text, b.marker,
  (SELECT group_concat(t.tag, char(1)) FROM tags t WHERE t.bkey = b.bkey) AS tags,
  (SELECT group_concat(l.target, char(1)) FROM links l WHERE l.bkey = b.bkey) AS links,
  (SELECT json_group_object(p.key, p.value) FROM props p WHERE p.bkey = b.bkey) AS props_json
FROM blocks b";

impl IndexDb {
    pub fn open(path: &Path) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|error| format!("open index db: {error}"))?;
        conn.execute_batch(
            "PRAGMA busy_timeout=3000;
             PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             PRAGMA mmap_size=268435456;",
        )
        .map_err(|error| format!("prepare index db: {error}"))?;
        Ok(Self { conn })
    }

    pub fn stats(&self) -> Result<Value, String> {
        // 兼容旧内核 stats 形状（daemonMain.ts）：files / blocks / effRefs /
        // extFiles / ftsEnabled / freelistMB。额外保留 tags/links/refs/cards，
        // 供新调试面板使用。缺表的计数返回 -1（旧实现 num() 同语义）。
        let count = |sql: &str| -> i64 {
            self.conn
                .query_row(sql, [], |row| row.get(0))
                .unwrap_or(-1)
        };
        let files = count("SELECT COUNT(*) FROM files");
        let blocks = count("SELECT COUNT(*) FROM blocks");
        let tags = count("SELECT COUNT(*) FROM tags");
        let links = count("SELECT COUNT(*) FROM links");
        let refs = count("SELECT COUNT(*) FROM refs");
        let cards = count("SELECT COUNT(*) FROM cards");
        let eff_refs = count("SELECT COUNT(*) FROM eff_refs");
        let ext_files = count("SELECT COUNT(*) FROM ext_files");
        let page_size: i64 = self
            .conn
            .query_row("PRAGMA page_size", [], |row| row.get(0))
            .unwrap_or(-1);
        let freelist: i64 = self
            .conn
            .query_row("PRAGMA freelist_count", [], |row| row.get(0))
            .unwrap_or(-1);
        let freelist_mb = if page_size > 0 && freelist >= 0 {
            ((freelist.saturating_mul(page_size)) as f64 / 1024.0 / 1024.0).round() as i64
        } else {
            -1
        };
        let fts = self.fts_enabled();
        Ok(json!({
            "files": files,
            "blocks": blocks,
            "effRefs": eff_refs,
            "extFiles": ext_files,
            "ftsEnabled": fts,
            "freelistMB": freelist_mb,
            "tags": tags,
            "links": links,
            "refs": refs,
            "cards": cards,
            "fts": fts,
        }))
    }

    fn fts_enabled(&self) -> bool {
        self.conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('blocks_fts','ext_fts')",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map(|count| count > 0)
            .unwrap_or(false)
    }

    pub fn query(&self, name: &str, args: &Value) -> Result<Value, String> {
        match name {
            "getById" => {
                let block_id = args.get("blockId").and_then(Value::as_str).unwrap_or_default();
                let sql = format!("{BLOCK_SQL} WHERE b.block_id = ? LIMIT 1");
                let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
                let row = stmt
                    .query_row(params![block_id], hydrate)
                    .optional()
                    .map_err(|e| e.to_string())?;
                Ok(row.unwrap_or(Value::Null))
            }
            "withIds" => {
                let sql = format!("{BLOCK_SQL} WHERE b.block_id != ''");
                self.block_list(&sql, Vec::new())
            }
            "blocksByPath" => {
                let path = args.get("path").and_then(Value::as_str).unwrap_or_default();
                let sql = format!("{BLOCK_SQL} WHERE b.path = ? ORDER BY b.ord");
                self.block_list(&sql, vec![Value::String(path.to_string())])
            }
            "tagsByPath" => {
                let path = args.get("path").and_then(Value::as_str).unwrap_or_default();
                let mut stmt = self
                    .conn
                    .prepare(
                        "SELECT DISTINCT t.tag FROM tags t JOIN blocks b ON b.bkey = t.bkey \
                         WHERE b.path = ? ORDER BY t.tag",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![path], |row| text(row, 0))
                    .map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(Value::String(row.map_err(|e| e.to_string())?));
                }
                Ok(Value::Array(out))
            }
            "allTags" => {
                let mut stmt = self
                    .conn
                    .prepare("SELECT DISTINCT tag FROM tags ORDER BY tag")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |row| text(row, 0))
                    .map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(Value::String(row.map_err(|e| e.to_string())?));
                }
                Ok(Value::Array(out))
            }
            "backlinksTo" => {
                let page = args.get("page").and_then(Value::as_str).unwrap_or_default();
                let self_path = args.get("selfPath").and_then(Value::as_str).unwrap_or_default();
                self.backlinks(
                    "SELECT b.path, b.block_id, b.text, b.marker, \
                       (SELECT group_concat(e.target, char(1)) FROM eff_refs e WHERE e.bkey = b.bkey) AS refs \
                     FROM links l JOIN blocks b ON b.bkey = l.bkey \
                     WHERE l.target = ? AND lower(b.path) != lower(?)",
                    vec![
                        Value::String(page.to_string()),
                        Value::String(self_path.to_string()),
                    ],
                )
            }
            "refsToBlock" => {
                let id = args.get("id").and_then(Value::as_str).unwrap_or_default();
                self.backlinks(
                    "SELECT b.path, b.block_id, b.text, b.marker, \
                       (SELECT group_concat(e.target, char(1)) FROM eff_refs e WHERE e.bkey = b.bkey) AS refs \
                     FROM refs r JOIN blocks b ON b.bkey = r.bkey \
                     WHERE r.target_id = ? AND b.block_id != ?",
                    vec![
                        Value::String(id.to_string()),
                        Value::String(id.to_string()),
                    ],
                )
            }
            "allCards" => {
                let mut stmt = self
                    .conn
                    .prepare(
                        "SELECT path, block_id, question, answer, marker, props_json FROM cards",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |row| {
                        let props = props_from_json(nullable_text(row, 5)?);
                        Ok(json!({
                            "path": text(row, 0)?,
                            "blockId": text(row, 1)?,
                            "question": text(row, 2)?,
                            "answer": text(row, 3)?,
                            "marker": nullable_text(row, 4)?,
                            "props": props,
                        }))
                    })
                    .map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row.map_err(|e| e.to_string())?);
                }
                Ok(Value::Array(out))
            }
            "supertags" => {
                let mut stmt = self
                    .conn
                    .prepare("SELECT name, path, props_json FROM supertags")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |row| {
                        let parsed = props_from_json(nullable_text(row, 2)?);
                        let fields = parsed.get("fields").cloned().unwrap_or_else(|| json!([]));
                        let parents = parsed.get("parents").cloned().unwrap_or_else(|| json!([]));
                        Ok(json!({
                            "name": text(row, 0)?,
                            "path": text(row, 1)?,
                            "fields": fields,
                            "parents": parents,
                        }))
                    })
                    .map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row.map_err(|e| e.to_string())?);
                }
                Ok(Value::Array(out))
            }
            "supertagInstances" => {
                let tag = args.get("tag").and_then(Value::as_str).unwrap_or_default().to_lowercase();
                let sql = format!(
                    "{BLOCK_SQL} WHERE b.bkey IN (SELECT t.bkey FROM tags t WHERE t.tag = ?)"
                );
                self.block_list(&sql, vec![Value::String(tag)])
            }
            "tasksByMarker" => {
                let marker = args.get("marker").and_then(Value::as_str).unwrap_or_default();
                if marker.is_empty() {
                    let sql = format!(
                        "{BLOCK_SQL} WHERE b.marker IS NOT NULL AND b.marker != '' ORDER BY b.path, b.ord"
                    );
                    self.block_list(&sql, Vec::new())
                } else {
                    let sql = format!("{BLOCK_SQL} WHERE b.marker = ? ORDER BY b.path, b.ord");
                    self.block_list(&sql, vec![Value::String(marker.to_string())])
                }
            }
            "fts" => {
                let match_expr = args.get("match").and_then(Value::as_str).unwrap_or_default();
                let exclude = args.get("excludePath").and_then(Value::as_str).unwrap_or_default();
                let only = args.get("onlyPath").and_then(Value::as_str).unwrap_or_default();
                let limit = args
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(50)
                    .clamp(1, 500);
                let (sql, values) = if only.is_empty() {
                    (
                        "SELECT s.bkey, s.path, s.text, b.block_id, b.marker FROM \
                           (SELECT bkey, path, text, rank FROM blocks_fts \
                            WHERE blocks_fts MATCH ? AND path != ? ORDER BY rank LIMIT ?) s \
                         JOIN blocks b ON b.bkey = s.bkey ORDER BY s.rank",
                        vec![
                            Value::String(match_expr.to_string()),
                            Value::String(exclude.to_string()),
                            Value::from(limit),
                        ],
                    )
                } else {
                    (
                        "SELECT s.bkey, s.path, s.text, b.block_id, b.marker FROM \
                           (SELECT bkey, path, text, rank FROM blocks_fts \
                            WHERE blocks_fts MATCH ? AND path != ? AND path = ? ORDER BY rank LIMIT ?) s \
                         JOIN blocks b ON b.bkey = s.bkey ORDER BY s.rank",
                        vec![
                            Value::String(match_expr.to_string()),
                            Value::String(exclude.to_string()),
                            Value::String(only.to_string()),
                            Value::from(limit),
                        ],
                    )
                };
                self.rows_json(sql, values, |row| {
                    Ok(json!({
                        "bkey": text(row, 0)?,
                        "path": text(row, 1)?,
                        "blockId": text(row, 3)?,
                        "text": text(row, 2)?,
                        "marker": nullable_text(row, 4)?,
                    }))
                })
            }
            "scan" => {
                let pattern = args.get("pattern").and_then(Value::as_str).unwrap_or_default();
                let exclude = args.get("excludePath").and_then(Value::as_str).unwrap_or_default();
                let only = args.get("onlyPath").and_then(Value::as_str).unwrap_or_default();
                let fts = args.get("fts").and_then(Value::as_bool).unwrap_or(false);
                let limit = args
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(200)
                    .clamp(1, 2000);
                if fts && pattern.chars().count() >= 3 {
                    let quoted = format!("\"{}\"", pattern.replace('"', "\"\""));
                    let (sql, values) = if only.is_empty() {
                        (
                            "SELECT bkey, path, text FROM blocks_fts \
                             WHERE blocks_fts MATCH ? AND path != ? LIMIT ?",
                            vec![
                                Value::String(quoted),
                                Value::String(exclude.to_string()),
                                Value::from(limit),
                            ],
                        )
                    } else {
                        (
                            "SELECT bkey, path, text FROM blocks_fts \
                             WHERE blocks_fts MATCH ? AND path != ? AND path = ? LIMIT ?",
                            vec![
                                Value::String(quoted),
                                Value::String(exclude.to_string()),
                                Value::String(only.to_string()),
                                Value::from(limit),
                            ],
                        )
                    };
                    return self.rows_json(sql, values, |row| {
                        Ok(json!({
                            "bkey": text(row, 0)?,
                            "path": text(row, 1)?,
                            "text": text(row, 2)?,
                        }))
                    });
                }
                let escaped = pattern.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
                let like = format!("%{escaped}%");
                let (sql, values) = if only.is_empty() {
                    (
                        "SELECT bkey, path, text FROM blocks \
                         WHERE text LIKE ? ESCAPE '\\' AND path != ? LIMIT ?",
                        vec![
                            Value::String(like),
                            Value::String(exclude.to_string()),
                            Value::from(limit),
                        ],
                    )
                } else {
                    (
                        "SELECT bkey, path, text FROM blocks \
                         WHERE text LIKE ? ESCAPE '\\' AND path != ? AND path = ? LIMIT ?",
                        vec![
                            Value::String(like),
                            Value::String(exclude.to_string()),
                            Value::String(only.to_string()),
                            Value::from(limit),
                        ],
                    )
                };
                self.rows_json(sql, values, |row| {
                    Ok(json!({
                        "bkey": text(row, 0)?,
                        "path": text(row, 1)?,
                        "text": text(row, 2)?,
                    }))
                })
            }
            "nameSearch" => self.name_search(args),
            other => Err(format!("unknown query: {other}")),
        }
    }

    fn block_list(&self, sql: &str, values: Vec<Value>) -> Result<Value, String> {
        self.rows_json(sql, values, hydrate)
    }

    fn backlinks(&self, sql: &str, values: Vec<Value>) -> Result<Value, String> {
        self.rows_json(sql, values, |row| {
            Ok(json!({
                "sourcePath": text(row, 0)?,
                "blockId": text(row, 1)?,
                "text": text(row, 2)?,
                "marker": nullable_text(row, 3)?,
                "refs": split_unit(nullable_text(row, 4)?),
            }))
        })
    }

    fn rows_json<F>(&self, sql: &str, values: Vec<Value>, mut map: F) -> Result<Value, String>
    where
        F: FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<Value>,
    {
        let mut statement = self.conn.prepare(sql).map_err(|e| e.to_string())?;
        let placeholders = values.iter().map(value_to_sql);
        let params: Vec<Box<dyn rusqlite::ToSql>> = placeholders.collect();
        let refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|item| item.as_ref()).collect();
        let mut rows = statement
            .query(params_from_iter(refs))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            out.push(map(row).map_err(|e| e.to_string())?);
        }
        Ok(Value::Array(out))
    }

    fn name_search(&self, args: &Value) -> Result<Value, String> {
        let tokens: Vec<String> = args
            .get("tokens")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        let tags: Vec<String> = args
            .get("tags")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(30)
            .clamp(1, 100);
        let mut out: Vec<(String, String)> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let like_escape = |value: &str| {
            value
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        };

        if !tokens.is_empty() {
            let conds = tokens
                .iter()
                .map(|_| "lower(path) LIKE ? ESCAPE '\\'")
                .collect::<Vec<_>>()
                .join(" AND ");
            let sql = format!("SELECT path FROM files WHERE {conds} ORDER BY path LIMIT ?");
            let mut values: Vec<Value> = tokens
                .iter()
                .map(|token| Value::String(format!("%{}%", like_escape(&token.to_lowercase()))))
                .collect();
            values.push(Value::from(limit));
            let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params_from_iter(values.iter().map(value_to_sql_ref)), |row| text(row, 0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                let path = row.map_err(|e| e.to_string())?;
                if seen.insert(path.clone()) {
                    out.push((path.clone(), String::new()));
                }
            }
        }

        if !tags.is_empty() {
            let placeholders = tags.iter().map(|_| "?").collect::<Vec<_>>().join(", ");
            let sql = format!(
                "SELECT DISTINCT b.path FROM tags t JOIN blocks b ON b.bkey = t.bkey \
                 WHERE lower(t.tag) IN ({placeholders}) LIMIT ?"
            );
            let mut values: Vec<Value> = tags
                .iter()
                .map(|tag| Value::String(tag.to_lowercase()))
                .collect();
            values.push(Value::from(limit));
            let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params_from_iter(values.iter().map(value_to_sql_ref)), |row| text(row, 0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                let path = row.map_err(|e| e.to_string())?;
                if seen.insert(path.clone()) {
                    out.push((path.clone(), String::new()));
                }
            }
        }

        if !out.is_empty() {
            let placeholders = out.iter().map(|_| "?").collect::<Vec<_>>().join(", ");
            let sql = format!(
                "SELECT path, text FROM blocks WHERE path IN ({placeholders}) \
                 ORDER BY path, ord LIMIT 4000"
            );
            let values: Vec<Value> = out.iter().map(|(path, _)| Value::String(path.clone())).collect();
            let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params_from_iter(values.iter().map(value_to_sql_ref)), |row| {
                    Ok((text(row, 0)?, text(row, 1)?))
                })
                .map_err(|e| e.to_string())?;
            let mut first = std::collections::HashMap::new();
            for row in rows {
                let (path, block_text) = row.map_err(|e| e.to_string())?;
                first.entry(path).or_insert_with(|| block_text.chars().take(400).collect());
            }
            for (path, summary) in out.iter_mut() {
                *summary = first.get(path).cloned().unwrap_or_default();
            }
        }

        Ok(Value::Array(
            out.into_iter()
                .map(|(path, text)| json!({ "path": path, "text": text }))
                .collect(),
        ))
    }
}

fn value_to_sql(value: &Value) -> Box<dyn rusqlite::ToSql> {
    match value {
        Value::Null => Box::new(Option::<String>::None),
        Value::Bool(flag) => Box::new(*flag),
        Value::Number(number) => {
            if let Some(integer) = number.as_i64() {
                Box::new(integer)
            } else {
                Box::new(number.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(text) => Box::new(text.clone()),
        other => Box::new(other.to_string()),
    }
}

fn value_to_sql_ref(value: &Value) -> Box<dyn rusqlite::ToSql + '_> {
    match value {
        Value::Null => Box::new(Option::<String>::None),
        Value::Bool(flag) => Box::new(*flag),
        Value::Number(number) => {
            if let Some(integer) = number.as_i64() {
                Box::new(integer)
            } else {
                Box::new(number.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(text) => Box::new(text.clone()),
        other => Box::new(other.to_string()),
    }
}

fn hydrate(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "bkey": text(row, 0)?,
        "path": text(row, 2)?,
        "blockId": text(row, 1)?,
        "text": text(row, 6)?,
        "marker": nullable_text(row, 7)?,
        "tags": split_unit(nullable_text(row, 8)?),
        "links": split_unit(nullable_text(row, 9)?),
        "props": {},
        "blockProps": props_from_json(nullable_text(row, 10)?),
        "parentId": text(row, 5)?,
    }))
}

/// `props` 的读写先按旧内核同一个 UPSERT 落表；这一小块不依赖解析器，
/// 先把 file-props 模块的链路打通，再等全量索引写入迁移。
impl IndexDb {
    pub fn props_set(&self, path: &str, key: &str, value: &str, is_dir: bool) -> Result<Value, String> {
        if path.is_empty() || key.is_empty() {
            return Err("propsSet: path and key are required".into());
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or(0);
        self.conn
            .execute(
                "INSERT INTO file_props (path, is_dir, key, value, updated_at) VALUES (?, ?, ?, ?, ?) \
                 ON CONFLICT(path, key) DO UPDATE SET is_dir=excluded.is_dir, value=excluded.value, updated_at=excluded.updated_at",
                params![path, i64::from(is_dir), key, value, now],
            )
            .map_err(|error| format!("propsSet: {error}"))?;
        Ok(json!({ "ok": true }))
    }

    pub fn props_delete(&self, path: &str, key: &str) -> Result<Value, String> {
        if path.is_empty() {
            return Err("propsDelete: path is required".into());
        }
        if key.is_empty() {
            self.conn
                .execute("DELETE FROM file_props WHERE path = ?", params![path])
                .map_err(|error| format!("propsDelete: {error}"))?;
        } else {
            self.conn
                .execute("DELETE FROM file_props WHERE path = ? AND key = ?", params![path, key])
                .map_err(|error| format!("propsDelete: {error}"))?;
        }
        Ok(json!({ "ok": true }))
    }

    pub fn props_list(&self, path: &str) -> Result<Value, String> {
        if path.is_empty() {
            return Err("propsList: path is required".into());
        }
        let mut stmt = self
            .conn
            .prepare("SELECT key, value, updated_at FROM file_props WHERE path = ? ORDER BY key")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![path], |row| {
                Ok(json!({
                    "key": text(row, 0)?,
                    "value": text(row, 1)?,
                    "updatedAt": row.get::<_, i64>(2)?,
                }))
            })
            .map_err(|e| e.to_string())?;
        let mut props = Vec::new();
        for row in rows {
            props.push(row.map_err(|e| e.to_string())?);
        }
        Ok(json!({ "path": path, "props": props }))
    }

    pub fn props_query(&self, query: &Value) -> Result<Value, String> {
        let key = query.get("key").and_then(Value::as_str).unwrap_or_default().trim();
        let value = query.get("value").and_then(Value::as_str).unwrap_or_default().trim();
        let folder = query
            .get("folder")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .trim_end_matches(['/', '\\']);
        let ext = query
            .get("ext")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .trim_start_matches('.')
            .chars()
            .filter(|ch| ch.is_alphanumeric() || *ch == '_')
            .collect::<String>();
        let path = query.get("path").and_then(Value::as_str).unwrap_or_default().trim();
        let limit = query
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(200)
            .clamp(1, 1000);
        let mut where_parts: Vec<String> = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        if !key.is_empty() {
            where_parts.push("key = ?".into());
            values.push(Value::String(key.to_string()));
        }
        if !value.is_empty() {
            where_parts.push("value LIKE '%' || ? || '%' ESCAPE '\\'".into());
            values.push(Value::String(value.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")));
        }
        if !folder.is_empty() {
            let escaped = folder.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
            where_parts.push("(path LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\')".into());
            values.push(Value::String(format!("{escaped}/%")));
            values.push(Value::String(format!("{escaped}\\\\%")));
        }
        if !ext.is_empty() {
            where_parts.push("lower(path) LIKE '%.' || ?".into());
            values.push(Value::String(ext.to_lowercase()));
        }
        if !path.is_empty() {
            where_parts.push("path LIKE '%' || ? || '%' ESCAPE '\\'".into());
            values.push(Value::String(path.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")));
        }
        let sql = format!(
            "SELECT path, is_dir, key, value, updated_at FROM file_props{} \
             ORDER BY path, key LIMIT {}",
            if where_parts.is_empty() {
                String::new()
            } else {
                format!(" WHERE {}", where_parts.join(" AND "))
            },
            limit
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params_from_iter(values.iter().map(value_to_sql_ref)), |row| {
                Ok(json!({
                    "path": text(row, 0)?,
                    "isDir": row.get::<_, i64>(1)? == 1,
                    "key": text(row, 2)?,
                    "value": text(row, 3)?,
                    "updatedAt": row.get::<_, i64>(4)?,
                }))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(json!({ "rows": out }))
    }

    pub fn dv_pages(&self) -> Result<Value, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT path, version, time, mtime, size, data FROM dv_pages \
                 WHERE EXISTS (SELECT 1 FROM meta WHERE key = ?1 AND value = ?2)",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(
                params![
                    crate::index_write::META_DV_IMPL_KEY,
                    crate::index_write::DV_IMPL_RUST
                ],
                |row| {
                    Ok(json!({
                        "path": text(row, 0)?,
                        "version": text(row, 1)?,
                        "time": row.get::<_, i64>(2)?,
                        "mtime": row.get::<_, i64>(3)?,
                        "size": row.get::<_, i64>(4)?,
                        "data": text(row, 5)?,
                    }))
                },
            )
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(json!({ "rows": out }))
    }

    pub fn dv_prune(&self, keep: &[String]) -> Result<Value, String> {
        let keep = keep.iter().cloned().collect::<std::collections::HashSet<_>>();
        let mut stmt = self
            .conn
            .prepare("SELECT path FROM dv_pages")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| text(row, 0))
            .map_err(|e| e.to_string())?;
        let mut dropped = 0;
        for row in rows {
            let path = row.map_err(|e| e.to_string())?;
            if !keep.contains(&path) {
                self.conn
                    .execute("DELETE FROM dv_pages WHERE path = ?", params![path])
                    .map_err(|e| e.to_string())?;
                dropped += 1;
            }
        }
        Ok(json!({ "dropped": dropped }))
    }

    pub fn dv_recreate(&self) -> Result<Value, String> {
        // 原生行是权威缓存；只清掉旧解析版本/旧实现的 stale 行，保留当前
        // Rust 行，否则 bridge 的 `reinitialize` 会把所有页面重新落回 worker。
        let rust_impl = self
            .conn
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                params![crate::index_write::META_DV_IMPL_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .as_deref()
            == Some(crate::index_write::DV_IMPL_RUST);
        let removed = if rust_impl {
            self.conn
                .execute(
                    "DELETE FROM dv_pages WHERE version <> ?1",
                    params![crate::dataview::DV_PARSE_VERSION],
                )
                .map_err(|e| e.to_string())?
        } else {
            self.conn
                .execute("DELETE FROM dv_pages", [])
                .map_err(|e| e.to_string())?
        };
        Ok(json!({ "ok": true, "cleared": removed }))
    }
}
