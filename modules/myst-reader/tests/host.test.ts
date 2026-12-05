// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { MarkdownRenderer, TFile, editorInfoField, editorLivePreviewField } from "obsidian";
import MySTReader from "../src/main";

type AnyRecord = Record<string, any>;

const renderer = MarkdownRenderer as unknown as AnyRecord;

beforeEach(() => {
	renderer.rendered = [];
	renderer.fail = false;
	document.body.replaceChildren();
});

function createHost() {
	const layoutCallbacks: Array<() => void> = [];
	const children: AnyRecord[] = [];
	const app = {
		workspace: {
			onLayoutReady: (callback: () => void) => layoutCallbacks.push(callback),
			getLeavesOfType: () => [],
		},
		vault: {},
	};
	const plugin = new MySTReader(app as never, { id: "my-obsidian" } as never);
	const anyPlugin = plugin as unknown as AnyRecord;
	plugin.onload();
	const context = {
		sourcePath: "LTI/impulse_response.md",
		getSectionInfo: () => ({
			text: "```{admonition} מערכות LTI\n:class: tip\n\n$$x\\ast h$$\n```",
			lineStart: 0,
			lineEnd: 5,
		}),
		addChild: (child: AnyRecord) => children.push(child),
	};
	function codeBlock(language: string, source: string) {
		const root = document.createElement("div");
		const pre = document.createElement("pre");
		const code = document.createElement("code");
		code.className = "language-" + language;
		code.textContent = source;
		pre.append(code);
		root.append(pre);
		document.body.append(root);
		return { root, pre, code };
	}
	return {
		app,
		plugin,
		context,
		children,
		layoutCallbacks,
		postprocessor: anyPlugin._postprocessors[0] as (el: HTMLElement, ctx: AnyRecord) => Promise<void>,
		extension: anyPlugin._editorExtensions[0],
		codeBlock,
	};
}

describe("MyST Reader 宿主适配", () => {
	it("只注册原生编辑器的阅读模式与实时预览，不新增视图/命令", () => {
		const host = createHost();
		expect(host.plugin).toBeTruthy();
		expect(host.postprocessor).toBeTypeOf("function");
		expect(host.extension).toBeTruthy();
		expect(host.children).toHaveLength(0);
	});

	it("阅读模式把花括号语言块渲染成 callout，并保留自定义标题", async () => {
		const host = createHost();
		const { root } = host.codeBlock("{admonition}", ":class: tip\n\n$$x\\ast h$$\n");
		await host.postprocessor(root, host.context);
		expect(root.querySelector("pre")).toBeNull();
		expect(root.querySelector(".myst-reader-content")?.getAttribute("dir")).toBe("auto");
		expect(renderer.rendered[0]).toBe("> [!tip] מערכות LTI\n> $$x\\ast h$$");
	});

	it("阅读模式的根节点可以直接是 pre", async () => {
		const host = createHost();
		const { root, pre } = host.codeBlock("{admonition}", ":class: tip\n\nHello");
		await host.postprocessor(pre, host.context);
		expect(root.querySelector("pre")).toBeNull();
		expect(root.textContent).toContain("Hello");
	});

	it("普通代码块和未知指令保持原样", async () => {
		for (const language of ["python", "{include}"]) {
			const host = createHost();
			const { root, pre } = host.codeBlock(language, "literal source");
			await host.postprocessor(root, host.context);
			expect(root.querySelector("pre")).toBe(pre);
			expect(renderer.rendered).toHaveLength(0);
		}
	});

	it("渲染失败时恢复原始代码块，不留下半成品", async () => {
		const host = createHost();
		renderer.fail = true;
		const { root, pre } = host.codeBlock("{admonition}", "Original source");
		await host.postprocessor(root, host.context);
		expect(root.querySelector("pre")).toBe(pre);
		expect(root.querySelector(".myst-reader-content")).toBeNull();
		expect(pre.textContent).toBe("Original source");
		expect(pre.dataset.mystReader).toBeUndefined();
	});

	it("实时预览只在光标离开指令块时替换，进入后恢复源码", () => {
		const host = createHost();
		const doc = "Before\n\n```{admonition} Test\nHello\n```\n\nAfter";
		const state = EditorState.create({
			doc,
			extensions: [editorLivePreviewField, editorInfoField, host.extension],
		});
		expect(state.field(host.extension).size).toBe(1);
		const editing = state.update({ selection: { anchor: doc.indexOf("Hello") } }).state;
		expect(editing.field(host.extension).size).toBe(0);
		const outside = editing.update({ selection: { anchor: doc.length } }).state;
		expect(outside.field(host.extension).size).toBe(1);
	});

	it("实时预览不碰普通 fenced 示例与源码模式", () => {
		const host = createHost();
		const doc = "Before\n\n````markdown\n```{note}\nLiteral\n```\n````";
		const state = EditorState.create({ doc, extensions: [host.extension] });
		expect(state.field(host.extension).size).toBe(0);	});
});

