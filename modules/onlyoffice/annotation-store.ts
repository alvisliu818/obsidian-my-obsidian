/**
 * Vault storage for OnlyOffice annotations.
 *
 * The sidecar note is a normal Markdown file under `Office标注`; users can
 * edit it in Obsidian and press "刷新" in the annotation panel. The note name
 * includes a short hash of the source path so same-named files in different
 * folders do not share annotations.
 */
import { App, Notice, TFile, TFolder, normalizePath } from "obsidian";
import {
	OnlyOfficeAnnotation,
	parseOnlyOfficeAnnotations,
	serializeOnlyOfficeAnnotations,
} from "./annotation-format";

export const ONLYOFFICE_ANNOTATION_FOLDER = "Office标注";

function safeSegment(value: string): string {
	const cleaned = String(value || "")
		.replace(/[\\/:*?"<>|#^\[\]]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return (cleaned || "未命名").slice(0, 48);
}

function shortHash(value: string): string {
	let hash = 2166136261;
	for (let i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return `00000000${(hash >>> 0).toString(16)}`.slice(-8).slice(0, 8);
}

function sourceBaseName(sourcePath: string): string {
	const name = sourcePath.split("/").pop() || "未命名";
	return name.replace(/\.[^.]+$/, "");
}

function sourceExtension(sourcePath: string): string {
	const name = sourcePath.split("/").pop() || "";
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export class OnlyOfficeAnnotationStore {
	readonly notePath: string;
	readonly displayName: string;

	constructor(private readonly app: App, readonly sourcePath: string) {
		const base = safeSegment(sourceBaseName(sourcePath));
		const ext = sourceExtension(sourcePath);
		this.displayName = ext ? `${base}.${ext}` : base;
		this.notePath = normalizePath(
			`${ONLYOFFICE_ANNOTATION_FOLDER}/OnlyOffice · ${base}（${shortHash(sourcePath.toLowerCase())}）.md`,
		);
	}

	async load(): Promise<OnlyOfficeAnnotation[]> {
		const existing = this.app.vault.getAbstractFileByPath(this.notePath);
		if (!(existing instanceof TFile)) return [];
		try {
			return parseOnlyOfficeAnnotations(await this.app.vault.read(existing));
		} catch (error) {
			console.warn("OnlyOffice annotations: could not read note", error);
			return [];
		}
	}

	async ensureNote(): Promise<TFile> {
		const existing = this.app.vault.getAbstractFileByPath(this.notePath);
		if (existing instanceof TFile) return existing;
		if (!(this.app.vault.getAbstractFileByPath(ONLYOFFICE_ANNOTATION_FOLDER) instanceof TFolder)) {
			try {
				await this.app.vault.createFolder(ONLYOFFICE_ANNOTATION_FOLDER);
			} catch (error) {
				// Another view may have created it between the check and the call.
				if (!(this.app.vault.getAbstractFileByPath(ONLYOFFICE_ANNOTATION_FOLDER) instanceof TFolder)) {
					throw error;
				}
			}
		}
		const content = serializeOnlyOfficeAnnotations(this.sourcePath, this.displayName, []);
		try {
			return await this.app.vault.create(this.notePath, content);
		} catch (error) {
			const raced = this.app.vault.getAbstractFileByPath(this.notePath);
			if (raced instanceof TFile) return raced;
			throw error;
		}
	}

	async save(annotations: OnlyOfficeAnnotation[]): Promise<void> {
		const note = await this.ensureNote();
		const content = serializeOnlyOfficeAnnotations(this.sourcePath, this.displayName, annotations);
		await this.app.vault.modify(note, content);
	}

	async openNote(): Promise<void> {
		try {
			const note = await this.ensureNote();
			const leaf = this.app.workspace.getLeaf("tab");
			await leaf.openFile(note);
			this.app.workspace.setActiveLeaf(leaf, { focus: true });
		} catch (error) {
			new Notice(`打开 OnlyOffice 标注文档失败：${error instanceof Error ? error.message : String(error)}`);
		}
	}

	hasNote(): boolean {
		return this.app.vault.getAbstractFileByPath(this.notePath) instanceof TFile;
	}
}
