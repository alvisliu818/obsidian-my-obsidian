import {
	App,
	normalizePath,
	Notice,
	TFile,
	type TAbstractFile,
} from "obsidian";
import moment from "moment";
import { formatSidecarName, formatTemplate } from "./format";
import { extractExif } from "./exif";
import { extractPdfMetadata } from "./pdf";
import {
	DEFAULT_BODY_TEMPLATE,
	type AttachmentManagerSettings,
	type PdfMetadata,
	type SidecarExtras,
} from "./types";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "avif"]);
const PDF_EXTENSION = "pdf";
const RESERVED_FRONTMATTER_KEYS = new Set([
	"attachment",
	"resource",
	"title",
	"author",
	"subject",
	"genre",
	"source",
	"status",
	"notes",
	"created",
	"updated",
	"_fileType",
	"_filePath",
	"_heuristic",
	"_attachmentSidecar",
]);

interface TFileInfo {
	path: string;
	name: string;
	basename: string;
	extension: string;
	stat: { ctime: number; mtime: number; size: number };
}

function normalizeFolder(value: string | undefined): string {
	return (value ?? "")
		.trim()
		.replace(/\\/g, "/")
		.replace(/^\/+|\/+$/g, "");
}

function dirname(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash >= 0 ? path.slice(0, slash) : "";
}

function basename(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash >= 0 ? path.slice(slash + 1) : path;
}

function extensionOf(path: string): string {
	const name = basename(path);
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function fileInfoForPath(path: string, ctime: number, mtime = ctime): TFileInfo {
	const name = basename(path);
	const ext = extensionOf(path);
	return {
		path,
		name,
		basename: ext ? name.slice(0, -(ext.length + 1)) : name,
		extension: ext,
		stat: { ctime, mtime, size: 0 },
	};
}

function isUnder(path: string, folder: string): boolean {
	if (!folder) return false;
	const left = path.toLowerCase();
	const right = folder.toLowerCase();
	return left === right || left.startsWith(`${right}/`);
}

function yamlString(value: string): string {
	return JSON.stringify(value);
}

function isoDay(value: number): string {
	return moment(value).format("YYYY-MM-DD");
}

function uniquePath(app: App, path: string): string {
	let candidate = normalizePath(path);
	if (!app.vault.getAbstractFileByPath(candidate)) return candidate;
	const dot = candidate.lastIndexOf(".");
	const stem = dot > 0 ? candidate.slice(0, dot) : candidate;
	const ext = dot > 0 ? candidate.slice(dot) : "";
	for (let i = 1; i < 1000; i++) {
		candidate = normalizePath(`${stem}-${i}${ext}`);
		if (!app.vault.getAbstractFileByPath(candidate)) return candidate;
	}
	return normalizePath(`${stem}-${Date.now()}${ext}`);
}

function dedupeTags(tags: string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const raw of tags) {
		const value = raw.trim();
		if (!value) continue;
		const key = value.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(value);
	}
	return result;
}

function extractExifTags(exif: Record<string, unknown>): string[] {
	const value = exif.tags;
	if (!Array.isArray(value)) return [];
	return value.map((tag) => String(tag)).filter(Boolean);
}

export class SidecarManager {
	private readonly inFlight = new Map<string, Promise<TFile | null>>();
	private readonly inFlightBySource = new Map<string, Promise<TFile | null>>();

	constructor(
		private readonly app: App,
		private readonly settings: AttachmentManagerSettings,
	) {}

	/** 监控目录前缀（空 = 全库）。 */
	private get watchFolder(): string {
		return normalizeFolder(this.settings.watchFolder);
	}

	private get noteFolder(): string {
		return normalizeFolder(this.settings.noteFolder);
	}