function rawHost(argument = "html", requested = "interactives/frequency-response.html") {
	const host = createHost();
	const path = "LTI/" + requested;
	const file = new TFile();
	(file as unknown as { path: string }).path = path;
	let listener: ((file: unknown) => void) | undefined;
	let html = '<section id="graph">Graph</section><script>window.graphLoaded=true</script>';
	(host.app as AnyRecord).vault = {
		getAbstractFileByPath: (value: string) => (value === path ? file : null),
		read: async () => html,
		on: (_event: string, callback: (file: unknown) => void) => {
			listener = callback;
			return { off: () => { listener = undefined; } };
		},
	};
	host.context.getSectionInfo = () => ({
		text: "```{raw} " + argument + "\n:file: " + requested + "\n```",
		lineStart: 0,
		lineEnd: 2,
	});
	return {
		...host,
		file,
		modify: async (value: string) => {
			html = value;
			listener?.(file);
			await new Promise((resolve) => setTimeout(resolve, 0));
		},
		hasListener: () => !!listener,
	};
}

describe("MyST Reader raw HTML", () => {
	it("读取笔记相对路径，在 script-only sandbox 中渲染并清理", async () => {
		const host = rawHost();
		const { root } = host.codeBlock("{raw}", ":file: interactives/frequency-response.html");
		await host.postprocessor(root, host.context);
		const frame = root.querySelector("iframe")!;
		expect(frame).toBeTruthy();
		expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
		expect(frame.srcdoc).toContain("window.graphLoaded=true");
		expect(root.querySelector("script")).toBeNull();
		expect(root.querySelector("pre")).toBeNull();
		expect(host.hasListener()).toBe(true);
		await host.modify("<p>Updated graph</p>");
		expect(frame.srcdoc).toContain("Updated graph");
		host.children[0].unload();
		expect(host.hasListener()).toBe(false);
		expect(root.querySelector("iframe")).toBeNull();
	});

	it("不安全、缺失和非 HTML 的 include 给出可读错误", async () => {
		for (const path of [
			"../../secret.html",
			"https://example.com/x.html",
			"C:\\secret.html",
			"/secret.html",
			"note.md",
			"missing.html",
		]) {
			const host = rawHost();
			const { root } = host.codeBlock("{raw}", ":file: " + path);
			await host.postprocessor(root, host.context);
			expect(root.querySelector("iframe")).toBeNull();
			expect(root.textContent).toContain("MyST Reader:");
		}
	});

	it("内联 raw HTML 可用，其他 raw 格式保持源码", async () => {
		const host = rawHost();
		const { root } = host.codeBlock("{raw}", "<button>Interactive</button>");
		await host.postprocessor(root, host.context);
		expect(root.querySelector("iframe")?.srcdoc).toContain("<button>Interactive</button>");
		const other = rawHost("latex");
		const code = other.codeBlock("{raw}", "literal LaTeX");
		await other.postprocessor(code.root, other.context);
		expect(code.root.querySelector("iframe")).toBeNull();
		expect(renderer.rendered[0]).toContain("literal LaTeX");
	});

	it("Live Preview 使用同一套 raw HTML sandbox", async () => {
		const host = rawHost();
		const doc = "Before\n\n```{raw} html\n<button>Live graph</button>\n```\n\nAfter";
		const state = EditorState.create({ doc, extensions: [editorLivePreviewField, editorInfoField, host.extension] });
		const cursor = state.field(host.extension).iter();
		const wrapper = cursor.value.spec.widget.toDOM({ dom: document.body, requestMeasure() {} });
		await new Promise((resolve) => setTimeout(resolve, 0));
		const frame = wrapper.querySelector("iframe")!;
		expect(frame.srcdoc).toContain("Live graph");
		expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
		cursor.value.spec.widget.destroy(wrapper);
		expect(wrapper.querySelector("iframe")).toBeNull();
	});

	it("引用 MathJax 的片段会补上固定版本加载器，已有加载器不重复", async () => {
		for (const html of ["<p>\\(x^2\\)</p>", "<script>window.MathJax.startup.promise</script>"]) {
			const host = rawHost();
			const { root } = host.codeBlock("{raw}", html);
			await host.postprocessor(root, host.context);
			const source = root.querySelector("iframe")!.srcdoc;
			expect(source).toContain("mathjax@3.2.2/es5/tex-svg-full.js");
			expect(source.indexOf("mathjax@3.2.2")).toBeLessThan(source.indexOf(html));
		}
		const host = rawHost();
		const html = '<script src="https://example.com/mathjax.js"></script><p>\\(x\\)</p>';
		const { root } = host.codeBlock("{raw}", html);
		await host.postprocessor(root, host.context);
		expect(root.querySelector("iframe")!.srcdoc).not.toContain("mathjax@3.2.2");
	});
});
