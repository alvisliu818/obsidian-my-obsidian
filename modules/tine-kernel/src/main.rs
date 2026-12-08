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
use std::time::Instant;

use tine_store::Store;

fn field(line: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\":\"", key);
    let start = line.find(&needle)? + needle.len();
    let rest = &line[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn main() {
    let mut args = std::env::args().skip(1);
    let first = args.next().unwrap_or_default();

    if first == "--stdio" {
        run_stdio();
        return;
    }

    if first.is_empty() {
        eprintln!("usage: tine-kernel <graph-dir> [--keep] | --stdio");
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

fn run_stdio() {
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    let mut opened: Option<(Store, tine_store::WholeGraph)> = None;
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let op = field(trimmed, "op").unwrap_or_default();
        let reply = match op.as_str() {
            "ping" => "{\"ok\":true,\"pong\":true}".to_string(),
            "open" => {
                let vault = field(trimmed, "vault").unwrap_or_default();
                let t0 = Instant::now();
                match Store::open(Path::new(&vault), Default::default()) {
                    Ok((store, _meta, _config)) => {
                        let ready = Instant::now();
                        match store.whole_graph() {
                            Ok(graph) => {
                                opened = Some((store, graph));
                                format!(
                                    "{{\"ok\":true,\"ms\":{},\"warm\":true,\"warmMs\":{}}}",
                                    t0.elapsed().as_millis(),
                                    ready.elapsed().as_millis()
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
            "status" => format!(
                "{{\"ok\":true,\"open\":{}}}",
                if opened.is_some() { "true" } else { "false" }
            ),
            "backlinks" => {
                let name = field(trimmed, "name").unwrap_or_default();
                match opened.as_ref() {
                    None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                    Some((_store, graph)) => match graph.backlinks(&name) {
                        Ok(groups) => {
                            let groups_len = groups.len();
                            let refs: Vec<String> = groups
                                .iter()
                                .take(5)
                                .map(|group| {
                                    serde_json::to_string(group)
                                        .unwrap_or_default()
                                        .chars()
                                        .take(120)
                                        .collect()
                                })
                                .collect();
                            format!(
                                "{{\"ok\":true,\"groups\":{},\"sample\":{}}}",
                                groups_len,
                                serde_json::to_string(&refs).unwrap_or_else(|_| "[]".into())
                            )
                        }
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            format!("{:?}", error).replace('"', "'")
                        ),
                    },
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
            "exit" => {
                let _ = writeln!(stdout, "{{\"ok\":true}}");
                let _ = stdout.flush();
                return;
            }
            _ => "{\"ok\":false,\"error\":\"unknown op\"}".to_string(),
        };
        let _ = writeln!(stdout, "{}", reply);
        let _ = stdout.flush();
    }
}