	private relativePath(file: TFileInfo): string {
		const watch = this.watchFolder;
		if (watch && isUnder(file.path, watch)) {
			return file.path.slice(watch.length).replace(/^\//, "");
		}
		return file.path;
	}

	private sidecarName(file: TFileInfo): string {
		const fake = file as unknown as TFile;
		return formatSidecarName(this.settings.sidecarNameFormat, fake);
	}

	getSidecarPath(file: TFile): string {
		return this.getSidecarPathFor(
			fileInfoForPath(file.path, file.stat.ctime, file.stat.mtime),
			this.settings.noteLocation,
			this.noteFolder,
			this.settings.mirrorSubfolders,
		);
	}

	/** 导入模态可临时覆盖位置，不改变全局设置。 */
	getSidecarPathWith(
		file: TFile,
		location: "alongside" | "folder",
		folder: string,
		mirror = this.settings.mirrorSubfolders,
	): string {
		return this.getSidecarPathFor(
			fileInfoForPath(file.path, file.stat.ctime, file.stat.mtime),
			location,
			normalizeFolder(folder),
			mirror,
		);
	}

	getSidecarPathForPath(path: string, ctime: number, mtime = ctime): string {
		return this.getSidecarPathFor(
			fileInfoForPath(path, ctime, mtime),
			this.settings.noteLocation,
			this.noteFolder,
			this.settings.mirrorSubfolders,
		);
	}

	private getSidecarPathFor(
		file: TFileInfo,
		location: "alongside" | "folder",
		noteRoot: string,
		mirror: boolean,
	): string {
		const name = this.sidecarName(file);
		if (location === "alongside") {
			const parent = dirname(file.path);
			return normalizePath(parent ? `${parent}/${name}` : name);
		}

		const relative = this.relativePath(file);
		const relativeDir = dirname(relative);
		const folder = mirror && relativeDir ? [noteRoot, relativeDir].filter(Boolean).join("/") : noteRoot;
		return normalizePath(folder ? `${folder}/${name}` : name);
	}

	/** 专门文件夹模式下不把笔记目录里的二进制再次索引；空目录视为全库，不排除。 */
	private isInsideNoteFolder(path: string): boolean {
		return this.settings.noteLocation === "folder" && isUnder(path, this.noteFolder);
	}

	isIndexable(file: TAbstractFile): file is TFile {
		if (!(file instanceof TFile)) return false;
		return this.isIndexablePath(file.path, file.extension);
	}

	isIndexablePath(path: string, extension = extensionOf(path)): boolean {
		const ext = extension.toLowerCase();
		if (ext === "md" || ext === "base" || ext === "json") return false;
		if (!this.settings.watchedExtensions.some((e) => e.toLowerCase().replace(/^\./, "") === ext)) {
			return false;
		}
		if (this.watchFolder && !isUnder(path, this.watchFolder)) return false;
		if (this.isInsideNoteFolder(path)) return false;
		return true;
	}

	private async ensureFolder(path: string): Promise<void> {
		const folder = dirname(path);
		if (!folder) return;
		const parts = folder.split("/").filter(Boolean);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (this.app.vault.getAbstractFileByPath(current)) continue;
			await this.app.vault.createFolder(current).catch(() => undefined);
		}
	}

	/** 创建侧车笔记；已存在且指向同一附件则返回，否则另取不冲突名。 */
	async createSidecar(file: TFile, extras: SidecarExtras = {}): Promise<TFile | null> {
		if (file.extension.toLowerCase() === "md") return null;
		const sourcePending = this.inFlightBySource.get(file.path);
		if (sourcePending) return sourcePending;
		let sidecarPath = extras.sidecarPath
			? normalizePath(extras.sidecarPath)
			: this.getSidecarPath(file);
		const existing = this.app.vault.getFileByPath(sidecarPath);
		if (existing) {
			if (await this.sidecarPointsTo(existing, file.path)) return existing;
			sidecarPath = uniquePath(this.app, sidecarPath);
		}

		const pending = this.inFlight.get(sidecarPath);
		if (pending) return pending;

		const task = this.doCreateSidecar(file, sidecarPath, extras);
		this.inFlight.set(sidecarPath, task);
		this.inFlightBySource.set(file.path, task);
		try {
			return await task;
		} finally {
			this.inFlight.delete(sidecarPath);
			this.inFlightBySource.delete(file.path);
		}
	}

