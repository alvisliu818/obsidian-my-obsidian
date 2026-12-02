import moment from "moment";
import type { TFile } from "obsidian";

const DATE_RE = /{{CDATE:([^}\n\r]*)}}/g;
const NOW_RE = /{{NOW:([^}\n\r]*)}}/g;
const NAME_RE = /{{NAME((?::UP)|(?::LOW))?}}/g;
const FULLNAME_RE = /{{FULLNAME((?::UP)|(?::LOW))?}}/g;
const EXTENSION_RE = /{{EXTENSION((?::UP)|(?::LOW))?}}/g;
const PATH_RE = /{{PATH((?::UP)|(?::LOW))?}}/g;

function applyCase(value: string, mode: string | undefined): string {
	if (mode === ":UP") return value.toUpperCase();
	if (mode === ":LOW") return value.toLowerCase();
	return value;
}

/** 把 binary-file-manager 的 {{...}} 语法渲染成字符串。 */
export function formatTemplate(input: string, file: TFile): string {
	let output = input;
	output = output.replace(DATE_RE, (_match, fmt: string) =>
		moment(file.stat.ctime).format(fmt),
	);
	output = output.replace(NOW_RE, (_match, fmt: string) => moment().format(fmt));
	output = output.replace(FULLNAME_RE, (_match, mode: string | undefined) =>
		applyCase(file.name, mode),
	);
	output = output.replace(NAME_RE, (_match, mode: string | undefined) =>
		applyCase(file.basename, mode),
	);
	output = output.replace(EXTENSION_RE, (_match, mode: string | undefined) =>
		applyCase(file.extension, mode),
	);
	output = output.replace(PATH_RE, (_match, mode: string | undefined) =>
		applyCase(file.path, mode),
	);
	output = output.replaceAll("{{LINK}}", `[[${file.path}]]`);
	output = output.replaceAll("{{EMBED}}", `![[${file.path}]]`);
	return output;
}

/** 侧车文件名；默认 foo.pdf → foo.pdf.md。 */
export function formatSidecarName(format: string, file: TFile): string {
	let name = formatTemplate(format, file).trim();
	name = name.replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim();
	if (!name) name = file.name;
	if (!name.toLowerCase().endsWith(".md")) name += ".md";
	return name;
}

export function isValidSidecarNameFormat(format: string): boolean {
	const rendered = format
		.replace(/{{[A-Z]+(?::[^}]*)?}}/g, "sample")
		.replace(/[\\/:*?"<>|]/g, "");
	return rendered.trim().length > 0;
}
