import { PDFDocument } from "pdf-lib";
import type { PdfMetadata } from "./types";
import { EMPTY_PDF_METADATA } from "./types";

function isoDate(value: Date | undefined): string | null {
	if (!value) return null;
	const year = value.getFullYear();
	const month = String(value.getMonth() + 1).padStart(2, "0");
	const day = String(value.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/** 用 pdf-lib 读取 PDF 内置信息字典；失败时返回空值，不影响建笔记。 */
export async function extractPdfMetadata(data: ArrayBuffer): Promise<PdfMetadata> {
	try {
		const document = await PDFDocument.load(data, {
			ignoreEncryption: true,
			throwOnInvalidObject: false,
		});
		const keywords = document.getKeywords()?.trim() ?? "";
		return {
			title: document.getTitle()?.trim() ?? "",
			author: document.getAuthor()?.trim() ?? "",
			subject: document.getSubject()?.trim() ?? "",
			keywords: keywords
				? keywords
						.split(/[,;]+/)
						.flatMap((part) => part.trim().split(/\s+/))
						.map((k) => k.trim())
						.filter(Boolean)
				: [],
			creationDate: isoDate(document.getCreationDate()),
			modificationDate: isoDate(document.getModificationDate()),
		};
	} catch (error) {
		console.warn("[attachment-manager] PDF metadata extraction failed", error);
		return { ...EMPTY_PDF_METADATA };
	}
}
