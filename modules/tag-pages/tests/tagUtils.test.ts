import { describe, expect, it } from "vitest";
import {
	buildTagPageContent,
	buildTagTree,
	colorForTag,
	DEFAULT_TAG_PAGE_SETTINGS,
	filterTagTree,
	isSameOrSubTag,
	matchTagGroup,
	normalizeTag,
	parseTagPageBlock,
	renameTagsInMarkdown,
	tagPageFilePath,
} from "../src/tagUtils";

describe("tag normalize / hierarchy", () => {
	it("normalizes hashes, brackets and slashes", () => {
		expect(normalizeTag("  ##Project/Alpha/  ")).toBe("Project/Alpha");
		expect(normalizeTag("[[Project/Alpha]]")).toBe("Project/Alpha");
		expect(normalizeTag("a//b")).toBe("a/b");
		expect(normalizeTag("#project/alpha。")).toBe("project/alpha");
		expect(normalizeTag("project/alpha，")).toBe("project/alpha");
		expect(normalizeTag("project/alpha)")).toBe("project/alpha");
	});

	it("matches exact and nested tags", () => {
		expect(isSameOrSubTag("project", "Project")).toBe(true);
		expect(isSameOrSubTag("project/alpha", "project")).toBe(true);
		expect(isSameOrSubTag("project-alpha", "project")).toBe(false);
		expect(isSameOrSubTag("project/alpha", "project", false)).toBe(false);
	});

	it("builds a tree with aggregated totals", () => {
		const tree = buildTagTree({ project: 2, "project/alpha": 3, "project/beta": 1, daily: 5 });
		const project = tree.find((n) => n.name === "project");
		expect(project?.count).toBe(2);
		expect(project?.total).toBe(6);
		expect(project?.children.map((n) => n.name)).toEqual(["alpha", "beta"]);
		expect(filterTagTree(tree, "alp")[0]?.tag).toBe("project");
	});
});

describe("tag page paths and content", () => {
	it("maps nested tags to folders", () => {
		expect(tagPageFilePath("project/alpha", "Tags")).toBe("Tags/project/alpha.md");
		expect(tagPageFilePath("project/alpha", "")).toBe("project/alpha.md");
	});

	it("creates alias plus tag-page block", () => {
		const content = buildTagPageContent("project/alpha");
		expect(content).toContain("aliases:\n  - \"project/alpha\"");
		expect(content).toContain("tag-page: true");
		expect(content).toContain("```tag-page\ntag: project/alpha\n```");
		expect(parseTagPageBlock("tag: project/alpha")).toBe("project/alpha");
	});
});

describe("tag colors and groups", () => {
	it("matches exact groups, prefixes and wildcards", () => {
		const groups = [
			{ id: "g1", name: "项目", pattern: "project, work/*", color: "#3366ff" },
			{ id: "g2", name: "日记", pattern: "/^daily\\//", color: "#22aa66" },
		];
		expect(matchTagGroup("project", groups)?.id).toBe("g1");
		expect(matchTagGroup("project/alpha", groups)?.id).toBe("g1");
		expect(matchTagGroup("work/2026/12", groups)?.id).toBe("g1");
		expect(matchTagGroup("daily/2026-12-12", groups)?.id).toBe("g2");
		expect(matchTagGroup("other", groups)).toBeNull();
	});

	it("lets an exact tag color override its group and inherits from parent", () => {
		const settings = {
			...DEFAULT_TAG_PAGE_SETTINGS,
			tagColors: { "project/alpha": "#ff0000" },
			tagGroups: [{ id: "g", name: "项目", pattern: "project", color: "#0000ff" }],
		};
		expect(colorForTag("project/alpha", settings)).toBe("#ff0000");
		expect(colorForTag("project/beta", settings)).toBe("#0000ff");
		expect(colorForTag("other", settings)).toBeNull();
	});
});

describe("renameTagsInMarkdown", () => {
	it("renames body tags and nested tags only", () => {
		const input = "# Old\n\nA #foo and #foo/child and #foobar. `#foo`\n\n```md\n#foo\n```\n";
		const out = renameTagsInMarkdown(input, "foo", "bar");
		expect(out.changed).toBe(true);
		expect(out.content).toContain("A #bar and #bar/child and #foobar.");
		expect(out.content).toContain("`#foo`");
		expect(out.content).toContain("```md\n#foo\n```");
		expect(out.content).toContain("# Old");
	});

	it("renames frontmatter tags, aliases and block lists", () => {
		const input = [
			"---",
			"tags:",
			"  - foo",
			"  - keep",
			"aliases:",
			"  - foo",
			"title: foo",
			"---",
			"",
			"body #foo",
		].join("\n");
		const out = renameTagsInMarkdown(input, "foo", "bar");
		expect(out.content).toContain("  - bar\n  - keep");
		expect(out.content).toContain("aliases:\n  - bar");
		expect(out.content).toContain("title: foo");
		expect(out.content).toContain("body #bar");
	});

	it("does not touch headings or URLs", () => {
		const input = "# foo\n\nhttps://example.com/#foo and [x](#foo)\n";
		const out = renameTagsInMarkdown(input, "foo", "bar");
		expect(out.changed).toBe(false);
	});
});
