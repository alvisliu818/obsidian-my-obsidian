/**
 * 原生属性面板里的 `tine-link-paths` 增强。
 *
 * Tine 页面里的属性由 PagePropertyValue 自己渲染；但同一篇笔记用 Obsidian
 * 原生编辑器/属性面板打开时，值会渲染成 multi-select pills。这里给该属性
 * 补一行动作圆点：资源管理器、虚拟文档树；文件不存在时圆点变红。
 *
 * 只做 DOM 装饰，不改 Obsidian 的属性数据；任何异常都静默放弃，避免影响
 * 属性面板本身。
 */
import type { App } from "obsidian";
import type TineOutlinePlugin from "./main";

const PROPERTY_KEY = "tine-link-paths";
const ACTIONS_CLASS = "tine-link-native-actions";
const ITEM_CLASS = "tine-link-native-item";
const DOT_CLASS = "tine-link-native-dot";

interface NativePathState {
	locator: string;
	absolute: string;
	exists: boolean | null;
}

function pathFromPill(pill: Element): string {
	const href = pill.querySelector<HTMLElement>("[data-href]")?.getAttribute("data-href");
	return String(href ?? pill.textContent ?? "").trim();
}

function dot(doc: Document, kind: "explorer" | "tree", title: string): HTMLButtonElement {
	const button = doc.createElement("button");
	button.type = "button";
	button.className = `${DOT_CLASS} is-${kind}`;
	button.title = title;
	button.setAttribute("aria-label", title);
	button.addEventListener("mousedown", (event) => {
		// 属性行本身可点击进入编辑；圆点只执行动作。
		event.preventDefault();
		event.stopPropagation();
	});
	return button;
}

export function installBlockLinkPropertyDots(plugin: TineOutlinePlugin): () => void {
	const app: App = plugin.app;
	const doc = app.workspace.containerEl.ownerDocument ?? document;
	let timer = 0;
	let disposed = false;
	let forceStatus = false;

	const schedule = (force = false): void => {
		if (disposed) return;
		if (force) forceStatus = true;
		if (timer) return;
		timer = window.setTimeout(() => {
			timer = 0;
			const forceNow = forceStatus;
			forceStatus = false;
			decorate(forceNow);
		}, 80);
	};

	const decorate = (force = false): void => {
		if (disposed) return;
		for (const property of Array.from(
			doc.querySelectorAll<HTMLElement>(`.metadata-property[data-property-key="${PROPERTY_KEY}" i]`),
		)) {
			const value = property.querySelector<HTMLElement>(":scope > .metadata-property-value");
			if (!value) continue;
			const container = value.querySelector<HTMLElement>(".multi-select-container");
			const pills = container
				? Array.from(container.querySelectorAll<HTMLElement>(".multi-select-pill"))
				: [];
			const paths = pills.map(pathFromPill).filter(Boolean);
			if (!paths.length) {
				value.querySelector(`:scope > .${ACTIONS_CLASS}`)?.remove();
				continue;
			}
			const signature = paths.join("\n");
			const existing = value.querySelector<HTMLElement>(`:scope > .${ACTIONS_CLASS}`);
			if (existing?.dataset.signature === signature && !force) continue;
			existing?.remove();

			const actions = doc.createElement("div");
			actions.className = ACTIONS_CLASS;
			actions.dataset.signature = signature;
			const rows: Array<{ row: HTMLElement; explorer: HTMLButtonElement; tree: HTMLButtonElement; state: NativePathState }> = [];
			for (const path of paths) {
				const row = doc.createElement("span");
				row.className = ITEM_CLASS;
				row.title = path;
				const explorer = dot(doc, "explorer", "在资源管理器中打开并选中该文件");
				const tree = dot(doc, "tree", "在虚拟文档树中定位该文件");
				const state: NativePathState = { locator: path, absolute: path, exists: null };
				const run = (action: "reveal" | "locate") => {
					const target = state.absolute || path;
					if (action === "reveal") void plugin.revealBlockLink(target);
					else void plugin.locateBlockLink(target);
				};
				explorer.addEventListener("click", (event) => {
					event.preventDefault();
					event.stopPropagation();
					run("reveal");
				});
				tree.addEventListener("click", (event) => {
					event.preventDefault();
					event.stopPropagation();
					run("locate");
				});
				row.append(explorer, tree);
				actions.append(row);
				rows.push({ row, explorer, tree, state });
			}
			value.append(actions);

			void Promise.resolve(plugin.blockLinkState(paths))
				.then((states) => {
					if (disposed || !actions.isConnected) return;
					for (const entry of rows) {
						const hit = states.find((state) => state.locator === entry.state.locator);
						if (!hit) continue;
						entry.state.absolute = hit.absolute || entry.state.absolute;
						entry.state.exists = hit.exists;
						const missing = hit.exists === false;
						entry.row.classList.toggle("is-missing", missing);
						entry.explorer.classList.toggle("is-missing", missing);
						entry.tree.classList.toggle("is-missing", missing);
						entry.explorer.title = missing
							? "文件已不存在，在资源管理器中打开所在文件夹"
							: "在资源管理器中打开并选中该文件";
						entry.tree.title = missing
							? "文件已不存在，在虚拟文档树中定位所在文件夹"
							: "在虚拟文档树中定位该文件";
					}
				})
				.catch(() => undefined);
		}
	};

	const observer = new MutationObserver(() => schedule(false));
	observer.observe(doc.body, { childList: true, subtree: true });
	const onFocus = (): void => schedule(true);
	window.addEventListener("focus", onFocus);
	const offVault = [
		app.vault.on("create", () => schedule(true)),
		app.vault.on("delete", () => schedule(true)),
		app.vault.on("rename", () => schedule(true)),
	];
	schedule();

	return () => {
		disposed = true;
		if (timer) window.clearTimeout(timer);
		observer.disconnect();
		window.removeEventListener("focus", onFocus);
		for (const ref of offVault) app.vault.offref(ref);
		doc.querySelectorAll(`.${ACTIONS_CLASS}`).forEach((node) => node.remove());
	};
}