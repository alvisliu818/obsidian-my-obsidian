/**
 * 菜单跟随鼠标滚动 + 侧栏图标点击保位（宿主级）。
 *
 * 两套原生行为各自独立：
 *  - 右键菜单：Obsidian 在 `Menu.showAtPosition` 里给 `.menu-scroll` 注册
 *    mousemove（光标 Y → scrollTop），并在选中菜单项时 scrollIntoView。
 *    `menuFollowMouseScroll` 控制是否保留这套跟随。
 *  - 侧栏：点击左右侧栏顶部的标签或 Ribbon 图标时，Obsidian 可能把点中的
 *    元素滚进可视区；Ribbon 图标列表的滚动位置会被带到顶部。这里在
 *    pointerdown/keydown 时记录标签栏与 Ribbon 图标列表的位置，并在点击后的
 *    短窗口内监听 scroll 同步拉回，避免原生滚动造成「先跳后回」的抖动。
 *    `sidebarClickKeepScroll` 默认开，滚轮始终可用。
 *
 * 2026-12-04 用户澄清：不要「Ribbon 跟随光标自动滚动」这个开关，要的是
 * 点击图标时列表不要自己滚到最前面；因此 Ribbon 的 mousemove 跟随已移除，
 * 只保留点击保位。菜单跟随仍由独立开关控制。
 *
 * 2026-12-06 用户重新要求「添加 Ribbon 跟随鼠标滚动开关」：恢复独立开关
 * `ribbonFollowMouseScroll`，默认关闭；开启后左右 Ribbon 图标列表跟随光标，
 * 与「点击侧栏图标不自动滚动」互不影响。
 *
 * 移动端菜单是底部抽屉、没有 hover；侧栏也是抽屉，保持原生不动。
 */
import { Menu } from "obsidian";

type ItemLike = { dom?: HTMLElement; submenu?: Menu };
type MenuInternals = {
	dom?: HTMLElement;
	scrollEl?: HTMLElement;
	items?: ItemLike[];
};

const SCROLLBAR_STYLE_ID = "lgp-menu-scrollbar-hide";
const SCROLLBAR_CLASS = "lgp-menu-wheel-scroll";
const RIBBON_INNER_SCROLL_SELECTOR = ".side-dock-actions, .side-dock-settings";
const RIBBON_FOLLOW_ATTR = "data-myobsidian-ribbon-follow";
const SIDEBAR_TAB_SCROLL_SELECTOR =
	".workspace-split.mod-left-split .workspace-tab-header-container-inner, " +
	".workspace-split.mod-right-split .workspace-tab-header-container-inner";
const SIDEBAR_TAB_FALLBACK_SELECTOR =
	".workspace-split.mod-left-split .workspace-tab-header-container, " +
	".workspace-split.mod-right-split .workspace-tab-header-container";
// 左右侧栏顶部的标签图标 + 左右 Ribbon 图标；点击时都保持各自的滚动位置。
const SIDEBAR_CLICK_TARGET_SELECTOR = [
	".workspace-split.mod-left-split .workspace-tab-header",
	".workspace-split.mod-right-split .workspace-tab-header",
	".workspace-ribbon .side-dock-ribbon-action",
].join(", ");

interface MenuStyleSnapshot {
	overflowY: string;
	maxHeight: string;
	overscrollBehavior: string;
	scrollbarWidth: string;
}

interface MenuScrollState {
	scrollEl: HTMLElement;
	originalAddEventListener: HTMLElement["addEventListener"];
	originalStyle: MenuStyleSnapshot;
	disabled: boolean;
}

interface SidebarScrollPosition {
	el: HTMLElement;
	key: string;
	top: number;
	left: number;
	/** Ribbon 列表才冻结 scrollTop；标签栏保留原生拖拽/自动滚动能力。 */
	freeze: boolean;
}

let menuFollowMouseScroll = false;
let ribbonFollowMouseScroll = false;
let sidebarClickKeepScroll = true;
let sidebarClickGuardInstalled = false;
let sidebarClickToken = 0;
interface SidebarClickGuard {
	token: number;
	snapshot: SidebarScrollPosition[];
	cleanup: () => void;
}
let sidebarClickGuard: SidebarClickGuard | null = null;
let menuControllerInstalled = false;
let menuControllerProto:
	| {
			showAtPosition: (this: Menu, position: unknown, doc?: Document) => unknown;
	  }
	| null = null;
