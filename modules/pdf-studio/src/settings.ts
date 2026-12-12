export type PdfReferenceFormat = "callout" | "quote" | "link";

export interface PdfStudioSettings {
	maxFiles: number;
	maxAnnotations: number;
	includeEmbeds: boolean;
	reportFolder: string;
	extractFolder: string;
	includePageHeadings: boolean;
	selectionFormat: PdfReferenceFormat;
	selectionColor: string;
	restoreSelection: boolean;
}

export const DEFAULT_SETTINGS: PdfStudioSettings = {
	maxFiles: 2000,
	maxAnnotations: 5000,
	includeEmbeds: true,
	reportFolder: "PDF 报告",
	extractFolder: "PDF 文本",
	includePageHeadings: true,
	selectionFormat: "callout",
	selectionColor: "yellow",
	restoreSelection: true,
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
	const number = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(number)) return fallback;
	return Math.min(max, Math.max(min, Math.round(number)));
}

function cleanFolder(value: unknown, fallback: string): string {
	if (typeof value !== "string") return fallback;
	const cleaned = value.trim().replace(/^\/+|\/+$/g, "").replace(/\\/g, "/");
	return cleaned || fallback;
}

export function sanitizeSettings(raw: Partial<PdfStudioSettings> | null): PdfStudioSettings {
	const format: PdfReferenceFormat =
		raw?.selectionFormat === "quote" || raw?.selectionFormat === "link"
			? raw.selectionFormat
			: "callout";
	return {
		maxFiles: clampInt(raw?.maxFiles, DEFAULT_SETTINGS.maxFiles, 20, 20000),
		maxAnnotations: clampInt(
			raw?.maxAnnotations,
			DEFAULT_SETTINGS.maxAnnotations,
			100,
			50000,
		),
		includeEmbeds: raw?.includeEmbeds !== false,
		reportFolder: cleanFolder(raw?.reportFolder, DEFAULT_SETTINGS.reportFolder),
		extractFolder: cleanFolder(raw?.extractFolder, DEFAULT_SETTINGS.extractFolder),
		includePageHeadings: raw?.includePageHeadings !== false,
		selectionFormat: format,
		selectionColor:
			typeof raw?.selectionColor === "string" && raw.selectionColor.trim()
				? raw.selectionColor.trim()
				: DEFAULT_SETTINGS.selectionColor,
		restoreSelection: raw?.restoreSelection !== false,
	};
}
