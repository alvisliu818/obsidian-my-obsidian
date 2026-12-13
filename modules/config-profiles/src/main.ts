/**
 * 配置方案（Config Profiles，2026-12-13 自建模块）。
 *
 * 一套方案 = 宿主顶层设置 + 每个模块的启停与数据片。方案文件存在插件目录
 * 的 `config-profiles/*.json`，切换时由宿主一次性替换整份 data.json；
 * `config-profiles` 自己的数据不在方案里，所以「当前方案」指针不会被回滚。
 *
 * 面板三层：
 *   方案     —— 保存/覆盖/复制/重命名/删除/切换；切换前自动备份当前配置。
 *   模块启动 —— 逐个模块开关；直接写宿主设置并即时启停。
 *   模块配置 —— 逐模块 JSON 编辑（预演/应用/重载），用于改模块内部设置。
 */
import {
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	normalizePath,
	type App,
} from "obsidian";
import {
	CONFIG_PROFILE_DIR,
	isConfigProfileFile,
	profileFileName,
	sanitizeProfileName,
	summarizeProfile,
	type ConfigProfileFile,
	type ConfigProfileModuleInfo,
	type ConfigProfileSnapshot,
	type ConfigProfileSummary,
} from "../../shared/configProfiles";

type Tab = "profiles" | "modules" | "data";

interface ConfigProfilesHost {
	configSnapshot(): ConfigProfileSnapshot;
	configModules(): ConfigProfileModuleInfo[];
	configApply(snapshot: ConfigProfileSnapshot): Promise<{
		ok: boolean;
		changed: string[];
		enabled: number;
		total: number;
		error?: string;
	}>;
	configSetModuleEnabled(id: string, enabled: boolean): Promise<boolean>;
	configReloadApp(): void;
	moduleDataSlice(id: string): unknown;
	setModuleData(id: string, data: unknown, reload?: boolean): Promise<boolean>;
	reloadModule(id: string): Promise<void>;
}

interface ConfigProfilesData {
	activeProfile: string;
	lastAppliedAt: number;
}

const DEFAULT_DATA: ConfigProfilesData = { activeProfile: "", lastAppliedAt: 0 };

function clone<T>(value: T): T {
	try {
		return JSON.parse(JSON.stringify(value)) as T;
	} catch {
		return value;
	}
}

