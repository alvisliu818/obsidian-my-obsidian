//! 过渡期的索引执行器：把旧内核的写路径（sync/rebuild/upsert/delete/ext）
//! 原样跑在 `MyKernel.cjs` 的 stdio 协议上，Rust 侧只做协议路由和事件广播。
//!
//! 为什么先这样：索引写入不是“查 SQL”那么简单，它依赖 `fileFacts` 的完整
//! Logseq 解析、卡片/超标签/继承反链的物化。先把**功能面**接到新内核，
//! 让旧客户端可以只认新内核的 discovery/端口；写入解析随后按表迁到 Rust，
//! 迁完删掉这个子进程即可。

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

pub struct IndexEngine {
    stdin: Arc<Mutex<ChildStdin>>,
    child: Arc<Mutex<Child>>,
    pending: Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>,
    next_id: AtomicU64,
}

impl IndexEngine {
    pub fn spawn(
        db_path: &str,
        vault: &str,
        index_ignore: Option<&str>,
    ) -> Result<(Self, mpsc::Receiver<Value>), String> {
        let script = find_engine_script()?;
        let node = std::env::var("TINE_NODE").unwrap_or_else(|_| "node".to_string());
        let mut command = Command::new(&node);
        command
            .arg(&script)
            .arg("--db")
            .arg(db_path)
            .arg("--vault")
            .arg(vault);
        if let Some(ignore) = index_ignore {
            if !ignore.is_empty() {
                command.arg("--index-ignore").arg(ignore);
            }
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let mut child = command
            .spawn()
            .map_err(|error| format!("spawn index engine ({node}): {error}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "index engine stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "index engine stdout unavailable".to_string())?;
        let pending: Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (event_tx, event_rx) = mpsc::channel::<Value>();
        let pending_reader = Arc::clone(&pending);
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                if value.get("ev").is_some() {
                    let _ = event_tx.send(value);
                    continue;
                }
                if let Some(id) = value.get("id").and_then(Value::as_u64) {
                    if let Ok(mut pending) = pending_reader.lock() {
                        if let Some(sender) = pending.remove(&id) {
                            let _ = sender.send(value);
                        }
                    }
                }
            }
            let _ = event_tx.send(json!({ "ev": "engine-exit" }));
        });

        Ok((
            Self {
                stdin: Arc::new(Mutex::new(stdin)),
                child: Arc::new(Mutex::new(child)),
                pending,
                next_id: AtomicU64::new(1),
            },
            event_rx,
        ))
    }

    pub fn request(&self, op: &str, body: &Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let mut payload = Map::new();
        payload.insert("id".into(), json!(id));
        payload.insert("op".into(), json!(op));
        if let Some(object) = body.as_object() {
            for (key, value) in object {
                payload.insert(key.clone(), value.clone());
            }
        }
        let (tx, rx) = mpsc::channel();
        self.pending
            .lock()
            .map_err(|_| "index engine pending poisoned".to_string())?
            .insert(id, tx);
        let line = format!(
            "{}\n",
            serde_json::to_string(&Value::Object(payload)).map_err(|error| error.to_string())?
        );
        self.stdin
            .lock()
            .map_err(|_| "index engine stdin poisoned".to_string())?
            .write_all(line.as_bytes())
            .map_err(|error| format!("index engine write: {error}"))?;
        match rx.recv_timeout(timeout) {
            Ok(value) => {
                if value.get("ok").and_then(Value::as_bool).unwrap_or(false) {
                    Ok(value.get("data").cloned().unwrap_or(Value::Null))
                } else {
                    Err(value
                        .get("data")
                        .and_then(Value::as_str)
                        .unwrap_or("index engine error")
                        .to_string())
                }
            }
            Err(error) => {
                self.pending.lock().ok().map(|mut map| map.remove(&id));
                Err(format!("index engine timeout: {error}"))
            }
        }
    }
}

impl Drop for IndexEngine {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn find_engine_script() -> Result<PathBuf, String> {
    if let Ok(path) = std::env::var("TINE_INDEX_ENGINE") {
        let candidate = PathBuf::from(path);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    let exe = std::env::current_exe().map_err(|error| format!("current_exe: {error}"))?;
    for ancestor in exe.ancestors().take(6) {
        let candidate = ancestor.join("MyKernel.cjs");
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err("MyKernel.cjs not found next to tine-kernel (set TINE_INDEX_ENGINE)".into())
}
