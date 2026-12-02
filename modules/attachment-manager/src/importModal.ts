import {
	App,
	ButtonComponent,
	DropdownComponent,
	Modal,
	Notice,
	TextComponent,
	TFolder,
	TFile,
	normalizePath,
} from "obsidian";
import type AttachmentManagerPlugin from "./main";
import { extractExif } from "./exif";
import type { ImportNoteLocation } from "./types";

function uniqueBinaryPath(app: App, folder: string, name: string): string {
	const cleanFolder = folder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	const normalizedName = name.replace(/[\\/]/g, "-");
	const basePath = normalizePath(cleanFolder ? `${cleanFolder}/${normalizedName}` : normalizedName);
	if (!app.vault.getAbstractFileByPath(basePath)) return basePath;
	const dot = basePath.lastIndexOf(".");
	const stem = dot > 0 ? basePath.slice(0, dot) : basePath;
	const ext = dot > 0 ? basePath.slice(dot) : "";
	for (let i = 1; i < 1000; i++) {
		const candidate = normalizePath(`${stem}-${i}${ext}`);
		if (!app.vault.getAbstractFileByPath(candidate)) return candidate;
	}
	return normalizePath(`${stem}-${Date.now()}${ext}`);
}

function splitTags(value: string): string[] {
	return value
		.split(/[,，]+/)
		.map((item) => item.trim())
		.filter(Boolean);
}

export class AttachmentImportModal extends Modal {
	private selectedFile: File | null = null;
	private tags: string;
	private source = "";
	private description = "";
	private importFolder: string;
	private noteLocation: ImportNoteLocation;
	private noteFolder: string;
	private extractExifEnabled: boolean;
	private noteFolderDropdown: DropdownComponent | null = null;

	constructor(
		app: App,
		private readonly plugin: AttachmentManagerPlugin,
	) {
		super(app);
		this.tags = plugin.settings.importTags.join(", ");
		this.importFolder = plugin.settings.importFolder;
		this.noteLocation = plugin.settings.importNoteLocation;
		this.noteFolder = plugin.settings.importNoteFolder || plugin.settings.noteFolder;
		this.extractExifEnabled = plugin.settings.extractExif;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h2", { text: "导入图片 / PDF 并生成元数据笔记" });

		const fileInput = createEl("input", {
			attr: {
				type: "file",
				accept: "image/*,.pdf,.epub,.docx,.xlsx,.pptx,.zip,.mp3,.mp4,.webm,.mov",
				style: "display: none",
			},
		});
		const fileNameEl = contentEl.createDiv({
			text: "尚未选择文件",
			cls: "attachment-manager-selected-file",
		});
		fileInput.onchange = () => {
			this.selectedFile = fileInput.files?.[0] ?? null;
			fileNameEl.setText(this.selectedFile?.name ?? "尚未选择文件");
			if (this.selectedFile) new Notice(`已选择：${this.selectedFile.name}`);
		};
		new ButtonComponent(contentEl)
			.setButtonText("选择文件")
			.onClick(() => fileInput.click());
		contentEl.appendChild(fileInput);
		contentEl.appendChild(fileNameEl);

		contentEl.createEl("br");
		const folders = this.getAllFolders();
		for (const folder of [this.importFolder, this.noteFolder, this.plugin.settings.noteFolder]) {
			if (folder && !folders.includes(folder)) folders.push(folder);
		}
		folders.sort();

		contentEl.createEl("label", { text: "原文件保存目录：" });
		const imageFolderDropdown = new DropdownComponent(contentEl);
		for (const folder of folders) {
			imageFolderDropdown.addOption(folder, folder || "/（库根）");
		}
		imageFolderDropdown.setValue(folders.includes(this.importFolder) ? this.importFolder : "");
		imageFolderDropdown.onChange((value) => {
			this.importFolder = value;
		});
		contentEl.createEl("br");
		contentEl.createEl("br");

		contentEl.createEl("label", { text: "笔记位置：" });
		const locationDropdown = new DropdownComponent(contentEl);
		locationDropdown
			.addOption("settings", "跟随全局设置")
			.addOption("alongside", "原文件旁边")
			.addOption("folder", "专门文件夹")
			.setValue(this.noteLocation)
			.onChange((value) => {
				this.noteLocation =
					value === "alongside" || value === "folder" ? value : "settings";
				this.noteFolderDropdown?.setDisabled(this.noteLocation !== "folder");
			});
		contentEl.createEl("br");

		contentEl.createEl("label", { text: "专门文件夹（仅「专门文件夹」使用）：" });
		this.noteFolderDropdown = new DropdownComponent(contentEl);
		for (const folder of folders) {
			this.noteFolderDropdown.addOption(folder, folder || "/（库根）");
		}
		this.noteFolderDropdown.setValue(folders.includes(this.noteFolder) ? this.noteFolder : "");
		this.noteFolderDropdown.onChange((value) => {
			this.noteFolder = value;
		});
		this.noteFolderDropdown.setDisabled(this.noteLocation !== "folder");
		contentEl.createEl("br");
		contentEl.createEl("br");

		contentEl.createEl("label", { text: "标签（逗号分隔）：" });
		new TextComponent(contentEl)
			.setPlaceholder("reading, quote")
			.setValue(this.tags)
			.onChange((value) => {
				this.tags = value;
			});
		contentEl.createEl("br");
		contentEl.createEl("br");

		contentEl.createEl("label", { text: "来源（URL 或引用）：" });
		new TextComponent(contentEl)
			.setPlaceholder("https://example.com")
			.onChange((value) => {
				this.source = value.trim();
			});
		contentEl.createEl("br");
		contentEl.createEl("br");

		contentEl.createEl("label", { text: "描述：" });
		const descriptionEl = contentEl.createEl("textarea", {
			attr: {
				rows: "4",
				style: "width: 100%;",
				placeholder: "补充说明，可留空",
			},
		});
		descriptionEl.oninput = () => {
			this.description = descriptionEl.value;
		};
		contentEl.createEl("br");
		contentEl.createEl("br");

		const exifRow = contentEl.createDiv();
		const exifCheckbox = exifRow.createEl("input", { attr: { type: "checkbox" } });
		exifCheckbox.checked = this.extractExifEnabled;
		exifCheckbox.onchange = () => {
			this.extractExifEnabled = exifCheckbox.checked;
		};
		exifRow.createEl("label", { text: " 提取图片 EXIF" }).prepend(exifCheckbox);
		contentEl.createEl("br");
		contentEl.createEl("br");

		new ButtonComponent(contentEl)
			.setButtonText("导入并创建笔记")
			.setCta()
			.onClick(() => {
				void this.importSelectedFile();
			});
	}

