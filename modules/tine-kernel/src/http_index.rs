//! 旧索引内核（MyKernel.cjs）的 HTTP/SSE 传输，协议对齐
//! `modules/unified-search/src/daemon/kernelApi.ts`（proto 2）。
//!
//! 只绑 127.0.0.1，全端点校验 `X-Kernel-Token`；discovery 文件写到 db 同目录。
//! 请求/应答走 `POST /api/:op`，事件走 `GET /events`（SSE，chunked）。
//! 这里不引 HTTP 框架：客户端只有 Obsidian 自己，端点固定，手写解析比拉
//! hyper/axum 更省依赖，也便于把 `Connection: close` 语义钉死。

use crate::index_db::IndexDb;
use crate::index_engine::IndexEngine;
use crate::tine_runtime::RuntimeSlot;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub type Handler = Arc<dyn Fn(&str, &Value) -> Result<Value, String> + Send + Sync>;

#[derive(Clone)]
pub struct KernelInfo {
    pub vault: String,
    pub db_path: String,
    pub started_at: u64,
}

impl KernelInfo {
    pub fn json(&self) -> Value {
        json!({
            "proto": 2,
            "pid": std::process::id(),
            "vault": self.vault,
            "dbPath": self.db_path,
            "startedAt": self.started_at,
        })
    }
}

pub struct HttpServer {
    pub port: u16,
    pub token: String,
    clients: Arc<Mutex<Vec<TcpStream>>>,
    shutdown: Arc<AtomicBool>,
    last_activity: Arc<AtomicU64>,
}

impl HttpServer {
    pub fn start(
        db: Arc<Mutex<IndexDb>>,
        info: KernelInfo,
        engine: Arc<Mutex<Option<Arc<IndexEngine>>>>,
        tine: Arc<RuntimeSlot>,
    ) -> Result<Self, String> {
        let token = make_token();
        let listener =
            TcpListener::bind(("127.0.0.1", 0)).map_err(|error| format!("bind: {error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| format!("local_addr: {error}"))?
            .port();
        let clients = Arc::new(Mutex::new(Vec::<TcpStream>::new()));
        let shutdown = Arc::new(AtomicBool::new(false));
        let last_activity = Arc::new(AtomicU64::new(now_ms()));

        let handler: Handler = {
            let db = Arc::clone(&db);
            let engine = Arc::clone(&engine);
            let tine = Arc::clone(&tine);
            Arc::new(move |op: &str, body: &Value| dispatch_index(&db, &engine, &tine, op, body))
        };

        {
            let clients = Arc::clone(&clients);
            let shutdown = Arc::clone(&shutdown);
            let last_activity = Arc::clone(&last_activity);
            let token = token.clone();
            let info = info.clone();
            std::thread::spawn(move || {
                for incoming in listener.incoming() {
                    if shutdown.load(Ordering::SeqCst) {
                        break;
                    }
                    match incoming {
                        Ok(stream) => {
                            let clients = Arc::clone(&clients);
                            let shutdown = Arc::clone(&shutdown);
                            let last_activity = Arc::clone(&last_activity);
                            let token = token.clone();
                            let info = info.clone();
                            let handler = Arc::clone(&handler);
                            std::thread::spawn(move || {
                                if let Err(error) = serve_connection(
                                    stream,
                                    &token,
                                    &info,
                                    &handler,
                                    &clients,
                                    &shutdown,
                                    &last_activity,
                                ) {
                                    eprintln!("[tine-kernel] http: {error}");
                                }
                            });
                        }
                        Err(_) => break,
                    }
                }
            });
        }

        // SSE 心跳：注释帧，防中间层断链，也是客户端活性信号。
        {
            let clients = Arc::clone(&clients);
            let shutdown = Arc::clone(&shutdown);
            std::thread::spawn(move || {
                while !shutdown.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_secs(15));
                    broadcast_raw(&clients, b": ping\n\n");
                }
            });
        }

        Ok(Self {
            port,
            token,
            clients,
            shutdown,
            last_activity,
        })
    }

    pub fn client_count(&self) -> usize {
        self.clients.lock().map(|clients| clients.len()).unwrap_or(0)
    }

    pub fn clients_handle(&self) -> Arc<Mutex<Vec<TcpStream>>> {
        Arc::clone(&self.clients)
    }

    pub fn last_activity_ms(&self) -> u64 {
        self.last_activity.load(Ordering::SeqCst)
    }

