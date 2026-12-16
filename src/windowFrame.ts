/**
 * 顶栏标签栏空白区的窗口菜单接管，受「顶栏右键窗口菜单」开关控制。
 *
 * 背景:Obsidian 1.14+ 的 frameless 顶栏里，标签条空白区有多处
 * `-webkit-app-region: drag`：
 *   - .workspace-tab-header-spacer
 *   - .workspace-tab-header-container-inner
 *   - frameless 下的 .workspace-tab-header-container
 * 之前只把 spacer 改成 no-drag，右键落在 container/inner 上时 inSpacer=false，
 * 原生菜单照弹（2026-11-29 用户报「开了还是原生菜单」）。现在整条标签栏空白区
 * 都接管；标签页本体(.workspace-tab-header)仍是 drag，保留原生标签拖动/右键菜单。
 *
 * 开关语义:
 *  - 开（suppressTitlebarMenu=true）→ 空白区 no-drag（根除原生菜单），右键弹
 *    Obsidian 自绘菜单，完整对齐 Windows 系统菜单六项：
 *      还原(R) / 移动(M) / 大小(S) / 最小化(N) / 最大化(X) / 关闭(C) Alt+F4
 *    + 「关闭 Obsidian 和内核」；左键拖窗（最大化时拖拽会先还原再跟手）、
 *    空白区双击最大化/还原、菜单移动缩放自实现。
 *  - 关（false/缺省）→ 样式与监听器全部撤除，恢复原生 drag 行为，零代码。
 */
import { Menu, Notice, Platform, type Plugin } from 'obsidian';
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface ElectronWin {
	/** Electron BrowserWindow.id：主窗口恒为 1，弹窗创建时递增。 */
	id?: number;
	isMaximized?: () => boolean;
	isMinimized?: () => boolean;
	minimize?: () => void;
	maximize?: () => void;
	unmaximize?: () => void;
	restore?: () => void;
	getBounds?: () => BoundsLike;
	/** Electron 的「最大化前窗口位置」，用于最大化状态直接拖拽还原。 */
	getNormalBounds?: () => BoundsLike;
	getNativeWindowHandle?: () => Buffer;
	setBounds?: (b: BoundsLike) => void;
}

type BoundsLike = { x: number; y: number; width: number; height: number };

/**
 * Electron/Obsidian 在 DPI 缩放下有尺寸偏移：setBounds/setPosition 传入 W
 * 后 getBounds() 返回 W+bias（本机 DPR 1.5 时 bias=1）。每次移动都重新读
 * getBounds().width 再传回去会每帧 +1px，就是「拖窗越拖越大」。
 * 这里首次使用时标定 bias 并立即用 W-bias 恢复原尺寸，之后所有移动都用
 * 「当前尺寸 - bias」作为输入，输出恒等于当前尺寸。
 */
let sizeBias: { w: number; h: number } | null = null;

function moveBounds(win: ElectronWin, b: BoundsLike): BoundsLike {
	if (!win.setBounds) return b;
	if (!sizeBias) {
		win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
		const after = win.getBounds?.();
		const bw = after ? after.width - b.width : 0;
		const bh = after ? after.height - b.height : 0;
		sizeBias = { w: bw, h: bh };
		// 标定动作本身会改尺寸，立刻还原，用户看不到净变化。
		win.setBounds({ x: b.x, y: b.y, width: b.width - bw, height: b.height - bh });
	}
	return { ...b, width: b.width - sizeBias.w, height: b.height - sizeBias.h };
}

function moveWindow(win: ElectronWin, x: number, y: number, b: BoundsLike): void {
	win.setBounds?.({ x: Math.round(x), y: Math.round(y), width: b.width, height: b.height });
}

function currentWindow(): ElectronWin | null {
	try {
		return ((window as unknown as { electron?: { remote?: { getCurrentWindow?: () => ElectronWin } } }).electron?.remote?.getCurrentWindow?.() ?? null);
	} catch {
		return null;
	}
}

