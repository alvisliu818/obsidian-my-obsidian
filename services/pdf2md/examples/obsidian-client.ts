import { FileSystemAdapter, requestUrl, TFile, Vault } from "obsidian";

export type Pdf2MdSplit = "auto" | "none" | "chapter";
export type Pdf2MdImageMode = "extract" | "page" | "none";

export interface Pdf2MdOptions {
	title?: string;
	/** 1-based pages, e.g. "1-20,25". */
	pages?: string;
	split?: Pdf2MdSplit;
	imageMode?: Pdf2MdImageMode;
	layout?: boolean;
	ocr?: boolean;
	/** Keep the raw text and add a crop of tables/code/formulas that extracted badly. */
	suspectShots?: boolean;
}

export interface Pdf2MdSuspect {
	/** 1-based page number. */
	page: number;
	kind: "table" | "code" | "formula" | "glyph";
	reason: string;
	/** PDF points [x0, y0, x1, y1]. */
	rect: [number, number, number, number];
	/** Vault-relative path of the crop. */
	image: string | null;
}

export interface Pdf2MdDocument {
	title: string;
	path: string;
	kind: "document" | "chapter" | "index";
	pageStart: number | null;
	pageEnd: number | null;
}

export interface Pdf2MdAsset {
	path: string;
	size: number;
	kind: string;
}

export interface Pdf2MdResult {
	ok: true;
	service: "pdf2md";
	source: string;
	title: string;
	root: string;
	index: string;
	documents: Pdf2MdDocument[];
	assets: Pdf2MdAsset[];
	suspects: Pdf2MdSuspect[];
	warnings: string[];
	stats: {
		pageCount: number;
		selectedPages: number;
		documents: number;
		images: number;
		pageImages: number;
		regions: number;
		characters: number;
	};
}

export const PDF2MD_DEFAULT_URL = "http://127.0.0.1:8766";

export async function pdf2mdHealth(baseUrl = PDF2MD_DEFAULT_URL) {
	const response = await requestUrl({ url: `${baseUrl}/health` });
	return response.json as {
		ok: boolean;
		service: string;
		version: string;
		pymupdf: boolean;
		pymupdf4llm: boolean;
		defaultOutDir: string | null;
	};
}

/**
 * Convert a PDF already inside the vault by giving the local service its
 * absolute path. Works on desktop when Obsidian uses FileSystemAdapter.
 */
export async function convertVaultPdf(
	vault: Vault,
	file: TFile,
	outDirRel = "pdf2md-out",
	options: Pdf2MdOptions = {},
	baseUrl = PDF2MD_DEFAULT_URL,
): Promise<Pdf2MdResult> {
	const adapter = vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) {
		throw new Error("桌面端才能使用绝对路径；移动端请改用 convertVaultPdfByUpload");
	}
	const base = adapter.getBasePath();
	const response = await requestUrl({
		url: `${baseUrl}/convert`,
		method: "POST",
		contentType: "application/json",
		body: JSON.stringify({
			path: `${base}/${file.path}`,
			outDir: `${base}/${outDirRel}/${file.basename}`,
			...options,
		}),
	});
	const data = response.json as Pdf2MdResult | { ok: false; error: string };
	if (!data.ok) throw new Error(data.error);
	return data;
}

/**
 * Upload bytes instead of passing a path. Useful when the service and the
 * vault do not share a filesystem, and on mobile.
 */
export async function convertVaultPdfByUpload(
	vault: Vault,
	file: TFile,
	outDirAbs?: string,
	options: Pdf2MdOptions = {},
	baseUrl = PDF2MD_DEFAULT_URL,
): Promise<Pdf2MdResult> {
	const bytes = await vault.readBinary(file);
	const headers: Record<string, string> = {
		"Content-Type": "application/pdf",
		"X-Filename": file.name,
	};
	if (outDirAbs) headers["X-Out-Dir"] = outDirAbs;
	if (options.title) headers["X-Title"] = options.title;
	if (options.pages) headers["X-Pages"] = options.pages;
	if (options.split) headers["X-Split"] = options.split;
	if (options.imageMode) headers["X-Image-Mode"] = options.imageMode;
	if (options.ocr) headers["X-Ocr"] = "true";
	if (options.layout === false) headers["X-Layout"] = "false";
	if (options.suspectShots === false) headers["X-Suspect-Shots"] = "false";

	const response = await requestUrl({
		url: `${baseUrl}/convert`,
		method: "POST",
		headers,
		body: bytes,
	});
	const data = response.json as Pdf2MdResult | { ok: false; error: string };
	if (!data.ok) throw new Error(data.error);
	return data;
}