    pub fn shutdown(&self) {
        self.shutdown.store(true, Ordering::SeqCst);
        if let Ok(mut clients) = self.clients.lock() {
            for mut stream in clients.drain(..) {
                let _ = stream.write_all(b"0\r\n\r\n");
                let _ = stream.flush();
            }
        }
        // 唤醒 accept：连一下自己的端口，让阻塞的 incoming() 返回。
        let _ = TcpStream::connect(("127.0.0.1", self.port));
    }
}

pub fn write_discovery(
    db_path: &str,
    port: u16,
    token: &str,
    vault: &str,
    started_at: u64,
    stopping: bool,
) -> Result<(), String> {
    let file = discovery_path(db_path);
    let dir = file
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    std::fs::create_dir_all(&dir).map_err(|error| format!("discovery dir: {error}"))?;
    let payload = json!({
        "proto": 2,
        "pid": std::process::id(),
        "port": port,
        "token": token,
        "vault": vault,
        "dbPath": db_path,
        "startedAt": started_at,
        "stopping": stopping,
    });
    let text = serde_json::to_string(&payload).map_err(|error| format!("discovery json: {error}"))?;
    let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, text).map_err(|error| format!("discovery write: {error}"))?;
    std::fs::rename(&tmp, &file).map_err(|error| format!("discovery rename: {error}"))
}

fn dispatch_index(
    db: &Arc<Mutex<IndexDb>>,
    engine: &Arc<Mutex<Option<Arc<IndexEngine>>>>,
    tine: &Arc<RuntimeSlot>,
    op: &str,
    body: &Value,
) -> Result<Value, String> {
    // Tine PageHost 的 HTTP 面：同一个进程内持有 Store/PageHost，前端不再
    // spawn 第二个 --stdio 内核。前缀隔离，避免和索引 op（open 等）撞名。
    if let Some(name) = op.strip_prefix("tine.") {
        let mut runtime = tine
            .0
            .lock()
            .map_err(|_| "tine runtime poisoned".to_string())?;
        return Ok(runtime.handle(name, body));
    }
    // 已经是 Rust 原生实现的读面/属性面先走本地，剩下的写面与生命周期 op
    // 在索引写入迁移完成前交给旧引擎；客户端拿到的协议与结果不变。
    let native = match op {
        "stats" => Some({
            let db = db.lock().map_err(|_| "index db poisoned".to_string())?;
            db.stats()
        }),
        "query" => Some({
            let db = db.lock().map_err(|_| "index db poisoned".to_string())?;
            let name = body
                .get("q")
                .and_then(Value::as_str)
                .or_else(|| body.get("name").and_then(Value::as_str))
                .unwrap_or_default();
            let args = body.get("args").cloned().unwrap_or_else(|| json!({}));
            db.query(name, &args)
        }),
        "propsSet" => Some({
            let db = db.lock().map_err(|_| "index db poisoned".to_string())?;
            db.props_set(
                body.get("path").and_then(Value::as_str).unwrap_or_default(),
                body.get("key").and_then(Value::as_str).unwrap_or_default(),
                body.get("value").and_then(Value::as_str).unwrap_or_default(),
                body.get("isDir").and_then(Value::as_bool).unwrap_or(false),
            )
        }),
        "propsDelete" => Some({
            let db = db.lock().map_err(|_| "index db poisoned".to_string())?;
            db.props_delete(
                body.get("path").and_then(Value::as_str).unwrap_or_default(),
                body.get("key").and_then(Value::as_str).unwrap_or_default(),
            )
        }),
        "propsList" => Some({
            let db = db.lock().map_err(|_| "index db poisoned".to_string())?;
            db.props_list(body.get("path").and_then(Value::as_str).unwrap_or_default())
        }),
        "propsQuery" => Some({
            let db = db.lock().map_err(|_| "index db poisoned".to_string())?;
            let query = body.get("query").cloned().unwrap_or_else(|| json!({}));
            db.props_query(&query)
        }),
        "dvPages" => Some({
            let db = db.lock().map_err(|_| "index db poisoned".to_string())?;
            db.dv_pages()
        }),
        "dvPrune" => Some({
            let db = db.lock().map_err(|_| "index db poisoned".to_string())?;
            let keep = body
                .get("paths")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            db.dv_prune(&keep)
        }),
        "dvRecreate" => Some({
            let db = db.lock().map_err(|_| "index db poisoned".to_string())?;
            db.dv_recreate()
        }),
        "ping" => Some(Ok(json!({ "pong": true, "protocol": 2 }))),
        "close" | "shutdown" => Some(Ok(json!({ "closing": true }))),
        _ => None,
    };
    if let Some(result) = native {
        return result;
    }

    let guard = engine.lock().map_err(|_| "index engine slot poisoned".to_string())?;
    let Some(engine) = guard.as_ref() else {
        return Err(format!(
            "op {op} not available: index engine is not running"
        ));
    };
    let timeout = if matches!(
        op,
        "sync" | "rebuild" | "turbo" | "upsert" | "delete" | "setExt" | "extSearch" | "vacuum"
    ) {
        Duration::from_secs(120)
    } else {
        Duration::from_secs(30)
    };
    engine.request(op, body, timeout)
}

