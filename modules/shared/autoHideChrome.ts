/**
 * 顶部栏自动收起设计范式（依赖-free，各模块共用）。
 *
 * 行为契约：
 * - 开启后默认收起；鼠标在 host 顶部 topZonePx 内停留 expandDelayMs 才展开。
 * - 展开后鼠标位于 target 的矩形范围内（含工具栏与搜索栏之间的空隙）不收起。
 * - 鼠标移出 target / 移出 host 后，延迟 collapseDelayMs 收起。
 * - target 内有焦点（例如正在搜索框输入）时保持展开，失焦后才允许收起。
 * - 关闭开关立即展开，并移除 inert / aria-hidden / 过渡类。
 *
 * 使用方只需要把顶部栏放进一个 target 容器，host 传视图的滚动/内容根节点：
 *
 *   const chrome = new AutoHideChrome({
 *     host: this.contentEl,
 *     target: chromeEl,
 *     enabled: this.settings.autoHideTopBars,
 *   });
 *   chrome.refresh(); // 顶部栏内容变化后同步展开高度
 *   chrome.destroy(); // onClose
 *
 * 约定：target 必须是 host 的直接或间接子节点；target 内部不要自行设置
 * `overflow: visible` 之外的特殊高度动画，否则会与 max-height 过渡冲突。
 */

export const AUTO_HIDE_CLASS = "myobs-auto-hide";
export const AUTO_HIDE_COLLAPSED_CLASS = "myobs-auto-hide-collapsed";
export const AUTO_HIDE_STYLE_ID = "myobs-auto-hide-style";
export const AUTO_HIDE_HEIGHT_VAR = "--myobs-auto-hide-height";

export const DEFAULT_AUTO_HIDE_EXPAND_DELAY_MS = 600;
export const DEFAULT_AUTO_HIDE_COLLAPSE_DELAY_MS = 280;
export const DEFAULT_AUTO_HIDE_TOP_ZONE_PX = 16;

export interface AutoHideChromeOptions {
	/** 视图内容根节点，用于判定“鼠标在顶部”和 pointerleave。 */
	host: HTMLElement;
	/** 要收起的顶部栏容器（工具栏、搜索栏等）。 */
	target: HTMLElement;
	/** 初始是否启用；默认 false。 */
	enabled?: boolean;
	/** 鼠标在顶部停留多久才展开，默认 600ms。 */
	expandDelayMs?: number;
	/** 鼠标移出后多久收起，默认 280ms。 */
	collapseDelayMs?: number;
	/** 顶部触发带高度，默认 16px。 */
	topZonePx?: number;
}

const AUTO_HIDE_CSS = `
.${AUTO_HIDE_CLASS} {
	flex: 0 0 auto;
	overflow: hidden;
	max-height: var(${AUTO_HIDE_HEIGHT_VAR}, 1000px);
	opacity: 1;
	transition:
		max-height 180ms cubic-bezier(0.2, 0.8, 0.2, 1),
		opacity 140ms ease;
}
.${AUTO_HIDE_CLASS}.${AUTO_HIDE_COLLAPSED_CLASS} {
	max-height: 0;
	opacity: 0;
	pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
	.${AUTO_HIDE_CLASS} {
		transition: none;
	}
}
`;

function ensureAutoHideStyles(doc: Document): void {
	if (doc.getElementById(AUTO_HIDE_STYLE_ID)) return;
	const style = doc.createElement("style");
	style.id = AUTO_HIDE_STYLE_ID;
	style.textContent = AUTO_HIDE_CSS;
	(doc.head ?? doc.documentElement).appendChild(style);
}

function isPointInRect(
	rect: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width" | "height">,
	x: number,
	y: number,
): boolean {
	return (
		rect.width > 0 &&
		rect.height > 0 &&
		x >= rect.left &&
		x <= rect.right &&
		y >= rect.top &&
		y <= rect.bottom
	);
}

export class AutoHideChrome {
	private readonly host: HTMLElement;
	private readonly target: HTMLElement;
	private readonly doc: Document;
	private readonly expandDelayMs: number;
	private readonly collapseDelayMs: number;
	private readonly topZonePx: number;

	private enabled = false;
	private collapsed = false;
	private pinnedByFocus = false;
	private pointerInsideTarget = false;

	private expandTimer: number | null = null;
	private collapseTimer: number | null = null;
	private focusCheckTimer: number | null = null;

