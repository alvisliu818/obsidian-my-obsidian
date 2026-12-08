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

#[cfg(windows)]
mod tray;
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
    let mut stdout = io::stdout();
    let mut opened: Option<(Store, tine_store::WholeGraph)> = None;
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
            "open" => {
                let vault = field(trimmed, "vault").unwrap_or_default();
                let t0 = Instant::now();
                match Store::open(Path::new(&vault), Default::default()) {
                    Ok((store, meta, _config)) => {
                        let ready = Instant::now();
                        match store.whole_graph() {
                            Ok(graph) => {
                                meta_json = serde_json::to_string(&meta).ok();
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
                            // config.edn 写完后重新打开一次，meta 才是新值；开库约 150ms。
                            let t0 = Instant::now();
                            match Store::open(std::path::Path::new(root), Default::default()) {
                                Ok((store, meta, _config)) => match store.whole_graph() {
                                    Ok(graph) => {
                                        meta_json = serde_json::to_string(&meta).ok();
                                        opened = Some((store, graph));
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
                        Err(error) => format!(
                            "{{\"ok\":false,\"error\":\"{}\"}}",
                            error.to_string().replace('"', "'")
                        ),
                    }
                }
                _ => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
            },
            "status" => format!(
                "{{\"ok\":true,\"open\":{}}}",
                if opened.is_some() { "true" } else { "false" }
            ),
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
            "reload" => match vault_path.as_ref() {
                None => "{\"ok\":false,\"error\":\"graph not open\"}".to_string(),
                Some(root) => {
                    let t0 = Instant::now();
                    match Store::open(std::path::Path::new(root), Default::default()) {
                        Ok((store, meta, _config)) => match store.whole_graph() {
                            Ok(graph) => {
                                meta_json = serde_json::to_string(&meta).ok();
                                opened = Some((store, graph));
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
            },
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
