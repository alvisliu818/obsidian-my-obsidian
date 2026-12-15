//! Tine PageHost 的 HTTP 运行态：常驻索引内核里的图/页面宿主。
//!
//! 索引内核（`--index`）与 Tine 前端共用同一个进程：Tine 客户端通过
//! `/api/tine.*` 调这里，PageHost 的 page-mail 走 SSE。旧的 `--stdio`
//! 子进程与回落已删除。

use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

use serde_json::{json, Value};
use tine_core::model::{PageDto, PageKind};
use tine_store::{
    DiskToken, DraftOwnership, EditKind, OpenOptions, PageHost, PageId, PageOperation, PageRefusal,
    Store, WholeGraph,
};

pub type EventSink = Arc<dyn Fn(Value) + Send + Sync>;

type GraphWait = Arc<(Mutex<Option<Result<WholeGraph, String>>>, Condvar)>;

pub struct TineRuntime {
    vault: String,
    store: Option<Arc<Store>>,
    graph: Option<WholeGraph>,
    graph_wait: Option<GraphWait>,
    warm_started: bool,
    host: Option<Arc<PageHost>>,
    meta_json: Option<String>,
    sink: Option<EventSink>,
}

impl TineRuntime {
    pub fn new(vault: impl Into<String>) -> Self {
        Self {
            vault: vault.into(),
            store: None,
            graph: None,
            graph_wait: None,
            warm_started: false,
            host: None,
            meta_json: None,
            sink: None,
        }
    }

    pub fn set_event_sink(&mut self, sink: EventSink) {
        self.sink = Some(sink);
    }

    fn graph_id(&self) -> String {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        self.vault.replace('\\', "/").to_lowercase().hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    }

    /// 打开图并启动 PageHost。Tine 前端第一次 `open` 时调用；重复调用直接复用。
    pub fn open(&mut self, app_data: &str, cache_dir: &str) -> Result<Value, String> {
        if self.store.is_some() {
            return Ok(json!({
                "ok": true,
                "ms": 0,
                "warm": true,
                "warmMs": 0,
                "host": self.host.is_some(),
                "hostError": null,
            }));
        }
        let started = std::time::Instant::now();
        let app_data_path = PathBuf::from(if app_data.trim().is_empty() {
            format!("{}/.tine-kernel", self.vault)
        } else {
            app_data.to_string()
        });
        let _ = std::fs::create_dir_all(&app_data_path);
        // ADR 0070 launch checkpoint: serve the last published generation while
        // the launch diff catches external edits. The path must stay outside the
        // graph, so the plugin passes an OS-local app-data directory.
        let checkpoint = if cache_dir.trim().is_empty() {
            None
        } else {
            let path = PathBuf::from(cache_dir);
            let _ = std::fs::create_dir_all(&path);
            Some(path.join("launch-checkpoint.bin"))
        };
        let opts = OpenOptions {
            launch_checkpoint: checkpoint.clone(),
            ..Default::default()
        };
        let (store, meta, _config) =
            Store::open(Path::new(&self.vault), opts).map_err(|error| error.to_string())?;
        let store = Arc::new(store);
        let graph_id = self.graph_id();
        // Build the whole-graph view off the open path. The checkpoint
        // publisher only sees a generation once this view exists, so it must
        // still happen even when the UI never asks for a graph-wide answer.
        let graph_wait: GraphWait = Arc::new((Mutex::new(None), Condvar::new()));
        let wait_for_graph = graph_wait.clone();
        let graph_store = store.clone();
        std::thread::spawn(move || {
            let result = graph_store
                .whole_graph()
                .map_err(|error| format!("whole_graph: {error:?}"));
            let (slot, ready) = &*wait_for_graph;
            *slot.lock().unwrap_or_else(|poison| poison.into_inner()) = Some(result);
            ready.notify_all();
        });
        self.graph_wait = Some(graph_wait);
        let sink = self.sink.clone();
        let host = PageHost::start(
            &store,
            &app_data_path,
            &graph_id,
            DraftOwnership::Owned,
            |_, _| {},
            move |mail| {
                if let Some(sink) = &sink {
                    if let Ok(mail) = serde_json::to_value(&mail) {
                        sink(json!({"event": "page-mail", "mail": mail}));
                    }
                }
            },
        );
        let (host, host_error) = match host {
            Ok(host) => (Some(Arc::new(host)), None),
            Err(error) => (None, Some(error)),
        };
        self.meta_json = serde_json::to_string(&meta).ok();
        self.store = Some(store);
        self.graph = None;
        self.host = host;
        Ok(json!({
            "ok": true,
            "ms": started.elapsed().as_millis(),
            "warm": true,
            "warmMs": started.elapsed().as_millis(),
            "graph": "background",
            "checkpoint": checkpoint.is_some(),
            "host": self.host.is_some(),
            "hostError": host_error,
        }))
    }

