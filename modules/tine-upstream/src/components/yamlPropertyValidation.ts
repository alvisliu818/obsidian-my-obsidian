import { backend } from "../backend";
import { decodeYamlKeyAlias } from "../yamlKeyAlias";

/** A complex page property reaches the frontend as `{"yaml":"<entry>"}`.
 *  Returns that entry, or null for an ordinary single-line value. */
export function rawYamlCarrier(value: string | null | undefined): string | null {
	const text = (value ?? "").trim();
	if (!text.startsWith("{") || !text.includes('"yaml"')) return null;
	try {
		const parsed = JSON.parse(text) as { yaml?: unknown };
		return typeof parsed.yaml === "string" ? parsed.yaml : null;
	} catch {
		return null;
	}
}

/** Cheap checks for the inline YAML editor: the entry must keep its key,
 *  indentation must stay indentation, and tabs are not YAML indentation. */
export function validateRawYaml(key: string, text: string): string | null {
	const yamlKey = decodeYamlKeyAlias(key) ?? key;
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (!lines[0]?.trim()) return "第一行不能为空";
	const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const spellings = [
		yamlKey,
		JSON.stringify(yamlKey),
		`'${yamlKey.replace(/'/g, "''")}'`,
	].map(escape);
	if (!new RegExp(`^(?:${spellings.join("|")})[ \\t]*:`).test(lines[0])) {
		return `第一行必须以 “${yamlKey}:” 开头`;
	}
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i];
		if (!line.trim()) continue;
		if (/^[ ]*\t/.test(line)) return "YAML 缩进不能用 Tab";
		if (!/^[ \t]/.test(line) && !/^-\s/.test(line) && !line.startsWith("#")) {
			return "嵌套行必须缩进，或写成 “- 项”";
		}
	}
	return null;
}

/** Ask the host's real YAML parser (Obsidian `parseYaml`) before writing a raw
 *  fragment. Tauri has no such method: it keeps the cheap checks above. */
export async function validateRawYamlWithHost(text: string): Promise<string | null> {
	const host = backend() as unknown as {
		validateYaml?: (text: string) => Promise<{ ok?: boolean; error?: string }>;
	};
	if (!host.validateYaml) return null;
	try {
		const answer = await host.validateYaml(text);
		return answer?.ok === false ? answer.error ?? "YAML 语法错误" : null;
	} catch (error) {
		return String((error as Error)?.message ?? error);
	}
}
