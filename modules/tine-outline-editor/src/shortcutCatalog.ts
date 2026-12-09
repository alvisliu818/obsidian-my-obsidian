/** Serialized shape of Tine's ShortcutBinding (`string | string[]`). */
export type TineShortcutBinding = string | string[];

/** One remappable Tine command, as Tine itself describes it. */
export interface TineShortcutCatalogRow {
	id: string;
	label: string;
	english?: string;
	/** Built-in binding string before graph config / user overrides. */
	binding: string;
	alias?: string;
	effective: TineShortcutBinding;
	overridden: boolean;
	scope: "global" | "editor" | "select";
}

const SHORTCUT_SCOPES = new Set(["global", "editor", "select"]);

/** The plugin data.json is user-editable, so never trust its shape. */
export function normalizeShortcutOverrides(raw: unknown): Record<string, TineShortcutBinding> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, TineShortcutBinding> = {};
	for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!id.trim()) continue;
		const binding = normalizeShortcutBinding(value);
		if (binding !== null) out[id] = binding;
	}
	return out;
}

/** One Tine binding, with blank alternatives dropped. `"false"` is preserved:
 *  Tine uses it as the explicit "unbound" sentinel. */
export function normalizeShortcutBinding(value: unknown): TineShortcutBinding | null {
	if (typeof value === "string") {
		const text = value.trim();
		return text ? text : null;
	}
	if (!Array.isArray(value)) return null;
	const values = value
		.filter((entry): entry is string => typeof entry === "string")
		.map((entry) => entry.trim())
		.filter(Boolean);
	if (values.length === 0) return null;
	return values.length === 1 ? values[0] : values;
}

/** Settings input: one binding per comma-separated alternative. `t w` is a
 *  two-chord sequence and stays inside one alternative. */
export function parseShortcutInput(input: string): TineShortcutBinding {
	const values = input
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
	if (values.length === 0) return "false";
	return values.length === 1 ? values[0] : values;
}

/** Inverse of parseShortcutInput, for the editable settings field. */
export function formatShortcutInput(binding: TineShortcutBinding | undefined): string {
	if (binding === undefined) return "";
	const values = Array.isArray(binding) ? binding : [binding];
	return values
		.filter((entry) => typeof entry === "string" && entry.trim() && entry !== "false")
		.map((entry) => entry.trim())
		.join(", ");
}

/** Validate the RPC catalogue without letting a malformed tab crash Settings. */
export function normalizeShortcutCatalog(raw: unknown): TineShortcutCatalogRow[] {
	if (!Array.isArray(raw)) return [];
	const rows: TineShortcutCatalogRow[] = [];
	for (const value of raw) {
		if (!value || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		if (typeof row.id !== "string" || !row.id.trim()) continue;
		if (typeof row.label !== "string" || !row.label.trim()) continue;
		const effective = normalizeShortcutBinding(row.effective);
		if (effective === null) continue;
		const scope = typeof row.scope === "string" && SHORTCUT_SCOPES.has(row.scope)
			? (row.scope as TineShortcutCatalogRow["scope"])
			: "global";
		rows.push({
			id: row.id,
			label: row.label,
			english: typeof row.english === "string" ? row.english : undefined,
			binding: typeof row.binding === "string" ? row.binding : "",
			alias: typeof row.alias === "string" ? row.alias : undefined,
			effective,
			overridden: row.overridden === true,
			scope,
		});
	}
	return rows;
}