/**
 * Windows 原生拖窗旁路。
 *
 * 真实鼠标按住标题栏（左键或右键）时，Chromium 会持有鼠标捕获；这期间
 * Electron 的 BrowserWindow.unmaximize/setBounds IPC 会一直排到 mouseup 才执行，
 * 表现就是「按住拖动窗口不动，松手才跳到终点」（2026-12-01 主库/测试库实测）。
 * 原生 SetWindowPos 不受这个捕获影响，因此这里用一个常驻的隐藏 PowerShell
 * 子进程接收窗口句柄和 DIP 坐标，直接移动原生窗口；插件侧仍保留 DOM 的
 * 按下/移动/松开状态，松手后再用一次 Electron setBounds 对齐状态。
 */
const NATIVE_MOVE_SCRIPT = String.raw`
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class MyObsNativeMove {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int X, int Y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
}
'@
[Console]::Out.WriteLine('READY')
while (($line = [Console]::In.ReadLine()) -ne $null) {
  $p = $line.Split('|')
  $h = [IntPtr]([Int64]$p[1])
  if ($p[0] -eq 'max') {
    [MyObsNativeMove]::ShowWindow($h, 3) | Out-Null
    continue
  }
  if ($p[0] -eq 'restore') {
    [MyObsNativeMove]::ShowWindow($h, 9) | Out-Null
    continue
  }
  if ($p[0] -eq 'min') {
    [MyObsNativeMove]::ShowWindow($h, 6) | Out-Null
    continue
  }
  if ($p[0] -eq 'close') {
    [MyObsNativeMove]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
    continue
  }
  if ($p.Length -lt 6) { continue }
  if ($p[0] -eq 'start' -and [MyObsNativeMove]::IsZoomed($h)) {
    [MyObsNativeMove]::ShowWindow($h, 9) | Out-Null
  }
  $x = [int]$p[2]
  $y = [int]$p[3]
  $w = [int]$p[4]
  $hh = [int]$p[5]
  # move/start keep the current size (SWP_NOSIZE); resize is only for the menu action.
  $flags = if ($p[0] -eq 'resize') { 0x0004 -bor 0x0010 } else { 0x0001 -bor 0x0004 -bor 0x0010 }
  [MyObsNativeMove]::SetWindowPos($h, [IntPtr]::Zero, $x, $y, $w, $hh, $flags) | Out-Null
}
`;

let nativeMover: ChildProcess | null = null;
let nativeMoverBroken = false;
let nativeMoverReady = false;

function stopNativeMover(): void {
	const proc = nativeMover;
	nativeMover = null;
	nativeMoverReady = false;
	if (!proc) return;
	try {
		proc.stdin?.end();
		proc.kill();
	} catch {
		/* ignore */
	}
}

