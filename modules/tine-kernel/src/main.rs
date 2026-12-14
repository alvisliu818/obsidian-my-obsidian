//! Tine 内核（Rust 第一段）：用 Tine 自己的 `tine-store` 在常驻进程里持有图。
//!
//! 两种模式：
//!   `tine-kernel <graph-dir>`             一次性：打开库、报耗时、退出。
//!   `tine-kernel --index --db <file> --vault <dir> --http`
//!                                         常驻索引内核：HTTP RPC + SSE，
//!                                         Tine 的 `/api/tine.*` 与索引面同进程。
//!
//! 旧的 `--stdio` 行协议已删除；所有 Tine 调用都走常驻内核 HTTP。
//! 输出只含计数与耗时，不含笔记正文。

use std::path::Path;

mod dataview;
mod http_index;
mod index_db;
mod index_write;
mod linkfile;
mod link_ui;
mod markdown_facts;
mod tine_runtime;

#[cfg(windows)]
mod link_window;
#[cfg(windows)]
mod tray;
#[cfg(windows)]
mod tray_icon;
use std::time::Instant;

use tine_store::Store;

fn main() {
    let mut args = std::env::args().skip(1);
    let first = args.next().unwrap_or_default();

    if first == "--index" {
        run_index_mode(args.collect());
        return;
    }

    if first == "--dv-dump" {
        let Some(path) = args.next() else {
            eprintln!("usage: tine-kernel --dv-dump <file>");
            std::process::exit(2);
        };
        match dump_dv_page(&path) {
            Ok(json) => println!("{json}"),
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
        return;
    }

    if first == "--dv-dump-batch" {
        let Some(list) = args.next() else {
            eprintln!("usage: tine-kernel --dv-dump-batch <file-list>");
            std::process::exit(2);
        };
        let files = std::fs::read_to_string(&list).unwrap_or_default();
        let mut out = serde_json::Map::new();
        for path in files.lines().map(str::trim).filter(|line| !line.is_empty()) {
            if let Ok(json) = dump_dv_page(path) {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&json) {
                    out.insert(path.to_string(), value);
                }
            }
        }
        println!("{}", serde_json::Value::Object(out));
        return;
    }

    if first.is_empty() {
        eprintln!(
            "usage: tine-kernel <graph-dir> [--keep] | --index --db <file> --vault <dir> [--http]"
        );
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
            println!(
                "open failed after {} ms: {}",
                t0.elapsed().as_millis(),
                error
            );
            std::process::exit(1);
        }
    }
}

fn dump_dv_page(path: &str) -> Result<String, String> {
    let content = std::fs::read_to_string(path).map_err(|error| format!("read {path}: {error}"))?;
    let stat = std::fs::metadata(path).map_err(|error| format!("stat {path}: {error}"))?;
    let mtime = stat
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0);
    let size = stat.len() as i64;
    dataview::page_json(path, &content, mtime, mtime, size)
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
            "rebuild" => {
                crate::index_write::IndexWriter::open(&db, &vault, index_ignore.as_deref(), true)
                    .and_then(|mut writer| writer.rebuild())
            }
            "sync" => {
                crate::index_write::IndexWriter::open(&db, &vault, index_ignore.as_deref(), true)
                    .and_then(|mut writer| writer.sync())
            }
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