    pub fn handle(&mut self, op: &str, body: &Value) -> Value {
        match op {
            "ping" => json!({"ok": true, "pong": true, "protocol": 1, "transport": "http"}),
            "open" => {
                let app_data = body.get("appData").and_then(Value::as_str).unwrap_or("");
                let cache_dir = body.get("cacheDir").and_then(Value::as_str).unwrap_or("");
                match self.open(app_data, cache_dir) {
                    Ok(value) => value,
                    Err(error) => json!({"ok": false, "error": error}),
                }
            }
            "status" => json!({
                "ok": true,
                "open": self.store.is_some(),
                "host": self.host.is_some(),
            }),
            "meta" => json!({
                "ok": true,
                "root": self.vault.replace('\\', "/"),
                "json": self.meta_json.as_ref().map(|text| serde_json::from_str::<Value>(text).unwrap_or(Value::Null)).unwrap_or(Value::Null),
            }),
            "config.set" => self.config_set(body),
            "hotkeys" => {
                let enabled = body.get("enabled").and_then(Value::as_bool);
                let link_enabled = body.get("linkEnabled").and_then(Value::as_bool);
                let link_block_enabled = body.get("linkBlockEnabled").and_then(Value::as_bool);
                let link = body.get("link").and_then(Value::as_str);
                let link_block = body.get("linkBlock").and_then(Value::as_str);
                #[cfg(windows)]
                {
                    crate::tray::configure_hotkeys(
                        enabled,
                        link_enabled,
                        link_block_enabled,
                        link,
                        link_block,
                    )
                }
                #[cfg(not(windows))]
                {
                    let _ = (link_enabled, link_block_enabled, link, link_block);
                    json!({ "ok": true, "enabled": enabled.unwrap_or(true), "supported": false })
                }
            }
            "page" => self.page(body),
            "pageByPath" => self.page_by_path(body),
            "resolve" => self.resolve(body),
            "backlinks" => self.backlinks(body),
            "unlinked" => self.unlinked(body),
            "inventory" => self.inventory(),
            "linkfile.create" => self.linkfile_create(body),
            "linkfile.verify" => self.linkfile_verify(body),
            "linkfile.pages" => self.linkfile_pages(body),
            "linkfile.blocks" => self.linkfile_blocks(body),
            "linkfile.newPage" => self.linkfile_new_page(body),
            "linkWindow.open" => self.link_window_open(body),
            "journalFeed" => self.journal_feed(body),
            "journalContentDays" => self.journal_content_days(),
            "warm" => self.warm(),
            "reload" => self.reload(),
            "host.windowReloaded" => self.host_window_reloaded(),
            "host.open" => self.host_open(body),
            "host.submit" => self.host_submit(body),
            "host.move" => self.host_move(body),
            "host.discard" => self.host_discard(body, false),
            "host.close" => self.host_discard(body, true),
            "host.delete" => self.host_delete(body),
            "host.deleteFile" => self.host_delete_file(body),
            "host.wait" => self.host_wait(body),
            "host.saveNow" => self.host_save_now(body),
            "host.hold" => self.host_hold(body),
            "host.owed" => self.host_owed(body),
            "host.draftsRetry" => self.host_drafts_retry(),
            "close" => {
                self.host = None;
                self.graph = None;
                self.graph_wait = None;
                self.warm_started = false;
                self.store = None;
                json!({"ok": true})
            }
            other => json!({"ok": false, "error": format!("unknown tine op: {other}")}),
        }
    }

    /// The whole-graph handle is expensive on a cold launch (full parse, or
    /// checkpoint decode). Open must not pay it: pages read from the live
    /// store, and graph-wide answers load the view on first use.
    fn graph(&mut self) -> Result<&WholeGraph, Value> {
        if self.graph.is_none() {
            let loaded = if let Some(wait) = self.graph_wait.clone() {
                let (slot, ready) = &*wait;
                let mut guard = slot.lock().unwrap_or_else(|poison| poison.into_inner());
                while guard.is_none() {
                    guard = ready.wait(guard).unwrap_or_else(|poison| poison.into_inner());
                }
                guard.take().unwrap_or_else(|| Err("graph load ended without a result".into()))
            } else {
                let Some(store) = self.store.as_deref() else {
                    return Err(json!({"ok": false, "error": "store not open"}));
                };
                store
                    .whole_graph()
                    .map_err(|error| format!("whole_graph: {error:?}"))
            };
            match loaded {
                Ok(graph) => self.graph = Some(graph),
                Err(error) => return Err(json!({"ok": false, "error": error})),
            }
        }
        self.graph.as_ref().ok_or_else(|| json!({"ok": false, "error": "graph not open"}))
    }

