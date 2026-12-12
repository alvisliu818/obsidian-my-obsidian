// 单测桩：PDF Studio 的纯函数测试只用到 normalizePath/TFolder/loadPdfJs 的
// 导入可解析性；真正的 pdf.js 与 Vault 行为只在 Obsidian 运行时执行。
export class TFile {}
export class TFolder {}
export class Plugin {}
export class Notice {}

export function normalizePath(value) {
	return String(value ?? "")
		.replace(/\\/g, "/")
		.replace(/\/+/g, "/")
		.replace(/^\/+|\/+$/g, "");
}

export async function loadPdfJs() {
	throw new Error("loadPdfJs is not available in unit tests");
}
