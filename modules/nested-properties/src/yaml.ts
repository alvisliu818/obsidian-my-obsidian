import { load } from "js-yaml";
import type { ParsedNestedProperty, ParseNestedPropertyResult } from "./types";
import { formatDate, isPlainObject } from "./value";

/**
 * Parses the one-key YAML fragment Tine carries for a complex property.
 * The fragment is the entry's own lines, e.g. `cover:\n  image: a.png`.
 */
export function parseNestedProperty(raw: string, key: string): ParseNestedPropertyResult {
	const source = raw.replace(/\r\n/g, "\n").trimEnd();
	if (!source.trim()) return { ok: false, error: "这段属性没有 YAML 内容" };
	let document: unknown;
	try {
		document = load(source);
	} catch (error) {
		return { ok: false, error: `YAML 解析失败：${String((error as Error)?.message ?? error)}` };
	}
	if (!isPlainObject(document)) return { ok: false, error: "这段 YAML 不是键值对" };
	const actualKey = findKey(document, key);
	if (actualKey === null) return { ok: false, error: `YAML 里找不到属性 “${key}”` };
	const value = document[actualKey];
	if (value === null || typeof value !== "object") {
		return { ok: false, error: "这个属性不是对象或数组，不能按嵌套属性编辑" };
	}
	return { ok: true, key: actualKey, value, root: buildRoot(actualKey, value) } as ParsedNestedProperty;
}

/** Serializes a property value back to its one-key YAML fragment. */
export function serializeNestedProperty(key: string, value: unknown): string {
	const keyText = formatYamlKey(key);
	if (Array.isArray(value)) {
		if (value.length === 0) return `${keyText}: []`;
		return [`${keyText}:`, ...dumpArray(value, 2)].join("\n");
	}
	if (isPlainObject(value)) {
		const entries = Object.entries(value);
		if (entries.length === 0) return `${keyText}: {}`;
		return [`${keyText}:`, ...dumpObject(value, 2)].join("\n");
	}
	return `${keyText}: ${dumpScalar(value)}`;
}

export function formatYamlKey(key: string): string {
	if (isPlainKey(key)) return key;
	return JSON.stringify(key);
}

function buildRoot(key: string, value: unknown): ParsedNestedProperty["root"] {
	const root: ParsedNestedProperty["root"] = { key, path: [], value, kind: kindOfValue(value), children: [] };
	root.children = Array.isArray(value)
		? value.map((item, index) => buildNode(String(index), item, [index]))
		: Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => buildNode(childKey, childValue, [childKey]));
	return root;
}

function buildNode(key: string, value: unknown, path: Array<string | number>): ParsedNestedProperty["root"] {
	const node: ParsedNestedProperty["root"] = { key, path, value, kind: kindOfValue(value), children: [] };
	if (Array.isArray(value)) node.children = value.map((item, index) => buildNode(String(index), item, [...path, index]));
	else if (isPlainObject(value)) node.children = Object.entries(value).map(([childKey, childValue]) => buildNode(childKey, childValue, [...path, childKey]));
	return node;
}

function kindOfValue(value: unknown): ParsedNestedProperty["root"]["kind"] {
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

function findKey(object: Record<string, unknown>, key: string): string | null {
	if (Object.hasOwn(object, key)) return key;
	const lower = key.toLowerCase();
	return Object.keys(object).find((candidate) => candidate.toLowerCase() === lower) ?? null;
}

function dumpObject(object: Record<string, unknown>, indent: number): string[] {
	const lines: string[] = [];
	for (const [key, value] of Object.entries(object)) {
		const prefix = `${" ".repeat(indent)}${formatYamlKey(key)}:`;
		if (Array.isArray(value)) {
			if (value.length === 0) lines.push(`${prefix} []`);
			else lines.push(prefix, ...dumpArray(value, indent + 2));
		} else if (isPlainObject(value)) {
			if (Object.keys(value).length === 0) lines.push(`${prefix} {}`);
			else lines.push(prefix, ...dumpObject(value, indent + 2));
		} else {
			lines.push(`${prefix} ${dumpScalar(value)}`);
		}
	}
	return lines;
}

function dumpArray(array: unknown[], indent: number): string[] {
	const lines: string[] = [];
	for (const value of array) {
		const prefix = `${" ".repeat(indent)}-`;
		if (Array.isArray(value)) {
			if (value.length === 0) lines.push(`${prefix} []`);
			else lines.push(prefix, ...dumpArray(value, indent + 2));
		} else if (isPlainObject(value)) {
			if (Object.keys(value).length === 0) lines.push(`${prefix} {}`);
			else lines.push(prefix, ...dumpObject(value, indent + 2));
		} else {
			lines.push(`${prefix} ${dumpScalar(value)}`);
		}
	}
	return lines;
}

function dumpScalar(value: unknown): string {
	if (value === null || value === undefined) return "null";
	if (value instanceof Date) return formatDate(value);
	if (typeof value === "boolean") return value ? "true" : "false";
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : JSON.stringify(String(value));
	const text = String(value);
	if (text === "") return '""';
	return isPlainScalar(text) ? text : JSON.stringify(text);
}

function isPlainKey(key: string): boolean {
	if (!key || key.trim() !== key) return false;
	if (!/^[A-Za-z0-9_./-]+$/.test(key)) return false;
	return !isReservedWord(key) && !isNumeric(key);
}

function isPlainScalar(text: string): boolean {
	if (text.trim() !== text || text === "") return false;
	if (!/^[A-Za-z0-9_./@+:-]+$/.test(text)) return false;
	if (isReservedWord(text) || isNumeric(text) || isDateLike(text)) return false;
	if (text.endsWith(":") || text.includes(": ") || text.startsWith("- ")) return false;
	return true;
}

function isReservedWord(text: string): boolean {
	return /^(?:true|false|null|yes|no|on|off|~)$/i.test(text);
}

function isNumeric(text: string): boolean {
	return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text);
}

function isDateLike(text: string): boolean {
	return /^\d{4}-\d{2}-\d{2}(?:[Tt ].*)?$/.test(text);
}
