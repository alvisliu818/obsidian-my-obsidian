//! 常驻索引内核的托盘图标：只做「打开 Obsidian / 增量索引 / 退出内核」。
//!
//! 内核本身没有窗口。这里在独立线程里建一个隐藏窗口，用
//! `Shell_NotifyIconW` 挂一个托盘图标；右键弹出菜单，左键/双击看状态。
//! 不抢焦点、不闪窗，符合后台常驻的预期。

#![cfg(windows)]

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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
    RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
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
/// 全局热键开关：插件设置里可关，关掉就注销，不跟其它软件抢组合键。
static HOTKEYS_ENABLED: AtomicBool = AtomicBool::new(true);
static INDEX_WRITER: OnceLock<Mutex<Arc<Mutex<IndexWriter>>>> = OnceLock::new();
static INDEX_CLIENTS: OnceLock<Arc<Mutex<Vec<std::net::TcpStream>>>> = OnceLock::new();
static VAULT: OnceLock<Mutex<String>> = OnceLock::new();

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

/// 把「生成块链接文件」转给前台 Obsidian：内核不知道用户在哪个页面，
/// 宿主注册的 `tine-block-link` 协议负责挑页面/挑块。
fn trigger_link(action: &str) {
    let url = format!("obsidian://tine-block-link?action={action}");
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

/// 按当前开关注册/注销两个全局热键（Ctrl+Alt+L / Ctrl+Alt+K）。
unsafe fn apply_hotkeys(hwnd: HWND) {
    if hwnd.0.is_null() {
        return;
    }
    if HOTKEYS_ENABLED.load(Ordering::Relaxed) {
        for (id, key) in [(HOTKEY_LINK, b'L'), (HOTKEY_LINK_BLOCK, b'K')] {
            if let Err(error) = RegisterHotKey(hwnd, id, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, key as u32) {
                eprintln!("[tine-kernel] RegisterHotKey {id} failed: {error}");
            }
        }
    } else {
        for id in [HOTKEY_LINK, HOTKEY_LINK_BLOCK] {
            let _ = UnregisterHotKey(hwnd, id);
        }
    }
}

/// 插件设置改「全局快捷键」时调用。
///
/// `RegisterHotKey/UnregisterHotKey` 都绑定注册时的线程，HTTP 线程不能直接注销；
/// 这里只改开关，再把一条消息投给托盘窗口线程，让它在自己线程里注册/注销。
pub fn set_hotkeys_enabled(enabled: bool) {
    HOTKEYS_ENABLED.store(enabled, Ordering::Relaxed);
    let hwnd = HOTKEY_HWND.load(Ordering::Relaxed);
    if hwnd == 0 {
        return;
    }
    let handle: HWND = unsafe { std::mem::transmute::<u64, HWND>(hwnd) };
    unsafe {
        let flag = if enabled { 1 } else { 0 };
        if let Err(error) = PostMessageW(handle, WM_APP + 2, WPARAM(flag), LPARAM(0)) {
            eprintln!("[tine-kernel] post hotkey toggle failed: {error}");
        }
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
                    let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_LINK, PCWSTR(wide("生成文档链接文件\tCtrl+Alt+L").as_ptr()));
                    let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_LINK_BLOCK, PCWSTR(wide("链接到笔记里的块…\tCtrl+Alt+K").as_ptr()));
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
        // 插件改了「全局快捷键」开关：在本线程真正注册/注销。
        m if m == WM_APP + 2 => {
            HOTKEYS_ENABLED.store(wparam.0 != 0, Ordering::Relaxed);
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
