//! 常驻内核的托盘图标：只做「在跑 / 状态 / 退出」三件事。
//!
//! 内核本身是 stdio 守护，没有窗口。这里在独立线程里建一个隐藏窗口，
//! 用 Shell_NotifyIconW 挂一个托盘图标；右键弹出菜单，左键/双击看状态。
//! 不抢焦点、不闪窗，符合后台常驻的预期。

#![cfg(windows)]

use std::sync::{Mutex, OnceLock};
use std::sync::atomic::{AtomicU64, Ordering};

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM, HINSTANCE};
use windows::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW,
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
const CMD_EXIT: usize = 2;
const TIP: &str = "Tine 内核 · 常驻";

static STATUS: OnceLock<Mutex<String>> = OnceLock::new();
static TRAY_HWND: AtomicU64 = AtomicU64::new(0);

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

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe fn add_icon(hwnd: HWND) {
    let mut data: NOTIFYICONDATAW = std::mem::zeroed();
    data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    data.hWnd = hwnd;
    data.uID = TRAY_ID;
    data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    data.uCallbackMessage = WM_APP + 1;
    data.hIcon = LoadIconW(None, IDI_APPLICATION).unwrap_or_default();
    let tip: Vec<u16> = wide(TIP);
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
                    let _ = AppendMenuW(menu, MF_STRING, CMD_STATUS, PCWSTR(wide("状态").as_ptr()));
                    let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
                    let _ = AppendMenuW(menu, MF_STRING, CMD_EXIT, PCWSTR(wide("退出内核").as_ptr()));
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
                        CMD_EXIT => {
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
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        // 托盘选了「退出内核」：结束整个进程，宿主会按需重新拉起。
        std::process::exit(0);
    });
}
