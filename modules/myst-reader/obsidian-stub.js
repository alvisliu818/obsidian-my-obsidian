// 编译期/单测替身：真正的 Obsidian API 只在运行时存在。
// 与 modules/latex-delimiter-renderer/obsidian-stub.js 同款做法。
import { StateField } from "@codemirror/state";

export class Component {
	constructor() {
		this._children = [];
		this._cleanups = [];
		this._loaded = false;
	}
	register(cleanup) {
		this._cleanups.push(cleanup);
	}
	registerEvent(event) {
		this.register(() => event?.off?.());
	}
	addChild(child) {
		this._children.push(child);
		child?.load?.();
		return child;
	}
	removeChild(child) {
		child?.unload?.();
		const index = this._children.indexOf(child);
		if (index >= 0) this._children.splice(index, 1);
	}
	load() {
		this._loaded = true;
	}
	unload() {
		this._loaded = false;
		for (const cleanup of this._cleanups.splice(0)) cleanup();
	}
}

export class Plugin extends Component {
	constructor(app, manifest) {
		super();
		this.app = app;
		this.manifest = manifest;
		this._editorExtensions = [];
		this._postprocessors = [];
	}
	registerEditorExtension(extension) {
		this._editorExtensions.push(extension);
	}
	registerMarkdownPostProcessor(processor) {
		this._postprocessors.push(processor);
	}
	registerMarkdownCodeBlockProcessor() {}
	registerView() {}
	addCommand() {}
	addRibbonIcon() {}
	addSettingTab() {}
}

export class MarkdownRenderChild extends Component {
	constructor(containerEl) {
		super();
		this.containerEl = containerEl;
	}
}

export class TFile {}
export class Notice {}

export const editorLivePreviewField = StateField.define({
	create: () => true,
	update: (value) => value,
});

export const editorInfoField = StateField.define({
	create: () => ({ file: null }),
	update: (value) => value,
});

export const MarkdownRenderer = {
	async render(_app, markdown, el) {
		if (MarkdownRenderer.fail) throw new Error("Host render failure");
		MarkdownRenderer.rendered.push(markdown);
		el.textContent = markdown;
	},
	rendered: [],
	fail: false,
};
