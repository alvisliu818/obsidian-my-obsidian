/**
 * HOME 页区块注册表(2026-11-22 用户:各组件支持自定义排序)。
 *
 * 渲染顺序取自 life 设置的 homeSectionOrder;这里定义全部合法 id 与中文名,
 * 设置页的排序列表与 HOME 渲染共用,保证「设置里看到的」=「HOME 渲染的」。
 * 旧配置缺项/手改出非法 id 时由 normalizeHomeSectionOrder 回落默认并补齐。
 */

export const HOME_SECTIONS = [
	{ id: 'todayChanges', name: '今日库变化' },
	{ id: 'recentFiles', name: '最近文件' },
	{ id: 'vaultLog', name: '库记录' },
	{ id: 'gitHistory', name: 'Git 历史' },
	{ id: 'saveHistory', name: '保存历史' },
	{ id: 'calendar', name: '大日历' },
	{ id: 'diary', name: '日记' },
	{ id: 'overview', name: '今日概览' },
] as const;

export type HomeSectionId = (typeof HOME_SECTIONS)[number]['id'];

export interface HomeSectionDef {
	id: HomeSectionId;
	name: string;
}

/** 默认顺序 = 注册表顺序。 */
export const DEFAULT_HOME_SECTION_ORDER: HomeSectionId[] = HOME_SECTIONS.map((s) => s.id);

/**
 * 清洗顺序:保留合法且不重复的 id;缺失项(旧配置/新增区块)按默认顺序
 * 插到默认相邻区块旁,其余已有区块的相对顺序保持不变。
 * 例:旧 7 项配置没有 recentFiles,会插在 todayChanges 后面而不是页面末尾。
 */
export function normalizeHomeSectionOrder(raw: unknown): HomeSectionId[] {
	const valid = new Set<string>(DEFAULT_HOME_SECTION_ORDER);
	const out: HomeSectionId[] = [];
	if (Array.isArray(raw)) {
		for (const v of raw) {
			if (typeof v === 'string' && valid.has(v) && !out.includes(v as HomeSectionId)) {
				out.push(v as HomeSectionId);
			}
		}
	}
	for (const id of DEFAULT_HOME_SECTION_ORDER) {
		if (out.includes(id)) continue;
		const defIdx = DEFAULT_HOME_SECTION_ORDER.indexOf(id);
		let pos = -1;
		// 优先贴在默认顺序里前一个仍在的区块后面;没有则贴在后一个区块前面。
		for (let i = defIdx - 1; i >= 0; i--) {
			const idx = out.indexOf(DEFAULT_HOME_SECTION_ORDER[i]);
			if (idx >= 0) {
				pos = idx + 1;
				break;
			}
		}
		if (pos < 0) {
			for (let i = defIdx + 1; i < DEFAULT_HOME_SECTION_ORDER.length; i++) {
				const idx = out.indexOf(DEFAULT_HOME_SECTION_ORDER[i]);
				if (idx >= 0) {
					pos = idx;
					break;
				}
			}
		}
		if (pos < 0) pos = out.length;
		out.splice(pos, 0, id);
	}
	return out;
}
