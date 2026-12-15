//! 常驻索引内核的托盘图标：只做「打开 Obsidian / 增量索引 / 退出内核」。
//!
//! 内核本身没有窗口。这里在独立线程里建一个隐藏窗口，用
//! `Shell_NotifyIconW` 挂一个托盘图标；右键弹出菜单，左键/双击看状态。
//! 不抢焦点、不闪窗，符合后台常驻的预期。

#![cfg(windows)]

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use crate::http_index::broadcast_raw;
use crate::index_write::IndexWriter;

const CMD_INDEX_OPEN: usize = 21;
const CMD_INDEX_SYNC: usize = 22;
const CMD_INDEX_EXIT: usize = 23;
const CMD_INDEX_EXIT_ALL: usize = 24;
const CMD_INDEX_LINK: usize = 25;
const CMD_INDEX_LINK_BLOCK: usize = 26;

/// 全局热键 id：同一窗口内唯一即可。
const HOTKEY_LINK: i32 = 1;
const HOTKEY_LINK_BLOCK: i32 = 2;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
    MOD_SHIFT, MOD_WIN,
};
use windows::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY,
    NOTIFYICONDATAW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DispatchMessageW,
    GetCursorPos, GetMessageW, LoadIconW, PostMessageW, RegisterClassW, SetForegroundWindow,
    TrackPopupMenu, TranslateMessage, IDI_APPLICATION, MF_SEPARATOR, MF_STRING, MSG, TPM_RETURNCMD,
    WINDOW_EX_STYLE, WINDOW_STYLE, WM_APP, WM_COMMAND, WM_HOTKEY, WM_LBUTTONUP, WM_RBUTTONUP,
    WNDCLASSW, HICON,
};

const TRAY_ID: u32 = 1;

static TRAY_HWND: AtomicU64 = AtomicU64::new(0);
/// 自建 HICON 句柄；0 表示当前用的是系统 IDI_APPLICATION（无需 DestroyIcon）。
static TRAY_CUSTOM_ICON: AtomicU64 = AtomicU64::new(0);
/// 托盘窗口句柄（热键注册用）；0 表示托盘线程还没建好窗口。
static HOTKEY_HWND: AtomicU64 = AtomicU64::new(0);
/// 两个全局热键的配置与注册结果；插件设置里可改组合键、可整体关掉。
static HOTKEYS: OnceLock<Mutex<HotkeyConfig>> = OnceLock::new();
static INDEX_WRITER: OnceLock<Mutex<Arc<Mutex<IndexWriter>>>> = OnceLock::new();
static INDEX_CLIENTS: OnceLock<Arc<Mutex<Vec<std::net::TcpStream>>>> = OnceLock::new();
static VAULT: OnceLock<Mutex<String>> = OnceLock::new();

/// 一个组合键：Windows 的修饰位 + 虚拟键码 + 展示用的规范写法。
#[derive(Clone)]
struct HotkeySpec {
    mods: u32,
    vk: u32,
    label: String,
}

#[derive(Clone, Default)]
struct HotkeyStatus {
    registered: bool,
    error: Option<String>,
}

struct HotkeyConfig {
    /// 总闸：旧版设置只有一个开关，留作兜底；新设置按下面两个子开关分别控制。
    enabled: bool,
    /// 「生成文档链接文件」是否注册。
    link_enabled: bool,
    /// 「链接到笔记里的块」是否注册。
    link_block_enabled: bool,
    link: HotkeySpec,
    link_block: HotkeySpec,
    link_status: HotkeyStatus,
    link_block_status: HotkeyStatus,
    /// 每次在托盘线程真正注册/注销后 +1，HTTP 线程靠它确认改完没有。
    applied: u64,
}

