/**
 * 回收站条目的纯逻辑（2026-12-04）。
 *
 * `_trash/` 下有两类归档：
 *   - vault-lint：`<stamp>/undo.json` + `<stamp>/files/...`，清单里记 moves/created；
 *   - time-machine：`<stamp>/undo.json` + 副本文件，清单里记 copy → archive。
 * 这里只做解析/统计/过期判断，真正读写文件在 main.ts。
 */

export interface UndoMove {
	from: string;
	to: string;
}

export interface UndoManifest {
	at?: string;
	moves?: UndoMove[];
	created?: string[];
	note?: string;
}

export interface ManifestSummary {
	moves: number;
	created: number;
	/** 清单里的时间；没有/非法为 null */
	at: number | null;
}

export function parseManifest(raw: unknown): UndoManifest | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const m = raw as UndoManifest;
	const moves = Array.isArray(m.moves)
		? m.moves.filter(
				(x): x is UndoMove =>
					!!x && typeof x.from === "string" && typeof x.to === "string" && x.from.length > 0 && x.to.length > 0,
			)
		: [];
	const created = Array.isArray(m.created) ? m.created.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
	return { at: typeof m.at === "string" ? m.at : undefined, moves, created, note: typeof m.note === "string" ? m.note : undefined };
}

export function summarizeManifest(m: UndoManifest | null): ManifestSummary {
	if (!m) return { moves: 0, created: 0, at: null };
	const at = m.at ? Date.parse(m.at) : Number.NaN;
	return {
		moves: m.moves?.length ?? 0,
		created: m.created?.length ?? 0,
		at: Number.isFinite(at) ? at : null,
	};
}

/** 从目录名 `2026-12-04T15-30-12-123` 取时间；非法返回 null。 */
export function parseStamp(name: string): number | null {
	const m = name.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?$/);
	if (!m) return null;
	const at = new Date(
		Number(m[1]),
		Number(m[2]) - 1,
		Number(m[3]),
		Number(m[4]),
		Number(m[5]),
		Number(m[6]),
		Number(m[7] ?? 0),
	).getTime();
	return Number.isFinite(at) ? at : null;
}

export function isExpired(at: number, retentionDays: number, now = Date.now()): boolean {
	if (!Number.isFinite(at) || at <= 0) return false;
	if (!Number.isFinite(retentionDays) || retentionDays <= 0) return false;
	return now - at > retentionDays * 24 * 60 * 60 * 1000;
}

export function sourceLabel(source: string): string {
	if (source === "vault-lint") return "巡检修复";
	if (source === "time-machine") return "冲突合并";
	if (source === "plugin-data") return "孤儿数据";
	if (source === "lan-sync") return "局域网同步";
	return source || "其他";
}
