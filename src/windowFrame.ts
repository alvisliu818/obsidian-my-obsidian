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
 *    + 「关闭 Obsidian 和内核」；左键拖窗（最大化时拖拽会先还原再跟手，
 *    标签铺满顶栏时按标签标题也可拖，单击仍切换标签）、
 *    空白区双击最大化/还原、菜单移动缩放自实现。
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
	/** Electron 的「最大化前窗口位置」，用于最大化状态直接拖拽还原。 */
	getNormalBounds?: () => BoundsLike;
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
	/** 主区顶部的标签本体；侧栏标签不在其内，避免拖侧栏标签把窗口拖走。 */
	const tabHeaderSel = '.workspace-split.mod-root .workspace-tabs.mod-top .workspace-tab-header';
	/** 标签上的关闭/图标/按钮仍归 Obsidian，不能拿来拖窗。 */
	const tabControlSel = 'button, .clickable-icon, .workspace-tab-header-inner-close-button, .workspace-tab-header-inner-icon';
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
	/**
	 * 最大化窗口上的按下：先只记录起点，等鼠标真正移动超过阈值再还原窗口。
	 * Windows 的标题栏行为是「最大化时单击不动、拖动才还原并跟随鼠标」，若
	 * 按下就还原，一次普通点击也会把窗口缩回去。
	 */
	let pendingMaxDrag: { mx: number; my: number; b: BoundsLike } | null = null;
	/**
	 * 最大化时按在标签本体上：Obsidian 的标签铺满顶栏、没有空白区可拖，用户
	 * 实际会按「窗口标题」（标签标题）拖窗。记录标签并在松手时补一次 click，
	 * 单击仍能切换标签；只有真正拖动才走窗口还原，不抢标签点击。
	 */
	let pendingTabClick: { header: HTMLElement; mx: number; my: number; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean } | null = null;
	/** 标签上拖窗后抑制紧随 mouseup 的浏览器 click，避免松手又切一次标签。 */
	let suppressTabClick = false;
	/** 菜单「移动/大小」触发的跟随模式：鼠标移动即移动/缩放窗口，点击或 Esc 结束。 */
	let mouseMode: { mode: 'move' | 'size'; sx: number; sy: number; b: BoundsLike } | null = null;
	let pendingFrame = 0;
	let lastMouse = { x: 0, y: 0 };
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
		// 新的一次按下代表上一次点击/拖动已经结束；清掉可能因鼠标在窗外松开
		// 而残留的 pending，否则下一次在关闭按钮上松手会误补发旧标签 click。
		drag = null;
		pendingMaxDrag = null;
		pendingTabClick = null;
		if (mouseMode) {
			ev.preventDefault();
			ev.stopPropagation();
			endMouseMode();
			return; // 结束键的那次按下不启动拖窗
		}
		if (ev.button !== 0) return;
		const win = currentWindow();
		if (!win?.getBounds) return;
		const target = ev.target instanceof Element ? ev.target : null;
		// 最大化时标签铺满顶栏，不存在可拖的空白区；按在标签标题上也要能拖窗。
		// 先不惊动 Obsidian，松手未发生位移时补发一次 click，标签点击不丢。
		const tabHeader = target?.closest<HTMLElement>(tabHeaderSel);
		if (tabHeader && target && !target.closest(tabControlSel) && win.isMaximized?.()) {
			ev.preventDefault();
			ev.stopImmediatePropagation();
			lastMouse = { x: ev.screenX, y: ev.screenY };
			drag = null;
			pendingTabClick = {
				header: tabHeader,
				mx: ev.screenX,
				my: ev.screenY,
				ctrlKey: ev.ctrlKey,
				shiftKey: ev.shiftKey,
				altKey: ev.altKey,
				metaKey: ev.metaKey,
			};
			pendingMaxDrag = { mx: ev.screenX, my: ev.screenY, b: win.getBounds() };
			return;
		}
		if (!inBlank(ev.target)) return;
		// 掐掉宿主/Chromium 可能同时发起的原生拖窗（no-drag 样式在部分布局
		// 下并不可靠），否则两路一起改 bounds 会让窗口尺寸漂移。
		ev.preventDefault();
		ev.stopPropagation();
		lastMouse = { x: ev.screenX, y: ev.screenY };
		pendingTabClick = null;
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
			win.restore?.();
			return;
		}
		if (win.isMaximized?.()) win.unmaximize?.();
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
		const normal = win.getNormalBounds?.();
		const width = Math.min(maxB.width, normal && normal.width > 0 ? normal.width : Math.round(maxB.width * 0.8));
		const height = Math.min(maxB.height, normal && normal.height > 0 ? normal.height : Math.round(maxB.height * 0.8));
		const ratio = maxB.width > 0 ? Math.min(1, Math.max(0, (pending.mx - maxB.x) / maxB.width)) : 0.5;
		// 纵向回到最大化前的顶部位置：Windows 最大化边框会带几条像素的不可见
		// 阴影（getBounds 常见 -7/-8），直接用鼠标 screenY 反推会把还原后的
		// 窗口顶到屏幕外；有 normal 就信 normal。
		const fallbackY = pending.my - Math.min(Math.max(0, pending.my - maxB.y), Math.min(32, height - 1));
		const placed: BoundsLike = {
			x: Math.round(pending.mx - width * ratio),
			y: Math.round(normal && Number.isFinite(normal.y) ? normal.y : fallbackY),
			width,
			height,
		};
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
		if (!drag && !mouseMode && !pendingMaxDrag) return;
		if (pendingFrame) return; // 中间事件已被 lastMouse 记录，下一帧用最新的
		pendingFrame = window.requestAnimationFrame(() => {
			pendingFrame = 0;
			applyMove();
		});
	};

	const onUp = (): void => {
		const tabClick = pendingTabClick;
		if (pendingFrame) {
			window.cancelAnimationFrame(pendingFrame);
			pendingFrame = 0;
		}
		// mouseup 早于 rAF、或这一帧刚完成「最大化还原」时，drag 可能已经建立
		// 但最新位移还没落地；只要还有拖拽状态就补一次最终帧。
		if (drag || mouseMode || pendingMaxDrag) applyMove();
		// 标签被拿来拖窗后，浏览器仍可能在 mouseup 后补一个 click，必须吞掉；
		// 没有拖动则补发原 click，保持标签单击切换/修饰键点击语义。
		if (tabClick) {
			if (drag) {
				suppressTabClick = true;
				window.setTimeout(() => {
					suppressTabClick = false;
				}, 0);
			} else {
				tabClick.header.dispatchEvent(
					new MouseEvent('click', {
						bubbles: true,
						cancelable: true,
						composed: true,
						button: 0,
						buttons: 0,
						detail: 1,
						ctrlKey: tabClick.ctrlKey,
						shiftKey: tabClick.shiftKey,
						altKey: tabClick.altKey,
						metaKey: tabClick.metaKey,
						view: window,
					}),
				);
			}
		}
		drag = null;
		pendingMaxDrag = null;
		pendingTabClick = null;
	};

	/** 标签拖窗后吞掉浏览器补发的 click，避免松手时又切标签。 */
	const onClickCapture = (ev: MouseEvent): void => {
		if (!suppressTabClick) return;
		suppressTabClick = false;
		ev.preventDefault();
		ev.stopImmediatePropagation();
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
			document.addEventListener('click', onClickCapture, true);
			document.addEventListener('keydown', onKey, true);
		} else {
			style.remove();
			document.documentElement.removeAttribute('data-myobsidian-titlebar');
			endMouseMode();
			drag = null;
			pendingMaxDrag = null;
			pendingTabClick = null;
			suppressTabClick = false;
			document.removeEventListener('contextmenu', onCtx, true);
			document.removeEventListener('mousedown', onDown, true);
			document.removeEventListener('dblclick', onDblClick, true);
			document.removeEventListener('mousemove', onMove, true);
			document.removeEventListener('mouseup', onUp, true);
			document.removeEventListener('click', onClickCapture, true);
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
