/**
 * 从 frontmatter 的 aliases 中取出第一个真正有内容的字符串。
 *
 * Obsidian 常见写法 `aliases: ""` 或 `aliases: [""]` 会被解析为空串；
 * 如果直接把它当显示名，树里就会出现一条空白行（Abstract Folder 实测）。
 */
export function firstNonEmptyString(value: unknown): string | null {
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed.length > 0 ? trimmed : null;
	}
	if (Array.isArray(value)) {
		for (const item of value) {
			if (typeof item !== "string") continue;
			const trimmed = item.trim();
			if (trimmed.length > 0) return trimmed;
		}
	}
	return null;
}