let menuControllerOriginal:
	| ((this: Menu, position: unknown, doc?: Document) => unknown)
	| null = null;
let menuControllerWrapper:
	| ((this: Menu, position: unknown, doc?: Document) => unknown)
	| null = null;

const menuStates = new WeakMap<Menu, MenuScrollState>();
const itemOriginalScrollIntoView = new WeakMap<HTMLElement, HTMLElement["scrollIntoView"]>();
const attachedRibbonScrollers = new Set<HTMLElement>();
const ribbonFollowHandlers = new WeakMap<HTMLElement, EventListener>();

function isMobile(): boolean {
	return typeof document !== "undefined" && document.body?.classList.contains("is-mobile");
}

function ensureScrollbarHidden(): void {
	if (typeof document === "undefined") return;
	if (document.getElementById(SCROLLBAR_STYLE_ID)) return;
	const style = document.createElement("style");
	style.id = SCROLLBAR_STYLE_ID;
	style.textContent =
		`.${SCROLLBAR_CLASS} .menu-scroll{scrollbar-width:none;}` +
		`.${SCROLLBAR_CLASS} .menu-scroll::-webkit-scrollbar{display:none;width:0;height:0;}`;
	document.head.appendChild(style);
}

function styleSnapshot(el: HTMLElement): MenuStyleSnapshot {
	return {
		overflowY: el.style.overflowY,
		maxHeight: el.style.maxHeight,
		overscrollBehavior: el.style.overscrollBehavior,
		scrollbarWidth: el.style.scrollbarWidth,
	};
}

function restoreStyles(el: HTMLElement, snapshot: MenuStyleSnapshot): void {
	el.style.overflowY = snapshot.overflowY || "";
	el.style.maxHeight = snapshot.maxHeight || "";
	el.style.overscrollBehavior = snapshot.overscrollBehavior || "";
	el.style.scrollbarWidth = snapshot.scrollbarWidth || "";
}

function neutralizeItemScrollIntoView(menu: Menu): void {
	const internals = menu as unknown as MenuInternals;
	for (const item of internals.items ?? []) {
		const dom = item.dom;
		if (dom) {
			if (!itemOriginalScrollIntoView.has(dom)) {
				itemOriginalScrollIntoView.set(dom, dom.scrollIntoView);
			}
			dom.scrollIntoView = () => undefined;
		}
		if (item.submenu) neutralizeItemScrollIntoView(item.submenu);
	}
}

function restoreItemScrollIntoView(menu: Menu): void {
	const internals = menu as unknown as MenuInternals;
	for (const item of internals.items ?? []) {
		const dom = item.dom;
		if (dom) {
			const original = itemOriginalScrollIntoView.get(dom);
			if (original) {
				dom.scrollIntoView = original;
				itemOriginalScrollIntoView.delete(dom);
			}
		}
		if (item.submenu) restoreItemScrollIntoView(item.submenu);
	}
}

function menuStateOf(menu: Menu): MenuScrollState | null {
	const scroll = (menu as unknown as MenuInternals).scrollEl;
	if (!scroll) return null;
	let state = menuStates.get(menu);
	if (!state) {
		state = {
			scrollEl: scroll,
			originalAddEventListener: scroll.addEventListener,
			originalStyle: styleSnapshot(scroll),
			disabled: false,
		};
		menuStates.set(menu, state);
	}
	return state;
}

/**
 * 关闭菜单跟随：吞掉 Obsidian 在 showAtPosition 里注册的 mousemove，
 * 放开纵向滚动（默认 overflow:hidden 滚轮滚不动），隐藏滚动条，
 * 并让菜单项悬停选中不再 scrollIntoView。
 */