fn hotkeys() -> &'static Mutex<HotkeyConfig> {
    HOTKEYS.get_or_init(|| {
        Mutex::new(HotkeyConfig {
            enabled: true,
            link_enabled: true,
            link_block_enabled: true,
            link: parse_accel(DEFAULT_LINK).unwrap_or(HotkeySpec {
                mods: 0,
                vk: 0,
                label: DEFAULT_LINK.to_string(),
            }),
            link_block: parse_accel(DEFAULT_LINK_BLOCK).unwrap_or(HotkeySpec {
                mods: 0,
                vk: 0,
                label: DEFAULT_LINK_BLOCK.to_string(),
            }),
            link_status: HotkeyStatus::default(),
            link_block_status: HotkeyStatus::default(),
            applied: 0,
        })
    })
}

const DEFAULT_LINK: &str = "Ctrl+Alt+L";
const DEFAULT_LINK_BLOCK: &str = "Ctrl+Alt+K";

fn virtual_key(name: &str) -> Option<u32> {
    let lower = name.to_ascii_lowercase();
    match lower.as_str() {
        "space" => return Some(0x20),
        "enter" | "return" => return Some(0x0D),
        "tab" => return Some(0x09),
        "esc" | "escape" => return Some(0x1B),
        "backspace" | "back" => return Some(0x08),
        "delete" | "del" => return Some(0x2E),
        "insert" | "ins" => return Some(0x2D),
        "home" => return Some(0x24),
        "end" => return Some(0x23),
        "pageup" | "pgup" => return Some(0x21),
        "pagedown" | "pgdn" | "pgdown" => return Some(0x22),
        "up" => return Some(0x26),
        "down" => return Some(0x28),
        "left" => return Some(0x25),
        "right" => return Some(0x27),
        _ => {}
    }
    if let Some(rest) = lower.strip_prefix('f') {
        if let Ok(index) = rest.parse::<u32>() {
            if (1..=24).contains(&index) {
                return Some(0x70 + index - 1);
            }
        }
    }
    let mut chars = name.chars();
    let first = chars.next()?;
    if chars.next().is_some() {
        return None;
    }
    if first.is_ascii_alphanumeric() {
        return Some(first.to_ascii_uppercase() as u32);
    }
    None
}

fn key_name(vk: u32) -> String {
    match vk {
        0x20 => "Space".into(),
        0x0D => "Enter".into(),
        0x09 => "Tab".into(),
        0x1B => "Esc".into(),
        0x08 => "Backspace".into(),
        0x2E => "Delete".into(),
        0x2D => "Insert".into(),
        0x24 => "Home".into(),
        0x23 => "End".into(),
        0x21 => "PageUp".into(),
        0x22 => "PageDown".into(),
        0x26 => "Up".into(),
        0x28 => "Down".into(),
        0x25 => "Left".into(),
        0x27 => "Right".into(),
        0x70..=0x87 => format!("F{}", vk - 0x70 + 1),
        vk if (b'A' as u32..=b'Z' as u32).contains(&vk) => (vk as u8 as char).to_string(),
        vk if (b'0' as u32..=b'9' as u32).contains(&vk) => (vk as u8 as char).to_string(),
        other => format!("0x{other:02X}"),
    }
}

/// 解析 `Ctrl+Alt+L` 这类写法；修饰键顺序无关，大小写不敏感。
fn parse_accel(text: &str) -> Result<HotkeySpec, String> {
    let raw = text.trim();
    if raw.is_empty() {
        return Err("快捷键不能为空".to_string());
    }
    let parts: Vec<&str> = raw
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    let (key_part, mod_parts) = match parts.split_last() {
        Some(split) => split,
        None => return Err(format!("无法识别的快捷键：{raw}")),
    };
    let mut mods = 0u32;
    for part in mod_parts {
        match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" | "ctl" => mods |= MOD_CONTROL.0,
            "alt" => mods |= MOD_ALT.0,
            "shift" => mods |= MOD_SHIFT.0,
            "win" | "meta" | "cmd" | "super" => mods |= MOD_WIN.0,
            other => return Err(format!("不认识的修饰键：{other}")),
        }
    }
    let vk =
        virtual_key(key_part).ok_or_else(|| format!("不认识的按键：{key_part}（可用字母、数字、F1–F24 或方向键等）"))?;
    let mut label = String::new();
    for (bit, name) in [
        (MOD_CONTROL.0, "Ctrl"),
        (MOD_ALT.0, "Alt"),
        (MOD_SHIFT.0, "Shift"),
        (MOD_WIN.0, "Win"),
    ] {
        if mods & bit != 0 {
            if !label.is_empty() {
                label.push('+');
            }
            label.push_str(name);
        }
    }
    if !label.is_empty() {
        label.push('+');
    }
    label.push_str(&key_name(vk));
    if mods == 0 && !(0x70..=0x87).contains(&vk) {
        return Err(format!("{raw} 至少需要一个修饰键（Ctrl / Alt / Shift / Win）"));
    }
    Ok(HotkeySpec { mods, vk, label })
}

