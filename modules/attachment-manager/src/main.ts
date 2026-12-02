import { Notice, Plugin, TFile, type TAbstractFile } from "obsidian";
import { AttachmentImportModal } from "./importModal";
import { SidecarManager } from "./sidecar";
import { AttachmentManagerSettingTab } from "./settings";
import {
	DEFAULT_ATTACHMENT_SETTINGS,
	EXIF_GROUP_DEFINITIONS,
	type AttachmentManagerSettings,
} from "./types";

function normalizeSettings(raw: Partial<AttachmentManagerSettings> | null): AttachmentManagerSettings {
	const merged = Object.assign({}, DEFAULT_ATTACHMENT_SETTINGS, raw ?? {}) as AttachmentManagerSettings;
	merged.watchFolder = merged.watchFolder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	merged.noteFolder = merged.noteFolder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	merged.importFolder = merged.importFolder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	merged.importNoteFolder = merged.importNoteFolder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	merged.baseFilePath = merged.baseFilePath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	merged.sidecarNameFormat = merged.sidecarNameFormat.trim() || "{{FULLNAME}}";
	merged.tagsProperty = merged.tagsProperty.trim() || "tags";
	if (!Array.isArray(merged.watchedExtensions) || merged.watchedExtensions.length === 0) {
		merged.watchedExtensions = [...DEFAULT_ATTACHMENT_SETTINGS.watchedExtensions];
	}
	merged.watchedExtensions = merged.watchedExtensions
		.map((ext) => String(ext).replace(/^\./, "").toLowerCase())
		.filter(Boolean);
	if (!Array.isArray(merged.importTags)) merged.importTags = [];
	const groups = merged.exifGroups;
	const normalizedGroups: Record<string, boolean> = {};
	for (const group of EXIF_GROUP_DEFINITIONS) {
		normalizedGroups[group.id] =
			typeof groups?.[group.id] === "boolean" ? groups[group.id] : true;
	}
	if (Array.isArray(groups)) {
		for (const id of groups) {
			if (typeof id === "string") normalizedGroups[id] = true;
		}
	}
	merged.exifGroups = normalizedGroups;
	if (merged.noteLocation !== "alongside" && merged.noteLocation !== "folder") {
		merged.noteLocation = DEFAULT_ATTACHMENT_SETTINGS.noteLocation;
	}
	if (
		merged.importNoteLocation !== "settings" &&
		merged.importNoteLocation !== "alongside" &&
		merged.importNoteLocation !== "folder"
	) {
		merged.importNoteLocation = "settings";
	}
	return merged;
}

export default class AttachmentManagerPlugin extends Plugin {
	settings!: AttachmentManagerSettings;
	sidecarManager!: SidecarManager;
	private readonly importingPaths = new Set<string>();
	/** onload 时已存在的文件；Obsidian 冷启动会为它们补发 create 事件，不能当成新文件自动建笔记。 */
	private readonly startupPaths = new Set<string>();
	private layoutReady = false;

	/** 导入模态先写入二进制；这一步会触发 create 事件，临时抑制自动建笔记，避免抢在模态前面建空 note。 */
	markImporting(path: string): void {
		this.importingPaths.add(path);
		window.setTimeout(() => this.importingPaths.delete(path), 5000);
	}

	async onload(): Promise<void> {
		await this.loadSettings();
		this.sidecarManager = new SidecarManager(this.app, this.settings);
		for (const file of this.app.vault.getFiles()) this.startupPaths.add(file.path);
		this.addSettingTab(new AttachmentManagerSettingTab(this.app, this));

		this.registerVaultEvents();

		this.addCommand({
			id: "attachment-manager-import",
			name: "导入图片 / PDF 并生成元数据笔记",
			callback: () => new AttachmentImportModal(this.app, this).open(),
		});
		this.addCommand({
			id: "attachment-manager-backfill",
			name: "回填附件元数据笔记",
			callback: () => void this.runBackfill(),
		});
		this.addCommand({
			id: "attachment-manager-create-active",
			name: "为当前文件创建元数据笔记",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (checking) return true;
				void this.createForFile(file);
				return true;
			},
		});
		this.addCommand({
			id: "attachment-manager-unlinked",
			name: "为未链接的二进制文件创建笔记",
			callback: () => void this.createForUnlinked(),
		});
		this.addCommand({
			id: "attachment-manager-base",
			name: "重建附件索引 Base 文件",
			callback: () => void this.ensureBaseFile(),
		});

