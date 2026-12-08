//! Tine 内核（Rust 第一段）：用 Tine 自己的 `tine-store` 在常驻进程里持有图。
//!
//! 两种模式：
//!   `tine-kernel <graph-dir>`             一次性：打开库、报耗时、退出。
//!   `tine-kernel --stdio`                 常驻：按行读 JSON op，按行回 JSON。
//!
//! stdio 协议（最小面，先打通链路，后面再补 page/query/backlinks）：
//!   {"op":"ping"}                     -> {"ok":true,"pong":true}
//!   {"op":"open","vault":"<dir>"}     -> {"ok":true,"ms":N}
//!   {"op":"status"}                   -> {"ok":true,"open":true|false}
//!   {"op":"exit"}                     -> {"ok":true} 并退出
//!
//! 输出只含计数与耗时，不含笔记正文。

use std::io::{self, BufRead, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};

mod index_db;
mod index_write;
mod markdown_facts;
mod http_index;
mod tine_runtime;
use index_db::IndexDb;

#[cfg(windows)]
mod tray;
use std::time::Instant;

use tine_core::model::{PageDto, PageKind};
use tine_store::{
    DiskToken, DraftOwnership, EditKind, PageHost, PageId, PageOperation, PageRefusal, Store,
};

fn field(line: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\":\"", key);
    let start = line.find(&needle)? + needle.len();
    let rest = &line[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

type Output = Arc<Mutex<io::Stdout>>;

/// 一行一个 JSON。请求回包和 host 的 page-mail 事件共用 stdout，必须串行写。
fn write_line(out: &Output, line: &str) {
    if let Ok(mut stdout) = out.lock() {
        let _ = writeln!(stdout, "{}", line);
        let _ = stdout.flush();
    }
}

/// 在 for 循环里提前回包并跳过本轮：错误分支用，避免把错误塞进页面回包。
fn reply_now(out: &Output, line: &str) {
    write_line(out, line);
}

fn page_response<T: serde::Serialize>(result: Result<T, PageRefusal>) -> String {
    match result {
        Ok(value) => format!(
            "{{\"ok\":true,\"json\":{}}}",
            serde_json::to_string(&value).unwrap_or_else(|_| "null".into())
        ),
        Err(refusal) => format!(
            "{{\"ok\":true,\"json\":{}}}",
            serde_json::to_string(&refusal).unwrap_or_else(|_| "null".into())
        ),
    }
}

fn graph_id(root: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    root.replace('\\', "/").to_lowercase().hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn request_json(line: &str) -> serde_json::Value {
    serde_json::from_str(line).unwrap_or(serde_json::Value::Null)
}

fn json_arg<'a>(request: &'a serde_json::Value, key: &str) -> Option<&'a serde_json::Value> {
    request.get(key)
}

fn json_string(request: &serde_json::Value, key: &str) -> Option<String> {
    json_arg(request, key)
        .and_then(|value| value.as_str())
        .map(str::to_string)
}

fn json_u64(request: &serde_json::Value, key: &str) -> u64 {
    json_arg(request, key)
        .and_then(|value| value.as_u64())
        .unwrap_or(0)
}

/// 图配置在 host 运行时不能为了刷新 meta 而重开 Store（那会拆掉 PageHost），
/// 直接把新值补进缓存里的 GraphMeta；下一次进程启动会从 config.edn 读回。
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
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(current) else { return };
    let Some(object) = value.as_object_mut() else { return };
    let field = match key {
        "logical_outdenting" => Some(("logical_outdenting", serde_json::json!(flag))),
        "enable_tooltip" => Some(("enable_tooltip", serde_json::json!(flag))),
        "show_brackets" => Some(("show_brackets", serde_json::json!(flag))),
        "timetracking_enabled" => Some(("enable_timetracking", serde_json::json!(flag))),
        "doc_mode_enter_for_new_block" => {
            Some(("doc_mode_enter_for_new_block", serde_json::json!(flag)))
        }
        "guide_announced" => Some(("guide_announced", serde_json::json!(flag))),
        "preferred_workflow" => Some((
            "preferred_workflow",
            serde_json::json!(text.unwrap_or("now")),
        )),
        "preferred_format" => Some((
            "preferred_format",
            serde_json::json!(text.unwrap_or("md")),
        )),
        "journal_title_format" => Some((
            "journal_page_title_format",
            serde_json::json!(text.unwrap_or_default()),
        )),
        "default_home" => Some(("default_home", serde_json::json!(text))),
        "default_journal_template" => {
            Some(("default_journal_template", serde_json::json!(text)))
        }
        "default_page_template" => Some(("default_page_template", serde_json::json!(text))),
        "start_of_week" => Some(("start_of_week", serde_json::json!(number))),
        "favorites" => Some(("favorites", serde_json::json!(names))),
        _ => None,
    };
    if let Some((name, next)) = field {
        object.insert(name.into(), next);
    }
    if key == "favorites" {
        if let Some(page) = page {
            object.insert("favorites_page".into(), serde_json::json!(page));
        }
    }
    *meta_json = serde_json::to_string(&value).ok();
}


fn main() {
    let mut args = std::env::args().skip(1);
    let first = args.next().unwrap_or_default();

    if first == "--stdio" {
        run_stdio();
        return;
    }

    if first == "--index" {
        run_index_mode(args.collect());
        return;
    }

    if first.is_empty() {
        eprintln!("usage: tine-kernel <graph-dir> [--keep] | --stdio | --index --db <file> --vault <dir> [--http]");
        std::process::exit(2);
    }
    let keep = args.any(|a| a == "--keep");
    let t0 = Instant::now();
    match Store::open(Path::new(&first), Default::default()) {
        Ok((store, meta, _config)) => {
            let ready = Instant::now();
            match store.whole_graph() {
                Ok(graph) => {
                    drop(graph);
                    println!(
                        "open ok: {} ms, whole_graph {} ms",
                        t0.elapsed().as_millis(),
                        ready.elapsed().as_millis()
                    );
                }
                Err(error) => println!(
                    "open ok in {} ms, whole_graph failed: {:?}",
                    t0.elapsed().as_millis(),
                    error
                ),
            }
            println!("meta: {:?}", meta);
            if keep {
                std::thread::sleep(std::time::Duration::from_secs(5));
            }
        }
        Err(error) => {
            println!("open failed after {} ms: {}", t0.elapsed().as_millis(), error);
            std::process::exit(1);
        }
    }
}

