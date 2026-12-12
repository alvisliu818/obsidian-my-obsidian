import type { NestedKind, NestedNode, NestedPath } from "./types";

const MAX_SUMMARY_BODY_LENGTH = 120;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

export function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
	return Array.isArray(value) || isPlainObject(value);
}

export function kindOf(value: unknown): NestedKind {
	if (value === null || value === undefined) return "null";
	if (Array.isArray(value)) return "array";
	if (value instanceof Date) return "date";
	switch (typeof value) {
		case "object": return "object";
		case "number": return "number";
		case "boolean": return "boolean";
		default: return "string";
	}
}

/** Builds the row tree the editor renders. Child paths are absolute from the property root. */
export function buildTree(key: string, value: unknown, path: NestedPath = []): NestedNode {
	const kind = kindOf(value);
	const children: NestedNode[] = [];
	if (Array.isArray(value)) {
		value.forEach((item, index) => children.push(buildTree(String(index), item, [...path, index])));
	} else if (isPlainObject(value)) {
		for (const [childKey, childValue] of Object.entries(value)) {
			children.push(buildTree(childKey, childValue, [...path, childKey]));
		}
	}
	return { key, path, value, kind, children };
}

/** One line that fits in a collapsed property row. */
export function formatValueSummary(value: unknown): string {
	if (Array.isArray(value)) {
		return joinSummary("[", "]", value.map(summaryItem));
	}
	if (isPlainObject(value)) {
		return joinSummary("{", "}", Object.entries(value).map(([key, item]) => `${key}: ${summaryItem(item)}`));
	}
	return scalarText(value);
}

/** The text shown in a leaf's edit box. Dates keep their date-only spelling when possible. */
export function formatScalarInput(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (value instanceof Date) return formatDate(value);
	return String(value);
}

/**
 * Parses a leaf edit without changing the leaf's type unless the text is a
 * valid value of that type. A string leaf therefore keeps "true" and "12" as
 * text, while a number leaf accepts "12.5" and a boolean leaf accepts true/false.
 */
export function parseScalarInput(text: string, kind: NestedKind): unknown {
	const trimmed = text.trim();
	switch (kind) {
		case "number": {
			const number = Number(trimmed);
			return trimmed !== "" && Number.isFinite(number) ? number : text;
		}
		case "boolean":
			return /^true$/i.test(trimmed) ? true : /^false$/i.test(trimmed) ? false : text;
		case "null":
			return null;
		case "date":
			return text;
		default:
			return text;
	}
}

/** Parses a newly typed value: JSON-like literals are recognized, everything else is text. */
export function parseLiteral(text: string): unknown {
	const trimmed = text.trim();
	if (trimmed === "" || trimmed === "~" || /^null$/i.test(trimmed)) return null;
	if (/^true$/i.test(trimmed)) return true;
	if (/^false$/i.test(trimmed)) return false;
	if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) return Number(trimmed);
	if (trimmed === "{}") return {};
	if (trimmed === "[]") return [];
	if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
		try {
			return JSON.parse(trimmed);
		} catch {
			return text;
		}
	}
	return text;
}

export function formatDate(value: Date): string {
	const iso = value.toISOString();
	return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}

function scalarText(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (value instanceof Date) return formatDate(value);
	return String(value);
}

function summaryItem(value: unknown): string {
	if (Array.isArray(value)) return "[ ... ]";
	if (isPlainObject(value)) return "{ ... }";
	return scalarText(value);
}

function joinSummary(open: string, close: string, entries: string[]): string {
	if (entries.length === 0) return `${open}${close}`;
	const body = entries.join(", ");
	return `${open} ${body.length > MAX_SUMMARY_BODY_LENGTH ? `${body.slice(0, MAX_SUMMARY_BODY_LENGTH)}…` : body} ${close}`;
}