/// 打开库时记录路径；托盘提示显示库名。
pub fn set_vault(dir: impl Into<String>) {
    let dir: String = dir.into();
    let slot = VAULT.get_or_init(|| Mutex::new(String::new()));
    if let Ok(mut guard) = slot.lock() {
        *guard = dir.clone();
    }
    let hwnd = TRAY_HWND.load(Ordering::Relaxed);
    if hwnd != 0 {
        let tip_text = format!("索引内核 · {}", vault_label(&dir));
        let handle: HWND = unsafe { std::mem::transmute::<u64, HWND>(hwnd) };
        unsafe { set_tip(handle, &tip_text) };
    }
}

fn vault_label(dir: &str) -> String {
    let trimmed = dir.trim_end_matches(['/', '\\']);
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or("未命名库")
        .to_string()
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 打开内核自带的链接窗口；窗口起不来时退回 Obsidian 协议，功能不至于断。
fn trigger_link(action: &str) {
    let mode = if action == "pick-block" { "block" } else { "doc" };
    match crate::link_window::open(mode) {
        Ok(()) => {
            eprintln!("[tine-kernel] link window opened: {mode}");
            return;
        }
        Err(error) => eprintln!("[tine-kernel] link window failed: {error}"),
    }
    let url = format!("obsidian://tine-block-link?op={action}");
    let writer = INDEX_WRITER
        .get()
        .and_then(|slot| slot.lock().ok().map(|guard| Arc::clone(&guard)));
    match writer {
        Some(writer) => {
            if let Ok(mut writer) = writer.lock() {
                let outcome = writer.open_url(&url);
                eprintln!("[tine-kernel] tray link {action}: {}", outcome.data);
            }
        }
        None => eprintln!("[tine-kernel] tray link {action}: index writer not ready"),
    }
}

/// 托盘/窗口要用当前库路径，读的是同一份静态量。
pub fn current_vault() -> Option<String> {
    VAULT
        .get()
        .and_then(|slot| slot.lock().ok().map(|guard| guard.clone()))
        .filter(|dir| !dir.is_empty())
}

/// 按当前配置注销旧键、注册新键（只能在托盘窗口线程里调）。
unsafe fn apply_hotkeys(hwnd: HWND) {
    if hwnd.0.is_null() {
        return;
    }
    let mut guard = match hotkeys().lock() {
        Ok(guard) => guard,
        Err(_) => return,
    };
    for id in [HOTKEY_LINK, HOTKEY_LINK_BLOCK] {
        let _ = UnregisterHotKey(hwnd, id);
    }
    guard.link_status = HotkeyStatus::default();
    guard.link_block_status = HotkeyStatus::default();
    if guard.enabled && guard.link_enabled {
        let link = guard.link.clone();
        guard.link_status = register_one(hwnd, HOTKEY_LINK, &link);
    }
    if guard.enabled && guard.link_block_enabled {
        let link_block = guard.link_block.clone();
        guard.link_block_status = register_one(hwnd, HOTKEY_LINK_BLOCK, &link_block);
    }
    guard.applied = guard.applied.wrapping_add(1);
    eprintln!(
        "[tine-kernel] hotkeys applied: enabled={} link={}({} enabled={}) linkBlock={}({} enabled={})",
        guard.enabled,
        guard.link.label,
        status_text(&guard.link_status),
        guard.link_enabled,
        guard.link_block.label,
        status_text(&guard.link_block_status),
        guard.link_block_enabled
    );
}

fn status_text(status: &HotkeyStatus) -> String {
    if status.registered {
        "已注册".to_string()
    } else if let Some(error) = &status.error {
        format!("失败：{error}")
    } else {
        "未启用".to_string()
    }
}

unsafe fn register_one(hwnd: HWND, id: i32, spec: &HotkeySpec) -> HotkeyStatus {
    if spec.vk == 0 {
        return HotkeyStatus {
            registered: false,
            error: Some("组合键无效".to_string()),
        };
    }
    match RegisterHotKey(hwnd, id, HOT_KEY_MODIFIERS(spec.mods | MOD_NOREPEAT.0), spec.vk) {
        Ok(()) => HotkeyStatus {
            registered: true,
            error: None,
        },
        Err(error) => {
            // 1409 = ERROR_HOTKEY_ALREADY_REGISTERED
            let code = error.code().0 as u32;
            let reason = if code & 0xFFFF == 1409 {
                "已被其它程序（或本程序另一个实例）占用".to_string()
            } else {
                format!("系统拒绝注册（{error}）")
            };
            eprintln!("[tine-kernel] RegisterHotKey {id} ({}) failed: {reason}", spec.label);
            HotkeyStatus {
                registered: false,
                error: Some(reason),
            }
        }
    }
}

/// 插件设置改「全局快捷键」时调用：可改总开关、两个子开关，也可改两个组合键。
///
/// `RegisterHotKey/UnregisterHotKey` 都绑定注册时的线程，HTTP 线程不能直接动，
/// 所以这里只更新配置，再把一条消息投给托盘窗口线程，让它在自己线程里重新注册。
pub fn configure_hotkeys(
    enabled: Option<bool>,
    link_enabled: Option<bool>,
    link_block_enabled: Option<bool>,
    link: Option<&str>,
    link_block: Option<&str>,
) -> serde_json::Value {
    let mut guard = match hotkeys().lock() {
        Ok(guard) => guard,
        Err(_) => return serde_json::json!({ "ok": false, "error": "热键配置不可用" }),
    };
    if let Some(enabled) = enabled {
        guard.enabled = enabled;
    }
    if let Some(link_enabled) = link_enabled {
        guard.link_enabled = link_enabled;
    }
    if let Some(link_block_enabled) = link_block_enabled {
        guard.link_block_enabled = link_block_enabled;
    }
    if let Some(link) = link {
        match parse_accel(link) {
            Ok(spec) => guard.link = spec,
            Err(error) => {
                return serde_json::json!({
                    "ok": false,
                    "error": format!("生成文档链接文件：{error}"),
                    "enabled": guard.enabled,
                    "linkEnabled": guard.link_enabled,
                    "linkBlockEnabled": guard.link_block_enabled,
                })
            }
        }
    }
    if let Some(link_block) = link_block {
        match parse_accel(link_block) {
            Ok(spec) => guard.link_block = spec,
            Err(error) => {
                return serde_json::json!({
                    "ok": false,
                    "error": format!("链接到块：{error}"),
                    "enabled": guard.enabled,
                    "linkEnabled": guard.link_enabled,
                    "linkBlockEnabled": guard.link_block_enabled,
                })
            }
        }
    }
    let before = guard.applied;
    let enabled_now = guard.enabled;
    let link_enabled_now = guard.link_enabled;
    let block_enabled_now = guard.link_block_enabled;
    drop(guard);

    let hwnd = HOTKEY_HWND.load(Ordering::Relaxed);
    if hwnd != 0 {
        let handle: HWND = unsafe { std::mem::transmute::<u64, HWND>(hwnd) };
        unsafe {
            if let Err(error) = PostMessageW(handle, WM_APP + 2, WPARAM(0), LPARAM(0)) {
                eprintln!("[tine-kernel] post hotkey apply failed: {error}");
            }
        }
        // 等托盘线程真正注册完（一般几毫秒），好把「是否生效」如实回给设置页。
        for _ in 0..20 {
            std::thread::sleep(std::time::Duration::from_millis(15));
            if let Ok(guard) = hotkeys().lock() {
                if guard.applied != before {
                    break;
                }
            }
        }
    }

    let guard = match hotkeys().lock() {
        Ok(guard) => guard,
        Err(_) => return serde_json::json!({ "ok": false, "error": "热键配置不可用" }),
    };
    let link_registered = guard.link_status.registered;
    let block_registered = guard.link_block_status.registered;
    let link_ok = !enabled_now || !link_enabled_now || link_registered;
    let block_ok = !enabled_now || !block_enabled_now || block_registered;
    let ok = link_ok && block_ok;
    serde_json::json!({
        "ok": ok,
        "enabled": enabled_now,
        "linkEnabled": link_enabled_now,
        "linkBlockEnabled": block_enabled_now,
        "trayReady": hwnd != 0,
        "link": {
            "accel": guard.link.label,
            "registered": link_registered,
            "error": guard.link_status.error,
        },
        "linkBlock": {
            "accel": guard.link_block.label,
            "registered": block_registered,
            "error": guard.link_block_status.error,
        },
    })
}

/// 托盘菜单里显示的加速键文案（该项未启用时提示已关闭）。
fn hotkey_hint(pick: fn(&HotkeyConfig) -> (bool, &HotkeySpec)) -> String {
    match hotkeys().lock() {
        Ok(guard) => {
            let (enabled, spec) = pick(&guard);
            if enabled {
                spec.label.clone()
            } else {
                "未启用".to_string()
            }
        }
        Err(_) => String::new(),
    }
}

unsafe fn set_tip(hwnd: HWND, text: &str) {
    let mut data: NOTIFYICONDATAW = std::mem::zeroed();
    data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    data.hWnd = hwnd;
    data.uID = TRAY_ID;
    data.uFlags = NIF_TIP;
    let tip = wide(text);
    let len = tip.len().min(data.szTip.len());
    data.szTip[..len].copy_from_slice(&tip[..len]);
    let _ = Shell_NotifyIconW(NIM_MODIFY, &data);
}

unsafe fn add_icon(hwnd: HWND) {
    let mut data: NOTIFYICONDATAW = std::mem::zeroed();
    data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    data.hWnd = hwnd;
    data.uID = TRAY_ID;
    data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    data.uCallbackMessage = WM_APP + 1;
    // 优先用编译进 exe 的内核图标（CPU 芯片 + K）；加载失败才退回 Windows 通用图标。
    data.hIcon = match crate::tray_icon::load() {
        Some(icon) => {
            TRAY_CUSTOM_ICON.store(icon.0 as u64, Ordering::Relaxed);
            icon
        }
        None => LoadIconW(None, IDI_APPLICATION).unwrap_or_default(),
    };
    let tip_text = match VAULT.get().and_then(|slot| slot.lock().ok().map(|guard| guard.clone())) {
        Some(dir) if !dir.is_empty() => format!("索引内核 · {}", vault_label(&dir)),
        _ => "索引内核".to_string(),
    };
    let tip: Vec<u16> = wide(&tip_text);
    let len = tip.len().min(data.szTip.len());
    data.szTip[..len].copy_from_slice(&tip[..len]);
    let _ = Shell_NotifyIconW(NIM_ADD, &data);
}

unsafe fn remove_icon(hwnd: HWND) {
    let mut data: NOTIFYICONDATAW = std::mem::zeroed();
    data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    data.hWnd = hwnd;
    data.uID = TRAY_ID;
    let _ = Shell_NotifyIconW(NIM_DELETE, &data);
    let custom = TRAY_CUSTOM_ICON.swap(0, Ordering::Relaxed);
    if custom != 0 {
        crate::tray_icon::destroy(HICON(custom as *mut std::ffi::c_void));
    }
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        m if m == WM_APP + 1 => {
            match lparam.0 as u32 {
                WM_LBUTTONUP | WM_RBUTTONUP => {
                    let menu = match CreatePopupMenu() {
                        Ok(menu) => menu,
                        Err(_) => return LRESULT(0),
                    };
                    let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_OPEN, PCWSTR(wide("打开 Obsidian").as_ptr()));
                    let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_SYNC, PCWSTR(wide("增量索引").as_ptr()));
                    let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
                    let link_label = format!(
                        "生成文档链接文件\t{}",
                        hotkey_hint(|cfg| (cfg.enabled && cfg.link_enabled, &cfg.link))
                    );
                    let block_label = format!(
                        "链接到笔记里的块…\t{}",
                        hotkey_hint(|cfg| (cfg.enabled && cfg.link_block_enabled, &cfg.link_block))
                    );
                    let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_LINK, PCWSTR(wide(&link_label).as_ptr()));
                    let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_LINK_BLOCK, PCWSTR(wide(&block_label).as_ptr()));
                    let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
                    let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_EXIT, PCWSTR(wide("退出内核").as_ptr()));
                    let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_EXIT_ALL, PCWSTR(wide("退出内核并退出 Obsidian").as_ptr()));
                    let mut point = windows::Win32::Foundation::POINT::default();
                    let _ = GetCursorPos(&mut point);
                    let _ = SetForegroundWindow(hwnd);
                    let picked = TrackPopupMenu(menu, TPM_RETURNCMD, point.x, point.y, 0, hwnd, None);
                    let _ = DestroyMenu(menu);
                    let writer = INDEX_WRITER
                        .get()
                        .and_then(|slot| slot.lock().ok().map(|guard| Arc::clone(&guard)));
                    match picked.0 as usize {
                        CMD_INDEX_OPEN => {
                            if let Some(writer) = writer {
                                if let Ok(mut writer) = writer.lock() {
                                    let result = writer.open_host();
                                    eprintln!("[tine-kernel] tray open: {}", result.data);
                                }
                            }
                        }
                        CMD_INDEX_SYNC => {
                            if let Some(writer) = writer {
                                if let Ok(mut writer) = writer.lock() {
                                    match writer.sync() {
                                        Ok(outcome) => {
                                            writer.bump_version();
                                            let version = writer.version();
                                            if let (Some(clients), Some(paths)) =
                                                (INDEX_CLIENTS.get(), outcome.changed_paths)
                                            {
                                                let event = serde_json::json!({
                                                    "ev": "changed",
                                                    "version": version,
                                                    "paths": paths,
                                                });
                                                let frame = format!(
                                                    "data: {}\n\n",
                                                    serde_json::to_string(&event)
                                                        .unwrap_or_else(|_| "null".into())
                                                );
                                                broadcast_raw(clients, frame.as_bytes());
                                            }
                                            eprintln!("[tine-kernel] tray sync done");
                                        }
                                        Err(error) => {
                                            eprintln!("[tine-kernel] tray sync failed: {error}")
                                        }
                                    }
                                }
                            }
                        }
                        CMD_INDEX_LINK => trigger_link("create"),
                        CMD_INDEX_LINK_BLOCK => trigger_link("pick-block"),
                        CMD_INDEX_EXIT => {
                            remove_icon(hwnd);
                            std::process::exit(0);
                        }
                        CMD_INDEX_EXIT_ALL => {
                            if let Some(clients) = INDEX_CLIENTS.get() {
                                let event = IndexWriter::host_quit_event();
                                let frame = format!(
                                    "data: {}\n\n",
                                    serde_json::to_string(&event).unwrap_or_else(|_| "null".into())
                                );
                                broadcast_raw(clients, frame.as_bytes());
                            }
                            remove_icon(hwnd);
                            std::thread::spawn(|| {
                                std::thread::sleep(std::time::Duration::from_secs(10));
                                std::process::exit(0);
                            });
                        }
                        _ => {}
                    }
                    return LRESULT(0);
                }
                _ => {}
            }
            LRESULT(0)
        }
        m if m == WM_HOTKEY => {
            match wparam.0 as i32 {
                HOTKEY_LINK => trigger_link("create"),
                HOTKEY_LINK_BLOCK => trigger_link("pick-block"),
                _ => {}
            }
            LRESULT(0)
        }
        // 插件改了「全局快捷键」开关或组合键：在本线程重新注册。
        m if m == WM_APP + 2 => {
            apply_hotkeys(hwnd);
            LRESULT(0)
        }
        WM_COMMAND => {
            if wparam.0 == CMD_INDEX_EXIT {
                remove_icon(hwnd);
                std::process::exit(0);
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn spawn() {
    std::thread::spawn(move || unsafe {
        // WNDCLASS.hInstance 必须是当前模块句柄；传 null 时 RegisterClassW 会
        // 失败，托盘窗口根本建不出来（之前用 HINSTANCE::default 正是这个问题）。
        let instance = match GetModuleHandleW(None) {
            Ok(module) => HINSTANCE(module.0),
            Err(_) => return,
        };
        let class_name = wide("TineIndexKernelTrayWindow");
        let mut class: WNDCLASSW = std::mem::zeroed();
        class.lpfnWndProc = Some(wndproc);
        class.hInstance = instance;
        class.lpszClassName = PCWSTR(class_name.as_ptr());
        if RegisterClassW(&class) == 0 {
            eprintln!("[tine-kernel] tray RegisterClassW failed");
            return;
        }
        let title = wide("索引内核");
        let hwnd = match CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(class_name.as_ptr()),
            PCWSTR(title.as_ptr()),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            HWND::default(),
            windows::Win32::UI::WindowsAndMessaging::HMENU(std::ptr::null_mut()),
            instance,
            None,
        ) {
            Ok(hwnd) => hwnd,
            Err(_) => {
                eprintln!("[tine-kernel] tray CreateWindowExW failed");
                return;
            }
        };
        TRAY_HWND.store(hwnd.0 as u64, Ordering::Relaxed);
        add_icon(hwnd);
        // 窗口就绪后再注册全局热键：消息队列属于这个线程，WM_HOTKEY 才会到 wndproc。
        HOTKEY_HWND.store(hwnd.0 as u64, Ordering::Relaxed);
        apply_hotkeys(hwnd);
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        remove_icon(hwnd);
        std::process::exit(0);
    });
}

/// 索引内核托盘（`--index --tray`）：菜单动作直接走 `IndexWriter`，不再
/// spawn 第二个 stdio 内核。
pub fn spawn_index(
    writer: Arc<Mutex<IndexWriter>>,
    clients: Arc<Mutex<Vec<std::net::TcpStream>>>,
    vault: impl Into<String>,
) {
    let _ = INDEX_WRITER.set(Mutex::new(writer));
    let _ = INDEX_CLIENTS.set(clients);
    set_vault(vault);
    spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_accelerators() {
        let spec = parse_accel("ctrl + alt + l").expect("parse l");
        assert_eq!(spec.vk, b'L' as u32);
        assert_ne!(spec.mods & MOD_CONTROL.0, 0);
        assert_ne!(spec.mods & MOD_ALT.0, 0);
        assert_eq!(spec.label, "Ctrl+Alt+L");
    }

    #[test]
    fn parses_function_and_named_keys() {
        assert_eq!(parse_accel("Shift+F5").expect("f5").vk, 0x74);
        assert_eq!(parse_accel("Ctrl+Space").expect("space").vk, 0x20);
        assert_eq!(parse_accel("Win+Alt+Left").expect("left").vk, 0x25);
    }

    #[test]
    fn rejects_unknown_and_bare_keys() {
        assert!(parse_accel("Ctrl+Foo").is_err());
        assert!(parse_accel("L").is_err());
        assert!(parse_accel("").is_err());
    }
}
