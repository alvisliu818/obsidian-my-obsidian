/**
 * 三插件合并后的统一附件元数据模型（2026-12-02）。
 *
 * 来源：
 * - attachments-library：Attachments 目录 → Library 侧车笔记、PDF 元数据、回填。
 * - obsidian-binary-file-manager-plugin：全库/目录监控、模板化文件名与正文。
 * - obsidian-image-context（PixNote）：导入图片/PDF、EXIF、标签/来源/描述。
 *
 * 统一后的关键约束：侧车笔记文件名默认以「完整原文件名」为前缀，即
 * `foo.pdf` → `foo.pdf.md`；位置可以是原文件旁边，也可以是专门文件夹。
 */

export type NoteLocation = "alongside" | "folder";
export type ImportNoteLocation = "settings" | NoteLocation;

export const DEFAULT_NOTE_FOLDER = "Attachments Library";
export const DEFAULT_WATCH_FOLDER = "Attachments";
export const DEFAULT_IMPORT_FOLDER = "Attachments";
export const DEFAULT_SIDECAR_NAME_FORMAT = "{{FULLNAME}}";
export const DEFAULT_BODY_TEMPLATE = "![[{{PATH}}]]";

export const DEFAULT_WATCHED_EXTENSIONS = [
	"pdf",
	"epub",
	"docx",
	"xlsx",
	"pptx",
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"bmp",
	"svg",
	"mp4",
	"mov",
	"webm",
	"mkv",
	"mp3",
	"wav",
	"m4a",
	"flac",
	"ogg",
	"zip",
	"7z",
	"rar",
];

export const EXIF_GROUP_DEFINITIONS = [
	{ id: "date", name: "日期时间", description: "从 EXIF DateTimeOriginal 提取日期。" },
	{ id: "location", name: "GPS 位置", description: "提取经纬度、海拔与 location 字段。" },
	{ id: "captions", name: "标题/描述/标签", description: "提取图像标题、描述与标签列表。" },
	{ id: "camera", name: "相机参数", description: "提取相机型号、ISO、光圈、快门、焦距、闪光灯。" },
	{ id: "image-details", name: "作者/版权", description: "提取 Artist 与 Copyright。" },
] as const;

export type ExifGroupId = (typeof EXIF_GROUP_DEFINITIONS)[number]["id"];

export interface AttachmentManagerSettings {
	/** 监控目录；留空表示整个库。 */
	watchFolder: string;
	/** 需要建侧车笔记的二进制扩展名，不带点、小写。 */
	watchedExtensions: string[];

	/** 侧车笔记放原文件旁边，还是放专门文件夹。 */
	noteLocation: NoteLocation;
	/** noteLocation = folder 时的笔记根目录。 */
	noteFolder: string;
	/** 专门文件夹模式是否镜像原文件的子目录结构。 */
	mirrorSubfolders: boolean;
	/** 笔记文件名格式（不含 .md）；默认 {{FULLNAME}} → foo.pdf.md。 */
	sidecarNameFormat: string;

	autoCreate: boolean;
	/** 原文件删除时，把对应侧车笔记移入回收站。 */
	autoDelete: boolean;
	/** 原文件修改时，更新笔记的 updated 日期。 */
	updateDatesOnModify: boolean;

	/** 侧车 frontmatter 的标签属性名（默认 tags）。 */
	tagsProperty: string;
	/** 自动建笔记时是否读取 PDF 的 Title/Author/Subject/Keywords。 */
	extractPdfMetadata: boolean;
	/** 自动建笔记时是否读取图片 EXIF。 */
	extractExif: boolean;
	exifGroups: Record<string, boolean>;
	/** 正文模板；支持 {{PATH}} / {{LINK}} / {{EMBED}} / {{NAME}} / {{FULLNAME}} 等。 */
	bodyTemplate: string;

	/** 导入模态默认把原文件放哪个目录。 */
	importFolder: string;
	/** 导入模态默认笔记位置：跟随全局设置，或本次强制 alongside/folder。 */
	importNoteLocation: ImportNoteLocation;
	/** 导入模态强制 folder 时的笔记目录；留空跟随全局 noteFolder。 */
	importNoteFolder: string;
	/** 导入时默认附加的标签。 */
	importTags: string[];

	/** 可选：生成附件索引 Bases 文件（只在专门文件夹模式可靠）。 */
	generateBaseFile: boolean;
	/** Base 文件路径；留空为库根。 */
	baseFilePath: string;
}

export const DEFAULT_ATTACHMENT_SETTINGS: AttachmentManagerSettings = {
	watchFolder: DEFAULT_WATCH_FOLDER,
	watchedExtensions: [...DEFAULT_WATCHED_EXTENSIONS],
	noteLocation: "folder",
	noteFolder: DEFAULT_NOTE_FOLDER,
	mirrorSubfolders: true,
	sidecarNameFormat: DEFAULT_SIDECAR_NAME_FORMAT,
	autoCreate: true,
	autoDelete: true,
	updateDatesOnModify: true,
	tagsProperty: "tags",
	extractPdfMetadata: true,
	extractExif: true,
	exifGroups: Object.fromEntries(EXIF_GROUP_DEFINITIONS.map((g) => [g.id, true])),
	bodyTemplate: DEFAULT_BODY_TEMPLATE,
	importFolder: DEFAULT_IMPORT_FOLDER,
	importNoteLocation: "settings",
	importNoteFolder: "",
	importTags: [],
	generateBaseFile: false,
	baseFilePath: "",
};

export interface SidecarExtras {
	description?: string;
	tags?: string[];
	source?: string;
	exif?: Record<string, unknown>;
	/** 已抽取的 PDF 元数据；不传则 createSidecar 自行尝试。 */
	pdf?: PdfMetadata | null;
	/** 强制笔记路径（导入模态用）。 */
	sidecarPath?: string;
}

export interface PdfMetadata {
	title: string;
	author: string;
	subject: string;
	keywords: string[];
	creationDate: string | null;
	modificationDate: string | null;
}

export const EMPTY_PDF_METADATA: PdfMetadata = {
	title: "",
	author: "",
	subject: "",
	keywords: [],
	creationDate: null,
	modificationDate: null,
};
