/**
 * Better Manager（2026-12-13 自建模块）。
 *
 * 参考 Better Plugins Manager 的使用方式，把「外部社区插件的分组、标签、
 * 备注、别名、搜索、批量启停」收进本插件的一个模块。它不是上游源码移植：
 * 上游 1.2.x 把插件配置、延迟启动和配置文件保护耦合在自己的 data.json 上，
 * 直接嵌进单插件 id 会改写宿主 data.json，所以这里按同一交互目标重写，
 * 只操作 Obsidian 公开的插件管理入口，不改 community-plugins.json。
 */
import {
	Menu,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	setIcon,
	type App,
	type PluginManifest,
} from "obsidian";
import {
	DEFAULT_BETTER_MANAGER_SETTINGS,
	colorForIndex,
	countByGroup,
	countByTag,
	displayName,
	filterPlugins,
	sanitizeSettings,
	slugify,
	uniqueName,
	type BetterManagerPluginView,
	type BetterManagerRecord,
	type BetterManagerSettings,
} from "./store";

export const VIEW_BETTER_MANAGER = "myobs-better-manager";

interface PluginsApi {
	manifests?: Record<string, PluginManifest>;
	plugins?: Record<string, unknown>;
	enabledPlugins?: Set<string> | string[];
	enablePlugin?: (id: string) => Promise<void> | void;
	disablePlugin?: (id: string) => Promise<void> | void;
	enablePluginAndSave?: (id: string) => Promise<void> | void;
	disablePluginAndSave?: (id: string) => Promise<void> | void;
}

interface SettingApi {
	open?: () => void;
	openTabById?: (id: string) => void;
}

function pluginApi(app: App): PluginsApi {
	return ((app as unknown as { plugins?: PluginsApi }).plugins ?? {}) as PluginsApi;
}

function settingApi(app: App): SettingApi {
	return ((app as unknown as { setting?: SettingApi }).setting ?? {}) as SettingApi;
}

function isEnabled(api: PluginsApi, id: string): boolean {
	if (api.plugins?.[id]) return true;
	const enabled = api.enabledPlugins;
	if (enabled instanceof Set) return enabled.has(id);
	if (Array.isArray(enabled)) return enabled.includes(id);
	return false;
}

function iconButton(
	parent: HTMLElement,
	icon: string,
	label: string,
	onClick: (event: MouseEvent) => void,
	cls = "",
): HTMLButtonElement {
	const button = parent.createEl("button", { cls: `myobs-bpm-icon-btn ${cls}`.trim() });
	button.type = "button";
	button.setAttribute("aria-label", label);
	button.title = label;
	setIcon(button, icon);
	button.addEventListener("click", onClick);
	return button;
}

