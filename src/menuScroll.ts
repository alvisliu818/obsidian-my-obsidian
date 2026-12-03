/**
 * 菜单 / Ribbon 跟随鼠标滚动（宿主级，2026-12-03 用户要求把 Virtual Tree 的
 * 「菜单跟随鼠标滚动」提升为主插件设置）。
 *
 * 两套原生行为各自独立：
 *  - 右键菜单：Obsidian 在 `Menu.showAtPosition` 里给 `.menu-scroll` 注册
 *    mousemove（光标 Y → scrollTop），并在选中菜单项时 scrollIntoView。
 *  - Ribbon：Obsidian 在 `.workspace-ribbon` 外层注册同一个 mousemove 助手，
 *    但真正滚动的是内层 `.side-dock-actions` / `.side-dock-settings`；外层
 *    scrollHeight 等于 clientHeight，所以原生跟随对 Ribbon 图标列表无效。
 *
 * 本文件负责：
 *  - 统一 patch `Menu.prototype.showAtPosition`，按开关关闭/恢复菜单跟随；
 *  - 给 Ribbon 的真实滚动容器补一个同款 mousemove 跟随；
 *  - 开关切换即时生效，无需重启 Obsidian。
 *
 * 2026-12-03 用户要求「侧栏图标点击不要自动滚动」：Ribbon 跟随从菜单开关里
 * 拆出来，由 `ribbonFollowMouseScroll` 独立控制；默认关闭，菜单仍可单独跟随。
 *
 * 移动端菜单是底部抽屉、没有 hover，保持原生不动。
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
const RIBBON_SCROLL_SELECTOR = ".side-dock-actions, .side-dock-settings";
const RIBBON_FOLLOW_ATTR = "data-myobsidian-ribbon-follow";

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

let menuFollowMouseScroll = false;
let ribbonFollowMouseScroll = false;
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
 * 重新扫描两侧 Ribbon 的真实滚动容器并挂/摘 mousemove。
 * 布局变化（侧栏重建、折叠展开）后调用；幂等。
 */
export function refreshRibbonScrollFollow(): void {
	if (typeof document === "undefined") return;
	const shouldFollow = ribbonFollowMouseScroll && !isMobile();
	const scrollers: HTMLElement[] = [];
	for (const ribbon of Array.from(document.querySelectorAll<HTMLElement>(".workspace-ribbon"))) {
		const inner = Array.from(ribbon.querySelectorAll<HTMLElement>(RIBBON_SCROLL_SELECTOR));
		if (inner.length > 0) scrollers.push(...inner);
		else scrollers.push(ribbon);
	}
	if (shouldFollow) {
		for (const el of scrollers) attachRibbonScroller(el);
	} else {
		for (const el of Array.from(attachedRibbonScrollers)) detachRibbonScroller(el);
	}
	// 已从 DOM 移除的容器：摘掉监听，避免 Set 持有游离节点。
	for (const el of Array.from(attachedRibbonScrollers)) {
		if (!el.isConnected) detachRibbonScroller(el);
	}
}

/** 菜单开关（宿主设置页 onChange 调用）；菜单在下一次弹出时应用。 */
export function setMenuFollowMouseScroll(enabled: boolean): void {
	menuFollowMouseScroll = enabled;
}

/**
 * 侧栏 Ribbon 图标列表开关（宿主设置页 onChange 调用）：立即挂/摘
 * `mousemove` 跟随。关闭后点击图标时列表不会被光标位置带着滚动。
 */
export function setRibbonFollowMouseScroll(enabled: boolean): void {
	ribbonFollowMouseScroll = enabled;
	refreshRibbonScrollFollow();
}

export function getRibbonFollowMouseScroll(): boolean {
	return ribbonFollowMouseScroll;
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

/** 宿主卸载时摘掉所有 Ribbon 监听。 */
export function stopRibbonScrollFollow(): void {
	for (const el of Array.from(attachedRibbonScrollers)) detachRibbonScroller(el);
}
