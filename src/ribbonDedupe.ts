/**
 * Ribbon 图标去重。
 *
 * 背景（用户反复反馈）：左侧/右侧 Ribbon 偶尔会出现多个一模一样、tooltip 相同
 * 的图标（例：Personal Assistant 的 `personal-assistant-nav`、Calendar 的
 * `calendar`），而且顺序会自己变。根因是模块在热重载/重复 onload 时又调了一次
 * `addRibbonIcon`：Obsidian 内部用 **id** 判重（`addRibbonItemButton` 同 id 才
 * 复用），模块每次注册生成的 id 不同，于是同一个动作被追加成多条，DOM 上就是
 * 一串「鬼图标」。
 *
 * 这里做两件事，都在宿主层，不需要改各模块：
 * 1. 给 Ribbon 原型的 `addRibbonItemButton` 打补丁：注册前先按「icon + title」
 *    找已有条目，命中就复用它的 id（等价于原地更新回调），不再追加新条目。
 * 2. `sweepRibbonDuplicates()`：对已经存在的重复条目做一次清扫（摘掉按钮 DOM、
 *    从 items 里删掉），启动收尾、布局变化、模块重载后都会跑。
 *
 * 3. 顺序稳定：把左右 Ribbon 的元素顺序存到 localStorage，下次启动按存档重排
 *    （只排已知 key，新图标追加在末尾），避免模块加载先后不同导致「顺序自己变」。
 *
 * 只按「icon + title」完全相同判重，不动不同图标/不同标题的条目。
 */
import { addIcon, getIconIds, setIcon, type App, type Workspace } from "obsidian";

type RibbonItem = {
	id: string;
	icon: string;
	title: string;
	hidden?: boolean;
	callback?: (evt: MouseEvent) => unknown;
	buttonEl?: HTMLElement;
};

interface RibbonLike {
	items?: RibbonItem[];
	ribbonItemsEl?: HTMLElement;
	addRibbonItemButton?: (
		id: string,
		icon: string,
		title: string,
		callback: (evt: MouseEvent) => unknown,
	) => HTMLElement;
	onChange?: (userAction?: boolean) => void;
}

type WorkspaceWithRibbons = Workspace & {
	leftRibbon?: RibbonLike;
	rightRibbon?: RibbonLike;
};

const PATCHED_PROTOTYPES = new WeakSet<object>();
/** 原型上的持久标记：宿主被热重载后重复安装时不再二次包裹。 */
const PROTO_MARK = "__myObsidianRibbonDedupe";

function ribbonList(app: App): RibbonLike[] {
	const workspace = app.workspace as WorkspaceWithRibbons;
	const list: RibbonLike[] = [];
	for (const ribbon of [workspace.leftRibbon, workspace.rightRibbon]) {
		if (ribbon && Array.isArray(ribbon.items)) list.push(ribbon);
	}
	return list;
}

function ribbonKey(item: RibbonItem): string {
	return `${item.icon ?? ""}\u0000${item.title ?? ""}`;
}

/**
 * 让「同 icon + 同 title」的重复注册变成原地更新（复用已有 id）。
 * 必须在模块加载前调用；对左右两个 Ribbon 的原型只打一次。
 */
export function installRibbonDedupe(app: App): void {
	for (const ribbon of ribbonList(app)) {
		const proto = Object.getPrototypeOf(ribbon) as RibbonLike | null;
		if (!proto || typeof proto.addRibbonItemButton !== "function") continue;
		const marked = proto as RibbonLike & Record<string, unknown>;
		if (PATCHED_PROTOTYPES.has(proto) || marked[PROTO_MARK]) continue;
		PATCHED_PROTOTYPES.add(proto);
		marked[PROTO_MARK] = true;
		const original = proto.addRibbonItemButton;
		proto.addRibbonItemButton = function patchedAddRibbonItemButton(
			this: RibbonLike,
			id: string,
			icon: string,
			title: string,
			callback: (evt: MouseEvent) => unknown,
		): HTMLElement {
			try {
				const twin = this.items?.find(
					(item) => item.id !== id && item.icon === icon && item.title === title,
				);
				// 命中已有条目：沿用它的 id，Obsidian 会更新回调而不是再 push 一条。
				if (twin) {
					// 旧条目可能因模块卸载被隐藏；重新注册应当把它恢复出来。
					twin.hidden = false;
					id = twin.id;
				}
			} catch {
				/* 结构意外变化时退回原生行为 */
			}
			const button = original.call(this, id, icon, title, callback);
			// 图标名解析不出来时 Obsidian 会留一个空按钮（用户看到的「鬼图标」）。
			// 注册完立刻补画一次；仍失败就交给启动后的 refreshRibbonIcons 兜底。
			try {
				if (!button.querySelector("svg")) {
					const resolved = resolveRibbonIconId(icon);
					if (resolved) setIcon(button, resolved);
				}
			} catch {
				/* ignore */
			}
			return button;
		};
	}
	// 调试/探针入口：CDP 或开发者控制台可直接调用。
	(window as unknown as Record<string, unknown>).__myObsidianRibbon = {
		sweep: () => sweepRibbonDuplicates(app),
		applyOrder: () => applyRibbonOrder(app),
		captureOrder: () => captureRibbonOrder(app),
		refreshIcons: () => refreshRibbonIcons(app),
		resolveIcon: (icon: string) => resolveRibbonIconId(icon),
		iconIds: () => Array.from(availableIconIds()),
		startWatch: (ms?: number) => startRibbonIconWatch(app, ms),
		addIcon: (id: string, svg: string) => addIcon(id, svg),
		normalize: () => normalizeRibbon(app),
	};
}

