import { App, PluginSettingTab, Setting } from "obsidian";
import type AttachmentManagerPlugin from "./main";
import { EXIF_GROUP_DEFINITIONS } from "./types";

function csv(value: string): string[] {
	return value
		.split(/[,，\s]+/)
		.map((item) => item.trim().replace(/^\./, "").toLowerCase())
		.filter(Boolean);
}

function tagList(value: string): string[] {
	return value
		.split(/[,，]+/)
		.map((item) => item.trim())
		.filter(Boolean);
}

export class AttachmentManagerSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly host: AttachmentManagerPlugin,
	) {
		super(app, host);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName("附件管理").setHeading();
		new Setting(containerEl)
			.setName("监控文件夹")
			.setDesc("只在该目录及其子目录内自动建元数据笔记；留空表示整个库。")
			.addText((text) =>
				text
					.setPlaceholder("Attachments（留空 = 全库）")
					.setValue(this.host.settings.watchFolder)
					.onChange(async (value) => {
						this.host.settings.watchFolder = value.trim().replace(/\\/g, "/");
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("监控扩展名")
			.setDesc("逗号分隔，不带点；Markdown / Base / JSON 永远不会被索引。修改后下一次新建文件生效。")
			.addTextArea((text) =>
				text
					.setPlaceholder("pdf, png, jpg")
					.setValue(this.host.settings.watchedExtensions.join(", "))
					.onChange(async (value) => {
						const list = csv(value);
						this.host.settings.watchedExtensions = list.length ? list : ["pdf"];
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl).setName("笔记位置").setHeading();
		new Setting(containerEl)
			.setName("元数据笔记放哪里")
			.setDesc("原文件旁边：foo.pdf 同目录生成 foo.pdf.md；专门文件夹：统一放进下方目录。")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("alongside", "原文件旁边")
					.addOption("folder", "专门文件夹")
					.setValue(this.host.settings.noteLocation)
					.onChange(async (value) => {
						this.host.settings.noteLocation = value === "alongside" ? "alongside" : "folder";
						await this.host.saveSettings();
						this.display();
					}),
			);

		new Setting(containerEl)
			.setName("专门文件夹")
			.setDesc("仅「专门文件夹」模式使用；相对库根，留空表示库根。")
			.addText((text) =>
				text
					.setPlaceholder("Attachments Library")
					.setValue(this.host.settings.noteFolder)
					.onChange(async (value) => {
						this.host.settings.noteFolder = value.trim().replace(/\\/g, "/");
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("镜像原文件的子目录")
			.setDesc("专门文件夹模式下，Attachments/Papers/foo.pdf → Attachments Library/Papers/foo.pdf.md。")
			.addToggle((toggle) =>
				toggle
					.setValue(this.host.settings.mirrorSubfolders)
					.onChange(async (value) => {
						this.host.settings.mirrorSubfolders = value;
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("笔记文件名格式")
			.setDesc(
				"默认 {{FULLNAME}}，即完整原文件名做前缀：foo.pdf → foo.pdf.md。支持 " +
					"{{NAME}} / {{EXTENSION}} / {{CDATE:YYYY-MM-DD}}；不要包含 / \\ : * ? \" < > |。",
			)
			.addText((text) =>
				text
					.setPlaceholder("{{FULLNAME}}")
					.setValue(this.host.settings.sidecarNameFormat)
					.onChange(async (value) => {
						this.host.settings.sidecarNameFormat = value.trim() || "{{FULLNAME}}";
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl).setName("自动行为").setHeading();
		new Setting(containerEl)
			.setName("新建二进制文件时自动创建笔记")
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.autoCreate).onChange(async (value) => {
					this.host.settings.autoCreate = value;
					await this.host.saveSettings();
				}),
			);
		new Setting(containerEl)
			.setName("删除原文件时删除对应笔记")
			.setDesc("笔记会被移入 Obsidian 回收站，不会硬删除。")
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.autoDelete).onChange(async (value) => {
					this.host.settings.autoDelete = value;
					await this.host.saveSettings();
				}),
			);
		new Setting(containerEl)
			.setName("原文件修改时更新笔记日期")
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.updateDatesOnModify).onChange(async (value) => {
					this.host.settings.updateDatesOnModify = value;
					await this.host.saveSettings();
				}),
			);

		new Setting(containerEl).setName("元数据提取").setHeading();
		new Setting(containerEl)
			.setName("读取 PDF 内置元数据")
			.setDesc("读取 Title / Author / Subject / Keywords；失败不影响建笔记。")
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.extractPdfMetadata).onChange(async (value) => {
					this.host.settings.extractPdfMetadata = value;
					await this.host.saveSettings();
				}),
			);
		new Setting(containerEl)
			.setName("读取图片 EXIF")
			.setDesc("自动建笔记时从图片读取日期、GPS、相机参数等。")
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.extractExif).onChange(async (value) => {
					this.host.settings.extractExif = value;
					await this.host.saveSettings();
				}),
			);
		for (const group of EXIF_GROUP_DEFINITIONS) {
			new Setting(containerEl)
				.setName(group.name)
				.setDesc(group.description)
				.addToggle((toggle) =>
					toggle
						.setValue(this.host.settings.exifGroups[group.id] !== false)
						.onChange(async (value) => {
							this.host.settings.exifGroups[group.id] = value;
							await this.host.saveSettings();
						}),
				);
		}

		new Setting(containerEl)
			.setName("标签属性名")
			.setDesc("frontmatter 中标签字段的名字；默认 tags。")
			.addText((text) =>
				text
					.setPlaceholder("tags")
					.setValue(this.host.settings.tagsProperty)
					.onChange(async (value) => {
						this.host.settings.tagsProperty = value.trim() || "tags";
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl).setName("导入图片 / PDF").setHeading();
		new Setting(containerEl)
			.setName("默认原文件目录")
			.setDesc("导入模态的默认保存目录；可在导入时临时改。")
			.addText((text) =>
				text
					.setPlaceholder("Attachments")
					.setValue(this.host.settings.importFolder)
					.onChange(async (value) => {
						this.host.settings.importFolder = value.trim().replace(/\\/g, "/");
						await this.host.saveSettings();
					}),
			);
		new Setting(containerEl)
			.setName("导入时笔记位置")
			.setDesc("跟随全局设置，或每次导入强制使用某一种位置。")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("settings", "跟随全局设置")
					.addOption("alongside", "原文件旁边")
					.addOption("folder", "专门文件夹")
					.setValue(this.host.settings.importNoteLocation)
					.onChange(async (value) => {
						this.host.settings.importNoteLocation =
							value === "alongside" || value === "folder" ? value : "settings";
						await this.host.saveSettings();
					}),
			);
		new Setting(containerEl)
			.setName("导入时专门文件夹")
			.setDesc("导入笔记位置选「专门文件夹」且这里非空时，优先使用这里。")
			.addText((text) =>
				text
					.setPlaceholder("留空 = 全局专门文件夹")
					.setValue(this.host.settings.importNoteFolder)
					.onChange(async (value) => {
						this.host.settings.importNoteFolder = value.trim().replace(/\\/g, "/");
						await this.host.saveSettings();
					}),
			);
		new Setting(containerEl)
			.setName("导入默认标签")
			.setDesc("逗号分隔；导入时仍可临时增删。")
			.addText((text) =>
				text
					.setPlaceholder("reading, quote")
					.setValue(this.host.settings.importTags.join(", "))
					.onChange(async (value) => {
						this.host.settings.importTags = tagList(value);
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl).setName("正文与索引").setHeading();
		new Setting(containerEl)
			.setName("正文模板")
			.setDesc("frontmatter 之后追加的内容；支持 {{PATH}} / {{LINK}} / {{EMBED}}。")
			.addTextArea((text) =>
				text
					.setPlaceholder("![[{{PATH}}]]")
					.setValue(this.host.settings.bodyTemplate)
					.onChange(async (value) => {
						this.host.settings.bodyTemplate = value;
						await this.host.saveSettings();
					}),
			);
		new Setting(containerEl)
			.setName("生成附件索引 Base 文件")
			.setDesc("仅专门文件夹模式生效；生成 Attachments Library.base，可用 Obsidian Bases 浏览。")
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.generateBaseFile).onChange(async (value) => {
					this.host.settings.generateBaseFile = value;
					await this.host.saveSettings();
					if (value) void this.host.ensureBaseFile();
				}),
			);
		new Setting(containerEl)
			.setName("Base 文件位置")
			.setDesc("留空为库根；只填目录。")
			.addText((text) =>
				text
					.setPlaceholder("（库根）")
					.setValue(this.host.settings.baseFilePath)
					.onChange(async (value) => {
						this.host.settings.baseFilePath = value.trim().replace(/\\/g, "/");
						await this.host.saveSettings();
					}),
			);

		new Setting(containerEl).setName("工具").setHeading();
		new Setting(containerEl)
			.setName("回填现有附件")
			.setDesc("为监控目录内所有还没有笔记的文件创建 metadata note；已有笔记不覆盖。")
			.addButton((button) =>
				button.setButtonText("开始回填").setCta().onClick(() => {
					void this.host.runBackfill();
				}),
			);
		new Setting(containerEl)
			.setName("为未链接的二进制文件建笔记")
			.setDesc("只处理当前库中没有被任何笔记链接的二进制文件。")
			.addButton((button) =>
				button.setButtonText("扫描未链接").onClick(() => {
					void this.host.createForUnlinked();
				}),
			);
	}
}
