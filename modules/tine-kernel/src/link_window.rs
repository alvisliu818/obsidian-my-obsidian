//! 内核自带的两个小窗口：「生成文档链接文件」和「链接到笔记里的块」。
//!
//! 界面不写在 Rust 里：脚本（`src/ui/doc_link.ps1`）编译进 exe，首次使用时落到
//! `%LOCALAPPDATA%\TineKernelUi\doc-link.ps1`，再由内核用无窗口的 PowerShell 拉起。
//! 这么做和思源 `tray-doc-link.ps1` 完全同一条路：窗口是 WinForms、数据走内核 HTTP
//! 面（`tine.linkfile.*`），内核只负责“谁在什么时候开哪个窗口”。

use std::fs;
use std::path::PathBuf;
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// 随 exe 编译进来的窗口脚本；改脚本必须重新构建内核。
const SCRIPT: &str = include_str!("ui/doc_link.ps1");

fn ui_dir() -> Option<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")?;
    Some(PathBuf::from(base).join("TineKernelUi"))
}

/// 把脚本写到本地缓存（内容没变就不动文件，避免每次都刷时间戳）。
fn ensure_script() -> Result<PathBuf, String> {
    let dir = ui_dir().ok_or_else(|| "读不到 LOCALAPPDATA".to_string())?;
    fs::create_dir_all(&dir).map_err(|error| format!("建目录失败：{error}"))?;
    let path = dir.join("doc-link.ps1");
    let mut body = Vec::with_capacity(SCRIPT.len() + 3);
    body.extend_from_slice(&[0xEF, 0xBB, 0xBF]); // PowerShell 5.1 按 ANSI 读无 BOM 文件会乱码
    body.extend_from_slice(SCRIPT.as_bytes());
    let same = fs::read(&path)
        .map(|existing| existing == body)
        .unwrap_or(false);
    if !same {
        fs::write(&path, &body).map_err(|error| format!("写窗口脚本失败：{error}"))?;
    }
    Ok(path)
}

/// 打开一个链接窗口。`mode`：`doc`（文档链接文件，含新建页签）或 `block`（选块）。
pub fn open(mode: &str) -> Result<(), String> {
    let (port, token) = crate::http_index::endpoint()
        .ok_or_else(|| "内核 HTTP 服务还没启动".to_string())?;
    let vault = crate::tray::current_vault().unwrap_or_default();
    if vault.is_empty() {
        return Err("内核还不知道库路径".to_string());
    }
    let script = ensure_script()?;
    let mut command = Command::new("powershell.exe");
    command
        .arg("-NoProfile")
        .arg("-ExecutionPolicy")
        .arg("Bypass")
        .arg("-WindowStyle")
        .arg("Hidden")
        .arg("-File")
        .arg(&script)
        .arg("-Base")
        .arg(format!("http://127.0.0.1:{port}"))
        .arg("-Token")
        .arg(token)
        .arg("-Vault")
        .arg(&vault)
        .arg("-Mode")
        .arg(if mode == "block" { "block" } else { "doc" });
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW：不闪黑窗
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("拉起窗口失败：{error}"))
}