/**
 * 清扫已经重复的 Ribbon 条目：保留首次出现的位置与顺序，把最新回调挂到首条，
 * 其余重复项从 items 摘除并删掉按钮。返回移除条数。可重复调用（幂等）。
 */
export function sweepRibbonDuplicates(app: App): number {
	let removed = 0;
	for (const ribbon of ribbonList(app)) {
		const items = ribbon.items;
		if (!items?.length) continue;
		const anchorByKey = new Map<string, RibbonItem>();
		const dropIndexes: number[] = [];
		items.forEach((item, index) => {
			if (!item) return;
			const key = ribbonKey(item);
			const anchor = anchorByKey.get(key);
			if (!anchor) {
				anchorByKey.set(key, item);
				return;
			}
			// 位置保留首条（避免「图标顺序有时会变」），行为取最新一次注册。
			if (typeof item.callback === "function") anchor.callback = item.callback;
			// 首条若是隐藏残留项，用它保留位置时要恢复显示。
			if (anchor.hidden && !item.hidden) anchor.hidden = false;
			if (item.buttonEl?.isConnected) item.buttonEl.remove();
			delete item.buttonEl;
			delete item.callback;
			dropIndexes.push(index);
		});
		for (let i = dropIndexes.length - 1; i >= 0; i -= 1) items.splice(dropIndexes[i]!, 1);
		if (dropIndexes.length > 0) {
			removed += dropIndexes.length;
			try {
				ribbon.onChange?.(false);
			} catch {
				/* ignore */
			}
		}
	}
	if (removed > 0) console.info(`[my-obsidian] ribbon: removed ${removed} duplicate icon(s)`);
	return removed;
}

/** 布局变化 / 模块重载后延迟清扫一次（同一延迟的多次触发会合并）。 */
export function scheduleRibbonDedupe(app: App, delayMs = 300): void {
	const key = `__myObsidianRibbonSweep:${delayMs}`;
	const holder = window as unknown as Record<string, number | undefined>;
	if (holder[key]) window.clearTimeout(holder[key]);
	holder[key] = window.setTimeout(() => {
		holder[key] = undefined;
		sweepRibbonDuplicates(app);
		refreshRibbonIcons(app);
		captureRibbonOrder(app);
	}, delayMs);
}

/**
 * 启动后 60 秒内每秒扫一遍空白按钮。自定义图标（addIcon）可能比 Ribbon 按钮
 * 晚几秒注册，这期间按钮是空白方块；一旦图标就绪就立刻补画，无需用户点击。
 */
let iconWatchTimer: number | null = null;

export function startRibbonIconWatch(app: App, durationMs = 60000): void {
	if (iconWatchTimer !== null) return;
	const started = Date.now();
	iconWatchTimer = window.setInterval(() => {
		refreshRibbonIcons(app);
		if (Date.now() - started >= durationMs && iconWatchTimer !== null) {
			window.clearInterval(iconWatchTimer);
			iconWatchTimer = null;
		}
	}, 1000);
}

export function stopRibbonIconWatch(): void {
	if (iconWatchTimer !== null) {
		window.clearInterval(iconWatchTimer);
		iconWatchTimer = null;
	}
}

const ORDER_STORAGE_KEY = "my-obsidian:ribbon-order:v1";
type RibbonSide = "left" | "right";

function sideRibbons(app: App): Array<[RibbonSide, RibbonLike]> {
	const workspace = app.workspace as WorkspaceWithRibbons;
	const pairs: Array<[RibbonSide, RibbonLike | undefined]> = [
		["left", workspace.leftRibbon],
		["right", workspace.rightRibbon],
	];
	return pairs.filter((pair): pair is [RibbonSide, RibbonLike] => !!pair[1]?.items);
}

function loadRibbonOrder(): Partial<Record<RibbonSide, string[]>> {
	try {
		const raw = window.localStorage.getItem(ORDER_STORAGE_KEY);
		return raw ? (JSON.parse(raw) as Partial<Record<RibbonSide, string[]>>) : {};
	} catch {
		return {};
	}
}

function saveRibbonOrder(side: RibbonSide, keys: string[]): void {
	try {
		const all = loadRibbonOrder();
		all[side] = keys;
		window.localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(all));
	} catch {
		/* 存储不可用时忽略 */
	}
}

/** 记录当前左右 Ribbon 的顺序（拖拽排序后也会随之更新）。 */
export function captureRibbonOrder(app: App): void {
	for (const [side, ribbon] of sideRibbons(app)) {
		saveRibbonOrder(
			side,
			(ribbon.items ?? []).map((item) => ribbonKey(item)),
		);
	}
}