export function disableMenuHoverAutoScroll(menu: Menu): void {
	if (isMobile()) return;
	const internals = menu as unknown as MenuInternals;
	const state = menuStateOf(menu);
	if (state && !state.disabled) {
		state.disabled = true;
		const nativeAdd = state.originalAddEventListener;
		state.scrollEl.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
			if (type === "mousemove") return;
			(nativeAdd as unknown as (t: string, l: unknown, o?: unknown) => void).call(
				state.scrollEl,
				type,
				listener,
				options,
			);
		}) as HTMLElement["addEventListener"];
		state.scrollEl.style.overflowY = "auto";
		state.scrollEl.style.maxHeight = "calc(100vh - 16px)";
		state.scrollEl.style.overscrollBehavior = "contain";
		state.scrollEl.style.scrollbarWidth = "none";
		internals.dom?.classList.add(SCROLLBAR_CLASS);
		ensureScrollbarHidden();
	}
	neutralizeItemScrollIntoView(menu);
}

/**
 * 恢复菜单跟随（开关从关切到开，或同一个 Menu 实例再次弹出时）：
 * 还原 addEventListener / 内联样式 / 菜单项 scrollIntoView，让下一次
 * showAtPosition 能重新注册 Obsidian 原生的 mousemove。
 */
export function enableMenuHoverAutoScroll(menu: Menu): void {
	const state = menuStates.get(menu);
	if (state?.disabled) {
		state.scrollEl.addEventListener = state.originalAddEventListener;
		restoreStyles(state.scrollEl, state.originalStyle);
		(state.scrollEl as unknown as { scrollTop: number }).scrollTop = 0;
		const internals = menu as unknown as MenuInternals;
		internals.dom?.classList.remove(SCROLLBAR_CLASS);
		state.disabled = false;
	}
	restoreItemScrollIntoView(menu);
}

/** 左右侧栏标签栏的滚动容器（不含 Ribbon 图标列表）。 */
function sidebarScrollers(): HTMLElement[] {
	const result: HTMLElement[] = [];
	const seen = new Set<HTMLElement>();
	const add = (el: HTMLElement | null): void => {
		if (el && !seen.has(el)) {
			seen.add(el);
			result.push(el);
		}
	};
	for (const el of Array.from(document.querySelectorAll<HTMLElement>(SIDEBAR_TAB_SCROLL_SELECTOR))) add(el);
	// 个别主题会省掉 inner 层；退回到标签栏外框，至少保住它的横向位置。
	for (const container of Array.from(document.querySelectorAll<HTMLElement>(SIDEBAR_TAB_FALLBACK_SELECTOR))) {
		if (!container.querySelector(".workspace-tab-header-container-inner")) add(container);
	}
	return result;
}

/** Ribbon 图标列表的真实滚动容器（左右两侧；主题省掉内层时退回 Ribbon 本身）。 */
function ribbonScrollers(): HTMLElement[] {
	const result: HTMLElement[] = [];
	const seen = new Set<HTMLElement>();
	const add = (el: HTMLElement | null): void => {
		if (el && !seen.has(el)) {
			seen.add(el);
			result.push(el);
		}
	};
	for (const ribbon of Array.from(document.querySelectorAll<HTMLElement>(".workspace-ribbon"))) {
		const inner = Array.from(ribbon.querySelectorAll<HTMLElement>(RIBBON_INNER_SCROLL_SELECTOR));
		if (inner.length > 0) {
			for (const el of inner) add(el);
		} else {
			add(ribbon);
		}
	}
	return result;
}

function ribbonFollowHandler(ev: MouseEvent): void {
	if (!ribbonFollowMouseScroll || isMobile()) return;
	const el = ev.currentTarget as HTMLElement | null;
	if (!el || !el.isConnected) return;
	const clientHeight = el.clientHeight;
	const scrollHeight = el.scrollHeight;
	if (scrollHeight <= clientHeight || clientHeight <= 60) return;
	const rect = el.getBoundingClientRect();
	const proportion = (ev.clientY - rect.top - 30) / (clientHeight - 60);
	const clamped = Math.max(0, Math.min(1, proportion));
	el.scrollTop = (scrollHeight - clientHeight) * clamped;
}

function attachRibbonScroller(el: HTMLElement): void {
	if (attachedRibbonScrollers.has(el)) return;
	const handler = ribbonFollowHandler as EventListener;
	el.addEventListener("mousemove", handler, { passive: true });
	el.setAttribute(RIBBON_FOLLOW_ATTR, "1");
	attachedRibbonScrollers.add(el);
	ribbonFollowHandlers.set(el, handler);
}