		this.app.workspace.onLayoutReady(() => {
			this.layoutReady = true;
			if (this.settings.generateBaseFile) void this.ensureBaseFile();
		});
	}

	async loadSettings(): Promise<void> {
		this.settings = normalizeSettings(
			(await this.loadData()) as Partial<AttachmentManagerSettings> | null,
		);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	async createForFile(file: TFile): Promise<void> {
		if (file.extension.toLowerCase() === "md") {
			new Notice("Markdown 文件不需要元数据侧车笔记。", 4000);
			return;
		}
		const note = await this.sidecarManager.createSidecar(file);
		if (note) new Notice(`已创建笔记：${note.path}`, 4000);
	}

	async runBackfill(): Promise<void> {
		new Notice("开始回填附件元数据笔记…", 3000);
		const result = await this.sidecarManager.backfill();
		new Notice(`回填完成：新建 ${result.created}，跳过 ${result.skipped}`, 5000);
	}

	async createForUnlinked(): Promise<void> {
		const files = this.sidecarManager.findUnlinkedBinaries();
		if (files.length === 0) {
			new Notice("没有发现未链接的二进制文件。", 4000);
			return;
		}
		for (const file of files) await this.sidecarManager.createSidecar(file);
		new Notice(`已为 ${files.length} 个未链接文件创建笔记。`, 5000);
	}

	async ensureBaseFile(): Promise<void> {
		await this.sidecarManager.ensureBaseFile();
	}

	private registerVaultEvents(): void {
		this.registerEvent(
			this.app.vault.on("create", (file: TAbstractFile) => {
				if (!this.settings.autoCreate) return;
				if (!this.layoutReady) return;
				if (!(file instanceof TFile)) return;
				if (this.startupPaths.delete(file.path)) return;
				if (!this.sidecarManager.isIndexable(file)) return;
				if (this.importingPaths.has(file.path)) return;
				window.setTimeout(() => {
					const current = this.app.vault.getFileByPath(file.path);
					if (current) void this.sidecarManager.createSidecar(current);
				}, 500);
			}),
		);

		this.registerEvent(
			this.app.vault.on("delete", (file: TAbstractFile) => {
				this.startupPaths.delete(file.path);
				if (!this.settings.autoDelete) return;
				if (!this.sidecarManager.isIndexablePath(file.path)) return;
				const stat = file instanceof TFile ? file.stat : undefined;
				void this.sidecarManager.deleteSidecar(
					file.path,
					stat?.ctime ?? 0,
					stat?.mtime ?? stat?.ctime ?? 0,
				);
			}),
		);

		this.registerEvent(
			this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
				this.startupPaths.delete(oldPath);
				if (!(file instanceof TFile)) return;
				const oldTracked = this.sidecarManager.isIndexablePath(oldPath);
				const newTracked = this.sidecarManager.isIndexable(file);
				if (oldTracked && newTracked) {
					void this.sidecarManager.renameSidecar(oldPath, file);
				} else if (oldTracked) {
					void this.sidecarManager.deleteSidecar(oldPath, file.stat.ctime, file.stat.mtime);
				} else if (newTracked && this.settings.autoCreate) {
					void this.sidecarManager.createSidecar(file);
				}
			}),
		);

		this.registerEvent(
			this.app.vault.on("modify", (file: TAbstractFile) => {
				if (!this.settings.updateDatesOnModify) return;
				if (!(file instanceof TFile)) return;
				if (!this.sidecarManager.isIndexable(file)) return;
				void this.sidecarManager.updateDates(file);
			}),
		);
	}
}
