/**
 * Fold Anywhere 的设置与持久化辅助。
 *
 * 上游把接口和默认值放在插件入口文件里，导致 foldService / line utils 为了
 * 一个类型反向 import 插件入口，形成运行时循环。这里单独抽出设置模型：
 * 入口、CM 扩展、编辑器工具都只依赖本文件。
 */

export interface FoldAnyWhereSettings {
	startMarker: string;
	endMarker: string;
	lineFoldMarker: string;
	lineFoldEndMarker: string;
	autoFoldOnLoad: boolean;
}

export const DEFAULT_FOLD_ANYWHERE_SETTINGS: FoldAnyWhereSettings = {
	startMarker: "%% REGION %%",
	endMarker: "%% ENDREGION %%",
	lineFoldMarker: "%% LINEFOLDSTART %%",
	lineFoldEndMarker: "%% LINEFOLDEND %%",
	autoFoldOnLoad: true,
};

export interface StoredFoldRange {
	awFoldFrom: number;
	awFoldTo: number;
}

/**
 * `App.loadLocalStorage` 在不同 Obsidian 版本里可能返回已解析对象，也可能
 * 返回 JSON 字符串；上游只按字符串处理，遇到对象会 JSON.parse 失败并静默
 * 丢掉已保存的折叠。这里统一归一成对象。
 */
export function parseStoredFolds(value: unknown): Record<string, StoredFoldRange[]> {
	if (value === null || value === undefined || value === "") return {};
	if (typeof value === "string") {
		try {
			const parsed: unknown = JSON.parse(value);
			return parsed !== null && typeof parsed === "object"
				? (parsed as Record<string, StoredFoldRange[]>)
				: {};
		} catch {
			return {};
		}
	}
	if (typeof value === "object") {
		return value as Record<string, StoredFoldRange[]>;
	}
	return {};
}
