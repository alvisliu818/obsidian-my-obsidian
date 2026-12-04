/**
 * 「添加附加文件」的命名规则（2026-12-04 用户需求）：
 * 把源文件名里的 `.` 换成 `_`，追加 `_附加.md`：
 * `报告.pdf` → `报告_pdf_附加.md`；同名已存在时依次
 * `报告_pdf_附加_1.md`、`报告_pdf_附加_2.md`……序号从 1 开始。
 */

/** 源文件名 → 附件名前缀（不含 .md）。 */
export function attachmentPrefix(name: string): string {
	const trimmed = name.trim();
	const safe = trimmed ? trimmed.replace(/\./g, '_') : '未命名';
	return `${safe}_附加`;
}

export function attachmentBaseName(name: string): string {
	return `${attachmentPrefix(name)}.md`;
}

/**
 * 选一个不存在的附件文件名。`exists` 只接收文件名，目录由调用方在外面拼，
 * 这样库内/库外两套路径可以共用同一套命名逻辑。
 */
export function pickAttachmentName(sourceName: string, exists: (name: string) => boolean): string {
	const base = attachmentBaseName(sourceName);
	if (!exists(base)) return base;
	const prefix = attachmentPrefix(sourceName);
	for (let i = 1; i < 10000; i++) {
		const candidate = `${prefix}_${i}.md`;
		if (!exists(candidate)) return candidate;
	}
	return `${prefix}_${Date.now()}.md`;
}
