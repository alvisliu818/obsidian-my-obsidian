//! `.tinelink` 双击启动器。
//!
//! Windows 资源管理器把文件路径作为 `%1` 传进来；这里读取链接文件里的
//! `page` / `block` / `blocktext`，找到文件所在库，再用
//! `obsidian://tine-block-link?op=open...` 交给 Obsidian 插件跳转。
//!
//! 单独编成 `tine-link.exe`（windows 子系统，双击不闪黑窗），由插件注册
//! `HKCU\Software\Classes\.tinelink` 关联，不需要管理员权限。

#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
fn main() {
    run();
}

#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn run() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // 资源管理器按扩展名/文件缓存图标；注册表换图后广播一次，已有文件
    // （包括库外的 Pictures 等目录）才会重新取图标。带上路径时再单独
    // 刷新那一项，避免用户还要关掉重开资源管理器。
    if args.first().map(|arg| arg == "--refresh-icon").unwrap_or(false) {
        refresh_shell_icons(args.get(1).map(std::path::Path::new));
        return;
    }
    let Some(file) = args
        .into_iter()
        .find(|arg| !arg.starts_with("--"))
        .map(std::path::PathBuf::from)
    else {
        return;
    };
    let text = std::fs::read_to_string(&file).unwrap_or_default();
    let mut page = String::new();
    let mut block = String::new();
    let mut block_text = String::new();
    for line in text.lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        match key.trim().to_ascii_lowercase().as_str() {
            "page" => page = value.trim().to_string(),
            "block" => block = value.trim().to_string(),
            "blocktext" => block_text = value.trim().to_string(),
            _ => {}
        }
    }
    if page.is_empty() {
        log(&format!("skip: no page in {}", file.display()));
        return;
    }
    let vault = vault_of(&file).or_else(last_vault);
    let url = match vault {
        Some(vault) => {
            // Obsidian 的 vault 参数按“库名”解析，不认完整路径。
            let name = vault
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| vault.to_string_lossy().to_string());
            format!(
                "obsidian://tine-block-link?op=open&vault={}&page={}&block={}&blocktext={}",
                enc(&name),
                enc(&page),
                enc(&block),
                enc(&block_text),
            )
        }
        None => format!("obsidian://open?file={}", enc(&page)),
    };
    log(&format!("open {} -> {}", file.display(), url));
    if std::env::var("TINE_LINK_DRY").as_deref() == Ok("1") {
        return;
    }
    shell_open(&url);
}

#[cfg(windows)]
fn enc(value: &str) -> String {
    percent_encoding::utf8_percent_encode(value, percent_encoding::NON_ALPHANUMERIC).to_string()
}

/// 从链接文件所在目录往上找 `.obsidian`，得到库根。
#[cfg(windows)]
fn vault_of(file: &std::path::Path) -> Option<std::path::PathBuf> {
    let mut dir = file.parent()?;
    loop {
        if dir.join(".obsidian").is_dir() {
            return Some(dir.to_path_buf());
        }
        dir = dir.parent()?;
    }
}

/// 链接文件被复制到库外时，退回 Obsidian 最近使用的库。
#[cfg(windows)]
fn last_vault() -> Option<std::path::PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    let path = std::path::Path::new(&appdata).join("obsidian").join("obsidian.json");
    let text = std::fs::read_to_string(path).ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    json.get("vaults")?
        .as_object()?
        .values()
        .filter_map(|vault| {
            let path = vault.get("path")?.as_str()?;
            let ts = vault.get("ts").and_then(serde_json::Value::as_u64).unwrap_or(0);
            let open = vault.get("open").and_then(serde_json::Value::as_bool).unwrap_or(false);
            let exists = std::path::Path::new(path).is_dir();
            exists.then_some((ts, open, std::path::PathBuf::from(path)))
        })
        .max_by_key(|(ts, open, _)| (*open, *ts))
        .map(|(_, _, path)| path)
}

#[cfg(windows)]
fn refresh_shell_icons(file: Option<&std::path::Path>) {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::UI::Shell::{
        SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNE_UPDATEITEM, SHCNF_IDLIST, SHCNF_PATHW,
    };

    unsafe {
        // 扩展名关联变了：让所有 .tinelink 重新取 DefaultIcon。
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        if let Some(path) = file {
            let wide: Vec<u16> = path
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            SHChangeNotify(
                SHCNE_UPDATEITEM,
                SHCNF_PATHW,
                Some(wide.as_ptr().cast()),
                None,
            );
        }
    }
}

#[cfg(windows)]
fn shell_open(url: &str) {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb: Vec<u16> = "open\0".encode_utf16().collect();
    let target: Vec<u16> = format!("{url}\0").encode_utf16().collect();
    unsafe {
        ShellExecuteW(
            HWND(std::ptr::null_mut()),
            PCWSTR(verb.as_ptr()),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}

#[cfg(windows)]
fn log(line: &str) {
    use std::io::Write;
    let Some(base) = std::env::var_os("LOCALAPPDATA") else {
        return;
    };
    let dir = std::path::Path::new(&base).join("TineKernelUi");
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("tine-link.log"))
    {
        let _ = writeln!(file, "{} {}", chrono::Local::now().format("%H:%M:%S%.3f"), line);
    }
}