	private async sidecarPointsTo(file: TFile, attachmentPath: string): Promise<boolean> {
		const cached = this.app.metadataCache.getFileCache(file)?.frontmatter as
			| Record<string, unknown>
			| undefined;
		if (typeof cached?._filePath === "string") return cached._filePath === attachmentPath;
		try {
			const text = await this.app.vault.read(file);
			const match = text.match(/^_filePath:\s*(?:"((?:\\.|[^"])*)"|([^\n]*))/m);
			if (!match) return false;
			const value = match[1] !== undefined ? JSON.parse(`"${match[1]}"`) : match[2].trim();
			return value === attachmentPath;
		} catch {
			return false;
		}
	}

	private async doCreateSidecar(
		file: TFile,
		sidecarPath: string,
		extras: SidecarExtras,
	): Promise<TFile | null> {
		const ext = file.extension.toLowerCase();
		let pdf: PdfMetadata | null = extras.pdf ?? null;
		let exif: Record<string, unknown> = extras.exif ?? {};
		let binary: ArrayBuffer | null = null;

		const needsBinary =
			(ext === PDF_EXTENSION && !pdf && this.settings.extractPdfMetadata) ||
			(IMAGE_EXTENSIONS.has(ext) && this.settings.extractExif && Object.keys(exif).length === 0);
		if (needsBinary) {
			try {
				binary = await this.app.vault.readBinary(file);
			} catch (error) {
				console.warn(`[attachment-manager] cannot read ${file.path}`, error);
			}
		}

		if (ext === PDF_EXTENSION && !pdf && this.settings.extractPdfMetadata && binary) {
			pdf = await extractPdfMetadata(binary);
		}
		if (IMAGE_EXTENSIONS.has(ext) && this.settings.extractExif && Object.keys(exif).length === 0 && binary) {
			exif = await extractExif(binary, this.settings.exifGroups);
		}

		const metaTitle =
			(typeof exif.title === "string" && exif.title) ||
			(pdf?.title ?? "") ||
			file.basename;
		const exifAuthor =
			(typeof exif.author === "string" && exif.author) ||
			(typeof exif.artist === "string" && exif.artist) ||
			"";
		const metaAuthor = (pdf?.author || exifAuthor).trim();
		const metaSubject =
			(pdf?.subject ?? "").trim() ||
			(typeof exif.subject === "string" ? exif.subject.trim() : "");
		const exifDescription =
			(typeof exif.description === "string" && exif.description.trim()) ||
			(typeof exif.caption === "string" && exif.caption.trim()) ||
			"";
		const metaDescription = (extras.description ?? "").trim() || exifDescription;
		const tags = dedupeTags([
			...(extras.tags ?? []),
			...extractExifTags(exif),
			...(pdf?.keywords ?? []),
		]);
		const hasExtracted =
			Boolean(pdf?.title || pdf?.author || pdf?.subject || pdf?.keywords.length) ||
			Object.keys(exif).length > 0;

		const created = isoDay(file.stat.ctime);
		const updated = isoDay(file.stat.mtime);
		const title = metaTitle || file.basename;
		await this.ensureFolder(sidecarPath);
		const content = this.buildContent(file, sidecarPath, {
			title,
			author: metaAuthor,
			subject: metaSubject,
			tags,
			created,
			updated,
			heuristic: hasExtracted,
			description: metaDescription,
			extras,
			exif,
		});
		const createdFile = await this.app.vault.create(sidecarPath, content);
		if (this.settings.generateBaseFile) {
			void ensureBaseFile(this.app, this.settings);
		}
		return createdFile;
	}

	private buildContent(
		file: TFile,
		_sidecarPath: string,
		data: {
			title: string;
			author: string;
			subject: string;
			tags: string[];
			created: string;
			updated: string;
			heuristic: boolean;
			description: string;
			extras: SidecarExtras;
			exif: Record<string, unknown>;
		},
	): string {
		const tagsKey = this.settings.tagsProperty.trim() || "tags";
		const tagsYaml =
			data.tags.length > 0
				? `\n${data.tags.map((tag) => `  - ${yamlString(tag)}`).join("\n")}`
				: " []";
		const frontmatter = [
			"---",
			`attachment: ${yamlString(`[[${file.path}]]`)}`,
			`resource: ${yamlString(`[[${file.path}]]`)}`,
			`title: ${yamlString(data.title)}`,
			`author: ${yamlString(data.author)}`,
			`${tagsKey}:${tagsYaml}`,
			`subject: ${yamlString(data.subject)}`,
			`genre: ""`,
			`source: ${yamlString(data.extras.source ?? "")}`,
			`status: "unread"`,
			`notes: ""`,
			`created: ${yamlString(data.created)}`,
			`updated: ${yamlString(data.updated)}`,
			`_fileType: ${yamlString(file.extension)}`,
			`_filePath: ${yamlString(file.path)}`,
			`_heuristic: ${data.heuristic}`,
			`_attachmentSidecar: true`,
		];

		for (const [key, value] of Object.entries(data.exif)) {
			if (RESERVED_FRONTMATTER_KEYS.has(key) || key === tagsKey) continue;
			const cleanKey = key.replace(/[^A-Za-z0-9_-]/g, "");
			if (!cleanKey) continue;
			if (typeof value === "string") frontmatter.push(`${cleanKey}: ${yamlString(value)}`);
			else if (typeof value === "number" || typeof value === "boolean") {
				frontmatter.push(`${cleanKey}: ${String(value)}`);
			} else if (Array.isArray(value)) {
				frontmatter.push(`${cleanKey}: ${JSON.stringify(value)}`);
			} else if (value != null) {
				frontmatter.push(`${cleanKey}: ${yamlString(JSON.stringify(value))}`);
			}
		}
		frontmatter.push("---", "");

		const heading = `# ${data.title || file.basename}`;
		const body = formatTemplate(this.settings.bodyTemplate || DEFAULT_BODY_TEMPLATE, file).trim();
		const description = (data.description ?? "").trim();
		const bodyParts = [heading, body, description].filter(Boolean);
		return `${frontmatter.join("\n")}\n${bodyParts.join("\n\n")}\n`;
	}

	async updateDates(file: TFile): Promise<void> {
		const sidecarPath = this.getSidecarPath(file);
		const sidecar = this.app.vault.getFileByPath(sidecarPath);
		if (!sidecar) return;
		await this.app.fileManager.processFrontMatter(sidecar, (fm: Record<string, unknown>) => {
			fm.updated = isoDay(file.stat.mtime);
		});
	}

	async renameSidecar(oldPath: string, file: TFile): Promise<void> {
		const oldSidecarPath = this.getSidecarPathForPath(oldPath, file.stat.ctime, file.stat.mtime);
		const sidecar = this.app.vault.getFileByPath(oldSidecarPath);
		if (!sidecar) {
			if (this.settings.autoCreate && this.isIndexable(file)) await this.createSidecar(file);
			return;
		}

		const nextPath = this.getSidecarPath(file);
		await this.app.fileManager.processFrontMatter(sidecar, (fm: Record<string, unknown>) => {
			fm.attachment = `[[${file.path}]]`;
			fm.resource = `[[${file.path}]]`;
			fm._filePath = file.path;
			fm._fileType = file.extension;
			fm.updated = isoDay(file.stat.mtime);
			if (typeof fm.title === "string" && fm.title.trim() === basename(oldPath).replace(/\.\w+$/, "")) {
				fm.title = file.basename;
			}
		});
		if (nextPath === sidecar.path) return;
		const uniqueNextPath = uniquePath(this.app, nextPath);
		await this.ensureFolder(uniqueNextPath);
		await this.app.fileManager.renameFile(sidecar, uniqueNextPath);
	}

	async deleteSidecar(path: string, ctime = 0, mtime = ctime): Promise<void> {
		const sidecarPath = this.getSidecarPathForPath(path, ctime, mtime);
		const sidecar = this.app.vault.getFileByPath(sidecarPath);
		if (!sidecar) return;
		await this.app.fileManager.trashFile(sidecar);
	}

	async backfill(onProgress?: (created: number, skipped: number, total: number) => void): Promise<{ created: number; skipped: number }> {
		const files = this.app.vault.getFiles().filter((file) => this.isIndexable(file));
		let created = 0;
		let skipped = 0;
		const total = files.length;
		for (let i = 0; i < files.length; i += 10) {
			const batch = files.slice(i, i + 10);
			await Promise.all(
				batch.map(async (file) => {
					const before = this.app.vault.getFileByPath(this.getSidecarPath(file));
					const note = await this.createSidecar(file);
					if (note && (!before || note.path !== before.path)) created++;
					else skipped++;
				}),
			);
			onProgress?.(created, skipped, total);
		}
		return { created, skipped };
	}

	/** binary-file-manager 的「未链接二进制」命令。 */
	findUnlinkedBinaries(): TFile[] {
		const linked = new Set<string>();
		for (const links of Object.values(this.app.metadataCache.resolvedLinks)) {
			for (const destination of Object.keys(links)) linked.add(destination);
		}
		return this.app.vault
			.getFiles()
			.filter((file) => this.isIndexable(file) && !linked.has(file.path));
	}

	async ensureBaseFile(): Promise<void> {
		await ensureBaseFile(this.app, this.settings);
	}
}

