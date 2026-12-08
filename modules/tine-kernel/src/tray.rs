//! 常驻内核的托盘图标：只做「在跑 / 状态 / 退出」三件事。
//!
//! 内核本身是 stdio 守护，没有窗口。这里在独立线程里建一个隐藏窗口，
//! 用 Shell_NotifyIconW 挂一个托盘图标；右键弹出菜单，左键/双击看状态。
//! 不抢焦点、不闪窗，符合后台常驻的预期。

#![cfg(windows)]

use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::http_index::broadcast_raw;
use crate::index_write::IndexWriter;

const CMD_INDEX_OPEN: usize = 21;
const CMD_INDEX_SYNC: usize = 22;
const CMD_INDEX_EXIT: usize = 23;
const CMD_INDEX_EXIT_ALL: usize = 24;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM, HINSTANCE};
use windows::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DispatchMessageW,
    GetCursorPos, GetMessageW, LoadIconW, MessageBoxW, PostQuitMessage, RegisterClassW,
    SetForegroundWindow, TrackPopupMenu, TranslateMessage, IDI_APPLICATION, MB_ICONINFORMATION,
    MF_SEPARATOR, MF_STRING, MSG, TPM_RETURNCMD, WINDOW_EX_STYLE, WINDOW_STYLE, WNDCLASSW, WM_APP, WM_COMMAND, WM_LBUTTONUP, HMENU,
    WM_RBUTTONUP,
};

const TRAY_ID: u32 = 1;
const CMD_STATUS: usize = 1;
const CMD_INVENTORY: usize = 2;
const CMD_ROUNDTRIP: usize = 3;
const CMD_RELOAD: usize = 4;
const CMD_EXIT: usize = 9;
const CMD_QUIT_OBSIDIAN: usize = 10;
const CMD_QUIT_BOTH: usize = 11;
const TIP: &str = "Tine 内核 · 常驻";

static STATUS: OnceLock<Mutex<String>> = OnceLock::new();
static TRAY_HWND: AtomicU64 = AtomicU64::new(0);
static PARENT_PID: AtomicU64 = AtomicU64::new(0);
static INDEX_MODE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static INDEX_WRITER: OnceLock<Mutex<Arc<Mutex<IndexWriter>>>> = OnceLock::new();
static INDEX_CLIENTS: OnceLock<Arc<Mutex<Vec<std::net::TcpStream>>>> = OnceLock::new();

/// 宿主（Obsidian）的进程号；托盘里的「退出 Obsidian」用它，避免误杀别的实例。
pub fn set_parent(pid: u32) {
    PARENT_PID.store(pid as u64, Ordering::Relaxed);
}
static VAULT: OnceLock<Mutex<String>> = OnceLock::new();

/// 打开库时记录路径：托盘里的盘点/往返检查靠它复用自己的完整 op 面。
pub fn set_vault(dir: impl Into<String>) {
    let dir: String = dir.into();
    let slot = VAULT.get_or_init(|| Mutex::new(String::new()));
    if let Ok(mut guard) = slot.lock() {
        *guard = dir.clone();
    }
    // 托盘名字带上库标识：同时开两个库时能一眼看出这个内核属于哪个。
    let hwnd = TRAY_HWND.load(Ordering::Relaxed);
    if hwnd != 0 {
        let tip_text = if INDEX_MODE.load(Ordering::Relaxed) {
            format!("索引内核 · {}", vault_label(&dir))
        } else {
            format!("Tine 内核 · {}", vault_label(&dir))
        };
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

fn vault_dir() -> String {
    VAULT.get().and_then(|slot| slot.lock().ok().map(|guard| guard.clone())).unwrap_or_default()
}

/// 用同一份二进制、同一套 stdio 协议跑一条 op，返回最后一行回复。
fn run_op(op: &str) -> String {
    let vault = vault_dir();
    if vault.is_empty() {
        return "库还没打开".to_string();
    }
    let Ok(exe) = std::env::current_exe() else { return "找不到自身可执行文件".to_string() };
    let mut child = match std::process::Command::new(exe)
        .arg("--stdio")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => return format!("启动失败: {error}"),
    };
    if let Some(stdin) = child.stdin.as_mut() {
        use std::io::Write as _;
        let open = format!("{{\"op\":\"open\",\"vault\":\"{}\"}}\n", vault.replace("\\", "/"));
        let _ = stdin.write_all(open.as_bytes());
        let _ = stdin.write_all(format!("{{\"op\":\"{op}\"}}\n{{\"op\":\"exit\"}}\n").as_bytes());
    }
    let output = match child.wait_with_output() {
        Ok(output) => String::from_utf8_lossy(&output.stdout).to_string(),
        Err(error) => return format!("读取失败: {error}"),
    };
    output.lines().last().unwrap_or("无回复").to_string()
}

/// 供各 op 更新托盘状态文案（例如 "864 篇 · 已建图 138ms"）。
pub fn set_status(text: impl Into<String>) {
    if let Some(lock) = STATUS.get() {
        if let Ok(mut slot) = lock.lock() {
            *slot = text.into();
        }
    }
}

fn status_text() -> String {
    STATUS
        .get()
        .and_then(|lock| lock.lock().ok().map(|slot| slot.clone()))
        .unwrap_or_else(|| "Tine 内核已启动".to_string())
}

use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

fn parent_alive(pid: u32) -> bool {
    unsafe {
        match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            Ok(handle) => {
                let _ = windows::Win32::Foundation::CloseHandle(handle);
                true
            }
            Err(_) => false,
        }
    }
}