class PromptModal extends Modal {
	constructor(
		app: App,
		private readonly title: string,
		private readonly placeholder: string,
		private readonly initial: string,
		private readonly onSubmit: (value: string) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.title);
		this.contentEl.addClass("myobs-bpm-prompt");
		const input = this.contentEl.createEl("input", { type: "text" });
		input.value = this.initial;
		input.placeholder = this.placeholder;
		input.addClass("myobs-bpm-prompt-input");
		const row = this.contentEl.createDiv({ cls: "myobs-bpm-prompt-actions" });
		const cancel = row.createEl("button", { text: "取消" });
		const submit = row.createEl("button", { text: "确定", cls: "mod-cta" });
		const done = (): void => {
			const value = input.value.trim();
			if (!value) return;
			this.close();
			this.onSubmit(value);
		};
		cancel.addEventListener("click", () => this.close());
		submit.addEventListener("click", done);
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				done();
			}
		});
		window.setTimeout(() => {
			input.focus();
			input.select();
		}, 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class ConfirmModal extends Modal {
	constructor(
		app: App,
		private readonly title: string,
		private readonly message: string,
		private readonly onConfirm: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.title);
		this.contentEl.createEl("p", { text: this.message });
		const row = this.contentEl.createDiv({ cls: "myobs-bpm-prompt-actions" });
		const cancel = row.createEl("button", { text: "取消" });
		const confirm = row.createEl("button", { text: "继续", cls: "mod-warning" });
		cancel.addEventListener("click", () => this.close());
		confirm.addEventListener("click", () => {
			this.close();
			this.onConfirm();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class BetterManagerModal extends Modal {
	private settings: BetterManagerSettings;
	private filter = {
		query: "",
		status: "all" as "all" | "enabled" | "disabled",
		group: null as string | null,
		tag: null as string | null,
	};
	private selected = new Set<string>();
	private currentId: string | null = null;
	private busy = false;

	private sidebarEl!: HTMLElement;
	private toolbarEl!: HTMLElement;
	private listEl!: HTMLElement;
	private detailEl!: HTMLElement;
	private countEl!: HTMLElement;

	constructor(
		app: App,
		private readonly plugin: BetterManagerPlugin,
	) {
		super(app);
		this.settings = plugin.settings;
	}

	onOpen(): void {
		this.modalEl.addClass("myobs-bpm-modal");
		this.contentEl.addClass("myobs-bpm-content");
		this.titleEl.setText("插件管理器");
		const shell = this.contentEl.createDiv({ cls: "myobs-bpm-shell" });
		this.sidebarEl = shell.createDiv({ cls: "myobs-bpm-side" });
		const main = shell.createDiv({ cls: "myobs-bpm-main" });
		this.toolbarEl = main.createDiv({ cls: "myobs-bpm-toolbar" });
		this.listEl = main.createDiv({ cls: "myobs-bpm-list" });
		this.detailEl = shell.createDiv({ cls: "myobs-bpm-detail" });
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private get api(): PluginsApi {
		return pluginApi(this.app);
	}

	private plugins(): BetterManagerPluginView[] {
		const manifests = this.api.manifests ?? {};
		const rows: BetterManagerPluginView[] = [];
		for (const manifest of Object.values(manifests)) {
			if (!manifest?.id || manifest.id === this.plugin.manifest.id) continue;
			const record = this.settings.records[manifest.id];
			const tags = (record?.tags ?? []).filter((id) =>
				this.settings.tags.some((tag) => tag.id === id),
			);
			const group = (record?.group ?? "") &&
				this.settings.groups.some((g) => g.id === record?.group)
				? (record?.group ?? "")
				: "";
			rows.push({
				id: manifest.id,
				name: manifest.name || manifest.id,
				alias: record?.alias ?? "",
				description: manifest.description || "",
				author: manifest.author || "",
				version: manifest.version || "",
				isDesktopOnly: manifest.isDesktopOnly === true,
				enabled: isEnabled(this.api, manifest.id),
				running: !!this.api.plugins?.[manifest.id],
				group,
				tags,
				note: record?.note ?? "",
			});
		}
		rows.sort((a, b) => displayName(a).localeCompare(displayName(b), "zh-CN"));
		return rows;
	}

	private visiblePlugins(): BetterManagerPluginView[] {
		return filterPlugins(this.plugins(), this.filter);
	}

	private record(id: string): BetterManagerRecord {
		return (
			this.settings.records[id] ?? {
				id,
				alias: "",
				group: "",
				tags: [],
				note: "",
			}
		);
	}

	private updateRecord(id: string, patch: Partial<BetterManagerRecord>): void {
		const previous = this.record(id);
		const next: BetterManagerRecord = { ...previous, ...patch, id };
		next.alias = next.alias.trim();
		next.group = next.group.trim();
		next.tags = Array.from(new Set(next.tags));
		if (!next.alias && !next.group && next.tags.length === 0 && !next.note.trim()) {
			delete this.settings.records[id];
		} else {
			this.settings.records[id] = next;
		}
		void this.plugin.saveSettings();
	}

	private async save(): Promise<void> {
		await this.plugin.saveSettings();
	}

	private render(): void {
		this.renderSidebar();
		this.renderToolbar();
		this.renderList();
		this.renderDetail();
	}

	private renderSidebar(): void {
		const sidebar = this.sidebarEl;
		sidebar.empty();
		const plugins = this.plugins();
		const groupCounts = countByGroup(plugins);
		const tagCounts = countByTag(plugins);

		const section = (title: string): HTMLElement => {
			const head = sidebar.createDiv({ cls: "myobs-bpm-side-head" });
			head.createSpan({ text: title });
			return head;
		};

		const nav = (label: string, count: number, active: boolean, onClick: () => void): void => {
			const row = sidebar.createDiv({ cls: `myobs-bpm-nav${active ? " is-active" : ""}` });
			row.createSpan({ cls: "myobs-bpm-nav-label", text: label });
			row.createSpan({ cls: "myobs-bpm-nav-count", text: String(count) });
			row.addEventListener("click", onClick);
		};

		section("视图");
		nav("全部插件", plugins.length, this.filter.status === "all" && !this.filter.group && !this.filter.tag, () => {
			this.filter = { ...this.filter, status: "all", group: null, tag: null };
			this.renderSidebar();
			this.renderList();
		});
		nav("已启用", plugins.filter((p) => p.enabled).length, this.filter.status === "enabled", () => {
			this.filter = { ...this.filter, status: "enabled", group: null, tag: null };
			this.renderSidebar();
			this.renderList();
		});
		nav("已停用", plugins.filter((p) => !p.enabled).length, this.filter.status === "disabled", () => {
			this.filter = { ...this.filter, status: "disabled", group: null, tag: null };
			this.renderSidebar();
			this.renderList();
		});

		const groupHead = section("分组");
		iconButton(
			groupHead,
			"plus",
			"新建分组",
			() =>
				new PromptModal(this.app, "新建分组", "例如：编辑、同步、视觉", "", (value) => {
					const taken = new Set(this.settings.groups.map((g) => g.name));
					const name = uniqueName(value, taken);
					const id = slugify(name) || `group-${Date.now()}`;
					this.settings.groups.push({
						id: this.settings.groups.some((g) => g.id === id) ? `${id}-${Date.now()}` : id,
						name,
						color: colorForIndex(this.settings.groups.length),
					});
					void this.save();
					this.renderSidebar();
					this.renderList();
					this.renderDetail();
				}).open(),
			"is-mini",
		);
		for (const group of this.settings.groups) {
			const row = sidebar.createDiv({
				cls: `myobs-bpm-nav${this.filter.group === group.id ? " is-active" : ""}`,
			});
			const dot = row.createSpan({ cls: "myobs-bpm-dot" });
			dot.style.backgroundColor = group.color;
			row.createSpan({ cls: "myobs-bpm-nav-label", text: group.name });
			row.createSpan({
				cls: "myobs-bpm-nav-count",
				text: String(groupCounts.get(group.id) ?? 0),
			});
			row.addEventListener("click", () => {
				this.filter = { ...this.filter, group: this.filter.group === group.id ? null : group.id, tag: null, status: "all" };
				this.renderSidebar();
				this.renderList();
			});
			iconButton(row, "more-horizontal", "分组操作", (event) => {
				event.stopPropagation();
				const menu = new Menu();
				menu.addItem((item) =>
					item.setTitle("重命名").setIcon("pencil").onClick(() => {
						new PromptModal(this.app, "重命名分组", group.name, group.name, (value) => {
							group.name = value;
							void this.save();
							this.render();
						}).open();
					}),
				);
				menu.addItem((item) =>
					item.setTitle("删除分组").setIcon("trash").onClick(() => {
						this.settings.groups = this.settings.groups.filter((g) => g.id !== group.id);
						for (const record of Object.values(this.settings.records)) {
							if (record.group === group.id) record.group = "";
						}
						if (this.filter.group === group.id) this.filter.group = null;
						void this.save();
						this.render();
					}),
				);
				menu.showAtMouseEvent(event);
			}, "is-mini is-row-menu");
		}

		const tagHead = section("标签");
		iconButton(
			tagHead,
			"plus",
			"新建标签",
			() =>
				new PromptModal(this.app, "新建标签", "例如：核心、待整理", "", (value) => {
					const taken = new Set(this.settings.tags.map((t) => t.name));
					const name = uniqueName(value, taken);
					const id = slugify(name) || `tag-${Date.now()}`;
					this.settings.tags.push({
						id: this.settings.tags.some((t) => t.id === id) ? `${id}-${Date.now()}` : id,
						name,
						color: colorForIndex(this.settings.tags.length + 3),
					});
					void this.save();
					this.renderSidebar();
					this.renderList();
				}).open(),
			"is-mini",
		);
		for (const tag of this.settings.tags) {
			const row = sidebar.createDiv({
				cls: `myobs-bpm-nav${this.filter.tag === tag.id ? " is-active" : ""}`,
			});
			const dot = row.createSpan({ cls: "myobs-bpm-dot" });
			dot.style.backgroundColor = tag.color;
			row.createSpan({ cls: "myobs-bpm-nav-label", text: `#${tag.name}` });
			row.createSpan({
				cls: "myobs-bpm-nav-count",
				text: String(tagCounts.get(tag.id) ?? 0),
			});
			row.addEventListener("click", () => {
				this.filter = { ...this.filter, tag: this.filter.tag === tag.id ? null : tag.id, group: null, status: "all" };
				this.renderSidebar();
				this.renderList();
			});
			iconButton(row, "more-horizontal", "标签操作", (event) => {
				event.stopPropagation();
				const menu = new Menu();
				menu.addItem((item) =>
					item.setTitle("重命名").setIcon("pencil").onClick(() => {
						new PromptModal(this.app, "重命名标签", tag.name, tag.name, (value) => {
							tag.name = value;
							void this.save();
							this.render();
						}).open();
					}),
				);
				menu.addItem((item) =>
					item.setTitle("删除标签").setIcon("trash").onClick(() => {
						this.settings.tags = this.settings.tags.filter((t) => t.id !== tag.id);
						for (const record of Object.values(this.settings.records)) {
							record.tags = record.tags.filter((id) => id !== tag.id);
						}
						if (this.filter.tag === tag.id) this.filter.tag = null;
						void this.save();
						this.render();
					}),
				);
				menu.showAtMouseEvent(event);
			}, "is-mini is-row-menu");
		}
	}

	private renderToolbar(): void {
		const bar = this.toolbarEl;
		bar.empty();
		const search = bar.createEl("input", {
			type: "search",
			placeholder: "搜索名称、id、作者、备注…",
			cls: "myobs-bpm-search",
		});
		search.value = this.filter.query;
		search.addEventListener("input", () => {
			this.filter.query = search.value;
			this.renderList();
		});
		this.countEl = bar.createSpan({ cls: "myobs-bpm-count" });
		const selectAll = bar.createEl("button", { text: "全选可见", cls: "myobs-bpm-text-btn" });
		selectAll.addEventListener("click", () => {
			for (const plugin of this.visiblePlugins()) this.selected.add(plugin.id);
			this.renderList();
			this.renderToolbarActions();
		});
		const clear = bar.createEl("button", { text: "清空选择", cls: "myobs-bpm-text-btn" });
		clear.addEventListener("click", () => {
			this.selected.clear();
			this.renderList();
			this.renderToolbarActions();
		});
		const actions = bar.createDiv({ cls: "myobs-bpm-batch" });
		actions.setAttribute("data-role", "batch");
		this.renderToolbarActions();
	}

	private renderToolbarActions(): void {
		const bar = this.toolbarEl.querySelector('[data-role="batch"]');
		if (!(bar instanceof HTMLElement)) return;
		bar.empty();
		if (this.countEl) {
			this.countEl.setText(this.selected.size ? `已选 ${this.selected.size}` : "");
		}
		const enable = bar.createEl("button", {
			text: "启用所选",
			cls: "myobs-bpm-text-btn mod-cta",
		});
		enable.disabled = this.selected.size === 0 || this.busy;
		enable.addEventListener("click", () => void this.batchSet(true));
		const disable = bar.createEl("button", {
			text: "停用所选",
			cls: "myobs-bpm-text-btn mod-warning",
		});
		disable.disabled = this.selected.size === 0 || this.busy;
		disable.addEventListener("click", () => void this.batchSet(false));
	}

	private renderList(): void {
		const list = this.listEl;
		list.empty();
		const rows = this.visiblePlugins();
		if (this.countEl) {
			this.countEl.setText(
				this.selected.size ? `已选 ${this.selected.size} · 显示 ${rows.length}` : `显示 ${rows.length}`,
			);
		}
		if (!rows.length) {
			list.createDiv({ cls: "myobs-bpm-empty", text: "没有匹配的插件" });
			return;
		}
		for (const plugin of rows) {
			const row = list.createDiv({
				cls: `myobs-bpm-row${this.currentId === plugin.id ? " is-current" : ""}${
					plugin.enabled ? "" : " is-off"
				}`,
			});
			const check = row.createEl("input", { type: "checkbox", cls: "myobs-bpm-check" });
			check.checked = this.selected.has(plugin.id);
			check.addEventListener("click", (event) => event.stopPropagation());
			check.addEventListener("change", () => {
				if (check.checked) this.selected.add(plugin.id);
				else this.selected.delete(plugin.id);
				this.renderToolbarActions();
			});
			const icon = row.createDiv({ cls: "myobs-bpm-avatar" });
			setIcon(icon, plugin.enabled ? "plug" : "plug-zap");
			const body = row.createDiv({ cls: "myobs-bpm-row-body" });
			const title = body.createDiv({ cls: "myobs-bpm-row-title" });
			title.createSpan({ text: displayName(plugin), cls: "myobs-bpm-name" });
			if (plugin.alias) title.createSpan({ text: plugin.name, cls: "myobs-bpm-original" });
			const meta = body.createDiv({ cls: "myobs-bpm-row-meta" });
			meta.createSpan({ text: plugin.id });
			meta.createSpan({ text: `v${plugin.version}` });
			if (plugin.author) meta.createSpan({ text: plugin.author });
			if (this.settings.showDescriptions && plugin.description) {
				body.createDiv({ cls: "myobs-bpm-desc", text: plugin.description });
			}
			const badges = body.createDiv({ cls: "myobs-bpm-badges" });
			if (plugin.group) {
				const group = this.settings.groups.find((g) => g.id === plugin.group);
				if (group) {
					const badge = badges.createSpan({ cls: "myobs-bpm-badge", text: group.name });
					badge.style.borderColor = group.color;
					badge.style.color = group.color;
				}
			}
			for (const tagId of plugin.tags) {
				const tag = this.settings.tags.find((t) => t.id === tagId);
				if (!tag) continue;
				const badge = badges.createSpan({ cls: "myobs-bpm-badge", text: `#${tag.name}` });
				badge.style.borderColor = tag.color;
				badge.style.color = tag.color;
			}
			if (plugin.note) badges.createSpan({ cls: "myobs-bpm-badge is-muted", text: "有备注" });
			const right = row.createDiv({ cls: "myobs-bpm-row-right" });
			const status = right.createSpan({
				cls: `myobs-bpm-status ${plugin.enabled ? "is-on" : "is-off"}`,
				text: plugin.enabled ? (plugin.running ? "运行中" : "已启用") : "已停用",
			});
			status.title = plugin.running ? "已加载到内存" : plugin.enabled ? "已启用，未加载" : "已停用";
			const toggle = right.createEl("button", {
				cls: `myobs-bpm-switch${plugin.enabled ? " is-on" : ""}`,
				attr: { "aria-label": plugin.enabled ? "停用" : "启用" },
			});
			toggle.type = "button";
			toggle.addEventListener("click", (event) => {
				event.stopPropagation();
				void this.setPluginEnabled(plugin.id, !plugin.enabled);
			});
			row.addEventListener("click", () => {
				this.currentId = plugin.id;
				this.renderList();
				this.renderDetail();
			});
		}
	}

	private renderDetail(): void {
		const detail = this.detailEl;
		detail.empty();
		const id = this.currentId;
		if (!id) {
			detail.createDiv({ cls: "myobs-bpm-detail-empty", text: "选择一个插件查看分组、标签和备注" });
			return;
		}
		const plugin = this.plugins().find((row) => row.id === id);
		if (!plugin) {
			detail.createDiv({ cls: "myobs-bpm-detail-empty", text: "插件已不在已安装列表中" });
			return;
		}
		const head = detail.createDiv({ cls: "myobs-bpm-detail-head" });
		const title = head.createDiv();
		title.createDiv({ cls: "myobs-bpm-detail-title", text: displayName(plugin) });
		title.createDiv({ cls: "myobs-bpm-detail-sub", text: `${plugin.id} · v${plugin.version}` });
		const actions = detail.createDiv({ cls: "myobs-bpm-detail-actions" });
		const toggle = actions.createEl("button", {
			text: plugin.enabled ? "停用" : "启用",
			cls: plugin.enabled ? "mod-warning" : "mod-cta",
		});
		toggle.addEventListener("click", () => void this.setPluginEnabled(plugin.id, !plugin.enabled));
		const settings = actions.createEl("button", { text: "打开设置" });
		settings.addEventListener("click", () => {
			const api = settingApi(this.app);
			api.open?.();
			api.openTabById?.(plugin.id);
		});

		const field = (label: string, description?: string): HTMLElement => {
			const wrap = detail.createDiv({ cls: "myobs-bpm-field" });
			wrap.createDiv({ cls: "myobs-bpm-field-label", text: label });
			if (description) wrap.createDiv({ cls: "myobs-bpm-field-desc", text: description });
			return wrap;
		};

		const aliasWrap = field("显示名", "留空使用插件原名；只影响本管理器里的显示。");
		const alias = aliasWrap.createEl("input", { type: "text", cls: "myobs-bpm-input" });
		alias.value = plugin.alias;
		alias.placeholder = plugin.name;
		alias.addEventListener("change", () => {
			this.updateRecord(plugin.id, { alias: alias.value });
			this.renderList();
			this.renderDetail();
		});

		const groupWrap = field("分组");
		const groupSelect = groupWrap.createEl("select", { cls: "myobs-bpm-input" });
		const none = groupSelect.createEl("option", { text: "未分组", value: "" });
		none.selected = !plugin.group;
		for (const group of this.settings.groups) {
			const option = groupSelect.createEl("option", { text: group.name, value: group.id });
			option.selected = plugin.group === group.id;
		}
		groupSelect.addEventListener("change", () => {
			this.updateRecord(plugin.id, { group: groupSelect.value });
			this.renderSidebar();
			this.renderList();
			this.renderDetail();
		});

		const tagWrap = field("标签", "用逗号分隔；不存在的标签会自动创建。");
		const tagInput = tagWrap.createEl("input", { type: "text", cls: "myobs-bpm-input" });
		tagInput.value = plugin.tags
			.map((tagId) => this.settings.tags.find((tag) => tag.id === tagId)?.name ?? tagId)
			.filter(Boolean)
			.join(", ");
		tagInput.placeholder = "核心, 待整理";
		tagInput.addEventListener("change", () => {
			const names = tagInput.value
				.split(/[,，]/)
				.map((name) => name.trim())
				.filter(Boolean);
			const ids: string[] = [];
			for (const name of names) {
				let tag = this.settings.tags.find(
					(item) => item.name.toLowerCase() === name.toLowerCase(),
				);
				if (!tag) {
					tag = {
						id: slugify(name) || `tag-${Date.now()}`,
						name,
						color: colorForIndex(this.settings.tags.length + 3),
					};
					if (this.settings.tags.some((item) => item.id === tag?.id)) {
						tag.id = `${tag.id}-${Date.now()}`;
					}
					this.settings.tags.push(tag);
				}
				ids.push(tag.id);
			}
			this.updateRecord(plugin.id, { tags: ids });
			this.renderSidebar();
			this.renderList();
			this.renderDetail();
		});

		const noteWrap = field("备注");
		const note = noteWrap.createEl("textarea", { cls: "myobs-bpm-input myobs-bpm-note" });
		note.value = plugin.note;
		note.placeholder = "这个插件负责什么、为什么停用、替代品是什么…";
		note.addEventListener("change", () => {
			this.updateRecord(plugin.id, { note: note.value });
			this.renderList();
		});

		if (plugin.description) {
			const descWrap = field("插件描述");
			descWrap.createDiv({ cls: "myobs-bpm-readonly", text: plugin.description });
		}
		const metaWrap = field("插件信息");
		metaWrap.createDiv({
			cls: "myobs-bpm-readonly",
			text: `${plugin.author || "未知作者"} · ${plugin.isDesktopOnly ? "仅桌面端" : "桌面/移动端"} · ${
				plugin.running ? "已加载" : plugin.enabled ? "已启用未加载" : "未启用"
			}`,
		});

		const footer = detail.createDiv({ cls: "myobs-bpm-detail-footer" });
		const clear = footer.createEl("button", { text: "清除本插件记录", cls: "mod-warning" });
		clear.disabled = !this.settings.records[plugin.id];
		clear.addEventListener("click", () => {
			delete this.settings.records[plugin.id];
			void this.save();
			this.renderSidebar();
			this.renderList();
			this.renderDetail();
		});
	}

	private async applyPluginState(id: string, enabled: boolean): Promise<void> {
		const api = this.api;
		const method = enabled
			? api.enablePluginAndSave ?? api.enablePlugin
			: api.disablePluginAndSave ?? api.disablePlugin;
		if (typeof method !== "function") {
			throw new Error("当前 Obsidian 没有暴露插件启停入口");
		}
		await method.call(api, id);
	}

	private async setPluginEnabled(id: string, enabled: boolean): Promise<void> {
		if (this.busy) return;
		const plugin = this.plugins().find((row) => row.id === id);
		if (!plugin) return;
		if (id === this.plugin.manifest.id) return;
		this.busy = true;
		try {
			await this.applyPluginState(id, enabled);
			new Notice(`${displayName(plugin)} 已${enabled ? "启用" : "停用"}`, 2500);
		} catch (error) {
			console.error(`[better-manager] ${enabled ? "enable" : "disable"} ${id} failed`, error);
			new Notice(`${displayName(plugin)} ${enabled ? "启用" : "停用"}失败：${String(error)}`, 6000);
		} finally {
			this.busy = false;
			window.setTimeout(() => this.render(), 120);
		}
	}

	private async batchSet(enabled: boolean): Promise<void> {
		const ids = Array.from(this.selected).filter((id) => id !== this.plugin.manifest.id);
		if (!ids.length || this.busy) return;
		const run = async (): Promise<void> => {
			this.busy = true;
			let ok = 0;
			let failed = 0;
			for (const id of ids) {
				try {
					await this.applyPluginState(id, enabled);
					ok++;
				} catch (error) {
					failed++;
					console.error(`[better-manager] batch ${enabled ? "enable" : "disable"} ${id} failed`, error);
				}
				await new Promise((resolve) => window.setTimeout(resolve, 80));
			}
			this.busy = false;
			new Notice(
				`批量${enabled ? "启用" : "停用"}完成：成功 ${ok}${failed ? `，失败 ${failed}` : ""}`,
				5000,
			);
			this.selected.clear();
			this.render();
		};
		if (this.settings.confirmBatch) {
			new ConfirmModal(
				this.app,
				`批量${enabled ? "启用" : "停用"} ${ids.length} 个插件`,
				enabled
					? "启用会立即加载这些插件，插件较多时可能卡顿几秒。继续？"
					: "停用会立即卸载这些插件；若插件里有未保存状态，Obsidian 会按自己的流程处理。继续？",
				() => void run(),
			).open();
		} else {
			await run();
		}
	}
}

export default class BetterManagerPlugin extends Plugin {
	settings: BetterManagerSettings = { ...DEFAULT_BETTER_MANAGER_SETTINGS };
	private modal: BetterManagerModal | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.addRibbonIcon("folder-cog", "插件管理器", () => this.openManager());
		this.addCommand({
			id: "open-better-manager",
			name: "打开插件管理器",
			callback: () => this.openManager(),
		});
		this.addCommand({
			id: "toggle-better-manager-descriptions",
			name: "插件管理器：切换插件描述显示",
			callback: async () => {
				this.settings.showDescriptions = !this.settings.showDescriptions;
				await this.saveSettings();
				this.modal?.close();
				this.openManager();
			},
		});
		this.addSettingTab(new BetterManagerSettingTab(this.app, this));
	}

	onunload(): void {
		this.modal?.close();
		this.modal = null;
	}

	private async loadSettings(): Promise<void> {
		this.settings = sanitizeSettings(await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	openManager(): void {
		this.modal?.close();
		this.modal = new BetterManagerModal(this.app, this);
		this.modal.open();
	}
}

class BetterManagerSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly owner: BetterManagerPlugin,
	) {
		super(app, owner);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl("h2", { text: "插件管理器" });
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"分组、标签、备注和自定义显示名只保存在本插件的数据里；启用/停用直接调用 Obsidian 的插件管理入口，不改 community-plugins.json。",
		});
		new Setting(containerEl)
			.setName("批量启停前确认")
			.setDesc("一次启用/停用多个插件时弹确认框。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.confirmBatch).onChange(async (value) => {
					this.owner.settings.confirmBatch = value;
					await this.owner.saveSettings();
				}),
			);
		new Setting(containerEl)
			.setName("列表显示插件描述")
			.setDesc("关闭后列表更紧凑，描述仍会出现在右侧详情里。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.showDescriptions).onChange(async (value) => {
					this.owner.settings.showDescriptions = value;
					await this.owner.saveSettings();
				}),
			);
		new Setting(containerEl)
			.setName("打开插件管理器")
			.setDesc("也可以点左侧 ribbon 的插件管理器图标，或运行命令「打开插件管理器」。")
			.addButton((button) =>
				button.setButtonText("打开").setCta().onClick(() => this.owner.openManager()),
			);
		new Setting(containerEl)
			.setName("统计")
			.setDesc(
				`已记录 ${Object.keys(this.owner.settings.records).length} 个插件 · ${
					this.owner.settings.groups.length
				} 个分组 · ${this.owner.settings.tags.length} 个标签`,
			);
	}
}