function detachRibbonScroller(el: HTMLElement): void {
	const handler = ribbonFollowHandlers.get(el);
	if (handler) el.removeEventListener("mousemove", handler);
	el.removeAttribute(RIBBON_FOLLOW_ATTR);
	ribbonFollowHandlers.delete(el);
	attachedRibbonScrollers.delete(el);
}

/**
 * 重新扫描左右 Ribbon 的真实滚动容器并挂/摘 mousemove。
 * 布局变化（侧栏重建、折叠展开）后调用；幂等。
 */
export function refreshRibbonScrollFollow(): void {
	if (typeof document === "undefined") return;
	const shouldFollow = ribbonFollowMouseScroll && !isMobile();
	const scrollers = ribbonScrollers();
	if (shouldFollow) {
		for (const el of scrollers) attachRibbonScroller(el);
	} else {
		for (const el of Array.from(attachedRibbonScrollers)) detachRibbonScroller(el);
	}
	for (const el of Array.from(attachedRibbonScrollers)) {
		if (!el.isConnected) detachRibbonScroller(el);
	}
}

/** 容器被重建时，用稳定 key 找回同一位置的滚动容器，避免按序号误写别的列表。 */
function scrollerKey(el: HTMLElement): string {
	const ribbon = el.closest(".workspace-ribbon");
	if (ribbon) {
		const side = ribbon.classList.contains("mod-secondary") ? "right" : "left";
		const part = el.classList.contains("side-dock-settings")
			? "settings"
			: el.classList.contains("side-dock-actions")
				? "actions"
				: "outer";
		return `ribbon:${side}:${part}`;
	}
	const split = el.closest(".workspace-split");
	const side = split?.classList.contains("mod-right-split") ? "right" : "left";
	const part = el.classList.contains("workspace-tab-header-container-inner") ? "inner" : "outer";
	return `tab:${side}:${part}`;
}

/** 点击保位要覆盖的全部滚动容器：标签栏 + Ribbon 图标列表。 */
function clickKeepScrollers(): HTMLElement[] {
	const result = sidebarScrollers();
	const seen = new Set(result);
	for (const el of ribbonScrollers()) {
		if (!seen.has(el)) {
			seen.add(el);
			result.push(el);
		}
	}
	return result;
}

function isSidebarClickTarget(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false;
	// 关闭标签 / 新建标签不是「点图标切换」，让原生行为照旧。
	if (target.closest(".workspace-tab-header-inner-close-button, .workspace-tab-header-close-button, .workspace-tab-header-new-tab")) {
		return false;
	}
	return target.closest(SIDEBAR_CLICK_TARGET_SELECTOR) !== null;
}

function snapshotSidebarScroll(): SidebarScrollPosition[] {
	const ribbonSet = new Set(ribbonScrollers());
	return clickKeepScrollers().map((el) => ({
		el,
		key: scrollerKey(el),
		top: el.scrollTop,
		left: el.scrollLeft,
		freeze: ribbonSet.has(el),
	}));
}

function restoreSidebarScroll(snapshot: SidebarScrollPosition[]): void {
	if (!sidebarClickKeepScroll || isMobile()) return;
	const current = clickKeepScrollers();
	for (const pos of snapshot) {
		// 图标列表可能在点击后重建：旧节点断连时按稳定 key 找回新容器。
		const el = pos.el.isConnected
			? pos.el
			: (current.find((candidate) => scrollerKey(candidate) === pos.key) ?? null);
		if (!el) continue;
		if (el.scrollTop !== pos.top) el.scrollTop = pos.top;
		if (el.scrollLeft !== pos.left) el.scrollLeft = pos.left;
	}
}

function endSidebarClickGuard(restore: boolean): void {
	const guard = sidebarClickGuard;
	if (!guard) return;
	sidebarClickGuard = null;
	guard.cleanup();
	sidebarClickToken += 1;
	if (restore) restoreSidebarScroll(guard.snapshot);
}

/**
 * 点击侧栏标签/Ribbon 图标时先挂一个短命的 scroll 监听：原生 focus /
 * scrollIntoView 一旦改动滚动位置，在浏览器绘制之前同步拉回，避免
 * 「先滚到顶部、下一帧再弹回来」的抖动。滚轮/触控板事件会立即解除监听。
 */