fn wide(text: &str) -> Vec<u16> {    text.encode_utf16().chain(std::iter::once(0)).collect()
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
    data.hIcon = LoadIconW(None, IDI_APPLICATION).unwrap_or_default();
    let tip_text = match VAULT.get().and_then(|slot| slot.lock().ok().map(|guard| guard.clone())) {
        Some(dir) if !dir.is_empty() => {
            let label = if INDEX_MODE.load(Ordering::Relaxed) {
                "索引内核"
            } else {
                "Tine 内核"
            };
            format!("{label} · {}", vault_label(&dir))
        }
        _ => TIP.to_string(),
    };
    let tip: Vec<u16> = wide(&tip_text);
    let len = tip.len().min(data.szTip.len());
    data.szTip[..len].copy_from_slice(&tip[..len]);
    let _ = Shell_NotifyIconW(NIM_ADD, &data);
}

unsafe fn remove_icon(hwnd: HWND) {    let mut data: NOTIFYICONDATAW = std::mem::zeroed();
    data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    data.hWnd = hwnd;
    data.uID = TRAY_ID;
    let _ = Shell_NotifyIconW(NIM_DELETE, &data);
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        m if m == WM_APP + 1 => {
            match lparam.0 as u32 {
                WM_LBUTTONUP | WM_RBUTTONUP => {
                    if INDEX_MODE.load(Ordering::Relaxed) {
                        let menu = match CreatePopupMenu() {
                            Ok(menu) => menu,
                            Err(_) => return LRESULT(0),
                        };
                        let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_OPEN, PCWSTR(wide("打开 Obsidian").as_ptr()));
                        let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_SYNC, PCWSTR(wide("增量索引").as_ptr()));
                        let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
                        let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_EXIT, PCWSTR(wide("退出内核").as_ptr()));
                        let _ = AppendMenuW(menu, MF_STRING, CMD_INDEX_EXIT_ALL, PCWSTR(wide("退出内核并退出 Obsidian").as_ptr()));
                        let mut point = windows::Win32::Foundation::POINT::default();
                        let _ = GetCursorPos(&mut point);
                        let _ = SetForegroundWindow(hwnd);
                        let picked = TrackPopupMenu(
                            menu,
                            TPM_RETURNCMD,
                            point.x,
                            point.y,
                            0,
                            hwnd,
                            None,
                        );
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
                            CMD_INDEX_EXIT => {
                                remove_icon(hwnd);
                                std::process::exit(0);
                            }
                            CMD_INDEX_EXIT_ALL => {
                                if let Some(clients) = INDEX_CLIENTS.get() {
                                    let event = IndexWriter::host_quit_event();
                                    let frame = format!(
                                        "data: {}\n\n",
                                        serde_json::to_string(&event)
                                            .unwrap_or_else(|_| "null".into())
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
                    let menu = match CreatePopupMenu() {
                        Ok(menu) => menu,
                        Err(_) => return LRESULT(0),
                    };
                    let _ = AppendMenuW(menu, MF_STRING, CMD_STATUS, PCWSTR(wide("状态").as_ptr()));
                    let _ = AppendMenuW(menu, MF_STRING, CMD_INVENTORY, PCWSTR(wide("页面清单（inventory）").as_ptr()));
                    let _ = AppendMenuW(menu, MF_STRING, CMD_ROUNDTRIP, PCWSTR(wide("往返检查（roundtrip）").as_ptr()));
                    let _ = AppendMenuW(menu, MF_STRING, CMD_RELOAD, PCWSTR(wide("重载（reload）").as_ptr()));
                    let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
                    let _ = AppendMenuW(menu, MF_STRING, CMD_EXIT, PCWSTR(wide("退出内核").as_ptr()));
                    let _ = AppendMenuW(menu, MF_STRING, CMD_QUIT_OBSIDIAN, PCWSTR(wide("退出 Obsidian").as_ptr()));
                    let _ = AppendMenuW(menu, MF_STRING, CMD_QUIT_BOTH, PCWSTR(wide("退出 Obsidian 和内核").as_ptr()));
                    let mut point = windows::Win32::Foundation::POINT::default();
                    let _ = GetCursorPos(&mut point);
                    let _ = SetForegroundWindow(hwnd);
                    let picked = TrackPopupMenu(
                        menu,
                        TPM_RETURNCMD,
                        point.x,
                        point.y,
                        0,
                        hwnd,
                        None,
                    );
                    let _ = DestroyMenu(menu);
                    match picked.0 as usize {
                        CMD_STATUS => {
                            let text = wide(&status_text());
                            let caption = wide("Tine 内核");
                            MessageBoxW(hwnd, PCWSTR(text.as_ptr()), PCWSTR(caption.as_ptr()), MB_ICONINFORMATION);
                        }
                        CMD_INVENTORY | CMD_ROUNDTRIP | CMD_RELOAD => {
                            let op = match picked.0 as usize {
                                CMD_INVENTORY => "inventory",
                                CMD_ROUNDTRIP => "roundtrip",
                                _ => "reload",
                            };
                            let reply = run_op(op);
                            let shown: String = reply.chars().take(400).collect();
                            let text = wide(&shown);
                            let caption = wide(op);
                            MessageBoxW(hwnd, PCWSTR(text.as_ptr()), PCWSTR(caption.as_ptr()), MB_ICONINFORMATION);
                        }
                        CMD_EXIT => {
                            remove_icon(hwnd);
                            PostQuitMessage(0);
                        }
                        CMD_QUIT_OBSIDIAN => {
                            // 只关 Obsidian：不带 /F，让它自己保存布局；内核的 stdin 随宿主关闭而结束。
                            let pid = PARENT_PID.load(Ordering::Relaxed);
                            if pid != 0 {
                                let _ = std::process::Command::new("taskkill")
                                    .args(["/PID", &pid.to_string()])
                                    .spawn();
                            }
                        }
                        CMD_QUIT_BOTH => {
                            // 先让 Obsidian 正常退出，再摘掉自己的托盘图标并结束内核。
                            let pid = PARENT_PID.load(Ordering::Relaxed);
                            if pid != 0 {
                                let _ = std::process::Command::new("taskkill")
                                    .args(["/PID", &pid.to_string()])
                                    .spawn();
                            }
                            remove_icon(hwnd);
                            PostQuitMessage(0);
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
            LRESULT(0)
        }
        WM_COMMAND => {
            if wparam.0 == CMD_EXIT {
                remove_icon(hwnd);
                PostQuitMessage(0);
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

/// 在后台线程起托盘；调用方继续跑 stdio 循环。
pub fn spawn() {
    STATUS.get_or_init(|| Mutex::new("Tine 内核已启动".to_string()));
    std::thread::spawn(move || unsafe {
        let instance = HINSTANCE::default();
        let class_name = wide("TineKernelTrayWindow");
        let mut class: WNDCLASSW = std::mem::zeroed();
        class.lpfnWndProc = Some(wndproc);
        class.hInstance = instance;
        class.lpszClassName = PCWSTR(class_name.as_ptr());
        if RegisterClassW(&class) == 0 {
            return;
        }
        let title = wide("Tine 内核");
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
            HMENU(std::ptr::null_mut()),
            instance,
            None,
        ) {
            Ok(hwnd) => hwnd,
            Err(_) => return,
        };
        TRAY_HWND.store(hwnd.0 as u64, Ordering::Relaxed);
        add_icon(hwnd);
        // 创建成功即视为内核在为 Obsidian 服务；这里只等消息。
        set_status("Tine 内核常驻中");
        let mut message = MSG::default();
        // 宿主没了就自己退：避免 Obsidian 崩溃/强杀后留下内核和托盘图标。
        let watch_pid = PARENT_PID.load(Ordering::Relaxed);
        if watch_pid != 0 {
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(10));
                if !parent_alive(watch_pid as u32) {
                    std::process::exit(0);
                }
            });
        }
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        // 托盘选了「退出内核」：结束整个进程，宿主会按需重新拉起。
        std::process::exit(0);
    });
}

/// 索引内核托盘（`--index --tray`）：菜单复用同一套原生窗口，动作走
/// `IndexWriter`，不再 spawn 第二个 stdio 内核。
pub fn spawn_index(
    writer: Arc<Mutex<IndexWriter>>,
    clients: Arc<Mutex<Vec<std::net::TcpStream>>>,
    vault: impl Into<String>,
) {
    INDEX_MODE.store(true, Ordering::Relaxed);
    let _ = INDEX_WRITER.set(Mutex::new(writer));
    let _ = INDEX_CLIENTS.set(clients);
    set_vault(vault);
    spawn();
}