/** 侧车笔记的 Bases 索引；Bases 语法只在专门文件夹模式有稳定过滤条件。 */
async function ensureBaseFile(app: App, settings: AttachmentManagerSettings): Promise<void> {
	if (!settings.generateBaseFile) return;
	if (settings.noteLocation !== "folder" || !normalizeFolder(settings.noteFolder)) return;
	const folder = normalizeFolder(settings.noteFolder);
	const baseName = "Attachments Library.base";
	const path = normalizePath(
		settings.baseFilePath.trim()
			? `${normalizeFolder(settings.baseFilePath)}/${baseName}`
			: baseName,
	);
	if (app.vault.getFileByPath(path)) return;
	const parent = dirname(path);
	if (parent) {
		const parts = parent.split("/").filter(Boolean);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (app.vault.getAbstractFileByPath(current)) continue;
			await app.vault.createFolder(current).catch(() => undefined);
		}
	}
	const content = [
		"filters:",
		`  file.inFolder(${JSON.stringify(folder)})`,
		"",
		"properties:",
		"  attachment:",
		`    displayName: "原件"`,
		"  title:",
		`    displayName: "标题"`,
		"  author:",
		`    displayName: "作者"`,
		"  subject:",
		`    displayName: "主题"`,
		"  status:",
		`    displayName: "状态"`,
		`  ${settings.tagsProperty || "tags"}:`,
		`    displayName: "标签"`,
		"  _fileType:",
		`    displayName: "类型"`,
		"",
		"views:",
		"  - type: table",
		`    name: "全部"`,
		"    order:",
		"      - file.name",
		"      - title",
		"      - author",
		"      - status",
		`      - ${settings.tagsProperty || "tags"}`,
		"      - _fileType",
		"",
	].join("\n");
	await app.vault.create(path, content);
}

export function noticeBackfill(result: { created: number; skipped: number }): void {
	new Notice(`附件回填完成：新建 ${result.created}，跳过 ${result.skipped}`, 5000);
}
