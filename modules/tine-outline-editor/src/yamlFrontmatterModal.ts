/**
 * A raw YAML frontmatter editor for one Markdown note.
 *
 * Tine's page-properties panel edits properties one `key::` row at a time. This
 * modal is the escape hatch for everything a row cannot show: nested maps,
 * block scalars, lists of maps, anchors and comments. It reads and writes the
 * header verbatim, so the user is editing the same YAML Obsidian sees.
 */
import { App, Modal, Notice, Setting, TextAreaComponent, parseYaml, type TFile } from "obsidian";
import { splitFrontmatter } from "./properties";

/** Strip the fences if the user pasted a complete header into the editor. */
function innerYaml(text: string): string {
	let value = text.replace(/\r\n/g, "\n").trim();
	if (/^---[ \t]*\n/.test(value)) value = value.replace(/^---[ \t]*\n/, "");
	if (/\n---[ \t]*$/.test(value)) value = value.replace(/\n---[ \t]*$/, "");
	return value.trim();
}

export class YamlFrontmatterModal extends Modal {
	private value = "";
	private area: TextAreaComponent | null = null;
	private saving = false;

	constructor(
		app: App,
		private readonly file: TFile,
	) {
		super(app);
	}

	async onOpen(): Promise<void> {
		const text = await this.app.vault.read(this.file);
		this.value = splitFrontmatter(text).yaml;
		this.contentEl.addClass("tine-yaml-modal");
		this.contentEl.createEl("h2", { text: `YAML frontmatter · ${this.file.basename}` });
		this.contentEl.createEl("p", {
			text: "直接编辑文件的 YAML frontmatter。嵌套 map、块标量、列表 map、锚点和注释都会原样保存。",
			cls: "tine-yaml-hint",
		});
		this.area = new TextAreaComponent(this.contentEl);
		this.area.inputEl.rows = 18;
		this.area.inputEl.addClass("tine-yaml-input");
		this.area.inputEl.style.width = "100%";
		this.area.inputEl.style.fontFamily = "var(--font-monospace)";
		this.area.inputEl.style.fontSize = "0.9em";
		this.area.setValue(this.value).onChange((value) => {
			this.value = value;
		});
		new Setting(this.contentEl)
			.addButton((button) =>
				button
					.setButtonText("保存")
					.setCta()
					.onClick(() => void this.save()),
			)
			.addButton((button) => button.setButtonText("取消").onClick(() => this.close()));
		this.area.inputEl.focus();
	}

	async save(): Promise<void> {
		if (this.saving) return;
		this.saving = true;
		try {
			const flushed = await this.flushOpenTineView();
			if (!flushed) {
				new Notice("Tine 还有未保存的内容，等它保存完再试");
				return;
			}
			const text = await this.app.vault.read(this.file);
			const parts = splitFrontmatter(text);
			const body = parts.body;
			const newline = parts.newline;
			const yaml = innerYaml(this.value);
			if (yaml) {
				try {
					const parsed: unknown = parseYaml(yaml);
					if (parsed !== null && (typeof parsed !== "object" || Array.isArray(parsed))) {
						throw new Error("顶层必须是键值映射");
					}
				} catch (error) {
					new Notice(`YAML 语法错误：${error instanceof Error ? error.message : String(error)}`);
					return;
				}
			}
			// 保留原文件的 CRLF：header 内部统一成 LF 处理，写回时再换行。
			const header = yaml ? yaml.split("\n").join(newline) : "";
			const next = header ? `---${newline}${header}${newline}---${newline}${body}` : body;
			const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
			if (next === source) {
				new Notice("YAML frontmatter 没有变化");
				this.close();
				return;
			}
			await this.app.vault.modify(this.file, next);
			await this.reloadOpenTineView();
			new Notice("YAML frontmatter 已保存");
			this.close();
		} catch (error) {
			new Notice(`保存 YAML frontmatter 失败：${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.saving = false;
		}
	}

	/**
	 * Tine 的正文可能还在 PageHost 的写队列里；先 flush，再读盘组新文件，
	 * 否则 modal 会用旧正文覆盖掉刚写的内容。
	 */
	private async flushOpenTineView(): Promise<boolean> {
		for (const leaf of this.app.workspace.getLeavesOfType("tine-outline-editor-view")) {
			const view = leaf.view as {
				file?: TFile | null;
				flushToDisk?: () => Promise<boolean>;
			};
			if (view.file?.path !== this.file.path) continue;
			if (typeof view.flushToDisk !== "function") continue;
			return view.flushToDisk();
		}
		return true;
	}

	/**
	 * 这个 modal 直接写盘，绕过了内核的 PageHost；打开着的 Tine 页缓冲仍是
	 * 旧头，下一次属性保存会把旧值盖回来。让当前 Tine 视图从磁盘重推一次。
	 */
	private async reloadOpenTineView(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType("tine-outline-editor-view")) {
			const view = leaf.view as {
				file?: TFile | null;
				reloadFromDisk?: () => Promise<void>;
			};
			if (view.file?.path !== this.file.path) continue;
			if (typeof view.reloadFromDisk !== "function") continue;
			await view.reloadFromDisk();
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