	private getAllFolders(): string[] {
		const folders: string[] = [];
		const walk = (folder: TFolder): void => {
			folders.push(folder.path);
			for (const child of folder.children) {
				if (child instanceof TFolder) walk(child);
			}
		};
		walk(this.app.vault.getRoot());
		return folders;
	}

	private async ensureFolder(folder: string): Promise<void> {
		const parts = folder.split("/").filter(Boolean);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (this.app.vault.getAbstractFileByPath(current)) continue;
			await this.app.vault.createFolder(current).catch(() => undefined);
		}
	}

	private async importSelectedFile(): Promise<void> {
		if (!this.selectedFile) {
			new Notice("请先选择文件。");
			return;
		}
		try {
			new Notice("正在导入…", 3000);
			const buffer = await this.selectedFile.arrayBuffer();
			const exifData =
				this.extractExifEnabled && !/\.pdf$/i.test(this.selectedFile.name)
					? await extractExif(buffer, this.plugin.settings.exifGroups)
					: {};
			const binaryPath = uniqueBinaryPath(this.app, this.importFolder, this.selectedFile.name);
			if (this.importFolder) await this.ensureFolder(this.importFolder);
			this.plugin.markImporting(binaryPath);
			const binary = await this.app.vault.createBinary(binaryPath, buffer);
			const binaryFile = this.app.vault.getFileByPath(binaryPath) ?? binary;
			if (!(binaryFile instanceof TFile)) throw new Error("原文件写入后无法定位");

			const location: "alongside" | "folder" =
				this.noteLocation === "settings" ? this.plugin.settings.noteLocation : this.noteLocation;
			const folder =
				this.noteLocation === "folder"
					? this.noteFolder || this.plugin.settings.noteFolder
					: this.plugin.settings.noteFolder;
			const mirror = folder ? this.plugin.settings.mirrorSubfolders : false;
			const sidecarPath =
				location === "alongside"
					? this.plugin.sidecarManager.getSidecarPathWith(binaryFile, "alongside", folder, false)
					: this.plugin.sidecarManager.getSidecarPathWith(binaryFile, "folder", folder, mirror);

			const note = await this.plugin.sidecarManager.createSidecar(binaryFile, {
				description: this.description,
				tags: splitTags(this.tags),
				source: this.source,
				exif: exifData,
				sidecarPath,
			});
			if (!note) throw new Error("笔记创建失败");
			await this.app.workspace.getLeaf("tab").openFile(note);
			new Notice("导入完成。", 4000);
			this.close();
		} catch (error) {
			console.error("[attachment-manager] import failed", error);
			new Notice(`导入失败：${error instanceof Error ? error.message : String(error)}`, 8000);
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