fn serve_connection(
    mut stream: TcpStream,
    token: &str,
    info: &KernelInfo,
    handler: &Handler,
    clients: &Arc<Mutex<Vec<TcpStream>>>,
    shutdown: &Arc<AtomicBool>,
    last_activity: &Arc<AtomicU64>,
) -> Result<(), String> {
    last_activity.store(now_ms(), Ordering::SeqCst);
    let mut reader = BufReader::new(stream.try_clone().map_err(|error| format!("clone: {error}"))?);
    let mut request_line = String::new();
    reader
        .read_line(&mut request_line)
        .map_err(|error| format!("request line: {error}"))?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let path = parts.next().unwrap_or("/").to_string();
    let mut headers = HashMap::<String, String>::new();
    loop {
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .map_err(|error| format!("header: {error}"))?;
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let body = read_body(&mut reader, &headers)?;

    if method == "OPTIONS" {
        return respond_empty(&mut stream, 204);
    }
    if headers.get("x-kernel-token").map(String::as_str) != Some(token) {
        return respond_json(&mut stream, 401, &json!({"ok": false, "error": "unauthorized"}));
    }

    let path_only = path.split('?').next().unwrap_or("/").trim_end_matches('/');
    match (method.as_str(), path_only) {
        ("GET", "/ping") => {
            let mut payload = info.json();
            if let Some(object) = payload.as_object_mut() {
                object.insert("uptimeMs".into(), json!(now_ms().saturating_sub(info.started_at)));
            }
            respond_json(&mut stream, 200, &payload)
        }
        ("GET", "/events") => open_sse(stream, clients, info),
        ("POST", "/shutdown") => {
            respond_json(&mut stream, 200, &json!({"ok": true, "data": {"closing": true}}))?;
            shutdown.store(true, Ordering::SeqCst);
            Ok(())
        }
        ("POST", path) if path.starts_with("/api/") => {
            let op = percent_decode(&path[5..]);
            let body: Value = if body.trim().is_empty() {
                json!({})
            } else {
                match serde_json::from_str(&body) {
                    Ok(value) => value,
                    Err(error) => {
                        return respond_json(
                            &mut stream,
                            400,
                            &json!({"ok": false, "error": format!("bad json: {error}")}),
                        );
                    }
                }
            };
            if !body.is_object() {
                return respond_json(
                    &mut stream,
                    400,
                    &json!({"ok": false, "error": "body must be an object"}),
                );
            }
            match handler(&op, &body) {
                Ok(data) => respond_json(&mut stream, 200, &json!({"ok": true, "data": data})),
                Err(error) => respond_json(&mut stream, 200, &json!({"ok": false, "error": error})),
            }
        }
        _ => respond_json(&mut stream, 404, &json!({"ok": false, "error": "not found"})),
    }
}

fn open_sse(
    mut stream: TcpStream,
    clients: &Arc<Mutex<Vec<TcpStream>>>,
    info: &KernelInfo,
) -> Result<(), String> {
    stream
        .write_all(
            b"HTTP/1.1 200 OK\r\n\
              Content-Type: text/event-stream; charset=utf-8\r\n\
              Cache-Control: no-cache\r\n\
              Connection: keep-alive\r\n\
              Transfer-Encoding: chunked\r\n\
              Access-Control-Allow-Origin: *\r\n\
              \r\n",
        )
        .map_err(|error| format!("sse header: {error}"))?;
    let hello = format!("data: {}\n\n", serde_json::to_string(&json!({
        "ev": "hello",
        "proto": 2,
        "pid": std::process::id(),
        "vault": info.vault,
        "dbPath": info.db_path,
        "startedAt": info.started_at,
    })).unwrap_or_else(|_| "null".into()));
    write_chunk(&mut stream, hello.as_bytes())?;
    stream.flush().ok();
    clients
        .lock()
        .map_err(|_| "sse clients poisoned".to_string())?
        .push(stream);
    Ok(())
}

fn read_body(reader: &mut BufReader<TcpStream>, headers: &HashMap<String, String>) -> Result<String, String> {
    if headers
        .get("transfer-encoding")
        .map(|value| value.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false)
    {
        let mut out = String::new();
        loop {
            let mut size_line = String::new();
            reader
                .read_line(&mut size_line)
                .map_err(|error| format!("chunk size: {error}"))?;
            let size = usize::from_str_radix(size_line.trim(), 16)
                .map_err(|error| format!("chunk size parse: {error}"))?;
            if size == 0 {
                let mut trailer = String::new();
                let _ = reader.read_line(&mut trailer);
                break;
            }
            let mut chunk = vec![0u8; size];
            reader
                .read_exact(&mut chunk)
                .map_err(|error| format!("chunk body: {error}"))?;
            out.push_str(&String::from_utf8_lossy(&chunk));
            let mut crlf = String::new();
            let _ = reader.read_line(&mut crlf);
        }
        return Ok(out);
    }
    let length = headers
        .get("content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0);
    if length == 0 {
        return Ok(String::new());
    }
    let mut body = vec![0u8; length];
    reader
        .read_exact(&mut body)
        .map_err(|error| format!("body: {error}"))?;
    Ok(String::from_utf8_lossy(&body).to_string())
}

fn respond_json(stream: &mut TcpStream, status: u16, payload: &Value) -> Result<(), String> {
    let body = serde_json::to_string(payload).map_err(|error| format!("json: {error}"))?;
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        405 => "Method Not Allowed",
        404 => "Not Found",
        _ => "OK",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Headers: content-type, x-kernel-token\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         \r\n",
        body.len()
    );
    stream
        .write_all(head.as_bytes())
        .map_err(|error| format!("response head: {error}"))?;
    stream
        .write_all(body.as_bytes())
        .map_err(|error| format!("response body: {error}"))?;
    stream.flush().ok();
    Ok(())
}

fn respond_empty(stream: &mut TcpStream, status: u16) -> Result<(), String> {
    let reason = if status == 204 { "No Content" } else { "OK" };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Headers: content-type, x-kernel-token\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Content-Length: 0\r\n\
         Connection: close\r\n\
         \r\n"
    );
    stream
        .write_all(head.as_bytes())
        .map_err(|error| format!("empty head: {error}"))?;
    stream.flush().ok();
    Ok(())
}