    /// Finish the launch diff in the background so the first page opens from a
    /// reconciled graph instead of waiting when the user clicks. This must
    /// never hold the runtime lock: page requests keep serving the checkpoint
    /// while the diff runs.
    fn warm(&mut self) -> Value {
        if self.warm_started {
            return json!({"ok": true, "warm": true, "started": false});
        }
        let Some(store) = self.store.clone() else {
            return json!({"ok": false, "error": "store not open"});
        };
        self.warm_started = true;
        std::thread::spawn(move || {
            let _ = store.whole_graph_reconciled();
        });
        json!({"ok": true, "warm": true, "started": true})
    }

    fn page(&self, body: &Value) -> Value {
        let name = body.get("name").and_then(Value::as_str).unwrap_or("");
        let kind = if body.get("kind").and_then(Value::as_str) == Some("journal") {
            PageKind::Journal
        } else {
            PageKind::Page
        };
        let Some(store) = self.store.as_deref() else {
            return json!({"ok": false, "error": "store not open"});
        };
        use tine_graph_features::page_read_wire::{get_page, PageSource};
        // The live store is authoritative for block identity. The launch
        // checkpoint is useful for opening quickly, but a page DTO taken from
        // the read-only WholeGraph view can carry block ids from the checkpoint
        // generation. Once the page host injects the current text, those ids no
        // longer match the document, which broke collapsing (parent content
        // disappeared) and per-block git attribution (everything was "unknown").
        // Page reads are cheap on the live store, so do not trade correctness
        // for a few milliseconds here.
        match get_page(PageSource::Live(store), name, kind) {
            Ok(Some(page)) => json!({
                "ok": true,
                "found": true,
                "json": serde_json::to_value(&page).unwrap_or(Value::Null),
            }),
            Ok(None) => json!({"ok": true, "found": false}),
            Err(error) => json!({"ok": false, "error": format!("{error:?}")}),
        }
    }

    /// Read the exact physical file, ignoring name resolution. Obsidian lets
    /// two notes share a basename or a `title`; Tine's name owner would answer
    /// the other note for such a pair, so the host pins the path first.
    fn page_by_path(&self, body: &Value) -> Value {
        let path = body.get("path").and_then(Value::as_str).unwrap_or("");
        if path.is_empty() {
            return json!({"ok": false, "error": "page path missing"});
        }
        let Some(store) = self.store.as_deref() else {
            return json!({"ok": false, "error": "store not open"});
        };
        use tine_graph_features::page_read_wire::{get_page_by_path, PageSource};
        match get_page_by_path(PageSource::Live(store), PageId::from(path)) {
            Ok(answer) => json!({
                "ok": true,
                "found": answer.page.is_some(),
                "source": answer.source,
                "json": serde_json::to_value(&answer.page).unwrap_or(Value::Null),
            }),
            Err(error) => json!({"ok": false, "error": format!("{error:?}")}),
        }
    }

    fn resolve(&self, body: &Value) -> Value {
        let name = body.get("name").and_then(Value::as_str).unwrap_or("");
        let kind = if body.get("kind").and_then(Value::as_str) == Some("journal") {
            PageKind::Journal
        } else {
            PageKind::Page
        };
        let Some(store) = self.store.as_deref() else {
            return json!({"ok": false, "error": "store not open"});
        };
        use tine_graph_features::page_read_wire::{get_page, PageSource};
        match get_page(PageSource::Live(store), name, kind) {
            Ok(Some(page)) => json!({"ok": true, "found": true, "id": page.id}),
            Ok(None) => json!({"ok": true, "found": false}),
            Err(error) => json!({"ok": false, "error": format!("{error:?}")}),
        }
    }

    fn backlinks(&mut self, body: &Value) -> Value {
        let name = body.get("name").and_then(Value::as_str).unwrap_or("");
        let graph = match self.graph() {
            Ok(graph) => graph,
            Err(error) => return error,
        };
        match graph.backlinks(name) {
            Ok(groups) => json!({
                "ok": true,
                "groups": groups.len(),
                "json": serde_json::to_value(&*groups).unwrap_or_else(|_| json!([])),
            }),
            Err(error) => json!({"ok": false, "error": format!("{error:?}")}),
        }
    }

