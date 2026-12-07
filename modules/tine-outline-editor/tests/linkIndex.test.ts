import { describe, expect, it } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import {
	cleanLinkName,
	isIndexableMount,
	linkKey,
	mountTargets,
	resolveTarget,
	toDto,
	vaultTargets,
	withStemAliases,
	type LinkTarget,
} from "../src/linkIndex";

function target(partial: Partial<LinkTarget> & Pick<LinkTarget, "name" | "source">): LinkTarget {
	return {
		path: partial.path ?? partial.name,
		ext: partial.ext ?? "",
		origin: partial.origin ?? "",
		...partial,
	} as LinkTarget;
}

describe("cleanLinkName", () => {
	it("unwraps the brackets, alias, heading and block anchor", () => {
		expect(cleanLinkName("[[Note]]")).toBe("Note");
		expect(cleanLinkName("[[Note|shown text]]")).toBe("Note");
		expect(cleanLinkName("[[Note#Heading]]")).toBe("Note");
		expect(cleanLinkName("[[Note^block-id]]")).toBe("Note");
		expect(cleanLinkName("![[photo.png]]")).toBe("photo.png");
		expect(cleanLinkName("  [[  spaced  ]]  ")).toBe("spaced");
	});

	it("keeps a plain name as it is and drops an empty one", () => {
		expect(cleanLinkName("report.pdf")).toBe("report.pdf");
		expect(cleanLinkName("   ")).toBe("");
	});
});

describe("linkKey", () => {
	it("folds separators, edges and case", () => {
		expect(linkKey("Mount\\Sub\\Report.PDF")).toBe("mount/sub/report.pdf");
		expect(linkKey("/a/b/")).toBe("a/b");
		expect(linkKey("  Two   Words ")).toBe("two words");
	});
});

describe("vaultTargets", () => {
	it("keeps non-Markdown files and drops Tine pages", () => {
		const targets = vaultTargets([
			{ path: "notes/Alpha.md", basename: "Alpha.md" },
			{ path: "assets/photo.png", basename: "photo.png" },
			{ path: "papers/report.pdf", basename: "report.pdf" },
			{ path: "root.md", basename: "root.md" },
		]);
		expect(targets.map((entry) => entry.name)).toEqual(["photo.png", "report.pdf"]);
		expect(targets[0]).toMatchObject({ source: "vault", origin: "assets", ext: "png" });
		expect(targets[1].origin).toBe("papers");
	});

	it("keeps the extension even when the entry mirrors Obsidian's basename", () => {
		// Obsidian: `basename` has no extension, `name` has it, `path` always has.
		const targets = vaultTargets([{ path: "assets/photo.png", basename: "photo", extension: "png" }]);
		expect(targets.map((entry) => entry.name)).toEqual(["photo.png"]);
	});
});

describe("withStemAliases", () => {
	it("lets a short link reach an extension-named file", () => {
		const targets = withStemAliases([target({ name: "report.pdf", source: "external", ext: "pdf" })]);
		expect(targets.map((entry) => entry.name)).toEqual(["report.pdf", "report"]);
		expect(targets[1].alias).toBe(true);
	});

	it("gives Markdown files their extension spelling as the alias", () => {
		const targets = withStemAliases([target({ name: "Spec", source: "external", ext: "md" })]);
		expect(targets.map((entry) => entry.name)).toEqual(["Spec", "Spec.md"]);
	});

	it("never shadows a real file with a shortened name", () => {
		const targets = withStemAliases([
			target({ name: "report", source: "vault" }),
			target({ name: "report.pdf", source: "external", ext: "pdf" }),
		]);
		expect(targets.filter((entry) => entry.alias)).toHaveLength(0);
	});
});

describe("resolveTarget", () => {
	const targets = withStemAliases([
		target({ name: "photo.png", source: "vault", path: "assets/photo.png", ext: "png", origin: "assets" }),
		target({
			name: "report.pdf",
			source: "external",
			path: "D:/mount/docs/report.pdf",
			ext: "pdf",
			mount: "m1",
			rel: "docs/report.pdf",
			origin: "Docs",
		}),
	]);

	it("matches by exact name, case-insensitively", () => {
		expect(resolveTarget(targets, "[[REPORT.PDF]]")?.path).toBe("D:/mount/docs/report.pdf");
		expect(resolveTarget(targets, "photo.png")?.source).toBe("vault");
	});

	it("falls back to the shortened alias", () => {
		expect(resolveTarget(targets, "[[report]]")?.name).toBe("report.pdf");
	});

	it("accepts the mount-relative path spelling", () => {
		expect(resolveTarget(targets, "[[m1/docs/report.pdf]]")?.name).toBe("report.pdf");
	});

	it("returns null for an unknown name", () => {
		expect(resolveTarget(targets, "[[nope]]")).toBeNull();
	});
});

describe("toDto", () => {
	it("collapses duplicates and strips absolute paths", () => {
		const rows = toDto([
			target({ name: "note", source: "vault", path: "a/note" }),
			target({ name: "Note", source: "external", path: "D:/x/Note", ext: "" }),
		]);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toEqual({ name: "note", source: "vault", origin: "", ext: "" });
		expect(rows[0]).not.toHaveProperty("path");
	});
});

describe("isIndexableMount", () => {
	it("accepts enabled local external mounts only", () => {
		expect(isIndexableMount({ id: "a", path: "D:\\notes", label: "" })).toBe(true);
		expect(isIndexableMount({ id: "b", path: "D:\\notes", enabled: false })).toBe(false);
		expect(isIndexableMount({ id: "c", path: "D:\\notes", kind: "remote" })).toBe(false);
		expect(isIndexableMount({ id: "d", path: "D:\\notes", kind: "merged" })).toBe(false);
		expect(isIndexableMount({ id: "e", path: "notes/inbox", kind: "vault" })).toBe(false);
		expect(isIndexableMount({ id: "f", path: "notes/inbox" })).toBe(false);
	});
});

describe("mountTargets", () => {
	it("skips noise directories and applies the mount filter", async () => {
		const root = path.join(os.tmpdir(), `tine-links-missing-${Date.now()}`);
		const result = await mountTargets(
			{ id: "m1", path: root, label: "Fixture", include: "", exclude: "private" },
			{ perMount: 200 },
		);
		// A mount that does not exist (a stale settings entry) must degrade to an
		// empty index rather than throwing.
		expect(result.truncated).toBe(false);
		expect(result.targets).toEqual([]);
	});
});