fn broadcast_raw(clients: &Arc<Mutex<Vec<TcpStream>>>, bytes: &[u8]) {
    if let Ok(mut clients) = clients.lock() {
        let mut dead = Vec::new();
        for (index, stream) in clients.iter_mut().enumerate() {
            if write_chunk(stream, bytes).is_err() {
                dead.push(index);
            }
        }
        for index in dead.into_iter().rev() {
            clients.remove(index);
        }
    }
}

fn write_chunk(stream: &mut TcpStream, bytes: &[u8]) -> Result<(), String> {
    let head = format!("{:x}\r\n", bytes.len());
    stream
        .write_all(head.as_bytes())
        .map_err(|error| format!("chunk head: {error}"))?;
    stream
        .write_all(bytes)
        .map_err(|error| format!("chunk body: {error}"))?;
    stream
        .write_all(b"\r\n")
        .map_err(|error| format!("chunk tail: {error}"))?;
    stream.flush().ok();
    Ok(())
}

fn make_token() -> String {
    // 只用于本机 loopback 的 discovery/token；不引 rand，用时间 + 进程号 + 一个
    // 进程内计数器拼出足够熵的 48 位十六进制串，和旧内核 24 字节 token 同形。
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mut seed = nanos ^ (u128::from(std::process::id()) << 64);
    let mut out = String::with_capacity(48);
    for _ in 0..6 {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        out.push_str(&format!("{:08x}", (seed >> 32) as u32));
    }
    out
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = String::with_capacity(value.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let Ok(hex) = u8::from_str_radix(&value[index + 1..index + 3], 16) {
                out.push(hex as char);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index] as char);
        index += 1;
    }
    out
}