    fn unlinked(&mut self, body: &Value) -> Value {
        let name = body.get("name").and_then(Value::as_str).unwrap_or("");
        let graph = match self.graph() {
            Ok(graph) => graph,
            Err(error) => return error,
        };
        match tine_graph_features::graph_read_wire::unlinked_refs(graph, name) {
            Ok(groups) => json!({
                "ok": true,
                "groups": groups.len(),
                "json": serde_json::to_value(&*groups).unwrap_or_else(|_| json!([])),
            }),
            Err(error) => json!({"ok": false, "error": format!("{error:?}")}),
        }
    }

    fn inventory(&mut self) -> Value {
        let graph = match self.graph() {
            Ok(graph) => graph,
            Err(error) => return error,
        };
        let wire = tine_graph_features::inventory_wire::page_inventory_wire(graph);
        json!({
            "ok": true,
            "json": serde_json::to_value(&wire).unwrap_or(Value::Null),
        })
    }

    /// Journals feed from the live store, not the front-end's kernel seed.
    /// Kernel graph mode seeds only the page in the URL (plus config), so a
    /// feed read left on the browser graph sees one or two days instead of
    /// the vault's journal inventory. The live store already owns every
    /// journal page and its blocks.
    fn journal_feed(&self, body: &Value) -> Value {
        let limit = body
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(3)
            .max(1) as usize;
        let before = body.get("beforeDay").and_then(Value::as_i64);
        let through = body.get("throughDay").and_then(Value::as_i64);
        let wait_for_references = body
            .get("waitForReferences")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let Some(store) = self.store.as_deref() else {
            return json!({"ok": false, "error": "store not open"});
        };
        use tine_graph_features::page_read_wire::{journal_feed_page, PageSource};
        match journal_feed_page(PageSource::Live(store), limit, before, through, wait_for_references) {
            Ok(page) => json!({
                "ok": true,
                "json": serde_json::to_value(&page).unwrap_or(Value::Null),
            }),
            Err(error) => json!({"ok": false, "error": format!("{error:?}")}),
        }
    }

    fn journal_content_days(&mut self) -> Value {
        let graph = match self.graph() {
            Ok(graph) => graph,
            Err(error) => return error,
        };
        json!({
            "ok": true,
            "json": tine_graph_features::graph_read_wire::journal_content_days(graph),
        })
    }

    fn reload(&mut self) -> Value {
        if self.host.is_some() {
            return json!({"ok": true, "skipped": "page-host"});
        }
        let started = std::time::Instant::now();
        match Store::open(Path::new(&self.vault), Default::default()) {
            Ok((store, meta, _config)) => match store.whole_graph() {
                Ok(graph) => {
                    self.meta_json = serde_json::to_string(&meta).ok();
                    self.store = Some(Arc::new(store));
                    self.graph = Some(graph);
                    json!({"ok": true, "ms": started.elapsed().as_millis(), "warmMs": 0})
                }
                Err(error) => json!({"ok": false, "error": format!("whole_graph: {error:?}")}),
            },
            Err(error) => json!({"ok": false, "error": error.to_string()}),
        }
    }

