/**
 * 配置方案（Config Profiles）的共享类型与纯函数。
 *
 * 方案文件存在插件目录的 `config-profiles/` 下，不写进 data.json：
 * 一个方案就是整份插件配置（宿主顶层设置 + 每个模块的启停与数据片），
 * 切换时由宿主一次性替换。方案本身不包含 `config-profiles` 模块的数据，
 * 否则切换会把「当前方案」指针和面板设置一起回滚。
 */

export interface ConfigProfileModuleState {
	enabled: boolean;
	data: unknown;
}

export interface ConfigProfileSnapshot {
	/** 宿主顶层设置（proxy、菜单滚动、代码扩展名等）。 */
	host: Record<string, unknown>;
	/** 模块 id → 启停 + 数据片。 */
	modules: Record<string, ConfigProfileModuleState>;
}

export interface ConfigProfileFile extends ConfigProfileSnapshot {
	kind: "myobs-config-profile";
	version: 1;
	name: string;
	description: string;
	createdAt: number;
	updatedAt: number;
}

export interface ConfigProfileSummary {
	name: string;
	description: string;
	createdAt: number;
	updatedAt: number;
	bytes: number;
	modules: number;
	enabled: number;
	active: boolean;
}

export interface ConfigProfileModuleInfo {
	id: string;
	name: string;
	summary: string;
	desktopOnly: boolean;
	enabled: boolean;
	state: string;
	dataBytes: number;
	running: boolean;
}

export const CONFIG_PROFILE_KIND = "myobs-config-profile";
export const CONFIG_PROFILE_DIR = "config-profiles";

/** 方案名只用于文件名与显示：去掉路径分隔符、控制字符和首尾空白。 */
export function sanitizeProfileName(raw: string): string {
	return raw
		.trim()
		.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
		.replace(/\s+/g, " ")
		.replace(/^\.+/, "")
		.slice(0, 80);
}

export function isConfigProfileFile(value: unknown): value is ConfigProfileFile {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const obj = value as Record<string, unknown>;
	if (obj.kind !== CONFIG_PROFILE_KIND) return false;
	if (!obj.host || typeof obj.host !== "object" || Array.isArray(obj.host)) return false;
	if (!obj.modules || typeof obj.modules !== "object" || Array.isArray(obj.modules)) return false;
	for (const state of Object.values(obj.modules as Record<string, unknown>)) {
		if (!state || typeof state !== "object" || Array.isArray(state)) return false;
		const item = state as Record<string, unknown>;
		if (typeof item.enabled !== "boolean") return false;
	}
	return true;
}

/** 方案摘要用的紧凑统计；文件损坏时返回 null。 */
export function summarizeProfile(
	value: unknown,
	bytes: number,
	active: boolean,
	fallbackName: string,
): ConfigProfileSummary | null {
	if (!isConfigProfileFile(value)) return null;
	const modules = Object.values(value.modules);
	return {
		name: value.name || fallbackName,
		description: value.description || "",
		createdAt: value.createdAt || 0,
		updatedAt: value.updatedAt || 0,
		bytes,
		modules: modules.length,
		enabled: modules.filter((state) => state.enabled).length,
		active,
	};
}

export function profileFileName(name: string): string {
	return `${sanitizeProfileName(name)}.json`;
}

export function emptyProfile(name: string): ConfigProfileFile {
	const now = Date.now();
	return {
		kind: CONFIG_PROFILE_KIND,
		version: 1,
		name,
		description: "",
		createdAt: now,
		updatedAt: now,
		host: {},
		modules: {},
	};
}