fn kernel_slug(db_path: &str) -> String {
    // 与 kernelApi.ts 的 kernelSlug 逐字对齐：basename 去扩展 + 非 [\w.-] 换 _
    // + 全路径 FNV-1a32（8 位 hex）。不能只取文件名——不同 vault 同库名会互踩。
    let base = db_path
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("db");
    let stem = base.rsplit_once('.').map(|(s, _)| s).unwrap_or(base);
    let mut clean = String::new();
    let mut in_invalid_run = false;
    for c in stem.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-' {
            clean.push(c);
            in_invalid_run = false;
        } else if !in_invalid_run {
            // JS 的 /[^\w.-]+/g 把连续非法字符压成一个 _，不是逐字符替换。
            clean.push('_');
            in_invalid_run = true;
        }
    }
    let clean = clean.trim_matches('_');
    let clean = if clean.is_empty() { "db" } else { clean };
    let mut hash: u32 = 0x811c9dc5;
    for unit in db_path.encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(0x01000193);
    }
    format!("{clean}-{hash:08x}")
}

pub fn discovery_path(db_path: &str) -> PathBuf {
    let parent = Path::new(db_path)
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    parent.join(format!("kernel-{}.json", kernel_slug(db_path)))
}

/// HTTP 模式主循环：开库、起服务、写 discovery、按空闲自退。
pub fn run_index_http(
    db_path: &str,
    vault: &str,
    index_ignore: Option<String>,
    idle_exit_ms: u64,
    tray: bool,
    obsidian_exe: &str,
) -> Result<(), String> {
    let db = Arc::new(Mutex::new(IndexDb::open(Path::new(db_path))?));
    let engine_slot: Arc<Mutex<Option<Arc<IndexEngine>>>> = Arc::new(Mutex::new(None));
    let tine = RuntimeSlot::new(vault);
    let started_at = now_ms();
    let info = KernelInfo {
        vault: vault.to_string(),
        db_path: db_path.to_string(),
        started_at,
    };
    let server = HttpServer::start(
        Arc::clone(&db),
        info,
        Arc::clone(&engine_slot),
        Arc::clone(&tine),
    )?;
    {
        let clients = server.clients_handle();
        if let Ok(mut runtime) = tine.0.lock() {
            runtime.set_event_sink(Arc::new(move |event| {
                let frame = format!(
                    "data: {}\n\n",
                    serde_json::to_string(&event).unwrap_or_else(|_| "null".into())
                );
                broadcast_raw(&clients, frame.as_bytes());
            }));
        }
    }

    match IndexEngine::spawn(db_path, vault, index_ignore.as_deref()) {
        Ok((engine, events)) => {
            *engine_slot.lock().map_err(|_| "index engine slot poisoned")? =
                Some(Arc::new(engine));
            let clients = server.clients_handle();
            std::thread::spawn(move || {
                for event in events {
                    if event.get("ev").and_then(Value::as_str) == Some("hello") {
                        continue;
                    }
                    let frame = format!(
                        "data: {}\n\n",
                        serde_json::to_string(&event).unwrap_or_else(|_| "null".into())
                    );
                    broadcast_raw(&clients, frame.as_bytes());
                }
            });
        }
        Err(error) => {
            eprintln!("[tine-kernel] index engine unavailable: {error}");
        }
    }
    write_discovery(
        db_path,
        server.port,
        &server.token,
        vault,
        started_at,
        false,
    )?;

    #[cfg(windows)]
    {
        if tray {
            // 索引托盘尚未迁移：旧 tray.rs 是 Tine 页面菜单，套到 --index 上会
            // 打开 Tine 页面清单、甚至另起一个 --stdio 内核（双内核）。这里先
            // 不建托盘，等旧内核托盘能力移植后再打开。
            eprintln!("[tine-kernel] index tray not migrated yet; running headless");
        }
    }
    let _ = obsidian_exe;

    eprintln!(
        "[tine-kernel] index kernel on 127.0.0.1:{} (proto 2, db {})",
        server.port, db_path
    );

    loop {
        std::thread::sleep(Duration::from_secs(2));
        if server.shutdown.load(Ordering::SeqCst) {
            break;
        }
        if idle_exit_ms > 0
            && server.client_count() == 0
            && now_ms().saturating_sub(server.last_activity_ms()) >= idle_exit_ms
        {
            eprintln!(
                "[tine-kernel] index kernel idle {}s, stopping",
                idle_exit_ms / 1000
            );
            break;
        }
    }

    write_discovery(
        db_path,
        server.port,
        &server.token,
        vault,
        started_at,
        true,
    )
    .ok();
    server.shutdown();
    Ok(())
}