fn run_index_mode(args: Vec<String>) {
    let mut db = String::new();
    let mut vault = String::new();
    let mut idle_exit_ms = 600_000u64;
    let mut http = false;
    let mut tray_enabled = false;
    let mut obsidian_exe = String::new();
    let mut index_ignore: Option<String> = None;
    let mut index_explicit = false;
    let mut one_shot = String::new();
    let mut query_text = String::new();
    let mut cursor = 0;
    while cursor < args.len() {
        match args[cursor].as_str() {
            "--db" => {
                cursor += 1;
                db = args.get(cursor).cloned().unwrap_or_default();
            }
            "--vault" => {
                cursor += 1;
                vault = args.get(cursor).cloned().unwrap_or_default();
            }
            "--idle-exit-ms" => {
                cursor += 1;
                idle_exit_ms = args
                    .get(cursor)
                    .and_then(|value| value.parse::<u64>().ok())
                    .unwrap_or(600_000);
            }
            "--http" => http = true,
            "--tray" => tray_enabled = true,
            "--obsidian-exe" => {
                cursor += 1;
                obsidian_exe = args.get(cursor).cloned().unwrap_or_default();
            }
            "--index-ignore" => {
                cursor += 1;
                index_ignore = args.get(cursor).cloned();
            }
            "--index" => index_explicit = true,
            "--rebuild" => one_shot = "rebuild".into(),
            "--sync" => one_shot = "sync".into(),
            "--query" => {
                cursor += 1;
                one_shot = "query".into();
                query_text = args.get(cursor).cloned().unwrap_or_default();
            }
            other => eprintln!("[tine-kernel] ignoring unknown index arg: {other}"),
        }
        cursor += 1;
    }
    if db.is_empty() || vault.is_empty() {
        eprintln!("usage: tine-kernel --index --db <file> --vault <dir> [--http] [--tray]");
        std::process::exit(2);
    }
    if !one_shot.is_empty() {
        let result = match one_shot.as_str() {
            "rebuild" => crate::index_write::IndexWriter::open(
                &db,
                &vault,
                index_ignore.as_deref(),
                true,
            )
            .and_then(|mut writer| writer.rebuild()),
            "sync" => crate::index_write::IndexWriter::open(
                &db,
                &vault,
                index_ignore.as_deref(),
                true,
            )
            .and_then(|mut writer| writer.sync()),
            _ => {
                let value: serde_json::Value =
                    serde_json::from_str(&query_text).unwrap_or_else(|_| serde_json::json!({}));
                let db = crate::index_db::IndexDb::open(std::path::Path::new(&db));
                db.and_then(|db| {
                    let name = value
                        .get("q")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default();
                    let args = value
                        .get("args")
                        .cloned()
                        .unwrap_or_else(|| serde_json::json!({}));
                    db.query(name, &args)
                        .map(|data| crate::index_write::WriteOutcome {
                            data,
                            changed_paths: None,
                            version: 0,
                        })
                })
            }
        };
        match result {
            Ok(outcome) => {
                println!(
                    "{}",
                    serde_json::to_string(&serde_json::json!({"ok": true, "data": outcome.data}))
                        .unwrap_or_else(|_| "{}".into())
                );
                return;
            }
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
    }
    if !http && !index_explicit {
        eprintln!("[tine-kernel] index mode requires --http");
        std::process::exit(2);
    }
    if let Err(error) = http_index::run_index_http(
        &db,
        &vault,
        index_ignore,
        idle_exit_ms,
        tray_enabled,
        &obsidian_exe,
    ) {
        eprintln!("[tine-kernel] index kernel failed: {error}");
        std::process::exit(1);
    }
}

fn run_stdio() {
    #[cfg(windows)]
    if std::env::args().any(|argument| argument == "--tray") {
        tray::spawn();
        if let Some(pid) = std::env::var("TINE_PARENT_PID")
            .ok()
            .and_then(|value| value.parse::<u32>().ok())
        {
            tray::set_parent(pid);
        }
    }
    let stdin = io::stdin();
    let out: Output = Arc::new(Mutex::new(io::stdout()));
    let mut opened: Option<(Arc<Store>, tine_store::WholeGraph)> = None;
    // 原生页面宿主：图内容只有一个写方。host 是 Some 时，页面读写全部走
    // tine-store 的 PageHost；内核自己的 Store 只做读（反链/清单/page）。
    let mut host: Option<PageHost> = None;
    // 旧索引内核的 SQLite 查询面：同一个 .db，schema 不迁移。索引写入仍在
    // MyKernel.cjs，Rust 侧先把读路径和属性/DV 直通接过来。
    let mut index: Option<IndexDb> = None;
    // 打开时核心里那份 GraphMeta（序列化后原样留给前端），meta 改动后随重开刷新。
    let mut meta_json: Option<String> = None;
    let mut vault_path: Option<String> = None;
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let op = field(trimmed, "op").unwrap_or_default();
        let reply = match op.as_str() {
            "ping" => "{\"ok\":true,\"pong\":true,\"protocol\":1}".to_string(),
            // ---- 旧索引内核（MyKernel.cjs）的读面：同一份 .db，schema 不迁移 ----
            "index.open" => {
                let request = request_json(trimmed);
                let db = json_string(&request, "db")
                    .or_else(|| json_string(&request, "path"))
                    .unwrap_or_default();
                if db.is_empty() {
                    "{\"ok\":false,\"error\":\"index db missing\"}".to_string()
                } else {
                    match IndexDb::open(Path::new(&db)) {
                        Ok(opened) => {
                            let stats = opened.stats().unwrap_or(serde_json::Value::Null);
                            index = Some(opened);
                            #[cfg(windows)]
                            tray::set_status(format!("索引库已连接 · {}", db));
                            format!(
                                "{{\"ok\":true,\"db\":\"{}\",\"stats\":{}}}",
                                db.replace('\\', "/").replace('"', "'"),
                                serde_json::to_string(&stats)
                                    .unwrap_or_else(|_| "null".into())
                            )
                        }
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            error.replace('"', "'")
                        ),
                    }
                }
            }
            "index.status" => format!(
                "{{\"ok\":true,\"open\":{}}}",
                if index.is_some() { "true" } else { "false" }
            ),
            "index.close" => {
                index = None;
                "{\"ok\":true}".to_string()
            }
            "stats" => match index.as_ref() {
                Some(db) => match db.stats() {
                    Ok(stats) => format!(
                        "{{\"ok\":true,\"data\":{}}}",
                        serde_json::to_string(&stats).unwrap_or_else(|_| "null".into())
                    ),
                    Err(error) => format!(
                        "{{\"ok\":false,\"error\":\"{}\"}}",
                        error.replace('"', "'")
                    ),
                },
                None => "{\"ok\":false,\"error\":\"index not open\"}".to_string(),
            },
            "query" => match index.as_ref() {
                Some(db) => {
                    let request = request_json(trimmed);
                    let name = json_string(&request, "q")
                        .or_else(|| json_string(&request, "name"))
                        .unwrap_or_default();
                    let args = request
                        .get("args")
                        .cloned()
                        .unwrap_or_else(|| serde_json::Value::Object(Default::default()));
                    match db.query(&name, &args) {
                        Ok(data) => format!(
                            "{{\"ok\":true,\"data\":{}}}",
                            serde_json::to_string(&data).unwrap_or_else(|_| "null".into())
                        ),
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            error.replace('"', "'")
                        ),
                    }
                }
                None => "{\"ok\":false,\"error\":\"index not open\"}".to_string(),
            },
            "propsSet" | "propsDelete" | "propsList" | "propsQuery" => match index.as_ref() {
                Some(db) => {
                    let request = request_json(trimmed);
                    let result = match op.as_str() {
                        "propsSet" => db.props_set(
                            json_string(&request, "path").unwrap_or_default().as_str(),
                            json_string(&request, "key").unwrap_or_default().as_str(),
                            json_string(&request, "value").unwrap_or_default().as_str(),
                            request.get("isDir").and_then(serde_json::Value::as_bool).unwrap_or(false),
                        ),
                        "propsDelete" => db.props_delete(
                            json_string(&request, "path").unwrap_or_default().as_str(),
                            json_string(&request, "key").unwrap_or_default().as_str(),
                        ),
                        "propsList" => db.props_list(
                            json_string(&request, "path").unwrap_or_default().as_str(),
                        ),
                        _ => db.props_query(
                            &request
                                .get("query")
                                .cloned()
                                .unwrap_or_else(|| serde_json::Value::Object(Default::default())),
                        ),
                    };
                    match result {
                        Ok(data) => format!(
                            "{{\"ok\":true,\"data\":{}}}",
                            serde_json::to_string(&data).unwrap_or_else(|_| "null".into())
                        ),
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            error.replace('"', "'")
                        ),
                    }
                }
                None => "{\"ok\":false,\"error\":\"index not open\"}".to_string(),
            },
            "dvPages" => match index.as_ref() {
                Some(db) => match db.dv_pages() {
                    Ok(data) => format!(
                        "{{\"ok\":true,\"data\":{}}}",
                        serde_json::to_string(&data).unwrap_or_else(|_| "null".into())
                    ),
                    Err(error) => format!(
                        "{{\"ok\":false,\"error\":\"{}\"}}",
                        error.replace('"', "'")
                    ),
                },
                None => "{\"ok\":false,\"error\":\"index not open\"}".to_string(),
            },
            "dvPrune" => match index.as_ref() {
                Some(db) => {
                    let request = request_json(trimmed);
                    let keep = request
                        .get("paths")
                        .and_then(serde_json::Value::as_array)
                        .map(|items| {
                            items
                                .iter()
                                .filter_map(serde_json::Value::as_str)
                                .map(str::to_string)
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    match db.dv_prune(&keep) {
                        Ok(data) => format!(
                            "{{\"ok\":true,\"data\":{}}}",
                            serde_json::to_string(&data).unwrap_or_else(|_| "null".into())
                        ),
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            error.replace('"', "'")
                        ),
                    }
                }
                None => "{\"ok\":false,\"error\":\"index not open\"}".to_string(),
            },
            "dvRecreate" => match index.as_ref() {
                Some(db) => match db.dv_recreate() {
                    Ok(data) => format!(
                        "{{\"ok\":true,\"data\":{}}}",
                        serde_json::to_string(&data).unwrap_or_else(|_| "null".into())
                    ),
                    Err(error) => format!(
                        "{{\"ok\":false,\"error\":\"{}\"}}",
                        error.replace('"', "'")
                    ),
                },
                None => "{\"ok\":false,\"error\":\"index not open\"}".to_string(),
            },
            "open" => {
                let vault = field(trimmed, "vault").unwrap_or_default();
                let app_data = field(trimmed, "appData")
                    .unwrap_or_else(|| format!("{vault}/.tine-kernel"));
                let t0 = Instant::now();
                match Store::open(Path::new(&vault), Default::default()) {
                    Ok((store, meta, _config)) => {
                        let ready = Instant::now();
                        match store.whole_graph() {
                            Ok(graph) => {
                                let store = Arc::new(store);
                                meta_json = serde_json::to_string(&meta).ok();
                                let id = graph_id(&vault);
                                let _ = std::fs::create_dir_all(&app_data);
                                let start = PageHost::start(
                                    &store,
                                    Path::new(&app_data),
                                    &id,
                                    DraftOwnership::Owned,
                                    |_, _| {},
                                    {
                                        let out = Arc::clone(&out);
                                        move |mail| {
                                            if let Ok(json) = serde_json::to_string(&mail) {
                                                write_line(
                                                    &out,
                                                    &format!(
                                                        "{{\"event\":\"page-mail\",\"mail\":{}}}",
                                                        json
                                                    ),
                                                );
                                            }
                                        }
                                    },
                                );
                                let (host_state, host_error) = match start {
                                    Ok(started_host) => {
                                        host = Some(started_host);
                                        (true, None)
                                    }
                                    Err(error) => {
                                        host = None;
                                        (false, Some(error))
                                    }
                                };
                                opened = Some((store, graph));
                                vault_path = Some(vault.clone());
                                #[cfg(windows)]
                                tray::set_vault(vault.clone());
                                #[cfg(windows)]
                                tray::set_status(format!(
                                    "库已打开 · 建图 {}ms",
                                    ready.elapsed().as_millis()
                                ));
                                format!(
                                    "{{\"ok\":true,\"ms\":{},\"warm\":true,\"warmMs\":{},\"host\":{},\"hostError\":{}}}",
                                    t0.elapsed().as_millis(),
                                    ready.elapsed().as_millis(),
                                    host_state,
                                    serde_json::to_string(&host_error).unwrap_or_else(|_| "null".into())
                                )
                            }
                            Err(error) => format!(
                                "{{\"ok\":false,\"error\":\"whole_graph: {:?}\"}}",
                                error
                            ),
                        }
                    }
                    Err(error) => format!(
                        "{{\"ok\":false,\"error\":\"{}\"}}",
                        error.to_string().replace('"', "'")
                    ),
                }
            }
            "meta" => match opened.as_ref() {
                // 核心里那份 GraphMeta 原样交出去：前端的 graphMeta 信号直接吃它，
                // 于是 logical_outdenting / enable_tooltip 这类「活在核心里」的设置
                // 在 embed 里也有真值，而不是假的默认。
                Some(_) => format!(
                    "{{\"ok\":true,\"root\":\"{}\",\"json\":{}}}",
                    vault_path.clone().unwrap_or_default().replace('\\', "/"),
                    meta_json.clone().unwrap_or_else(|| "null".into())
                ),
                None => format!(
                    "{{\"ok\":true,\"root\":\"{}\"}}",
                    vault_path.clone().unwrap_or_default().replace('\\', "/")
                ),
            },
            "config.set" => match (opened.as_ref(), vault_path.as_ref()) {
                (Some((store, _graph)), Some(root)) => {
                    // 整块 Tine 图配置面：不只是两个开关。参数用 JSON 值直传，
                    // 布尔/字符串/数组/null 都能落进 tine_graph_features::config
                    // 的原生 setter（写 config.edn 的那一层）。
                    let request: serde_json::Value =
                        serde_json::from_str(trimmed).unwrap_or(serde_json::Value::Null);
                    let key = request
                        .get("key")
                        .and_then(|value| value.as_str())
                        .unwrap_or_default()
                        .to_string();
                    let value = request
                        .get("value")
                        .cloned()
                        .unwrap_or(serde_json::Value::Null);
                    let flag = value
                        .as_bool()
                        .or_else(|| request.get("enabled").and_then(|item| item.as_bool()))
                        .or_else(|| {
                            request
                                .get("enabled")
                                .and_then(|item| item.as_str())
                                .map(|text| text == "true")
                        })
                        .unwrap_or(false);
                    let text = value.as_str().map(str::to_string);
                    let names: Vec<String> = value
                        .as_array()
                        .map(|items| {
                            items
                                .iter()
                                .filter_map(|item| item.as_str().map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default();
                    let page = request
                        .get("page")
                        .and_then(|item| item.as_str())
                        .map(str::to_string);
                    let written: Result<Option<serde_json::Value>, std::io::Error> = match key.as_str() {
                        "logical_outdenting" => {
                            tine_graph_features::config::set_logical_outdenting(store, flag)
                                .map(|_| None)
                        }
                        "enable_tooltip" => {
                            tine_graph_features::config::set_enable_tooltip(store, flag).map(|_| None)
                        }
                        "show_brackets" => {
                            tine_graph_features::config::set_show_brackets(store, flag).map(|_| None)
                        }
                        "timetracking_enabled" => {
                            tine_graph_features::config::set_timetracking_enabled(store, flag)
                                .map(|_| None)
                        }
                        "doc_mode_enter_for_new_block" => tine_graph_features::config::set_doc_mode_enter_for_new_block(store, flag).map(|_| None),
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
                            .map(|renamed| Some(serde_json::json!(renamed)))
                        }
                        "default_home" => tine_graph_features::config::set_default_home_page(
                            store,
                            text.as_deref(),
                        )
                        .map(|_| None),
                        "default_journal_template" => {
                            tine_graph_features::config::set_default_journal_template(
                                store,
                                text.as_deref(),
                            )
                            .map(|_| None)
                        }
                        "default_page_template" => {
                            tine_graph_features::config::set_default_page_template(
                                store,
                                text.as_deref(),
                            )
                            .map(|_| None)
                        }
                        "favorites" => tine_graph_features::config::set_favorites(
                            store,
                            &names,
                            page.as_deref(),
                        )
                        .map(|_| None),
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
                            let t0 = Instant::now();
                            // host 在跑时不能为刷新 meta 重开 Store：那会把 PageHost 拆掉。
                            // 直接把新值补进 meta 缓存；下次进程启动再从 config.edn 读回。
                            if host.is_some() {
                                patch_meta(
                                    &mut meta_json,
                                    &key,
                                    flag,
                                    text.as_deref(),
                                    &names,
                                    page.as_deref(),
                                    value.as_u64().unwrap_or(1),
                                );
                                format!(
                                    "{{\"ok\":true,\"key\":\"{}\",\"enabled\":{},\"result\":{},\"ms\":{},\"json\":{}}}",
                                    key,
                                    flag,
                                    result
                                        .as_ref()
                                        .map(|item| serde_json::to_string(item).unwrap_or_else(|_| "null".into()))
                                        .unwrap_or_else(|| "null".into()),
                                    t0.elapsed().as_millis(),
                                    meta_json.clone().unwrap_or_else(|| "null".into())
                                )
                            } else {
                                match Store::open(std::path::Path::new(root), Default::default()) {
                                    Ok((store, meta, _config)) => match store.whole_graph() {
                                        Ok(graph) => {
                                            meta_json = serde_json::to_string(&meta).ok();
                                            opened = Some((Arc::new(store), graph));
                                            format!(
                                                "{{\"ok\":true,\"key\":\"{}\",\"enabled\":{},\"result\":{},\"ms\":{},\"json\":{}}}",
                                                key,
                                                flag,
                                                result
                                                    .as_ref()
                                                    .map(|item| serde_json::to_string(item).unwrap_or_else(|_| "null".into()))
                                                    .unwrap_or_else(|| "null".into()),
                                                t0.elapsed().as_millis(),
                                                meta_json.clone().unwrap_or_else(|| "null".into())
                                            )
                                        }
                                        Err(error) => format!(
                                            "{{\"ok\":false,\"error\":\"whole_graph: {:?}\"}}",
                                            error
                                        ),
                                    },
                                    Err(error) => format!(
                                        "{{\"ok\":false,\"error\":\"{}\"}}",
                                        error.to_string().replace('"', "'")
                                    ),
                                }
                            }
                        }
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            error.to_string().replace('"', "'")
                        ),
                    }
                }
                _ => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
            },
            "status" => format!(
                "{{\"ok\":true,\"open\":{},\"host\":{}}}",
                if opened.is_some() { "true" } else { "false" },
                if host.is_some() { "true" } else { "false" }
            ),
            // ---- 原生 PageHost：页面内容的唯一写方 ----
            "host.windowReloaded" => match host.as_ref() {
                Some(host) => match serde_json::to_string(&host.window_reloaded()) {
                    Ok(json) => format!("{{\"ok\":true,\"json\":{}}}", json),
                    Err(error) => format!("{{\"ok\":false,\"error\":\"{}\"}}", error),
                },
                None => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.open" => match (host.as_ref(), opened.as_ref()) {
                (Some(host), Some((_store, _graph))) => {
                    let request = request_json(trimmed);
                    let session = json_u64(&request, "session");
                    let id = json_u64(&request, "id");
                    let path = json_string(&request, "path").unwrap_or_default();
                    let name = json_string(&request, "name").unwrap_or_default();
                    if path.is_empty() {
                        reply_now(&out, "{\"ok\":false,\"error\":\"page path missing\"}");
                        continue;
                    }
                    let page = PageId::from(path.as_str());
                    page_response(host.open(session, id, &page, &name))
                }
                _ => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.submit" => match host.as_ref() {
                Some(host) => {
                    let request = request_json(trimmed);
                    let session = json_u64(&request, "session");
                    let id = json_u64(&request, "id");
                    let key = json_string(&request, "key").unwrap_or_default();
                    let version = json_u64(&request, "version");
                    let dto = match serde_json::from_value::<PageDto>(request["dto"].clone()) {
                        Ok(dto) => dto,
                        Err(error) => {
                            reply_now(
                                &out,
                                &format!(
                                    "{{\"ok\":false,\"error\":\"dto: {}\"}}",
                                    error.to_string().replace('"', "'")
                                ),
                            );
                            continue;
                        }
                    };
                    let resolve = match request.get("resolve") {
                        Some(serde_json::Value::Null) | None => None,
                        Some(value) => match serde_json::from_value::<DiskToken>(value.clone()) {
                            Ok(token) => Some(token),
                            Err(error) => {
                                reply_now(
                                    &out,
                                    &format!(
                                        "{{\"ok\":false,\"error\":\"resolve: {}\"}}",
                                        error.to_string().replace('"', "'")
                                    ),
                                );
                                continue;
                            }
                        },
                    };
                    let kinds = serde_json::from_value::<Vec<EditKind>>(
                        request
                            .get("kinds")
                            .cloned()
                            .unwrap_or_else(|| serde_json::json!([])),
                    )
                    .unwrap_or_default();
                    match host.submit(
                        session,
                        id,
                        &key,
                        &dto,
                        version,
                        resolve.as_ref(),
                        &kinds,
                    ) {
                        Ok(()) => "{\"ok\":true,\"refusal\":null}".to_string(),
                        Err(refusal) => format!(
                            "{{\"ok\":true,\"refusal\":{}}}",
                            serde_json::to_string(&refusal).unwrap_or_else(|_| "null".into())
                        ),
                    }
                }
                None => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.move" => match host.as_ref() {
                Some(host) => {
                    let request = request_json(trimmed);
                    let session = json_u64(&request, "session");
                    let id = json_u64(&request, "id");
                    let parse = |value: &serde_json::Value| -> Result<(String, PageDto, u64), String> {
                        let key = value
                            .get(0)
                            .and_then(|item| item.as_str())
                            .ok_or_else(|| "move endpoint key".to_string())?
                            .to_string();
                        let dto = serde_json::from_value::<PageDto>(value.get(1).cloned().unwrap_or_default())
                            .map_err(|error| error.to_string())?;
                        let version = value.get(2).and_then(|item| item.as_u64()).unwrap_or(0);
                        Ok((key, dto, version))
                    };
                    let source = match request.get("source").ok_or_else(|| "move source".to_string()).and_then(parse) {
                        Ok(value) => value,
                        Err(error) => {
                            reply_now(&out, &format!("{{\"ok\":false,\"error\":\"{}\"}}", error));
                            continue;
                        }
                    };
                    let receiver = match request.get("receiver").ok_or_else(|| "move receiver".to_string()).and_then(parse) {
                        Ok(value) => value,
                        Err(error) => {
                            reply_now(&out, &format!("{{\"ok\":false,\"error\":\"{}\"}}", error));
                            continue;
                        }
                    };
                    let kinds = serde_json::from_value::<Vec<EditKind>>(
                        request.get("kinds").cloned().unwrap_or_else(|| serde_json::json!([])),
                    )
                    .unwrap_or_default();
                    match host.move_blocks(
                        session,
                        id,
                        (&source.0, &source.1, source.2),
                        (&receiver.0, &receiver.1, receiver.2),
                        &kinds,
                    ) {
                        Ok(()) => "{\"ok\":true,\"refusal\":null}".to_string(),
                        Err(refusal) => format!(
                            "{{\"ok\":true,\"refusal\":{}}}",
                            serde_json::to_string(&refusal).unwrap_or_else(|_| "null".into())
                        ),
                    }
                }
                None => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.discard" | "host.close" => match host.as_ref() {
                Some(host) => {
                    let request = request_json(trimmed);
                    let session = json_u64(&request, "session");
                    let id = json_u64(&request, "id");
                    let key = json_string(&request, "key").unwrap_or_default();
                    let outcome = if op == "host.discard" {
                        host.discard(session, id, &key)
                    } else {
                        host.close(session, id, &key)
                    };
                    match outcome {
                        Ok(()) => "{\"ok\":true,\"refusal\":null}".to_string(),
                        Err(refusal) => format!(
                            "{{\"ok\":true,\"refusal\":{}}}",
                            serde_json::to_string(&refusal).unwrap_or_else(|_| "null".into())
                        ),
                    }
                }
                None => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.delete" => match (host.as_ref(), opened.as_ref()) {
                (Some(host), Some((store, _graph))) => {
                    let request = request_json(trimmed);
                    let session = json_u64(&request, "session");
                    let name = json_string(&request, "name").unwrap_or_default();
                    let kind = if json_string(&request, "kind").as_deref() == Some("journal") {
                        PageKind::Journal
                    } else {
                        PageKind::Page
                    };
                    let expected = json_string(&request, "expectedPath");
                    match tine_graph_features::pages::delete_page_expected(
                        store,
                        host,
                        session,
                        &name,
                        kind,
                        expected.as_deref(),
                    ) {
                        Ok(operation) => format!(
                            "{{\"ok\":true,\"json\":{}}}",
                            serde_json::to_string(&operation).unwrap_or_else(|_| "null".into())
                        ),
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            error.to_string().replace('"', "'")
                        ),
                    }
                }
                _ => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.deleteFile" => match (host.as_ref(), opened.as_ref()) {
                (Some(host), Some((store, _graph))) => {
                    let request = request_json(trimmed);
                    let session = json_u64(&request, "session");
                    let path = json_string(&request, "path").unwrap_or_default();
                    let base_rev = json_string(&request, "baseRev").unwrap_or_default();
                    match tine_graph_features::pages::delete_page_file(
                        store,
                        host,
                        session,
                        &path,
                        &base_rev,
                    ) {
                        Ok(operation) => format!(
                            "{{\"ok\":true,\"json\":{}}}",
                            serde_json::to_string(&operation).unwrap_or_else(|_| "null".into())
                        ),
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            error.to_string().replace('"', "'")
                        ),
                    }
                }
                _ => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.wait" => match host.as_ref() {
                Some(host) => {
                    let request = request_json(trimmed);
                    let session = json_u64(&request, "session");
                    let needs: Vec<(String, u64, Option<String>)> = request
                        .get("needs")
                        .and_then(|value| value.as_array())
                        .map(|items| {
                            items
                                .iter()
                                .map(|item| {
                                    (
                                        item.get("key")
                                            .and_then(|value| value.as_str())
                                            .unwrap_or_default()
                                            .to_string(),
                                        item.get("version")
                                            .and_then(|value| value.as_u64())
                                            .unwrap_or(0),
                                        item.get("witness")
                                            .and_then(|value| value.as_str())
                                            .map(str::to_string),
                                    )
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let bound = std::time::Duration::from_millis(
                        json_u64(&request, "boundMs").min(5_000),
                    );
                    let departure = request
                        .get("departure")
                        .and_then(|value| value.as_bool())
                        .unwrap_or(false);
                    let (outcome, revisions, stuck) = if departure {
                        host.wait_departure(session, &needs, bound)
                    } else {
                        host.wait_published(session, &needs, bound)
                    };
                    let answer = match outcome {
                        PageOperation::Applied => serde_json::json!(revisions),
                        PageOperation::Refused if stuck.is_empty() => serde_json::json!(false),
                        PageOperation::Refused => serde_json::json!({ "refused": stuck }),
                        _ => serde_json::json!(null),
                    };
                    format!(
                        "{{\"ok\":true,\"json\":{}}}",
                        serde_json::to_string(&answer).unwrap_or_else(|_| "null".into())
                    )
                }
                None => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.saveNow" => match host.as_ref() {
                Some(host) => {
                    let request = request_json(trimmed);
                    let session = json_u64(&request, "session");
                    let keys: Vec<String> = request
                        .get("keys")
                        .and_then(|value| value.as_array())
                        .map(|items| {
                            items
                                .iter()
                                .filter_map(|item| item.as_str().map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default();
                    host.save_now(session, &keys);
                    "{\"ok\":true}".to_string()
                }
                None => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.owed" => match host.as_ref() {
                Some(host) => {
                    let request = request_json(trimmed);
                    let session = json_u64(&request, "session");
                    let paths: Option<Vec<PageId>> = request
                        .get("paths")
                        .and_then(|value| value.as_array())
                        .map(|items| {
                            items
                                .iter()
                                .filter_map(|item| item.as_str().map(PageId::from))
                                .collect()
                        });
                    match host.owed(session, paths.as_deref()) {
                        Some(owed) => {
                            let json: Vec<serde_json::Value> = owed
                                .into_iter()
                                .map(|(key, version)| {
                                    serde_json::json!({"key": key, "version": version})
                                })
                                .collect();
                            format!(
                                "{{\"ok\":true,\"json\":{}}}",
                                serde_json::to_string(&json).unwrap_or_else(|_| "[]".into())
                            )
                        }
                        None => "{\"ok\":true,\"json\":null}".to_string(),
                    }
                }
                None => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "host.draftsRetry" => match host.as_ref() {
                Some(host) => match host.drafts_retry() {
                    Ok(()) => "{\"ok\":true}".to_string(),
                    Err(error) => format!(
                        "{{\"ok\":false,\"error\":\"{}\"}}",
                        error.replace('"', "'")
                    ),
                },
                None => "{\"ok\":false,\"error\":\"page host not running\"}".to_string(),
            },
            "resolve" => {
                let request = request_json(trimmed);
                let name = json_string(&request, "name").unwrap_or_default();
                let kind = if json_string(&request, "kind").as_deref() == Some("journal") {
                    PageKind::Journal
                } else {
                    PageKind::Page
                };
                match opened.as_ref() {
                    Some((_store, graph)) => {
                        use tine_graph_features::page_read_wire::{get_page, PageSource};
                        match get_page(PageSource::View(graph), &name, kind) {
                            Ok(Some(page)) => format!(
                                "{{\"ok\":true,\"found\":true,\"id\":{}}}",
                                serde_json::to_string(&page.id).unwrap_or_else(|_| "null".into())
                            ),
                            Ok(None) => "{\"ok\":true,\"found\":false}".to_string(),
                            Err(error) => format!(
                                "{{\"ok\":false,\"error\":\"{}\"}}",
                                format!("{:?}", error).replace('"', "'")
                            ),
                        }
                    }
                    None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                }
            },
            "backlinks" => {
                let name = field(trimmed, "name").unwrap_or_default();
                match opened.as_ref() {
                    None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                    Some((_store, graph)) => match graph.backlinks(&name) {
                        Ok(groups) => format!(
                            "{{\"ok\":true,\"groups\":{},\"json\":{}}}",
                            groups.len(),
                            serde_json::to_string(&*groups).unwrap_or_else(|_| "[]".into())
                        ),
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            format!("{:?}", error).replace('"', "'")
                        ),
                    },
                }
            }
            "unlinked" => {
                let name = field(trimmed, "name").unwrap_or_default();
                match opened.as_ref() {
                    None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                    Some((_store, graph)) => match tine_graph_features::graph_read_wire::unlinked_refs(graph, &name) {
                        Ok(groups) => format!(
                            "{{\"ok\":true,\"groups\":{},\"json\":{}}}",
                            groups.len(),
                            serde_json::to_string(&*groups).unwrap_or_else(|_| "[]".into())
                        ),
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            format!("{:?}", error).replace('"', "'")
                        ),
                    },
                }
            }
            "page" => {
                // 原生 Backend::getPage：后端解析好的页，前端不再自己建图。
                let name = field(trimmed, "name").unwrap_or_default();
                let kind = match field(trimmed, "kind").as_deref() {
                    Some("journal") => tine_core::PageKind::Journal,
                    _ => tine_core::PageKind::Page,
                };
                match opened.as_ref() {
                    None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                    Some((_store, graph)) => {
                        use tine_graph_features::page_read_wire::{get_page, PageSource};
                        match get_page(PageSource::View(graph), &name, kind) {
                            Ok(Some(page)) => {
                                let json = serde_json::to_string(&page).unwrap_or_default();
                                format!("{{\"ok\":true,\"found\":true,\"json\":{}}}", json)
                            }
                            Ok(None) => "{\"ok\":true,\"found\":false}".to_string(),
                            Err(error) => format!(
                                "{{\"ok\":false,\"error\":\"{}\"}}",
                                format!("{:?}", error).replace('"', "'")
                            ),
                        }
                    }
                }
            }
            "inventory" => {
                match opened.as_ref() {
                    None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                    Some((_store, graph)) => {
                        let wire = tine_graph_features::inventory_wire::page_inventory_wire(graph);
                        match serde_json::to_string(&wire) {
                            Ok(json) => format!(
                                "{{\"ok\":true,\"bytes\":{},\"json\":{}}}",
                                json.len(),
                                json
                            ),
                            Err(error) => format!(
                                "{{\"ok\":false,\"error\":\"{}\"}}",
                                error.to_string().replace('"', "'")
                            ),
                        }
                    }
                }
            }
            "write" => {
                // 写往返验证（单一写入方的第一段）：把一篇的字节交给图，
                // 让图重新捕获该路径的页与块，回包只报变更规模。
                let path = field(trimmed, "path").unwrap_or_default();
                let text = field(trimmed, "text").unwrap_or_default();
                match opened.as_mut() {
                    None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                    Some((_store, graph)) => {
                        let bytes = text.into_bytes();
                        let changes = vec![(path.clone(), Some(bytes))];
                        let t0 = Instant::now();
                        match graph.replace_files(changes) {
                            Ok(change) => format!(
                                "{{\"ok\":true,\"ms\":{},\"change\":\"{:?}\"}}",
                                t0.elapsed().as_millis(),
                                change
                            )
                            .replace('\n', " "),
                            Err(error) => format!(
                                "{{\"ok\":false,\"error\":\"{}\"}}",
                                error.to_string().replace('"', "'")
                            ),
                        }
                    }
                }
            }
            "roundtrip" => match vault_path.as_ref() {
                None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                Some(root) => {
                    let t0 = Instant::now();
                    let mut total = 0usize;
                    let mut identical = 0usize;
                    let mut canonical = 0usize;
                    let mut structural = 0usize;
                    let mut stack = vec![std::path::PathBuf::from(root)];
                    while let Some(dir) = stack.pop() {
                        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
                        for entry in entries.flatten() {
                            let path = entry.path();
                            if path.is_dir() {
                                let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
                                if matches!(name, ".obsidian" | ".trash" | "node_modules" | ".git") {
                                    continue;
                                }
                                stack.push(path);
                            } else if path.extension().and_then(|s| s.to_str()) == Some("md") {
                                let Ok(content) = std::fs::read_to_string(&path) else { continue };
                                total += 1;
                                let parsed = tine_core::doc::parse(&content);
                                let out = tine_core::doc::serialize_with(
                                    &parsed,
                                    &tine_core::doc::SerializeOpts::detect(Some(&content)),
                                );
                                let reparsed = tine_core::doc::parse(&out);
                                if reparsed != parsed {
                                    structural += 1;
                                } else if out != content {
                                    canonical += 1;
                                } else {
                                    identical += 1;
                                }
                            }
                        }
                    }
                    format!(
                        "{{\"ok\":true,\"ms\":{},\"total\":{},\"identical\":{},\"canonical\":{},\"structural\":{}}}",
                        t0.elapsed().as_millis(),
                        total,
                        identical,
                        canonical,
                        structural
                    )
                }
            },
            "save" => match vault_path.as_ref() {
                // 写链路的地基验证：读一篇 → 内核按「格式保持」序列化 → 原子写回。
                // 只用于探针；正式路径里落盘由宿主的 vault.process 执行。
                None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                Some(root) => {
                    let rel = field(trimmed, "path").unwrap_or_default();
                    let full = std::path::Path::new(root).join(&rel);
                    match std::fs::read_to_string(&full) {
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"read: {}\"}}",
                            error.to_string().replace('"', "'")
                        ),
                        Ok(content) => {
                            let t0 = Instant::now();
                            let parsed = tine_core::doc::parse(&content);
                            let out = tine_core::doc::serialize_with(
                                &parsed,
                                &tine_core::doc::SerializeOpts::detect(Some(&content)),
                            );
                            let identical = out == content;
                            let written = std::fs::write(&full, &out);
                            match written {
                                Ok(()) => format!(
                                    "{{\"ok\":true,\"ms\":{},\"before\":{},\"after\":{},\"identical\":{}}}",
                                    t0.elapsed().as_millis(),
                                    content.len(),
                                    out.len(),
                                    identical
                                ),
                                Err(error) => format!(
                                    "{{\"ok\":false,\"error\":\"write: {}\"}}",
                                    error.to_string().replace('"', "'")
                                ),
                            }
                        }
                    }
                }
            },
            "append" => match vault_path.as_ref() {
                // 块级写入的最小语义：把一行追加成末尾块，用内核序列化后落盘。
                None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                Some(root) => {
                    let rel = field(trimmed, "path").unwrap_or_default();
                    let text = field(trimmed, "text").unwrap_or_default();
                    let full = std::path::Path::new(root).join(&rel);
                    match std::fs::read_to_string(&full) {
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"read: {}\"}}",
                            error.to_string().replace('"', "'")
                        ),
                        Ok(content) => {
                            let parsed = tine_core::doc::parse(&content);
                            let mut template = tine_core::doc::parse(&format!("- {}", text));
                            match template.roots.pop() {
                                None => "{\"ok\":false,\"error\":\"empty block text\"}".to_string(),
                                Some(block) => {
                                    let mut document = parsed;
                                    document.roots.push(block);
                                    let out = tine_core::doc::serialize_with(
                                        &document,
                                        &tine_core::doc::SerializeOpts::detect(Some(&content)),
                                    );
                                    match std::fs::write(&full, &out) {
                                        Ok(()) => format!(
                                            "{{\"ok\":true,\"before\":{},\"after\":{},\"roots\":{}}}",
                                            content.len(),
                                            out.len(),
                                            document.roots.len()
                                        ),
                                        Err(error) => format!(
                                            "{{\"ok\":false,\"error\":\"write: {}\"}}",
                                            error.to_string().replace('"', "'")
                                        ),
                                    }
                                }
                            }
                        }
                    }
                }
            },
            "reload" => {
                if host.is_some() {
                    // 页面宿主在跑时，图的变更由它自己的 watcher 收；重开 Store
                    // 会让 host 握着旧 Store 写盘，绝不能在此时重建。
                    "{\"ok\":true,\"skipped\":\"page-host\"}".to_string()
                } else {
                    match vault_path.as_ref() {
                        None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                        Some(root) => {
                            let t0 = Instant::now();
                            match Store::open(std::path::Path::new(root), Default::default()) {
                                Ok((store, meta, _config)) => match store.whole_graph() {
                                    Ok(graph) => {
                                        meta_json = serde_json::to_string(&meta).ok();
                                        opened = Some((Arc::new(store), graph));
                                        format!(
                                            "{{\"ok\":true,\"ms\":{},\"warmMs\":{}}}",
                                            t0.elapsed().as_millis(),
                                            0
                                        )
                                    }
                                    Err(error) => format!(
                                        "{{\"ok\":false,\"error\":\"whole_graph: {:?}\"}}",
                                        error
                                    ),
                                },
                                Err(error) => format!(
                                    "{{\"ok\":false,\"error\":\"{}\"}}",
                                    error.to_string().replace('"', "'")
                                ),
                            }
                        }
                    }
                }
            },
            "exit" => {
                write_line(&out, "{\"ok\":true}");
                return;
            }
            _ => "{\"ok\":false,\"error\":\"unknown op\"}".to_string(),
        };
        write_line(&out, &reply);
    }
}