/**
 * 按上次记录的顺序重排。已知 key 按存档顺序，新出现的 key 保持当前相对顺序
 * 追加在末尾。返回发生重排的 ribbon 数量（幂等：顺序一致时不动作）。
 */
export function applyRibbonOrder(app: App): number {
	const saved = loadRibbonOrder();
	let movedCount = 0;
	for (const [side, ribbon] of sideRibbons(app)) {
		const items = ribbon.items;
		const order = saved[side];
		if (!items?.length || !order?.length) continue;
		const rank = new Map<string, number>();
		order.forEach((key, index) => rank.set(key, index));
		const kept = items.slice();
		const sorted = kept
			.map((item, index) => ({ item, index, rank: rank.get(ribbonKey(item)) ?? Number.MAX_SAFE_INTEGER }))
			.sort((a, b) => (a.rank === b.rank ? a.index - b.index : a.rank - b.rank))
			.map((entry) => entry.item);
		const changed = sorted.some((item, index) => item !== kept[index]);
		if (!changed) continue;
		items.splice(0, items.length, ...sorted);
		try {
			ribbon.onChange?.(false);
		} catch {
			/* ignore */
		}
		movedCount += 1;
	}
	if (movedCount > 0) console.info("[my-obsidian] ribbon: order restored from local storage");
	return movedCount;
}

/** 启动收尾：先清扫重复，再按存档稳定顺序，最后把新顺序写回存档。 */
export function normalizeRibbon(app: App): void {
	sweepRibbonDuplicates(app);
	applyRibbonOrder(app);
	refreshRibbonIcons(app);
	captureRibbonOrder(app);
}

/**
 * 图标名兜底：模块注册 Ribbon 时用的名字可能不在图标库里（拼错 / 上游品牌图标
 * 被 lucide 移除 / 自定义图标晚于注册才 addIcon），Obsidian 会静默插一个空按钮，
 * 就是用户看到的「鬼图标」。这里把已存在但没画出 SVG 的按钮补画出来。
 */
const ICON_ALIASES: Record<string, string> = {
	"calendar-day": "lucide-calendar-days",
	"lucide-trello": "lucide-kanban",
};
const FALLBACK_ICON = "lucide-file-question";

let iconIdCache: { at: number; ids: Set<string> } | null = null;

function availableIconIds(): Set<string> {
	const now = Date.now();
	if (iconIdCache && now - iconIdCache.at < 5000) return iconIdCache.ids;
	const ids = new Set<string>();
	try {
		for (const id of getIconIds()) ids.add(id);
	} catch {
		/* 图标库异常时退回空集合 */
	}
	iconIdCache = { at: now, ids };
	return ids;
}

export function resolveRibbonIconId(icon: string): string | null {
	const ids = availableIconIds();
	const variants = new Set<string>([icon]);
	if (icon.startsWith("lucide-")) variants.add(icon.slice("lucide-".length));
	else variants.add(`lucide-${icon}`);
	const alias = ICON_ALIASES[icon];
	if (alias) {
		variants.add(alias);
		if (alias.startsWith("lucide-")) variants.add(alias.slice("lucide-".length));
		else variants.add(`lucide-${alias}`);
	}
	for (const id of variants) {
		if (ids.has(id)) return id;
	}
	return null;
}

/**
 * 已经用别名/兜底图标画过、但原名还没就绪的条目。自定义图标可能晚几秒才
 * addIcon，等原名可解析后要换回真图标，否则会一直显示兜底图。
 */
const PENDING_ICON = new WeakMap<RibbonItem, { painted: string }>();

/** 给没画出 SVG 的 Ribbon 按钮补图标；返回修复条数。 */
export function refreshRibbonIcons(app: App): number {
	let fixed = 0;
	for (const [, ribbon] of sideRibbons(app)) {
		for (const item of ribbon.items ?? []) {
			const el = item.buttonEl;
			if (!el) continue;
			const pending = PENDING_ICON.get(item);
			if (pending) {
				const now = resolveRibbonIconId(item.icon);
				if (now && now !== pending.painted) {
					setIcon(el, now);
					pending.painted = now;
					fixed += 1;
				}
				if (now === item.icon) PENDING_ICON.delete(item);
				continue;
			}
			if (!el.isConnected || el.querySelector("svg")) continue;
			const originalIcon = item.icon;
			const resolved = resolveRibbonIconId(originalIcon);
			if (!resolved) {
				if (!availableIconIds().has(FALLBACK_ICON)) continue;
				setIcon(el, FALLBACK_ICON);
				if (el.querySelector("svg")) {
					PENDING_ICON.set(item, { painted: FALLBACK_ICON });
					fixed += 1;
					console.info(`[my-obsidian] ribbon icon "${originalIcon}" not found, used fallback`);
				}
				continue;
			}
			if (resolved !== originalIcon) {
				console.info(`[my-obsidian] ribbon icon "${originalIcon}" -> "${resolved}"`);
				PENDING_ICON.set(item, { painted: resolved });
			}
			setIcon(el, resolved);
			if (el.querySelector("svg")) fixed += 1;
		}
	}
	return fixed;
}