    fn config_set(&mut self, body: &Value) -> Value {
        let Some(store) = self.store.as_ref() else {
            return json!({"ok": false, "error": "graph not open"});
        };
        let key = body.get("key").and_then(Value::as_str).unwrap_or("").to_string();
        let value = body.get("value").cloned().unwrap_or(Value::Null);
        let flag = value
            .as_bool()
            .or_else(|| body.get("enabled").and_then(Value::as_bool))
            .or_else(|| {
                body.get("enabled")
                    .and_then(Value::as_str)
                    .map(|text| text == "true")
            })
            .unwrap_or(false);
        let text = value.as_str().map(str::to_string);
        let names: Vec<String> = value
            .as_array()
            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        let page = body.get("page").and_then(Value::as_str).map(str::to_string);
        let written: Result<Option<Value>, std::io::Error> = match key.as_str() {
            "logical_outdenting" => {
                tine_graph_features::config::set_logical_outdenting(store, flag).map(|_| None)
            }
            "enable_tooltip" => {
                tine_graph_features::config::set_enable_tooltip(store, flag).map(|_| None)
            }
            "show_brackets" => {
                tine_graph_features::config::set_show_brackets(store, flag).map(|_| None)
            }
            "timetracking_enabled" => {
                tine_graph_features::config::set_timetracking_enabled(store, flag).map(|_| None)
            }
            "doc_mode_enter_for_new_block" => {
                tine_graph_features::config::set_doc_mode_enter_for_new_block(store, flag)
                    .map(|_| None)
            }
            "guide_announced" => {
                tine_graph_features::config::set_guide_announced(store, flag).map(|_| None)
            }
            "preferred_workflow" => tine_graph_features::config::set_preferred_workflow(
                store,
                text.as_deref().unwrap_or("now"),
            )
            .map(|_| None),
            "preferred_format" => {
                let format = if text.as_deref() == Some("org") {
                    tine_core::model::Format::Org
                } else {
                    tine_core::model::Format::Md
                };
                tine_graph_features::config::set_preferred_format(store, format).map(|_| None)
            }
            "journal_title_format" => {
                tine_graph_features::config::store_journal_page_title_format(
                    store,
                    text.as_deref().unwrap_or_default(),
                )
                .map(|renamed| Some(json!(renamed)))
            }
            "default_home" => tine_graph_features::config::set_default_home_page(
                store,
                text.as_deref(),
            )
            .map(|_| None),
            "default_journal_template" => {
                tine_graph_features::config::set_default_journal_template(store, text.as_deref())
                    .map(|_| None)
            }
            "default_page_template" => {
                tine_graph_features::config::set_default_page_template(store, text.as_deref())
                    .map(|_| None)
            }
            "favorites" => {
                tine_graph_features::config::set_favorites(store, &names, page.as_deref())
                    .map(|_| None)
            }
            "start_of_week" => {
                let week = value.as_u64().unwrap_or(1) as u32;
                tine_graph_features::config::set_start_of_week(store, week).map(|_| None)
            }
            _ => Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("unknown config key: {key}"),
            )),
        };
        match written {
            Ok(result) => {
                if self.host.is_some() {
                    patch_meta(
                        &mut self.meta_json,
                        &key,
                        flag,
                        text.as_deref(),
                        &names,
                        page.as_deref(),
                        value.as_u64().unwrap_or(1),
                    );
                }
                json!({
                    "ok": true,
                    "key": key,
                    "enabled": flag,
                    "result": result,
                    "json": self.meta_json.as_ref().map(|text| serde_json::from_str::<Value>(text).unwrap_or(Value::Null)).unwrap_or(Value::Null),
                })
            }
            Err(error) => json!({"ok": false, "error": error.to_string()}),
        }
    }

    fn host_window_reloaded(&self) -> Value {
        match self.host.as_ref() {
            Some(host) => json!({"ok": true, "json": serde_json::to_value(host.window_reloaded()).unwrap_or(Value::Null)}),
            None => json!({"ok": false, "error": "page host not running"}),
        }
    }

    fn host_open(&self, body: &Value) -> Value {
        let Some(host) = self.host.as_ref() else {
            return json!({"ok": false, "error": "page host not running"});
        };
        let session = body.get("session").and_then(Value::as_u64).unwrap_or(0);
        let id = body.get("id").and_then(Value::as_u64).unwrap_or(0);
        let path = body.get("path").and_then(Value::as_str).unwrap_or("");
        let name = body.get("name").and_then(Value::as_str).unwrap_or("");
        if path.is_empty() {
            return json!({"ok": false, "error": "page path missing"});
        }
        let page = PageId::from(path);
        page_reply(host.open(session, id, &page, name))
    }

    fn host_submit(&self, body: &Value) -> Value {
        let Some(host) = self.host.as_ref() else {
            return json!({"ok": false, "error": "page host not running"});
        };
        let session = body.get("session").and_then(Value::as_u64).unwrap_or(0);
        let id = body.get("id").and_then(Value::as_u64).unwrap_or(0);
        let key = body.get("key").and_then(Value::as_str).unwrap_or("");
        let version = body.get("version").and_then(Value::as_u64).unwrap_or(0);
        let dto = match serde_json::from_value::<PageDto>(body.get("dto").cloned().unwrap_or_default()) {
            Ok(dto) => dto,
            Err(error) => return json!({"ok": false, "error": format!("dto: {error}")}),
        };
        let resolve = match body.get("resolve") {
            Some(Value::Null) | None => None,
            Some(value) => match serde_json::from_value::<DiskToken>(value.clone()) {
                Ok(token) => Some(token),
                Err(error) => return json!({"ok": false, "error": format!("resolve: {error}")}),
            },
        };
        let kinds = serde_json::from_value::<Vec<EditKind>>(
            body.get("kinds").cloned().unwrap_or_else(|| json!([])),
        )
        .unwrap_or_default();
        match host.submit(session, id, key, &dto, version, resolve.as_ref(), &kinds) {
            Ok(()) => json!({"ok": true, "refusal": null}),
            Err(refusal) => json!({"ok": true, "refusal": serde_json::to_value(refusal).unwrap_or(Value::Null)}),
        }
    }

    fn host_move(&self, body: &Value) -> Value {
        let Some(host) = self.host.as_ref() else {
            return json!({"ok": false, "error": "page host not running"});
        };
        let session = body.get("session").and_then(Value::as_u64).unwrap_or(0);
        let id = body.get("id").and_then(Value::as_u64).unwrap_or(0);
        let parse = |value: &Value| -> Result<(String, PageDto, u64), String> {
            let key = value
                .get(0)
                .and_then(Value::as_str)
                .ok_or_else(|| "move endpoint key".to_string())?
                .to_string();
            let dto = serde_json::from_value::<PageDto>(value.get(1).cloned().unwrap_or_default())
                .map_err(|error| error.to_string())?;
            let version = value.get(2).and_then(Value::as_u64).unwrap_or(0);
            Ok((key, dto, version))
        };
        let source = match body.get("source").ok_or_else(|| "move source".to_string()).and_then(parse) {
            Ok(value) => value,
            Err(error) => return json!({"ok": false, "error": error}),
        };
        let receiver = match body.get("receiver").ok_or_else(|| "move receiver".to_string()).and_then(parse) {
            Ok(value) => value,
            Err(error) => return json!({"ok": false, "error": error}),
        };
        let kinds = serde_json::from_value::<Vec<EditKind>>(
            body.get("kinds").cloned().unwrap_or_else(|| json!([])),
        )
        .unwrap_or_default();
        match host.move_blocks(
            session,
            id,
            (&source.0, &source.1, source.2),
            (&receiver.0, &receiver.1, receiver.2),
            &kinds,
        ) {
            Ok(()) => json!({"ok": true, "refusal": null}),
            Err(refusal) => json!({"ok": true, "refusal": serde_json::to_value(refusal).unwrap_or(Value::Null)}),
        }
    }

    fn host_discard(&self, body: &Value, close: bool) -> Value {
        let Some(host) = self.host.as_ref() else {
            return json!({"ok": false, "error": "page host not running"});
        };
        let session = body.get("session").and_then(Value::as_u64).unwrap_or(0);
        let id = body.get("id").and_then(Value::as_u64).unwrap_or(0);
        let key = body.get("key").and_then(Value::as_str).unwrap_or("");
        let outcome = if close {
            host.close(session, id, key)
        } else {
            host.discard(session, id, key)
        };
        match outcome {
            Ok(()) => json!({"ok": true, "refusal": null}),
            Err(refusal) => json!({"ok": true, "refusal": serde_json::to_value(refusal).unwrap_or(Value::Null)}),
        }
    }

    fn host_delete(&self, body: &Value) -> Value {
        let (Some(host), Some(store)) = (self.host.as_ref(), self.store.as_ref()) else {
            return json!({"ok": false, "error": "page host not running"});
        };
        let session = body.get("session").and_then(Value::as_u64).unwrap_or(0);
        let name = body.get("name").and_then(Value::as_str).unwrap_or("");
        let kind = if body.get("kind").and_then(Value::as_str) == Some("journal") {
            PageKind::Journal
        } else {
            PageKind::Page
        };
        let expected = body.get("expectedPath").and_then(Value::as_str);
        match tine_graph_features::pages::delete_page_expected(
            store, host, session, name, kind, expected,
        ) {
            Ok(operation) => json!({"ok": true, "json": serde_json::to_value(&operation).unwrap_or(Value::Null)}),
            Err(error) => json!({"ok": false, "error": error.to_string()}),
        }
    }

    fn host_delete_file(&self, body: &Value) -> Value {
        let (Some(host), Some(store)) = (self.host.as_ref(), self.store.as_ref()) else {
            return json!({"ok": false, "error": "page host not running"});
        };
        let session = body.get("session").and_then(Value::as_u64).unwrap_or(0);
        let path = body.get("path").and_then(Value::as_str).unwrap_or("");
        let base_rev = body.get("baseRev").and_then(Value::as_str).unwrap_or("");
        match tine_graph_features::pages::delete_page_file(store, host, session, path, base_rev) {
            Ok(operation) => json!({"ok": true, "json": serde_json::to_value(&operation).unwrap_or(Value::Null)}),
            Err(error) => json!({"ok": false, "error": error.to_string()}),
        }
    }

    /// A handle to the live PageHost, cloned out so a long `host.wait` can run
    /// without holding the runtime mutex (it would stall every other op).
    pub fn host_handle(&self) -> Option<Arc<PageHost>> {
        self.host.clone()
    }

    /// `host.hold`: manual-save hold. While `hold` is true, dirty pages stay
    /// in memory; `host.saveNow` (urgent) and a host stop still write them.
    fn host_hold(&self, body: &Value) -> Value {
        let Some(host) = self.host.as_deref() else {
            return json!({"ok": false, "error": "page host not running"});
        };
        let hold = body.get("hold").and_then(Value::as_bool).unwrap_or(true);
        host.set_hold_saves(hold);
        json!({"ok": true, "hold": hold})
    }

    fn host_wait(&self, body: &Value) -> Value {
        match self.host.as_deref() {
            Some(host) => Self::host_wait_with(host, body),
            None => json!({"ok": false, "error": "page host not running"}),
        }
    }

    /// `host.wait` body, callable with a cloned host outside the runtime lock.
    pub fn host_wait_with(host: &PageHost, body: &Value) -> Value {
        let session = body.get("session").and_then(Value::as_u64).unwrap_or(0);
        let needs: Vec<(String, u64, Option<String>)> = body
            .get("needs")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .map(|item| {
                        (
                            item.get("key").and_then(Value::as_str).unwrap_or("").to_string(),
                            item.get("version").and_then(Value::as_u64).unwrap_or(0),
                            item.get("witness").and_then(Value::as_str).map(str::to_string),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        let bound = std::time::Duration::from_millis(
            body.get("boundMs").and_then(Value::as_u64).unwrap_or(0).min(5_000),
        );
        let departure = body.get("departure").and_then(Value::as_bool).unwrap_or(false);
        let (outcome, revisions, stuck) = if departure {
            host.wait_departure(session, &needs, bound)
        } else {
            host.wait_published(session, &needs, bound)
        };
        let answer = match outcome {
            PageOperation::Applied => json!(revisions),
            PageOperation::Refused if stuck.is_empty() => json!(false),
            PageOperation::Refused => json!({"refused": stuck}),
            _ => Value::Null,
        };
        json!({"ok": true, "json": answer})
    }

    fn host_save_now(&self, body: &Value) -> Value {
        let Some(host) = self.host.as_ref() else {
            return json!({"ok": false, "error": "page host not running"});
        };
        let session = body.get("session").and_then(Value::as_u64).unwrap_or(0);
        let keys: Vec<String> = body
            .get("keys")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        host.save_now(session, &keys);
        json!({"ok": true})
    }

    /// 生成一枚 `.tinelink`：`{page, path?, block?, title?, record?}`。
    ///
    /// 生成逻辑放在内核里，后台服务（托盘、索引面调用方、将来的自愈任务）不依赖
    /// 前端也能造链接文件；`record` 让调用方顺手把位置写回页面属性。
    fn linkfile_create(&self, body: &Value) -> Value {
        let page = body.get("page").and_then(Value::as_str).unwrap_or("");
        let path = body.get("path").and_then(Value::as_str);
        let block = body.get("block").and_then(Value::as_str).unwrap_or("");
        let block_text = body.get("text").and_then(Value::as_str).unwrap_or("");
        let title = body.get("title").and_then(Value::as_str).unwrap_or("");
        let record = body
            .get("record")
            .map(|value| value.as_bool().unwrap_or(false))
            .unwrap_or(false);
        crate::linkfile::create_reply(
            Path::new(&self.vault),
            page,
            path,
            block,
            block_text,
            title,
            record,
        )
    }

    /// 窗口里的笔记清单：`{query?, limit?}` → `{ok, pages, dirs}`。
    fn linkfile_pages(&self, body: &Value) -> Value {
        let query = body.get("query").and_then(Value::as_str).unwrap_or("");
        let limit = body
            .get("limit")
            .and_then(Value::as_u64)
            .map(|value| value as usize)
            .unwrap_or(400);
        let vault = Path::new(&self.vault);
        json!({
            "ok": true,
            "pages": crate::link_ui::list_pages(vault, query, limit),
            "dirs": crate::link_ui::list_dirs(vault, 300),
        })
    }

    /// 窗口里的块清单：`{page}` → `{ok, blocks}`。
    fn linkfile_blocks(&self, body: &Value) -> Value {
        let page = body.get("page").and_then(Value::as_str).unwrap_or("");
        match crate::link_ui::page_blocks(Path::new(&self.vault), page) {
            Ok(blocks) => json!({ "ok": true, "blocks": blocks }),
            Err(error) => json!({ "ok": false, "error": error }),
        }
    }

    /// 窗口里的「新建笔记」：`{folder, title}` → `{ok, path}`。
    fn linkfile_new_page(&self, body: &Value) -> Value {
        let folder = body.get("folder").and_then(Value::as_str).unwrap_or("");
        let title = body.get("title").and_then(Value::as_str).unwrap_or("");
        match crate::link_ui::create_page(Path::new(&self.vault), folder, title) {
            Ok(path) => json!({ "ok": true, "path": path }),
            Err(error) => json!({ "ok": false, "error": error }),
        }
    }

    /// 插件命令也走内核窗口：`{mode}` → `{ok, opened}`。
    fn link_window_open(&self, body: &Value) -> Value {
        let mode = body.get("mode").and_then(Value::as_str).unwrap_or("doc");
        #[cfg(windows)]
        {
            match crate::link_window::open(mode) {
                Ok(()) => json!({ "ok": true, "opened": true }),
                Err(error) => json!({ "ok": false, "error": error }),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = mode;
            json!({ "ok": false, "error": "内核窗口只在 Windows 上可用" })
        }
    }

    /// 批量核对位置是否还在：`{paths: [...]}` → `{checked, missing}`。
    fn linkfile_verify(&self, body: &Value) -> Value {
        let vault = Path::new(&self.vault);
        let items: Vec<String> = body
            .get("paths")
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        if items.is_empty() {
            return json!({"ok": false, "error": "paths missing"});
        }
        let mut missing: Vec<String> = Vec::new();
        for item in &items {
            if !crate::linkfile::location_exists(vault, item) {
                missing.push(item.clone());
            }
        }
        json!({"ok": true, "checked": items.len(), "missing": missing})
    }

    fn host_owed(&self, body: &Value) -> Value {
        let Some(host) = self.host.as_ref() else {
            return json!({"ok": false, "error": "page host not running"});
        };
        let session = body.get("session").and_then(Value::as_u64).unwrap_or(0);
        let paths: Option<Vec<PageId>> = body.get("paths").and_then(Value::as_array).map(|items| {
            items.iter().filter_map(Value::as_str).map(PageId::from).collect()
        });
        match host.owed(session, paths.as_deref()) {
            Some(owed) => {
                let json: Vec<Value> = owed
                    .into_iter()
                    .map(|(key, version)| json!({"key": key, "version": version}))
                    .collect();
                json!({"ok": true, "json": json})
            }
            None => json!({"ok": true, "json": null}),
        }
    }

    fn host_drafts_retry(&self) -> Value {
        match self.host.as_ref() {
            Some(host) => match host.drafts_retry() {
                Ok(()) => json!({"ok": true}),
                Err(error) => json!({"ok": false, "error": error}),
            },
            None => json!({"ok": false, "error": "page host not running"}),
        }
    }
}

fn page_reply<T: serde::Serialize>(result: Result<T, PageRefusal>) -> Value {
    match result {
        Ok(value) => json!({"ok": true, "json": serde_json::to_value(&value).unwrap_or(Value::Null)}),
        Err(refusal) => json!({"ok": true, "json": serde_json::to_value(&refusal).unwrap_or(Value::Null)}),
    }
}

fn patch_meta(
    meta_json: &mut Option<String>,
    key: &str,
    flag: bool,
    text: Option<&str>,
    names: &[String],
    page: Option<&str>,
    number: u64,
) {
    let Some(current) = meta_json.as_ref() else { return };
    let Ok(mut value) = serde_json::from_str::<Value>(current) else { return };
    let Some(object) = value.as_object_mut() else { return };
    let field = match key {
        "logical_outdenting" => Some(("logical_outdenting", json!(flag))),
        "enable_tooltip" => Some(("enable_tooltip", json!(flag))),
        "show_brackets" => Some(("show_brackets", json!(flag))),
        "timetracking_enabled" => Some(("enable_timetracking", json!(flag))),
        "doc_mode_enter_for_new_block" => Some(("doc_mode_enter_for_new_block", json!(flag))),
        "guide_announced" => Some(("guide_announced", json!(flag))),
        "preferred_workflow" => Some(("preferred_workflow", json!(text.unwrap_or("now")))),
        "preferred_format" => Some(("preferred_format", json!(text.unwrap_or("md")))),
        "journal_title_format" => Some(("journal_page_title_format", json!(text.unwrap_or_default()))),
        "default_home" => Some(("default_home", json!(text))),
        "default_journal_template" => Some(("default_journal_template", json!(text))),
        "default_page_template" => Some(("default_page_template", json!(text))),
        "start_of_week" => Some(("start_of_week", json!(number))),
        "favorites" => Some(("favorites", json!(names))),
        _ => None,
    };
    if let Some((name, next)) = field {
        object.insert(name.into(), next);
    }
    if key == "favorites" {
        if let Some(page) = page {
            object.insert("favorites_page".into(), json!(page));
        }
    }
    *meta_json = serde_json::to_string(&value).ok();
}

pub struct RuntimeSlot(pub Mutex<TineRuntime>);

impl RuntimeSlot {
    pub fn new(vault: impl Into<String>) -> Arc<Self> {
        Arc::new(Self(Mutex::new(TineRuntime::new(vault))))
    }
}