function formatBytes(bytes: number): string {
	if (!bytes) return "0 B";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatTime(ms: number): string {
	if (!ms) return "—";
	try {
		return new Date(ms).toLocaleString("zh-CN", { hour12: false });
	} catch {
		return "—";
	}
}

function stateLabel(state: string): string {
	switch (state) {
		case "live":
			return "运行中";
		case "booting":
			return "启动中";
		case "pending":
			return "待启动";
		case "disabled":
			return "已关闭";
		case "failed":
			return "启动失败";
		case "standalone":
			return "让位独立版";
		case "safe-skip":
			return "安全模式跳过";
		case "mobile-skip":
			return "移动端跳过";
		default:
			return state;
	}
}

class PromptModal extends Modal {
	constructor(
		app: App,
		private readonly title: string,
		private readonly placeholder: string,
		private readonly initial: string,
		private readonly multiline: boolean,
		private readonly onSubmit: (value: string) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.title);
		this.contentEl.addClass("myobs-cfg-prompt");
		const input = this.multiline
			? this.contentEl.createEl("textarea", { cls: "myobs-cfg-input" })
			: this.contentEl.createEl("input", { type: "text", cls: "myobs-cfg-input" });
		input.value = this.initial;
		input.placeholder = this.placeholder;
		if (input instanceof HTMLTextAreaElement) input.rows = 2;
		const row = this.contentEl.createDiv({ cls: "myobs-cfg-prompt-actions" });
		const cancel = row.createEl("button", { text: "取消" });
		const submit = row.createEl("button", { text: "确定", cls: "mod-cta" });
		const done = (): void => {
			const value = input.value.trim();
			if (!this.multiline && !value) return;
			this.close();
			this.onSubmit(value);
		};
		cancel.addEventListener("click", () => this.close());
		submit.addEventListener("click", done);
		input.addEventListener("keydown", (event) => {
			const key = (event as KeyboardEvent).key;
			const shift = (event as KeyboardEvent).shiftKey;
			if (key === "Enter" && !(shift && this.multiline)) {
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
		private readonly confirmText: string,
		private readonly onConfirm: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.title);
		this.contentEl.createEl("p", { text: this.message, cls: "myobs-cfg-confirm-text" });
		const row = this.contentEl.createDiv({ cls: "myobs-cfg-prompt-actions" });
		const cancel = row.createEl("button", { text: "取消" });
		const confirm = row.createEl("button", { text: this.confirmText, cls: "mod-warning" });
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

class ConfigProfilesModal extends Modal {
	private tab: Tab = "profiles";
	private profiles: ConfigProfileSummary[] = [];
	private loading = false;
	private selectedModuleId: string | null = null;
	private moduleQuery = "";
	private moduleFilter: "all" | "enabled" | "disabled" = "all";
	private activeName: string;
	private lastAppliedAt: number;

	private tabsEl!: HTMLElement;
	private bodyEl!: HTMLElement;
	private statusEl!: HTMLElement;

	constructor(
		app: App,
		private readonly plugin: ConfigProfilesPlugin,
	) {
		super(app);
		this.activeName = plugin.data.activeProfile;
		this.lastAppliedAt = plugin.data.lastAppliedAt;
	}

	onOpen(): void {
		this.modalEl.addClass("myobs-cfg-modal");
		this.contentEl.addClass("myobs-cfg-content");
		this.titleEl.setText("配置方案");
		const head = this.contentEl.createDiv({ cls: "myobs-cfg-head" });
		head.createDiv({
			cls: "myobs-cfg-subtitle",
			text: "切换整套插件配置：启动哪些模块、每个模块内部的具体设置。",
		});
		this.statusEl = head.createDiv({ cls: "myobs-cfg-status" });
		this.tabsEl = this.contentEl.createDiv({ cls: "myobs-cfg-tabs" });
		this.bodyEl = this.contentEl.createDiv({ cls: "myobs-cfg-body" });
		this.renderTabs();
		void this.reloadProfiles().then(() => this.render());
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private host(): ConfigProfilesHost | null {
		const plugins = (this.app as unknown as {
			plugins?: { plugins?: Record<string, unknown> };
		}).plugins?.plugins;
		const host = plugins?.[this.plugin.manifest.id] as ConfigProfilesHost | undefined;
		return host && typeof host.configSnapshot === "function" ? host : null;
	}

	private profileDir(): string {
		const dir = this.plugin.manifest.dir ?? `.obsidian/plugins/${this.plugin.manifest.id}`;
		return normalizePath(`${dir}/${CONFIG_PROFILE_DIR}`);
	}

	private async ensureDir(): Promise<void> {
		const adapter = this.app.vault.adapter;
		const dir = this.profileDir();
		if (await adapter.exists(dir)) return;
		const parts = dir.split("/").filter(Boolean);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (!(await adapter.exists(current))) {
				try {
					await adapter.mkdir(current);
				} catch {
					/* 并发创建 */
				}
			}
		}
	}

	private async reloadProfiles(): Promise<void> {
		this.loading = true;
		this.renderStatus();
		try {
			await this.ensureDir();
			const adapter = this.app.vault.adapter;
			const listing = await adapter.list(this.profileDir());
			const names = (listing.files ?? [])
				.filter((path) => path.toLowerCase().endsWith(".json"))
				.map((path) => path.split("/").pop() ?? path)
				.filter(Boolean)
				.sort((a, b) => a.localeCompare(b, "zh-CN"));
			const out: ConfigProfileSummary[] = [];
			for (const fileName of names) {
				const path = `${this.profileDir()}/${fileName}`;
				try {
					const text = await adapter.read(path);
					const raw = JSON.parse(text) as unknown;
					const summary = summarizeProfile(
						raw,
						new TextEncoder().encode(text).length,
						fileName === profileFileName(this.activeName),
						fileName.replace(/\.json$/i, ""),
					);
					if (summary) out.push(summary);
				} catch (error) {
					console.warn(`[config-profiles] 读取方案失败：${fileName}`, error);
				}
			}
			this.profiles = out.sort((a, b) => b.updatedAt - a.updatedAt);
		} catch (error) {
			console.error("[config-profiles] 读取方案目录失败", error);
			new Notice("读取配置方案失败，详情见控制台");
		} finally {
			this.loading = false;
		}
	}

	private render(): void {
		this.renderTabs();
		this.renderStatus();
		this.bodyEl.empty();
		if (this.loading) {
			this.bodyEl.createDiv({ cls: "myobs-cfg-empty", text: "正在读取方案…" });
			return;
		}
		if (this.tab === "profiles") this.renderProfiles();
		else if (this.tab === "modules") this.renderModules();
		else this.renderModuleData();
	}

	private renderTabs(): void {
		this.tabsEl.empty();
		const items: Array<{ id: Tab; label: string }> = [
			{ id: "profiles", label: "方案" },
			{ id: "modules", label: "模块启动" },
			{ id: "data", label: "模块配置" },
		];
		for (const item of items) {
			const button = this.tabsEl.createEl("button", {
				text: item.label,
				cls: `myobs-cfg-tab${this.tab === item.id ? " is-active" : ""}`,
			});
			button.addEventListener("click", () => {
				this.tab = item.id;
				this.render();
			});
		}
	}

	private renderStatus(): void {
		if (!this.statusEl) return;
		this.statusEl.empty();
		const host = this.host();
		const modules = (host?.configModules() ?? []).filter(
			(module) => module.id !== "config-profiles",
		);
		const enabled = modules.filter((m) => m.enabled).length;
		this.statusEl.createSpan({
			text: this.activeName ? `当前方案：${this.activeName}` : "当前方案：未命名",
		});
		this.statusEl.createSpan({ text: `模块 ${enabled}/${modules.length}` });
		if (this.lastAppliedAt) {
			this.statusEl.createSpan({ text: `上次切换 ${formatTime(this.lastAppliedAt)}` });
		}
	}

	private renderProfiles(): void {
		this.bodyEl.empty();
		const host = this.host();
		if (!host) {
			this.bodyEl.createDiv({ cls: "myobs-cfg-empty", text: "宿主接口未就绪，请重启插件后再试。" });
			return;
		}
		const toolbar = this.bodyEl.createDiv({ cls: "myobs-cfg-toolbar" });
		const saveNew = toolbar.createEl("button", { text: "保存当前为新方案", cls: "mod-cta" });
		saveNew.addEventListener("click", () => this.saveCurrentAsNew());
		const refresh = toolbar.createEl("button", { text: "刷新" });
		refresh.addEventListener("click", () => {
			void this.reloadProfiles().then(() => this.render());
		});
		const importBtn = toolbar.createEl("button", { text: "从剪贴板导入" });
		importBtn.addEventListener("click", () => void this.importFromClipboard());
		const openDir = toolbar.createEl("button", { text: "打开方案目录" });
		openDir.addEventListener("click", () => void this.openProfileDir());

		const current = toolbar.createDiv({ cls: "myobs-cfg-current" });
		current.createSpan({
			text: this.activeName
				? `当前方案「${this.activeName}」的改动只有在点「用当前覆盖」后才写回方案`
				: "还没有命名方案。先把当前整套配置保存成一个方案。",
		});

		if (!this.profiles.length) {
			this.bodyEl.createDiv({
				cls: "myobs-cfg-empty",
				text: "还没有方案。点上方「保存当前为新方案」，之后可随时切换。",
			});
			return;
		}
		const list = this.bodyEl.createDiv({ cls: "myobs-cfg-profile-list" });
		for (const profile of this.profiles) {
			const card = list.createDiv({
				cls: `myobs-cfg-profile${profile.active ? " is-active" : ""}`,
			});
			const main = card.createDiv({ cls: "myobs-cfg-profile-main" });
			const title = main.createDiv({ cls: "myobs-cfg-profile-title" });
			title.createSpan({ text: profile.name, cls: "myobs-cfg-profile-name" });
			if (profile.active) title.createSpan({ cls: "myobs-cfg-badge", text: "当前" });
			if (profile.description) {
				main.createDiv({ cls: "myobs-cfg-profile-desc", text: profile.description });
			}
			const meta = main.createDiv({ cls: "myobs-cfg-profile-meta" });
			meta.createSpan({ text: `${profile.enabled}/${profile.modules} 个模块开启` });
			meta.createSpan({ text: formatBytes(profile.bytes) });
			meta.createSpan({ text: `更新 ${formatTime(profile.updatedAt)}` });
			const actions = card.createDiv({ cls: "myobs-cfg-profile-actions" });
			const apply = actions.createEl("button", {
				text: "切换到此方案",
				cls: profile.active ? "" : "mod-cta",
			});
			apply.disabled = profile.active;
			apply.addEventListener("click", () => this.confirmApply(profile));
			const overwrite = actions.createEl("button", { text: "用当前覆盖" });
			overwrite.addEventListener("click", () => this.overwrite(profile));
			const dup = actions.createEl("button", { text: "复制" });
			dup.addEventListener("click", () => this.duplicate(profile));
			const rename = actions.createEl("button", { text: "重命名" });
			rename.addEventListener("click", () => this.rename(profile));
			const exportBtn = actions.createEl("button", { text: "导出到剪贴板" });
			exportBtn.addEventListener("click", () => void this.exportToClipboard(profile));
			const remove = actions.createEl("button", { text: "删除", cls: "mod-warning" });
			remove.addEventListener("click", () => this.remove(profile));
		}
	}

	private renderModules(): void {
		this.bodyEl.empty();
		const host = this.host();
		if (!host) {
			this.bodyEl.createDiv({ cls: "myobs-cfg-empty", text: "宿主接口未就绪。" });
			return;
		}
		const modules = host.configModules().filter((module) => module.id !== "config-profiles");
		const toolbar = this.bodyEl.createDiv({ cls: "myobs-cfg-toolbar" });
		const search = toolbar.createEl("input", {
			type: "search",
			cls: "myobs-cfg-search",
			placeholder: "搜索模块名 / id / 说明…",
		});
		search.value = this.moduleQuery;
		search.addEventListener("input", () => {
			this.moduleQuery = search.value;
			this.renderModules();
		});
		const filters: Array<{ id: "all" | "enabled" | "disabled"; label: string }> = [
			{ id: "all", label: "全部" },
			{ id: "enabled", label: "已启动" },
			{ id: "disabled", label: "已关闭" },
		];
		for (const filter of filters) {
			const button = toolbar.createEl("button", {
				text: filter.label,
				cls: `myobs-cfg-text-btn${this.moduleFilter === filter.id ? " is-active" : ""}`,
			});
			button.addEventListener("click", () => {
				this.moduleFilter = filter.id;
				this.renderModules();
			});
		}
		const bulk = toolbar.createDiv({ cls: "myobs-cfg-bulk" });
		const visible = () => this.filteredModules(modules);
		const allOn = bulk.createEl("button", { text: "启用可见", cls: "myobs-cfg-text-btn" });
		allOn.addEventListener("click", () => void this.bulkModules(visible(), true));
		const allOff = bulk.createEl("button", { text: "关闭可见", cls: "myobs-cfg-text-btn mod-warning" });
		allOff.addEventListener("click", () => void this.bulkModules(visible(), false));
		const saveToProfile = bulk.createEl("button", {
			text: this.activeName ? `保存到「${this.activeName}」` : "保存到新方案",
			cls: "mod-cta",
		});
		saveToProfile.addEventListener("click", () => void this.saveModulesToProfile());

		const rows = this.filteredModules(modules);
		const counts = this.bodyEl.createDiv({ cls: "myobs-cfg-counts" });
		counts.createSpan({
			text: `显示 ${rows.length} / ${modules.length} · 已启动 ${modules.filter((m) => m.enabled).length}`,
		});
		const list = this.bodyEl.createDiv({ cls: "myobs-cfg-module-list" });
		for (const module of rows) {
			const row = list.createDiv({ cls: "myobs-cfg-module-row" });
			const check = row.createEl("input", { type: "checkbox", cls: "myobs-cfg-check" });
			check.checked = module.enabled;
			check.addEventListener("change", () => void this.toggleModule(module.id, check.checked));
			const body = row.createDiv({ cls: "myobs-cfg-module-body" });
			body.createDiv({ cls: "myobs-cfg-module-name", text: module.name });
			body.createDiv({
				cls: "myobs-cfg-module-summary",
				text: `${module.id} · ${stateLabel(module.state)} · ${formatBytes(module.dataBytes)}`,
			});
			body.createDiv({ cls: "myobs-cfg-module-desc", text: module.summary });
			const actions = row.createDiv({ cls: "myobs-cfg-module-actions" });
			const dataBtn = actions.createEl("button", { text: "改配置" });
			dataBtn.addEventListener("click", () => {
				this.selectedModuleId = module.id;
				this.tab = "data";
				this.render();
			});
		}
	}

	private filteredModules(modules: ConfigProfileModuleInfo[]): ConfigProfileModuleInfo[] {
		const query = this.moduleQuery.trim().toLowerCase();
		return modules.filter((module) => {
			if (this.moduleFilter === "enabled" && !module.enabled) return false;
			if (this.moduleFilter === "disabled" && module.enabled) return false;
			if (!query) return true;
			return `${module.id}\n${module.name}\n${module.summary}`.toLowerCase().includes(query);
		});
	}

	private renderModuleData(): void {
		this.bodyEl.empty();
		const host = this.host();
		if (!host) {
			this.bodyEl.createDiv({ cls: "myobs-cfg-empty", text: "宿主接口未就绪。" });
			return;
		}
		const modules = host.configModules().filter((module) => module.id !== "config-profiles");
		const shell = this.bodyEl.createDiv({ cls: "myobs-cfg-data-shell" });
		const sidebar = shell.createDiv({ cls: "myobs-cfg-data-side" });
		const filter = sidebar.createEl("input", {
			type: "search",
			cls: "myobs-cfg-search",
			placeholder: "筛选模块…",
		});
		filter.value = this.moduleQuery;
		filter.addEventListener("input", () => {
			this.moduleQuery = filter.value;
			this.renderModuleData();
		});
		const list = sidebar.createDiv({ cls: "myobs-cfg-data-modules" });
		for (const module of this.filteredModules(modules)) {
			const button = list.createEl("button", {
				cls: `myobs-cfg-data-module${this.selectedModuleId === module.id ? " is-active" : ""}`,
			});
			button.createSpan({ text: module.name });
			button.createSpan({ cls: "myobs-cfg-data-size", text: formatBytes(module.dataBytes) });
			button.addEventListener("click", () => {
				this.selectedModuleId = module.id;
				this.renderModuleData();
			});
		}
		const editor = shell.createDiv({ cls: "myobs-cfg-data-editor" });
		const id = this.selectedModuleId ?? modules[0]?.id ?? "";
		if (!id) {
			editor.createDiv({ cls: "myobs-cfg-empty", text: "没有可编辑的模块" });
			return;
		}
		const module = modules.find((item) => item.id === id);
		const head = editor.createDiv({ cls: "myobs-cfg-data-head" });
		const title = head.createDiv();
		title.createDiv({ cls: "myobs-cfg-data-title", text: module?.name ?? id });
		title.createDiv({
			cls: "myobs-cfg-data-sub",
			text: `${id} · ${module?.enabled ? "已启动" : "已关闭"} · ${formatBytes(module?.dataBytes ?? 0)}`,
		});
		const actions = head.createDiv({ cls: "myobs-cfg-data-actions" });
		const current = host.moduleDataSlice(id);
		const textarea = editor.createEl("textarea", { cls: "myobs-cfg-json" });
		textarea.value = JSON.stringify(current ?? {}, null, 2);
		textarea.spellcheck = false;
		const hint = editor.createDiv({
			cls: "myobs-cfg-data-hint",
			text: "这里是该模块的值（不是整份 data.json）。应用前会先校验 JSON；重载模块会把当前视图里的实例卸载再启动。",
		});
		const format = actions.createEl("button", { text: "格式化" });
		format.addEventListener("click", () => {
			try {
				textarea.value = JSON.stringify(JSON.parse(textarea.value), null, 2);
				hint.setText("已格式化。");
			} catch (error) {
				hint.setText(`JSON 解析失败：${(error as Error).message}`);
			}
		});
		const validate = actions.createEl("button", { text: "校验" });
		validate.addEventListener("click", () => {
			try {
				const parsed = JSON.parse(textarea.value) as unknown;
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
					throw new Error("顶层必须是 JSON 对象");
				}
				hint.setText(`校验通过 · ${Object.keys(parsed as Record<string, unknown>).length} 个顶层键`);
			} catch (error) {
				hint.setText(`校验失败：${(error as Error).message}`);
			}
		});
		const apply = actions.createEl("button", { text: "应用到当前配置", cls: "mod-cta" });
		apply.addEventListener("click", () => void this.applyModuleData(id, textarea.value, false, hint));
		const applyReload = actions.createEl("button", { text: "应用并重载模块" });
		applyReload.addEventListener("click", () => void this.applyModuleData(id, textarea.value, true, hint));
		const reset = actions.createEl("button", { text: "恢复当前值" });
		reset.addEventListener("click", () => {
			textarea.value = JSON.stringify(host.moduleDataSlice(id) ?? {}, null, 2);
			hint.setText("已恢复为当前内存里的值。");
		});
		const clear = actions.createEl("button", { text: "重置为空对象", cls: "mod-warning" });
		clear.addEventListener("click", () => {
			new ConfirmModal(
				this.app,
				"重置模块配置",
				`把「${module?.name ?? id}」的数据片重置为 {}？模块会回到默认设置；操作前会自动留一份设置快照。`,
				"重置",
				() => {
					textarea.value = "{}";
					void this.applyModuleData(id, "{}", true, hint);
				},
			).open();
		});
	}

	private async saveCurrentAsNew(): Promise<void> {
		new PromptModal(this.app, "保存为新方案", "比如：写作、同步、排障、极简", "", false, (value) => {
			const name = sanitizeProfileName(value);
			if (!name) {
				new Notice("方案名不能为空");
				return;
			}
			void this.writeCurrent(name, "", false).then(() => {
				this.activeName = name;
				void this.plugin.setActive(name);
				void this.reloadProfiles().then(() => this.render());
			});
		}).open();
	}

	private async writeCurrent(name: string, description: string, overwrite: boolean): Promise<boolean> {
		const host = this.host();
		if (!host) return false;
		const fileName = profileFileName(name);
		const path = `${this.profileDir()}/${fileName}`;
		const adapter = this.app.vault.adapter;
		await this.ensureDir();
		if (!overwrite && (await adapter.exists(path))) {
			new Notice(`方案「${name}」已存在，请换一个名字`);
			return false;
		}
		let createdAt = Date.now();
		let previousDescription = "";
		if (overwrite && (await adapter.exists(path))) {
			try {
				const raw = JSON.parse(await adapter.read(path)) as Partial<ConfigProfileFile>;
				if (raw?.createdAt) createdAt = raw.createdAt;
				if (typeof raw?.description === "string") previousDescription = raw.description;
			} catch {
				/* 旧文件损坏时用当前时间 */
			}
		}
		const snapshot = host.configSnapshot();
		const file: ConfigProfileFile = {
			...snapshot,
			host: clone(snapshot.host),
			modules: clone(snapshot.modules),
			kind: "myobs-config-profile",
			version: 1,
			name,
			description: description || previousDescription,
			createdAt,
			updatedAt: Date.now(),
		};
		try {
			await adapter.write(path, JSON.stringify(file, null, 2));
			new Notice(`已保存方案「${name}」`, 3000);
			return true;
		} catch (error) {
			console.error("[config-profiles] 保存方案失败", error);
			new Notice(`保存方案失败：${(error as Error).message}`, 6000);
			return false;
		}
	}

	private async overwrite(profile: ConfigProfileSummary): Promise<void> {
		new ConfirmModal(
			this.app,
			"用当前配置覆盖方案",
			`用当前整套配置覆盖「${profile.name}」？旧方案内容会被替换。`,
			"覆盖",
			() => {
				void this.writeCurrent(profile.name, profile.description, true).then(() => {
					if (this.activeName === profile.name) {
						void this.plugin.setActive(profile.name);
					}
					void this.reloadProfiles().then(() => this.render());
				});
			},
		).open();
	}

	private async duplicate(profile: ConfigProfileSummary): Promise<void> {
		new PromptModal(this.app, "复制方案", "新方案名", `${profile.name} 副本`, false, (value) => {
			const name = sanitizeProfileName(value);
			if (!name) return;
			void this.copyProfile(profile, name);
		}).open();
	}

	private async copyProfile(profile: ConfigProfileSummary, name: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const source = `${this.profileDir()}/${profileFileName(profile.name)}`;
		const target = `${this.profileDir()}/${profileFileName(name)}`;
		await this.ensureDir();
		if (await adapter.exists(target)) {
			new Notice(`方案「${name}」已存在`);
			return;
		}
		try {
			const raw = JSON.parse(await adapter.read(source)) as ConfigProfileFile;
			const copy: ConfigProfileFile = {
				...raw,
				name,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			};
			await adapter.write(target, JSON.stringify(copy, null, 2));
			await this.reloadProfiles();
			this.render();
		} catch (error) {
			new Notice(`复制失败：${(error as Error).message}`, 6000);
		}
	}

	private async rename(profile: ConfigProfileSummary): Promise<void> {
		new PromptModal(this.app, "重命名方案", "新方案名", profile.name, false, (value) => {
			const name = sanitizeProfileName(value);
			if (!name || name === profile.name) return;
			void this.renameProfile(profile, name);
		}).open();
	}

	private async renameProfile(profile: ConfigProfileSummary, name: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const source = `${this.profileDir()}/${profileFileName(profile.name)}`;
		const target = `${this.profileDir()}/${profileFileName(name)}`;
		if (await adapter.exists(target)) {
			new Notice(`方案「${name}」已存在`);
			return;
		}
		try {
			const raw = JSON.parse(await adapter.read(source)) as ConfigProfileFile;
			raw.name = name;
			raw.updatedAt = Date.now();
			await adapter.write(target, JSON.stringify(raw, null, 2));
			await adapter.remove(source);
			if (this.activeName === profile.name) {
				this.activeName = name;
				await this.plugin.setActive(name);
			}
			await this.reloadProfiles();
			this.render();
		} catch (error) {
			new Notice(`重命名失败：${(error as Error).message}`, 6000);
		}
	}

	private async remove(profile: ConfigProfileSummary): Promise<void> {
		new ConfirmModal(
			this.app,
			"删除方案",
			`删除方案「${profile.name}」？只会删除这个方案文件，不会动当前插件配置。`,
			"删除",
			() => {
				void (async () => {
					try {
						await this.app.vault.adapter.remove(
							`${this.profileDir()}/${profileFileName(profile.name)}`,
						);
						if (this.activeName === profile.name) {
							this.activeName = "";
							await this.plugin.setActive("");
						}
						await this.reloadProfiles();
						this.render();
					} catch (error) {
						new Notice(`删除失败：${(error as Error).message}`, 6000);
					}
				})();
			},
		).open();
	}

	private confirmApply(profile: ConfigProfileSummary): void {
		new ConfirmModal(
			this.app,
			`切换到「${profile.name}」`,
			`将用这个方案替换当前整套插件配置（${profile.enabled}/${profile.modules} 个模块开启）。` +
				"切换前会自动把当前配置存成设置快照" +
				(this.activeName ? `，并先保存当前方案「${this.activeName}」的改动` : "") +
				"。应用后建议立即重载 Obsidian。",
			"切换",
			() => void this.applyProfile(profile),
		).open();
	}

	private async applyProfile(profile: ConfigProfileSummary): Promise<void> {
		const host = this.host();
		if (!host) return;
		try {
			if (this.activeName && this.activeName !== profile.name) {
				await this.writeCurrent(this.activeName, "", true);
			}
			const raw = JSON.parse(
				await this.app.vault.adapter.read(
					`${this.profileDir()}/${profileFileName(profile.name)}`,
				),
			) as unknown;
			if (!isConfigProfileFile(raw)) {
				new Notice("方案文件格式不正确，未切换");
				return;
			}
			const result = await host.configApply({ host: raw.host, modules: raw.modules });
			if (!result.ok) {
				new Notice(`切换失败：${result.error ?? "未知错误"}`, 6000);
				return;
			}
			this.activeName = profile.name;
			this.lastAppliedAt = Date.now();
			await this.plugin.setActive(profile.name, this.lastAppliedAt);
			await this.reloadProfiles();
			this.render();
			new ConfirmModal(
				this.app,
				"方案已写入",
				`「${profile.name}」已写入 data.json，共改动 ${result.changed.length} 个模块。` +
					"模块注册、视图和扩展名只会在重载后按新方案生效。现在重载 Obsidian？",
				"立即重载",
				() => host.configReloadApp(),
			).open();
		} catch (error) {
			console.error("[config-profiles] 切换方案失败", error);
			new Notice(`切换失败：${(error as Error).message}`, 6000);
		}
	}

	private async exportToClipboard(profile: ConfigProfileSummary): Promise<void> {
		try {
			const text = await this.app.vault.adapter.read(
				`${this.profileDir()}/${profileFileName(profile.name)}`,
			);
			await navigator.clipboard.writeText(text);
			new Notice(`已把「${profile.name}」复制到剪贴板`, 3000);
		} catch (error) {
			new Notice(`导出失败：${(error as Error).message}`, 6000);
		}
	}

	private async importFromClipboard(): Promise<void> {
		try {
			const text = await navigator.clipboard.readText();
			const raw = JSON.parse(text) as unknown;
			if (!isConfigProfileFile(raw)) {
				new Notice("剪贴板不是有效的配置方案 JSON");
				return;
			}
			const base = sanitizeProfileName(raw.name || "导入方案");
			const existing = new Set(this.profiles.map((profile) => profile.name));
			let name = base;
			let index = 2;
			while (existing.has(name)) {
				name = `${base} ${index}`;
				index++;
			}
			const file: ConfigProfileFile = {
				...raw,
				name,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			};
			await this.ensureDir();
			await this.app.vault.adapter.write(
				`${this.profileDir()}/${profileFileName(name)}`,
				JSON.stringify(file, null, 2),
			);
			await this.reloadProfiles();
			this.render();
			new Notice(`已导入方案「${name}」`, 3000);
		} catch (error) {
			new Notice(`导入失败：${(error as Error).message}`, 6000);
		}
	}

	private async openProfileDir(): Promise<void> {
		const adapter = this.app.vault.adapter as unknown as { getBasePath?: () => string };
		const base = adapter.getBasePath?.();
		if (!base) {
			new Notice("移动端不支持打开系统文件夹");
			return;
		}
		try {
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			const electron = require("electron") as {
				shell?: { openPath?: (path: string) => Promise<string> };
			};
			await electron.shell?.openPath?.(`${base}\\${this.profileDir().replace(/\//g, "\\")}`);
		} catch (error) {
			new Notice(`打开目录失败：${(error as Error).message}`, 6000);
		}
	}

	private async toggleModule(id: string, enabled: boolean): Promise<void> {
		const host = this.host();
		if (!host) return;
		const ok = await host.configSetModuleEnabled(id, enabled);
		if (!ok) new Notice("模块状态写入失败");
		this.render();
	}

	private async bulkModules(modules: ConfigProfileModuleInfo[], enabled: boolean): Promise<void> {
		if (!modules.length) return;
		new ConfirmModal(
			this.app,
			`${enabled ? "启用" : "关闭"} ${modules.length} 个模块`,
			enabled
				? "会立即启动这些模块；模块较多时可能出现一段卡顿。继续？"
				: "会立即卸载这些模块，相关命令/视图会消失。继续？",
			"继续",
			() => {
				void (async () => {
					const host = this.host();
					if (!host) return;
					let ok = 0;
					for (const module of modules) {
						if (module.enabled === enabled) {
							ok++;
							continue;
						}
						if (await host.configSetModuleEnabled(module.id, enabled)) ok++;
						await new Promise((resolve) => window.setTimeout(resolve, 40));
					}
					new Notice(`已处理 ${ok}/${modules.length} 个模块`, 4000);
					this.render();
				})();
			},
		).open();
	}

	private async saveModulesToProfile(): Promise<void> {
		if (!this.activeName) {
			new PromptModal(this.app, "保存为新方案", "比如：写作、同步、排障、极简", "", false, (value) => {
				const name = sanitizeProfileName(value);
				if (!name) return;
				void this.writeCurrent(name, "", false).then(async (ok) => {
					if (!ok) return;
					this.activeName = name;
					await this.plugin.setActive(name);
					await this.reloadProfiles();
					this.render();
				});
			}).open();
			return;
		}
		new ConfirmModal(
			this.app,
			"保存模块启停",
			`把当前所有模块的启停状态写回方案「${this.activeName}」？模块内部配置也会一并保存。`,
			"保存",
			() => {
				void this.writeCurrent(this.activeName, "", true).then(async (ok) => {
					if (!ok) return;
					await this.plugin.setActive(this.activeName);
					await this.reloadProfiles();
					this.render();
				});
			},
		).open();
	}

	private async applyModuleData(
		id: string,
		text: string,
		reload: boolean,
		hint: HTMLElement,
	): Promise<void> {
		const host = this.host();
		if (!host) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch (error) {
			hint.setText(`JSON 解析失败：${(error as Error).message}`);
			return;
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			hint.setText("模块配置顶层必须是 JSON 对象");
			return;
		}
		const ok = await host.setModuleData(id, parsed, reload);
		hint.setText(ok ? `已写入${reload ? "并重载模块" : ""}。` : "写入失败。");
		if (ok) {
			this.renderStatus();
		}
	}
}

export default class ConfigProfilesPlugin extends Plugin {
	data: ConfigProfilesData = { ...DEFAULT_DATA };
	private modal: ConfigProfilesModal | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.addRibbonIcon("layers", "配置方案", () => this.openPanel());
		this.addCommand({
			id: "open-config-profiles",
			name: "打开配置方案",
			callback: () => this.openPanel(),
		});
		this.addCommand({
			id: "save-config-profile",
			name: "配置方案：保存当前配置为新方案",
			callback: () => this.openPanel("profiles"),
		});
		this.addSettingTab(new ConfigProfilesSettingTab(this.app, this));
	}

	onunload(): void {
		this.modal?.close();
		this.modal = null;
	}

	private async loadSettings(): Promise<void> {
		const raw = (await this.loadData()) as Partial<ConfigProfilesData> | null;
		this.data = {
			activeProfile: typeof raw?.activeProfile === "string" ? raw.activeProfile : "",
			lastAppliedAt: typeof raw?.lastAppliedAt === "number" ? raw.lastAppliedAt : 0,
		};
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.data);
	}

	async setActive(name: string, at = Date.now()): Promise<void> {
		this.data.activeProfile = name;
		this.data.lastAppliedAt = name ? at : 0;
		await this.saveSettings();
	}

	openPanel(tab: "profiles" | "modules" | "data" = "profiles"): void {
		this.modal?.close();
		this.modal = new ConfigProfilesModal(this.app, this);
		this.modal.open();
		// Modal 构造后 tab 私有；通过一次点击对应的 tab 落地。
		if (tab !== "profiles") {
			window.setTimeout(() => {
				const buttons = this.modal?.modalEl.querySelectorAll<HTMLButtonElement>(".myobs-cfg-tab");
				if (!buttons) return;
				const index = tab === "modules" ? 1 : 2;
				buttons[index]?.click();
			}, 20);
		}
	}
}

class ConfigProfilesSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly owner: ConfigProfilesPlugin,
	) {
		super(app, owner);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl("h2", { text: "配置方案" });
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"把整套插件配置（启动哪些模块 + 每个模块的具体设置）保存成命名方案，随时切换。方案文件在插件目录的 config-profiles/ 下。",
		});
		new Setting(containerEl)
			.setName("当前方案")
			.setDesc(this.owner.data.activeProfile || "未命名（当前配置还没有保存成方案）")
			.addButton((button) =>
				button.setButtonText("打开面板").setCta().onClick(() => this.owner.openPanel()),
			);
		new Setting(containerEl)
			.setName("上次切换")
			.setDesc(
				this.owner.data.lastAppliedAt
					? formatTime(this.owner.data.lastAppliedAt)
					: "还没有切换过方案",
			);
		new Setting(containerEl)
			.setName("保存当前配置")
			.setDesc("把当前整套配置保存成一个新方案。")
			.addButton((button) =>
				button.setButtonText("打开面板").onClick(() => this.owner.openPanel("profiles")),
			);
	}
}
