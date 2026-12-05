import { FileSystemAdapter, requestUrl, TFile, Vault } from "obsidian";

export interface Word2MdPage {
	title: string;
	kind: string;
	embedded: boolean;
	document: string;
	outline: string;
}

export interface Word2MdResult {
	ok: true;
	source: string;
	title: string;
	root: string;
	pages: Word2MdPage[];
	assets: Array<{ path: string; size: number }>;
	warnings: string[];
}

/**
 * Convert a Word/PPT file already inside the vault by giving the local service
 * an absolute path. Works on desktop (Obsidian FileSystemAdapter).
 */
export async function convertVaultFile(
	vault: Vault,
	file: TFile,
	outDirRel = "word2md-out",
	title?: string,
): Promise<Word2MdResult> {
	const adapter = vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) {
		throw new Error("桌面端才能使用绝对路径；移动端请改用 FormData 上传");
	}
	const base = adapter.getBasePath();
	const response = await requestUrl({
		url: "http://127.0.0.1:8765/convert",
		method: "POST",
		contentType: "application/json",
		body: JSON.stringify({
			path: `${base}/${file.path}`,
			outDir: `${base}/${outDirRel}/${file.basename}`,
			title,
			renderSlides: true,
		}),
	});
	const data = response.json as Word2MdResult | { ok: false; error: string };
	if (!data.ok) throw new Error(data.error);
	return data;
}

/**
 * Upload bytes instead of passing a path. Useful when the service and the
 * vault do not share a filesystem, and on mobile.
 */
export async function convertVaultFileByUpload(
	vault: Vault,
	file: TFile,
	outDirAbs: string,
): Promise<Word2MdResult> {
	const bytes = await vault.readBinary(file);
	const boundary = `----word2md-${Date.now()}`;
	const head = [
		`--${boundary}`,
		`Content-Disposition: form-data; name="file"; filename="${file.name}"`,
		"Content-Type: application/octet-stream",
		"",
		"",
	].join("\r\n");
	const tail = [
		"",
		`--${boundary}`,
		`Content-Disposition: form-data; name="outDir"`,
		"",
		outDirAbs,
		`--${boundary}--`,
		"",
	].join("\r\n");
	const body = new Uint8Array(head.length + bytes.byteLength + tail.length);
	body.set(new TextEncoder().encode(head), 0);
	body.set(new Uint8Array(bytes), head.length);
	body.set(new TextEncoder().encode(tail), head.length + bytes.byteLength);

	const response = await requestUrl({
		url: "http://127.0.0.1:8765/convert",
		method: "POST",
		headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
		body: body.buffer,
	});
	const data = response.json as Word2MdResult | { ok: false; error: string };
	if (!data.ok) throw new Error(data.error);
	return data;
}