	constructor(options: AutoHideChromeOptions) {
		this.host = options.host;
		this.target = options.target;
		this.doc = options.target.ownerDocument;
		this.expandDelayMs = Math.max(0, options.expandDelayMs ?? DEFAULT_AUTO_HIDE_EXPAND_DELAY_MS);
		this.collapseDelayMs = Math.max(0, options.collapseDelayMs ?? DEFAULT_AUTO_HIDE_COLLAPSE_DELAY_MS);
		this.topZonePx = Math.max(0, options.topZonePx ?? DEFAULT_AUTO_HIDE_TOP_ZONE_PX);

		ensureAutoHideStyles(this.doc);

		this.host.addEventListener("pointermove", this.onPointerMove, { passive: true });
		this.host.addEventListener("pointerleave", this.onPointerLeave);
		this.host.addEventListener("pointerdown", this.onPointerDown, { passive: true });
		this.target.addEventListener("focusin", this.onFocusIn);
		this.target.addEventListener("focusout", this.onFocusOut);

		if (options.enabled) this.setEnabled(true);
	}

	/** 开启/关闭自动收起。重复设置为相同值不会重置当前展开状态。 */
	setEnabled(enabled: boolean): void {
		if (this.enabled === enabled) {
			if (enabled) this.refresh();
			return;
		}

		this.enabled = enabled;
		this.clearTimers();

		if (!enabled) {
			this.pinnedByFocus = false;
			this.pointerInsideTarget = false;
			this.collapsed = false;
			this.target.classList.remove(AUTO_HIDE_CLASS, AUTO_HIDE_COLLAPSED_CLASS);
			this.target.style.removeProperty(AUTO_HIDE_HEIGHT_VAR);
			this.target.removeAttribute("inert");
			this.target.removeAttribute("aria-hidden");
			return;
		}

		ensureAutoHideStyles(this.doc);
		this.target.classList.add(AUTO_HIDE_CLASS);
		this.syncHeight();

		const focusInside = this.target.contains(this.doc.activeElement);
		this.pinnedByFocus = focusInside;
		if (focusInside) {
			this.expandNow();
		} else {
			this.collapseNow();
		}
	}

	/** 顶部栏内容变化后调用，重新计算展开高度（收起状态无需重新展开）。 */
	refresh(): void {
		if (!this.enabled) return;
		this.syncHeight();
	}

	isCollapsed(): boolean {
		return this.collapsed;
	}

	destroy(): void {
		this.clearTimers();
		this.enabled = false;
		this.pinnedByFocus = false;
		this.pointerInsideTarget = false;
		this.host.removeEventListener("pointermove", this.onPointerMove);
		this.host.removeEventListener("pointerleave", this.onPointerLeave);
		this.host.removeEventListener("pointerdown", this.onPointerDown);
		this.target.removeEventListener("focusin", this.onFocusIn);
		this.target.removeEventListener("focusout", this.onFocusOut);

		this.collapsed = false;
		this.target.classList.remove(AUTO_HIDE_CLASS, AUTO_HIDE_COLLAPSED_CLASS);
		this.target.style.removeProperty(AUTO_HIDE_HEIGHT_VAR);
		this.target.removeAttribute("inert");
		this.target.removeAttribute("aria-hidden");
	}

	private syncHeight(): void {
		// 量「展开后」的真实高度：收起态既会把 padding / border 清零，也被
		// max-height 截着，直接读 scrollHeight 只能量到截断后的高度，展开时
		// 会少一截。临时撤掉这两个约束，量完原样恢复（同步完成，不会闪）。
		const collapsed = this.target.classList.contains(AUTO_HIDE_COLLAPSED_CLASS);
		if (collapsed) this.target.classList.remove(AUTO_HIDE_COLLAPSED_CLASS);
		const priorMaxHeight = this.target.style.getPropertyValue("max-height");
		this.target.style.setProperty("max-height", "none");
		const height = Math.max(0, this.target.scrollHeight);
		if (priorMaxHeight) this.target.style.setProperty("max-height", priorMaxHeight);
		else this.target.style.removeProperty("max-height");
		if (collapsed) this.target.classList.add(AUTO_HIDE_COLLAPSED_CLASS);
		this.target.style.setProperty(AUTO_HIDE_HEIGHT_VAR, `${height}px`);
	}

	private collapseNow(): void {
		if (!this.enabled) return;
		this.syncHeight();
		this.collapsed = true;
		this.target.classList.add(AUTO_HIDE_COLLAPSED_CLASS);
		this.target.setAttribute("inert", "");
		this.target.setAttribute("aria-hidden", "true");
	}