function onSidebarClickStart(ev: Event): void {
	if (!sidebarClickKeepScroll || isMobile()) return;
	if (ev instanceof PointerEvent && (ev.button !== 0 || ev.isPrimary === false)) return;
	if (!isSidebarClickTarget(ev.target)) return;
	endSidebarClickGuard(false);
	const snapshot = snapshotSidebarScroll();
	const token = ++sidebarClickToken;
	const onScroll = (): void => {
		if (token !== sidebarClickToken) return;
		for (const pos of snapshot) {
			if (!pos.el.isConnected) continue;
			if (pos.el.scrollTop !== pos.top) pos.el.scrollTop = pos.top;
			if (pos.el.scrollLeft !== pos.left) pos.el.scrollLeft = pos.left;
		}
	};
	for (const pos of snapshot) pos.el.addEventListener("scroll", onScroll, { passive: true });

	// 短命冻结 scrollTop/scrollLeft：原生代码若直接赋值，也不会先跳过去等
	// scroll 事件再拉回。focus / scrollIntoView 造成的原生滚动仍由上面的
	// scroll 监听兜底。
	const pointerStart =
		ev instanceof PointerEvent
			? { id: ev.pointerId, x: ev.clientX, y: ev.clientY }
			: null;
	const onPointerMove = (move: PointerEvent): void => {
		if (!pointerStart || move.pointerId !== pointerStart.id) return;
		if (Math.hypot(move.clientX - pointerStart.x, move.clientY - pointerStart.y) > 6) {
			// 拖拽排序/拖滚动条时立即解除，别冻结原生自动滚动。
			endSidebarClickGuard(false);
		}
	};
	if (pointerStart) document.addEventListener("pointermove", onPointerMove, true);
	const originalDescriptors = snapshot.filter((pos) => pos.freeze).map((pos) => ({
		el: pos.el,
		top: Object.getOwnPropertyDescriptor(pos.el, "scrollTop"),
		left: Object.getOwnPropertyDescriptor(pos.el, "scrollLeft"),
	}));
	const nativeTopSetter = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")?.set;
	const nativeLeftSetter = Object.getOwnPropertyDescriptor(Element.prototype, "scrollLeft")?.set;
	const nativeTopGetter = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")?.get;
	const nativeLeftGetter = Object.getOwnPropertyDescriptor(Element.prototype, "scrollLeft")?.get;
	for (const pos of snapshot) {
		if (!pos.freeze) continue;
		try {
			Object.defineProperty(pos.el, "scrollTop", {
				configurable: true,
				get: () => nativeTopGetter?.call(pos.el) ?? pos.top,
				set: () => nativeTopSetter?.call(pos.el, pos.top),
			});
			Object.defineProperty(pos.el, "scrollLeft", {
				configurable: true,
				get: () => nativeLeftGetter?.call(pos.el) ?? pos.left,
				set: () => nativeLeftSetter?.call(pos.el, pos.left),
			});
		} catch {
			// 主题把滚动容器换成不可配置属性时退回 scroll 事件兜底。
		}
	}

	let timer = 0;
	const cleanup = (): void => {
		window.clearTimeout(timer);
		if (pointerStart) document.removeEventListener("pointermove", onPointerMove, true);
		for (const pos of snapshot) pos.el.removeEventListener("scroll", onScroll);
		for (const { el, top, left } of originalDescriptors) {
			try {
				if (top) Object.defineProperty(el, "scrollTop", top);
				else Reflect.deleteProperty(el, "scrollTop");
				if (left) Object.defineProperty(el, "scrollLeft", left);
				else Reflect.deleteProperty(el, "scrollLeft");
			} catch {
				// 节点已断连/属性不可恢复时不影响其余容器。
			}
		}
	};
	const guard: SidebarClickGuard = { token, snapshot, cleanup };
	sidebarClickGuard = guard;
	timer = window.setTimeout(() => {
		if (sidebarClickGuard !== guard) return;
		endSidebarClickGuard(true);
	}, 500);
	// 兜底：若原生默认动作发生在 scroll 事件派发之前，也在本轮任务末尾校正一次。
	queueMicrotask(() => {
		if (token !== sidebarClickToken) return;
		restoreSidebarScroll(snapshot);
	});
}