function ensureNativeMover(): void {
	if (!Platform.isWin || nativeMover || nativeMoverBroken) return;
	try {
		const scriptPath = join(tmpdir(), 'myobsidian-native-window-move.ps1');
		// Windows PowerShell 5.1 按系统 ANSI 代码页读无 BOM 的 .ps1；utf8 中文注释
		// 可能把换行吞掉，导致下一行（如 $flags 赋值）被当作注释，SetWindowPos
		// 收到 flags=0 后每次移动都按传入 width/height 改窗口大小。这里同时保持
		// helper 纯 ASCII，并写 UTF-8 BOM 兜底。
		writeFileSync(scriptPath, '\uFEFF' + NATIVE_MOVE_SCRIPT, 'utf8');
		const proc = spawn(
			'powershell.exe',
			['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
			{ windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
		);
		nativeMover = proc;
		nativeMoverReady = false;
		proc.stdout?.on('data', (chunk: Buffer) => {
			if (String(chunk).includes('READY')) nativeMoverReady = true;
		});
		proc.on('error', () => {
			nativeMoverBroken = true;
			nativeMoverReady = false;
			nativeMover = null;
		});
		proc.on('exit', () => {
			nativeMoverReady = false;
			if (nativeMover === proc) nativeMover = null;
		});
	} catch {
		nativeMoverBroken = true;
	}
}

function nativeWindowHandle(win: ElectronWin): string | null {
	try {
		const handle = win.getNativeWindowHandle?.();
		if (!handle || handle.length < 4) return null;
		return process.arch === 'x64'
			? handle.readBigUInt64LE(0).toString()
			: handle.readUInt32LE(0).toString();
	} catch {
		return null;
	}
}

function sendNativeMove(line: string): boolean {
	const proc = nativeMover;
	if (!proc || !proc.stdin || !proc.stdin.writable) return false;
	try {
		proc.stdin.write(`${line}\n`);
		return true;
	} catch {
		return false;
	}
}

function startNativeWindowDrag(win: ElectronWin, b: BoundsLike): boolean {
	ensureNativeMover();
	if (!nativeMoverReady) return false;
	const hwnd = nativeWindowHandle(win);
	if (!hwnd) return false;
	return sendNativeMove(`start|${hwnd}|${Math.round(b.x)}|${Math.round(b.y)}|${Math.round(b.width)}|${Math.round(b.height)}`);
}

function moveNativeWindowDrag(b: BoundsLike): void {
	const win = currentWindow();
	if (!win) return;
	const hwnd = nativeWindowHandle(win);
	if (!hwnd) return;
	sendNativeMove(`move|${hwnd}|${Math.round(b.x)}|${Math.round(b.y)}|${Math.round(b.width)}|${Math.round(b.height)}`);
}

/** 最大化/还原/最小化/关闭走原生 ShowWindow/PostMessage，避免 Electron IPC 排队。 */
function nativeWindowCommand(win: ElectronWin, command: 'max' | 'restore' | 'min' | 'close'): boolean {
	ensureNativeMover();
	if (!nativeMoverReady) return false;
	if (win.id !== 1) return false; // 只操作主窗口，设置页/新窗口弹窗完全不碰
	const hwnd = nativeWindowHandle(win);
	if (!hwnd) return false;
	return sendNativeMove(`${command}|${hwnd}`);
}

function nativeSetWindowState(win: ElectronWin, state: 'max' | 'restore'): boolean {
	return nativeWindowCommand(win, state);
}

function nativeResizeWindow(b: BoundsLike): void {
	const win = currentWindow();
	if (!win || win.id !== 1) return;
	const hwnd = nativeWindowHandle(win);
	if (!hwnd) return;
	sendNativeMove(`resize|${hwnd}|${Math.round(b.x)}|${Math.round(b.y)}|${Math.round(b.width)}|${Math.round(b.height)}`);
}

/** 开关的运行时入口:设置页 toggle 与 onload 初始态都走这里(幂等)。 */
let applyTakeover: ((on: boolean) => void) | null = null;

export function setTitlebarMenuSuppressed(on: boolean): void {
	applyTakeover?.(on);
}

/** 退出内核并退出 Obsidian 的回调（宿主在 onload 注入；菜单项点击时调用）。 */
let exitAllHandler: (() => void) | null = null;

export function setExitAllHandler(fn: (() => void) | null): void {
	exitAllHandler = fn;
}

/** 置灰包装：setDisabled 在 1.14/1.15 都有，个别老版缺则跳过。 */
function disable(item: unknown, off: boolean): void {
	try {
		(item as { setDisabled?: (v: boolean) => void }).setDisabled?.(off);
	} catch {
		/* 老版 Obsidian 无 setDisabled */
	}
}

export function setupTitlebarWindowMenu(plugin: Plugin, initial: boolean): void {
	if (!Platform.isDesktopApp) return;
	// 只接管主窗口。Obsidian 1.15 的弹窗（设置页、打开到新窗口的标签页）也是
	// about:blank 渲染进程，但同样会加载插件；在此前版本里它们也就跟着注入了
	// no-drag 样式与 contextmenu 捕获监听，把弹窗自己的原生系统菜单一起吃掉了
	// （2026-11-29 用户实报）。主窗口地址恒为 app://obsidian.md/index.html，
	// 所有弹窗都是 about:blank——用地址精确区分，弹窗一律完全放手。
	if (!/^app:\/\/obsidian\.md\/index\.html(?:[?#]|$)/.test(location.href)) return;
	// 弹窗加载插件时地址栏可能还没从 index.html 切到 about:blank，单看 location
	// 会漏；Electron 的窗口 id 更可靠：主窗口第一个创建，恒为 1。
	if (currentWindow()?.id !== 1) return;

	// 整条顶栏空白区都改 no-drag。Obsidian 自身 CSS 里标签页本体、tab-list、
	// 按钮都已 no-drag；drag 只剩空白区容器/inner/spacer/titlebar 本身。
	// 注意：绝不能反过来把标签页强制成 drag——上一版那么做导致右键标签弹
	// Windows 原生菜单，右键空白弹自绘菜单，表现为「有时原生有时自绘」。
	const headerSel = '.titlebar, .workspace-tabs.mod-top .workspace-tab-header-container-inner, .workspace-tabs.mod-top .workspace-tab-header-container, .workspace-tab-header-spacer, .workspace-tabs.mod-top .workspace-tab-header-tab-list';
	// Obsidian 1.15 会把主文档的 <style> 节点**和 body class** 同步到弹窗
	// （设置页 / 新窗口标签页）；实测只有 <html> 上的自定义 data 属性不同步。
	// 所以样式用 html[data-myobsidian-titlebar] 限定主窗口，否则弹窗标题栏也
	// 被改成 no-drag，原生系统菜单跟着消失（2026-11-29 用户实报）。
	const scope = 'html[data-myobsidian-titlebar] ';
	const style = document.createElement('style');
	style.textContent = `${scope}${headerSel.replace(/,\s*/g, `, ${scope}`)} { -webkit-app-region: no-drag !important; }`;

	/** 交互元素（标签本体/按钮/输入）一律放行，走 Obsidian 自己的右键菜单。 */
	const interactiveSel = '.workspace-tab-header, button, .clickable-icon, .titlebar-button-container, input, select, textarea, [role="button"]';
	/** 是否落在「顶栏空白区」：titlebar 或标签栏容器里的非交互区域。 */
	const inBlank = (target: EventTarget | null): boolean => {
		if (!(target instanceof Element)) return false;
		if (target.closest(interactiveSel)) return false;
		return target.closest('.titlebar, .workspace-tabs.mod-top .workspace-tab-header-container') !== null;
	};

	// ---------------- 右键：自绘完整系统菜单 ----------------
	const onCtx = (ev: MouseEvent): void => {
		if (suppressContextMenuUntil > performance.now()) {
			suppressContextMenuUntil = 0;
			ev.preventDefault();
			ev.stopPropagation();
			return;
		}
		if (!inBlank(ev.target)) return; // 标签本体/按钮 → 原生菜单照旧
		ev.preventDefault();
		ev.stopPropagation();
		const win = currentWindow();
		if (!win) return;
		const maxed = win.isMaximized?.() ?? false;
		const minned = win.isMinimized?.() ?? false;
		const menu = new Menu();

		menu.addItem((item) => {
			item.setTitle('还原').setIcon('copy').onClick(() => {
				if (minned) {
					if (!nativeSetWindowState(win, 'restore')) win.restore?.();
				} else if (maxed) {
					if (!nativeSetWindowState(win, 'restore')) win.unmaximize?.();
				}
			});
			disable(item, !maxed && !minned);
		});
		menu.addItem((item) =>
			item.setTitle('移动').setIcon('move').onClick(() => beginMouseMode('move')),
		);
		menu.addItem((item) =>
			item.setTitle('大小').setIcon('maximize-2').onClick(() => beginMouseMode('size')),
		);
		menu.addItem((item) =>
			item.setTitle('最小化').setIcon('minimize').onClick(() => {
				if (!nativeWindowCommand(win, 'min')) win.minimize?.();
			}),
		);
		menu.addItem((item) => {
			item.setTitle('最大化').setIcon('maximize').onClick(() => {
				if (!nativeSetWindowState(win, 'max')) win.maximize?.();
			});
			disable(item, maxed);
		});
		menu.addSeparator();
		menu.addItem((item) =>
			item.setTitle('关闭 Obsidian 和内核').setIcon('power').onClick(() => exitAllHandler?.()),
		);
		menu.addItem((item) =>
			item.setTitle('关闭').setIcon('x').onClick(() => {
				if (!nativeWindowCommand(win, 'close')) window.close();
			}),
		);
		menu.showAtMouseEvent(ev);
	};

	// ---------------- 左键拖窗 / 菜单触发的移动·大小 ----------------
	let drag: { mx: number; my: number; b: BoundsLike } | null = null;
	/**
	 * 最大化窗口上的按下：先只记录起点，等鼠标真正移动超过阈值再还原窗口。
	 * Windows 的标题栏行为是「最大化时单击不动、拖动才还原并跟随鼠标」，若
	 * 按下就还原，一次普通点击也会把窗口缩回去。
	 */
	let pendingMaxDrag: { mx: number; my: number; b: BoundsLike } | null = null;
	/**
	 * 右键按住顶栏空白区再移动：不立即还原/移动，先过 4px 阈值，避免普通
	 * 右键单击（要弹自绘菜单）被当成拖窗。
	 */
	let rightDown: { mx: number; my: number; b: BoundsLike; maxed: boolean } | null = null;
	/** 右键拖窗后吞掉紧随其后的 contextmenu，避免拖完又弹菜单。 */
	let suppressContextMenuUntil = 0;
	/** 菜单「移动/大小」触发的跟随模式：鼠标移动即移动/缩放窗口，点击或 Esc 结束。 */
	let mouseMode: { mode: 'move' | 'size'; sx: number; sy: number; b: BoundsLike } | null = null;
	let pendingFrame = 0;
	/** 上一次真正 applyMove 的时间戳（ms），用于把事件驱动帧节流到约每帧一次。 */
	let lastFrameAt = 0;
	let lastMouse = { x: 0, y: 0 };
	/** 当前是否由原生 helper 移动窗口（Windows 下绕过鼠标捕获对 Electron IPC 的阻塞）。 */
	let nativeDrag = false;
	/** 最大化前窗口尺寸缓存：原生移动会改变 normal bounds，连续拖拽不能反复缩小。 */
	let normalBoundsCache: BoundsLike | null = null;
	/** 拖动判定阈值（CSS px），低于它视为点击，避免最大化窗口轻轻一碰就还原。 */
	const DRAG_THRESHOLD = 4;

	const endMouseMode = (): void => {
		mouseMode = null;
		document.body.removeClass('life-titlebar-mouse-mode');
	};

	const beginMouseMode = (mode: 'move' | 'size'): void => {
		const win = currentWindow();
		if (!win?.getBounds) {
			new Notice('当前窗口不支持该操作');
			return;
		}
		const b = win.getBounds();
		mouseMode = { mode, sx: lastMouse.x, sy: lastMouse.y, b: mode === 'move' ? moveBounds(win, b) : b };
		document.body.addClass('life-titlebar-mouse-mode');
		new Notice(mode === 'move' ? '移动窗口：移动鼠标，单击或 Esc 结束' : '缩放窗口：移动鼠标，单击或 Esc 结束');
	};

	const onDown = (ev: MouseEvent): void => {
		if (mouseMode) {
			ev.preventDefault();
			ev.stopPropagation();
			endMouseMode();
			return; // 结束键的那次按下不启动拖窗
		}
		if (!inBlank(ev.target)) return;
		nativeDrag = false;
		if (ev.button === 2) {
			// 右键按住空白区：先记录，等鼠标移动过阈值再还原/拖窗；原地松手
			// 不拦截 contextmenu，照常弹自绘菜单。
			// 必须和左键一样掐掉原生拖窗：titlebar-spacer 仍可能带 -webkit-app-region:drag，
			// 右键 mousedown 不拦会让 Chromium 进入原生拖拽/捕获，Electron 的 unmaximize
			// 在真实右键下就不生效（2026-12-01 主库实测：restore 已调用，窗口仍最大化）。
			ev.preventDefault();
			ev.stopPropagation();
			const win = currentWindow();
			if (!win?.getBounds) return;
			lastMouse = { x: ev.screenX, y: ev.screenY };
			rightDown = { mx: ev.screenX, my: ev.screenY, b: win.getBounds(), maxed: win.isMaximized?.() ?? false };
			lastFrameAt = 0;
			return;
		}
		if (ev.button !== 0) return;
		const win = currentWindow();
		if (!win?.getBounds) return;
		// 掐掉宿主/Chromium 可能同时发起的原生拖窗（no-drag 样式在部分布局
		// 下并不可靠），否则两路一起改 bounds 会让窗口尺寸漂移。
		ev.preventDefault();
		ev.stopPropagation();
		lastMouse = { x: ev.screenX, y: ev.screenY };
		lastFrameAt = 0;
		if (win.isMaximized?.()) {
			// 最大化时绝不能 return：顶栏已经被本插件强制 no-drag，原生拖动
			// 也被掐掉，直接 return 会让「点击标题栏拖动」完全无反应（2026-12-01
			// 用户实报）。这里改为等待移动阈值，移动后还原并接管拖动。
			drag = null;
			pendingMaxDrag = { mx: ev.screenX, my: ev.screenY, b: win.getBounds() };
			return;
		}
		pendingMaxDrag = null;
		const b = moveBounds(win, win.getBounds());
		drag = { mx: ev.screenX, my: ev.screenY, b };
	};

	/** 顶栏空白区双击：最大化 / 还原，和 Windows 系统菜单行为一致。 */
	const onDblClick = (ev: MouseEvent): void => {
		if (!inBlank(ev.target)) return; // 标签本体/按钮的双击交给 Obsidian
		ev.preventDefault();
		ev.stopPropagation();
		const win = currentWindow();
		if (!win) return;
		if (win.isMinimized?.()) {
			nativeSetWindowState(win, 'restore');
			win.restore?.();
			return;
		}
		const maxed = win.isMaximized?.() ?? false;
		if (nativeSetWindowState(win, maxed ? 'restore' : 'max')) return;
		if (maxed) win.unmaximize?.();
		else win.maximize?.();
	};

	/**
	 * 最大化窗口拖动：还原到最大化前的尺寸，并让鼠标仍落在标题栏相同的相对
	 * 横向位置；随后把这次移动交给常规 drag 流程。只有真正移动超过阈值才会
	 * 调用，单击不会触发。
	 */
	const restoreAndStartDrag = (win: ElectronWin): void => {
		const pending = pendingMaxDrag;
		if (!pending) return;
		const maxB = pending.b;
		const normal = normalBoundsCache ?? win.getNormalBounds?.();
		if (normal && normal.width > 0 && normal.height > 0) {
			normalBoundsCache = { x: normal.x, y: normal.y, width: normal.width, height: normal.height };
		}
		const width = Math.min(maxB.width, normal && normal.width > 0 ? normal.width : Math.round(maxB.width * 0.8));
		const height = Math.min(maxB.height, normal && normal.height > 0 ? normal.height : Math.round(maxB.height * 0.8));
		const ratio = maxB.width > 0 ? Math.min(1, Math.max(0, (pending.mx - maxB.x) / maxB.width)) : 0.5;
		// 纵向：和 Windows 一样让标题栏留在鼠标下（鼠标到窗口顶边的距离不变），
		// 而不是回到最大化前的 normal.y——否则 normal.y 离鼠标很远时，还原后窗口
		// 顶边会“跳”离鼠标（2026-12-01 实证：鼠标在 y≈60，normal.y=280，窗口直接
		// 弹到 280，拖动时标题栏不在光标下）。最大化的 bounds 带几像素不可见阴影
		// （y 常见 -7），可见顶边是 max(0, maxB.y)，鼠标到可见顶边的距离就是还原后
		// 鼠标应在标题栏内的偏移；再钳制不小于 0，避免顶出屏幕。
		const visibleTop = Math.max(0, maxB.y);
		const offsetInBar = Math.min(Math.max(0, pending.my - visibleTop), Math.min(32, height - 1));
		const placed: BoundsLike = {
			x: Math.round(pending.mx - width * ratio),
			y: Math.max(0, Math.round(pending.my - offsetInBar)),
			width,
			height,
		};
		if (startNativeWindowDrag(win, placed)) {
			// Windows 原生旁路：按住鼠标时 Electron 的 unmaximize/setBounds 会被
			// 鼠标捕获阻塞，助手进程直接 SetWindowPos 才能逐帧看到窗口移动。
			nativeDrag = true;
			pendingMaxDrag = null;
			drag = { mx: pending.mx, my: pending.my, b: placed };
			return;
		}
		win.unmaximize?.();
		const b = moveBounds(win, placed);
		win.setBounds?.({ x: b.x, y: b.y, width: b.width, height: b.height });
		pendingMaxDrag = null;
		// 仍然以按下点为拖拽原点：还原动作本身已经把窗口摆到鼠标下，后续帧
		// 继续按「当前鼠标 - 按下点」跟手，快速甩动也不会丢掉位移。
		drag = { mx: pending.mx, my: pending.my, b };
	};

	/** 每帧只做一次 IPC；用最新鼠标位置而非触发 scheduling 的那次事件，避免滞后一帧。 */
	const applyMove = (): void => {
		const win = currentWindow();
		if (!win) return;
		if (pendingMaxDrag && !drag) {
			const dx = lastMouse.x - pendingMaxDrag.mx;
			const dy = lastMouse.y - pendingMaxDrag.my;
			if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
			restoreAndStartDrag(win);
			return;
		}
		if (rightDown && !drag) {
			const dx = lastMouse.x - rightDown.mx;
			const dy = lastMouse.y - rightDown.my;
			if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
			if (rightDown.maxed) {
				pendingMaxDrag = { mx: rightDown.mx, my: rightDown.my, b: rightDown.b };
				rightDown = null;
				restoreAndStartDrag(win);
			} else {
				const b = moveBounds(win, rightDown.b);
				drag = { mx: rightDown.mx, my: rightDown.my, b };
				rightDown = null;
			}
			suppressContextMenuUntil = performance.now() + 500;
			return;
		}
		if (mouseMode) {
			const dx = lastMouse.x - mouseMode.sx;
			const dy = lastMouse.y - mouseMode.sy;
			const b = mouseMode.b;
			if (mouseMode.mode === 'move') {
				if (nativeMoverReady && win.id === 1) {
					moveNativeWindowDrag({ x: b.x + dx, y: b.y + dy, width: b.width, height: b.height });
				} else {
					moveWindow(win, b.x + dx, b.y + dy, b);
				}
			} else {
				const target = {
					x: b.x, y: b.y,
					width: Math.max(400, b.width + dx),
					height: Math.max(300, b.height + dy),
				};
				if (nativeMoverReady && win.id === 1) nativeResizeWindow(target);
				else win.setBounds?.(target);
			}
			return;
		}
		if (!drag) return;
		const dx = lastMouse.x - drag.mx;
		const dy = lastMouse.y - drag.my;
		// 普通点击（尤其双击的第一下）不能启动原生拖窗：否则 onUp 会排一次
		// setBounds，双击刚 maximize 后又被这次旧 bounds 还原，表现为“双击没反应”。
		if (!nativeDrag) {
			if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
			if (startNativeWindowDrag(win, drag.b)) nativeDrag = true;
		}
		if (nativeDrag) {
			moveNativeWindowDrag({
				x: drag.b.x + dx,
				y: drag.b.y + dy,
				width: drag.b.width,
				height: drag.b.height,
			});
			return;
		}
		if (win.isMaximized?.()) {
			// Electron 的 unmaximize 在右键按住时可能晚一拍才生效；此时 setBounds 会被
			// Windows 忽略。每帧重试 unmaximize，状态一变下一帧立刻接管，避免窗口
			// 停在最大化、直到松手才跳一下（2026-12-01 真实右键实测）。
			win.unmaximize?.();
			return;
		}
		if (dx === 0 && dy === 0) return;
		moveWindow(win, drag.b.x + dx, drag.b.y + dy, drag.b);
	};

	// 一个 mousemove 监听同时负责追踪最新坐标和驱动拖动。拖动帧直接在事件里同步执行：
	// requestAnimationFrame 在窗口不可见（被遮挡/最小化/另一台显示器之外）时会被 Chromium
	// 挂起，只靠 rAF 会让拖动在 mouseup 前完全不动（2026-12-01 测试实例在别的虚拟桌面实证）。
	// setBounds 本身每帧最多一次 IPC，这里用时间戳节流到每帧（~16ms）一次，兼顾流畅与不堆积。
	const onMove = (ev: MouseEvent): void => {
		lastMouse = { x: ev.screenX, y: ev.screenY };
		if (!drag && !mouseMode && !pendingMaxDrag && !rightDown) return;
		const now = performance.now();
		if (now - lastFrameAt < 16) {
			// 本帧已更新过：留给 rAF 兜底，可见窗口里仍按显示刷新率走。
			if (!pendingFrame) {
				pendingFrame = window.requestAnimationFrame(() => {
					pendingFrame = 0;
					applyMove();
				});
			}
			return;
		}
		if (pendingFrame) {
			window.cancelAnimationFrame(pendingFrame);
			pendingFrame = 0;
		}
		lastFrameAt = now;
		applyMove();
	};

	const onUp = (): void => {
		if (pendingFrame) {
			window.cancelAnimationFrame(pendingFrame);
			pendingFrame = 0;
		}
		// mouseup 早于 rAF、或这一帧刚完成「最大化还原」时，drag 可能已经建立
		// 但最新位移还没落地；只要还有拖拽状态就补一次最终帧。
		if (drag || mouseMode || pendingMaxDrag || rightDown) {
			applyMove();
			// 第一次 applyMove 可能刚把 pendingMaxDrag/rightDown 转成 drag 并
			// return（还原窗口本身），再补一次把最终位移落地。
			if (drag && !pendingMaxDrag && !rightDown) applyMove();
		}
		if (nativeDrag && drag) {
			const dx = lastMouse.x - drag.mx;
			const dy = lastMouse.y - drag.my;
			const target = {
				x: drag.b.x + dx,
				y: drag.b.y + dy,
				width: drag.b.width,
				height: drag.b.height,
			};
			// 以 drag.b（最大化前缓存的 normal bounds）为准，避免 getBounds 在
			// 原生 SetWindowPos 后每轮少 1~14px 造成连续拖拽窗口越来越小。
			// helper 的 move 使用 SWP_NOSIZE，只移动不改尺寸；松手也不再调
			// Electron setBounds，否则又会多出 1px 的“松手放大”。
			moveNativeWindowDrag(target); // helper 先把最终位置落到原生窗口
		}
		nativeDrag = false;
		drag = null;
		pendingMaxDrag = null;
		rightDown = null;
	};

	const onKey = (ev: KeyboardEvent): void => {
		if (ev.key === 'Escape' && mouseMode) {
			ev.preventDefault();
			endMouseMode();
		}
	};

	let applied = false;
	const apply = (on: boolean): void => {
		if (on === applied) return;
		applied = on;
		if (on) {
			// 预热原生窗口移动助手（仅 Windows；隐藏进程，不闪窗），避免第一次
			// 按住拖动时才启动 PowerShell 造成迟滞。
			ensureNativeMover();
			// 启动时标定尺寸偏移，避免第一次拖动时多做两次 setBounds 卡顿。
			const win = currentWindow();
			if (win?.getBounds && !win.isMaximized?.()) {
				const b = win.getBounds();
				if (b.width > 0 && b.height > 0) moveBounds(win, b);
			}
			document.documentElement.setAttribute('data-myobsidian-titlebar', '1');
			document.head.appendChild(style);
			document.addEventListener('contextmenu', onCtx, true);
			document.addEventListener('mousedown', onDown, true);
			document.addEventListener('dblclick', onDblClick, true);
			document.addEventListener('mousemove', onMove, true);
			document.addEventListener('mouseup', onUp, true);
			document.addEventListener('keydown', onKey, true);
		} else {
			style.remove();
			document.documentElement.removeAttribute('data-myobsidian-titlebar');
			endMouseMode();
			drag = null;
			pendingMaxDrag = null;
			rightDown = null;
			nativeDrag = false;
			normalBoundsCache = null;
			suppressContextMenuUntil = 0;
			lastFrameAt = 0;
			stopNativeMover();
			document.removeEventListener('contextmenu', onCtx, true);
			document.removeEventListener('mousedown', onDown, true);
			document.removeEventListener('dblclick', onDblClick, true);
			document.removeEventListener('mousemove', onMove, true);
			document.removeEventListener('mouseup', onUp, true);
			document.removeEventListener('keydown', onKey, true);
		}
	};
	apply(initial);
	applyTakeover = apply;
	plugin.register(() => {
		apply(false);
		applyTakeover = null;
	});
}