	private expandNow(): void {
		if (!this.enabled) return;
		// 先撤掉 collapsed 类再量高度：collapsed 态可能把 padding / border
		// 一起清零（Obsidian 工具栏常用），若先 syncHeight 会把展开高度算小，
		// 展开后内容被 max-height 裁掉一截。
		this.collapsed = false;
		this.target.classList.remove(AUTO_HIDE_COLLAPSED_CLASS);
		this.syncHeight();
		this.target.removeAttribute("inert");
		this.target.removeAttribute("aria-hidden");
	}

	private scheduleExpand(): void {
		if (!this.enabled || !this.collapsed || this.expandTimer !== null) return;
		this.expandTimer = window.setTimeout(() => {
			this.expandTimer = null;
			if (!this.enabled || !this.collapsed || !this.pointerInsideTopZone()) return;
			this.expandNow();
		}, this.expandDelayMs);
	}

	private scheduleCollapse(): void {
		if (!this.enabled || this.collapsed || this.pinnedByFocus || this.pointerInsideTarget) return;
		if (this.collapseTimer !== null) return;
		this.collapseTimer = window.setTimeout(() => {
			this.collapseTimer = null;
			if (!this.enabled || this.collapsed || this.pinnedByFocus || this.pointerInsideTarget) return;
			this.collapseNow();
		}, this.collapseDelayMs);
	}

	private cancelExpand(): void {
		if (this.expandTimer === null) return;
		window.clearTimeout(this.expandTimer);
		this.expandTimer = null;
	}

	private cancelCollapse(): void {
		if (this.collapseTimer === null) return;
		window.clearTimeout(this.collapseTimer);
		this.collapseTimer = null;
	}

	private clearTimers(): void {
		this.cancelExpand();
		this.cancelCollapse();
		if (this.focusCheckTimer !== null) {
			window.clearTimeout(this.focusCheckTimer);
			this.focusCheckTimer = null;
		}
	}

	private isInTopZone(x: number, y: number): boolean {
		const rect = this.host.getBoundingClientRect();
		return (
			x >= rect.left &&
			x <= rect.right &&
			y >= rect.top &&
			y <= rect.top + this.topZonePx
		);
	}

	private pointerInsideTopZone(): boolean {
		// 定时器触发时重新检查，避免鼠标已经离开顶部但 pointermove 尚未到达。
		const last = this.lastPointer;
		return last !== null && this.isInTopZone(last.x, last.y);
	}

	private isPointInsideTarget(x: number, y: number): boolean {
		return isPointInRect(this.target.getBoundingClientRect(), x, y);
	}

	private lastPointer: { x: number; y: number } | null = null;

	private onPointerMove = (event: PointerEvent): void => {
		if (!this.enabled || event.pointerType === "touch") return;
		this.lastPointer = { x: event.clientX, y: event.clientY };

		const eventTarget = event.target as Node | null;
		const targetContainsEvent = !!eventTarget && this.target.contains(eventTarget);
		const insideTarget =
			targetContainsEvent || this.isPointInsideTarget(event.clientX, event.clientY);
		this.pointerInsideTarget = insideTarget;

		if (insideTarget) {
			this.cancelExpand();
			this.cancelCollapse();
			if (this.collapsed) this.expandNow();
			return;
		}

		if (!this.collapsed) {
			this.scheduleCollapse();
			return;
		}

		if (this.isInTopZone(event.clientX, event.clientY)) {
			this.scheduleExpand();
		} else {
			this.cancelExpand();
		}
	};

	private onPointerLeave = (): void => {
		this.pointerInsideTarget = false;
		this.lastPointer = null;
		this.cancelExpand();
		this.scheduleCollapse();
	};

	private onPointerDown = (event: PointerEvent): void => {
		if (!this.enabled || !this.collapsed || event.pointerType !== "touch") return;
		if (!this.isInTopZone(event.clientX, event.clientY)) return;
		this.cancelExpand();
		this.expandNow();
	};

	private onFocusIn = (): void => {
		if (!this.enabled) return;
		this.pinnedByFocus = true;
		this.cancelCollapse();
		this.cancelExpand();
		if (this.collapsed) this.expandNow();
		else this.refresh();
	};

	private onFocusOut = (): void => {
		if (!this.enabled) return;
		if (this.focusCheckTimer !== null) window.clearTimeout(this.focusCheckTimer);
		this.focusCheckTimer = window.setTimeout(() => {
			this.focusCheckTimer = null;
			if (!this.enabled) return;
			const focusStillInside = this.target.contains(this.doc.activeElement);
			this.pinnedByFocus = focusStillInside;
			if (!focusStillInside) this.scheduleCollapse();
		}, 0);
	};
}