function cancelSidebarClickRestore(): void {
	endSidebarClickGuard(false);
}

function installSidebarClickGuard(): void {
	if (sidebarClickGuardInstalled || typeof document === "undefined") return;
	document.addEventListener("pointerdown", onSidebarClickStart, true);
	document.addEventListener("keydown", onSidebarClickStart, true);
	// 用户一旦开始滚轮滚动，就放弃本次点击的防滚保护，避免和人为滚动抢位置。
	document.addEventListener("wheel", cancelSidebarClickRestore, { capture: true, passive: true });
	sidebarClickGuardInstalled = true;
}

function uninstallSidebarClickGuard(): void {
	if (!sidebarClickGuardInstalled || typeof document === "undefined") return;
	document.removeEventListener("pointerdown", onSidebarClickStart, true);
	document.removeEventListener("keydown", onSidebarClickStart, true);
	document.removeEventListener("wheel", cancelSidebarClickRestore, true);
	endSidebarClickGuard(false);
	sidebarClickGuardInstalled = false;
}

/**
 * 点击侧栏标签/Ribbon 图标后保持滚动位置（2026-12-04 用户要求）。开启时拦截
 * pointerdown/keydown 并恢复标签栏与 Ribbon 图标列表的滚动位置；关闭时恢复
 * Obsidian 原生行为。滚轮始终可用。
 */
export function setSidebarClickKeepScroll(enabled: boolean): void {
	sidebarClickKeepScroll = enabled;
	if (enabled) installSidebarClickGuard();
	else uninstallSidebarClickGuard();
}

export function getSidebarClickKeepScroll(): boolean {
	return sidebarClickKeepScroll;
}

/** Ribbon 图标列表跟随鼠标开关；切换后立即挂/摘 mousemove。 */
export function setRibbonFollowMouseScroll(enabled: boolean): void {
	ribbonFollowMouseScroll = enabled;
	refreshRibbonScrollFollow();
}

export function getRibbonFollowMouseScroll(): boolean {
	return ribbonFollowMouseScroll;
}

/** 宿主卸载时摘掉所有 Ribbon 跟随监听。 */
export function stopRibbonScrollFollow(): void {
	for (const el of Array.from(attachedRibbonScrollers)) detachRibbonScroller(el);
}

/** 菜单开关（宿主设置页 onChange 调用）；菜单在下一次弹出时应用。 */
export function setMenuFollowMouseScroll(enabled: boolean): void {
	menuFollowMouseScroll = enabled;
}

export function getMenuFollowMouseScroll(): boolean {
	return menuFollowMouseScroll;
}

/**
 * Patch `Menu.showAtPosition`（`showAtMouseEvent` 最终走它）。
 * 必须放在所有模块的 Menu patch 之后安装，卸载时只还原自己这一层。
 */
export function installMenuScrollController(): () => void {
	if (menuControllerInstalled) return () => undefined;
	const proto = Menu.prototype as unknown as NonNullable<typeof menuControllerProto>;
	if (!proto || typeof proto.showAtPosition !== "function") return () => undefined;
	const original = proto.showAtPosition;
	const wrapper = function (this: Menu, position: unknown, doc?: Document): unknown {
		if (menuFollowMouseScroll) enableMenuHoverAutoScroll(this);
		else disableMenuHoverAutoScroll(this);
		return original.call(this, position, doc);
	};
	proto.showAtPosition = wrapper;
	menuControllerProto = proto;
	menuControllerOriginal = original;
	menuControllerWrapper = wrapper;
	menuControllerInstalled = true;
	return () => {
		if (menuControllerProto?.showAtPosition === menuControllerWrapper) {
			menuControllerProto.showAtPosition = menuControllerOriginal ?? menuControllerProto.showAtPosition;
		}
		menuControllerInstalled = false;
		menuControllerProto = null;
		menuControllerOriginal = null;
		menuControllerWrapper = null;
	};
}

/** 宿主卸载时摘掉侧栏点击保护。 */
export function stopSidebarClickGuard(): void {
	uninstallSidebarClickGuard();
}
