/**
 * A raw YAML frontmatter editor for one Markdown note.
 *
 * Tine's page-properties panel edits properties one `key::` row at a time. This
 * modal is the escape hatch for everything a row cannot show: nested maps,
 * block scalars, lists of maps, anchors and comments. It reads and writes the
 * header verbatim, so the user is editing the same YAML Obsidian sees.
 */
import { App, Modal, Notice, Setting, TextAreaComponent, type TFile } from "obsidian";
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
			const text = await this.app.vault.read(this.file);
			const body = splitFrontmatter(text).body;
			const yaml = innerYaml(this.value);
			const next = yaml ? `---\n${yaml}\n---\n${body}` : body;
			await this.app.vault.modify(this.file, next);
			new Notice("YAML frontmatter 已保存");
			this.close();
		} catch (error) {
			new Notice(`保存 YAML frontmatter 失败：${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.saving = false;
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
