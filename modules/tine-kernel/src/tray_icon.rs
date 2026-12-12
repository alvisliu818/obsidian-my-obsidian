//! 内核托盘图标：一枚自绘的 CPU 芯片（琥珀色核心 + K），把 16/20/24/32/40/
//! 48/64/256 多尺寸 ICO(DIB) 资源嵌进 exe，运行时用
//! `CreateIconFromResourceEx` 还原成 HICON。
//!
//! 不用 `LoadIconW(IDI_APPLICATION)`：那是 Windows 通用空白应用图标，托盘里
//! 和别的后台程序长得一样。图标资源由 `assets/tray.ico` 提供（32bpp、多帧，
//! 无外部 DLL/rc.exe 依赖）。小尺寸帧会省略字母 K，只保留「芯片 + 发光核心」，
//! 避免 16px 下糊成一团。

#![cfg(windows)]

use windows::Win32::UI::WindowsAndMessaging::{
    CreateIconFromResourceEx, DestroyIcon, GetSystemMetrics, HICON, LR_DEFAULTCOLOR, SM_CXSMICON,
    SM_CYSMICON,
};

/// 生成的 ICO：ICONDIR(6) + N×ICONDIRENTRY(16) + 每帧 BITMAPINFOHEADER + XOR + AND。
const TRAY_ICO: &[u8] = include_bytes!("../assets/tray.ico");

fn u16_at(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn u32_at(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// 从内嵌 ICO 里挑最接近系统小图标尺寸的一帧，转成 HICON；失败返回 None 由调用方回退。
pub fn load() -> Option<HICON> {
    if TRAY_ICO.len() < 6 || u16_at(TRAY_ICO, 2)? != 1 {
        return None;
    }
    // 托盘实际用 SM_CXSMICON（100% 为 16，150% 为 24，200% 为 32）。
    // 选最接近的帧，避免把 32 缩小到 16 时字母/引脚糊掉。
    let target_width = unsafe { GetSystemMetrics(SM_CXSMICON) }.max(16);
    let target_height = unsafe { GetSystemMetrics(SM_CYSMICON) }.max(16);
    let count = u16_at(TRAY_ICO, 4)? as usize;
    let mut best: Option<(i32, usize, usize, i32, i32)> = None;
    for index in 0..count {
        let entry = 6 + index * 16;
        let width = TRAY_ICO.get(entry).copied().unwrap_or(0) as i32;
        let height = TRAY_ICO.get(entry + 1).copied().unwrap_or(0) as i32;
        let width = if width == 0 { 256 } else { width };
        let height = if height == 0 { 256 } else { height };
        let size = u32_at(TRAY_ICO, entry + 8)? as usize;
        let offset = u32_at(TRAY_ICO, entry + 12)? as usize;
        if size == 0 || offset.checked_add(size)? > TRAY_ICO.len() {
            continue;
        }
        let score = (width - target_width).abs() * 1000
            + (height - target_height).abs() * 10
            + width;
        if best.map_or(true, |(best_score, ..)| score < best_score) {
            best = Some((score, offset, size, width, height));
        }
    }
    let (_, offset, size, width, height) = best?;
    unsafe {
        CreateIconFromResourceEx(
            &TRAY_ICO[offset..offset + size],
            true,
            0x0003_0000,
            width,
            height,
            LR_DEFAULTCOLOR,
        )
        .ok()
    }
}

/// 托盘移除/退出时释放自建 HICON；系统 IDI_APPLICATION 不能 DestroyIcon。
pub fn destroy(icon: HICON) {
    unsafe {
        let _ = DestroyIcon(icon);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_icon_parses_and_loads() {
        let icon = load().expect("embedded tray.ico should become HICON");
        destroy(icon);
    }
}
