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
 *    + 「关闭 Obsidian 和内核」；左键拖窗、空白区双击最大化/还原、菜单移动缩放自实现。
 *  - 关（false/缺省）→ 样式与监听器全部撤除，恢复原生 drag 行为，零代码。
 */
import { Menu, Notice, Platform, type Plugin } from 'obsidian';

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
				if (minned) win.restore?.();
				else if (maxed) win.unmaximize?.();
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
			item.setTitle('最小化').setIcon('minimize').onClick(() => win.minimize?.()),
		);
		menu.addItem((item) => {
			item.setTitle('最大化').setIcon('maximize').onClick(() => win.maximize?.());
			disable(item, maxed);
		});
		menu.addSeparator();
		menu.addItem((item) =>
			item.setTitle('关闭 Obsidian 和内核').setIcon('power').onClick(() => exitAllHandler?.()),
		);
		menu.addItem((item) =>
			item.setTitle('关闭').setIcon('x').onClick(() => window.close()),
		);
		menu.showAtMouseEvent(ev);
	};

	// ---------------- 左键拖窗 / 菜单触发的移动·大小 ----------------
	let drag: { mx: number; my: number; b: BoundsLike } | null = null;
	/** 菜单「移动/大小」触发的跟随模式：鼠标移动即移动/缩放窗口，点击或 Esc 结束。 */
	let mouseMode: { mode: 'move' | 'size'; sx: number; sy: number; b: BoundsLike } | null = null;
	let pendingFrame = 0;
	let lastMouse = { x: 0, y: 0 };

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
		if (!inBlank(ev.target) || ev.button !== 0) return;
		const win = currentWindow();
		if (!win?.getBounds || win.isMaximized?.()) return;
		// 掐掉宿主/Chromium 可能同时发起的原生拖窗（no-drag 样式在部分布局
		// 下并不可靠），否则两路一起改 bounds 会让窗口尺寸漂移。
		ev.preventDefault();
		ev.stopPropagation();
		lastMouse = { x: ev.screenX, y: ev.screenY };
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
			win.restore?.();
			return;
		}
		if (win.isMaximized?.()) win.unmaximize?.();
		else win.maximize?.();
	};

	/** 每帧只做一次 IPC；用最新鼠标位置而非触发 scheduling 的那次事件，避免滞后一帧。 */
	const applyMove = (): void => {
		const win = currentWindow();
		if (!win) return;
		if (mouseMode) {
			const dx = lastMouse.x - mouseMode.sx;
			const dy = lastMouse.y - mouseMode.sy;
			const b = mouseMode.b;
			if (mouseMode.mode === 'move') {
				moveWindow(win, b.x + dx, b.y + dy, b);
			} else {
				win.setBounds?.({
					x: b.x, y: b.y,
					width: Math.max(400, b.width + dx),
					height: Math.max(300, b.height + dy),
				});
			}
			return;
		}
		if (!drag) return;
		const dx = lastMouse.x - drag.mx;
		const dy = lastMouse.y - drag.my;
		if (dx === 0 && dy === 0) return;
		moveWindow(win, drag.b.x + dx, drag.b.y + dy, drag.b);
	};

	// 一个 mousemove 监听同时负责追踪最新坐标和驱动 rAF（原来分两个监听）。
	const onMove = (ev: MouseEvent): void => {
		lastMouse = { x: ev.screenX, y: ev.screenY };
		if (!drag && !mouseMode) return;
		if (pendingFrame) return; // 中间事件已被 lastMouse 记录，下一帧用最新的
		pendingFrame = window.requestAnimationFrame(() => {
			pendingFrame = 0;
			applyMove();
		});
	};

	const onUp = (): void => {
		if (pendingFrame) {
			window.cancelAnimationFrame(pendingFrame);
			pendingFrame = 0;
			// mouseup 早于 rAF 时补上最后一帧，避免末尾位移丢失。
			applyMove();
		}
		drag = null;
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
