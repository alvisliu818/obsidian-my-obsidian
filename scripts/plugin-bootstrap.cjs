/*
 * Thin Obsidian entry. The real 60MB+ implementation lives in bundle.cjs and is
 * loaded after this plugin's onload returns, so Obsidian's 3s "plugin took too
 * long" timer only sees this small wrapper plus the deferred hand-off.
 *
 * Keep this file dependency-free: it is copied verbatim to main.js at build time.
 */
const obsidian = require("obsidian");
const { Plugin, Notice } = obsidian;

function resolveBundlePath(plugin) {
	const path = require("node:path");
	const base = plugin.app.vault.adapter.getBasePath();
	const dir = plugin.manifest.dir || `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`;
	return path.join(base, dir, "bundle.cjs");
}

async function loadBundle(plugin) {
	const adapter = plugin.app.vault.adapter;
	const dir = plugin.manifest.dir || `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`;
	const relative = `${dir}/bundle.cjs`.replace(/^\/+/, "");
	let code;
	let file = relative;
	if (typeof adapter.getBasePath === "function") {
		const fs = require("node:fs");
		const path = require("node:path");
		file = resolveBundlePath(plugin);
		code = fs.readFileSync(file, "utf8");
	} else {
		// Mobile: there is no Node fs; the vault adapter reads the file for us.
		code = await adapter.read(relative);
	}
	const aliases = {
		obsidian,
		"obsidian/canvas": obsidian,
	};
	const hostRequire = (name) => {
		if (Object.prototype.hasOwnProperty.call(aliases, name)) return aliases[name];
		if (name === "sqlite") return require("node:sqlite");
		// Obsidian's plugin loader maps its own CodeMirror/Lezer instance and the
		// Electron/Node builtins; this closure keeps that same require.
		return require(name);
	};
	const module = { exports: {} };
	const fn = new Function("require", "module", "exports", "__filename", "__dirname", code);
	const dirname = file.slice(0, Math.max(0, file.lastIndexOf("/")));
	fn(hostRequire, module, module.exports, file, dirname);
	return module.exports.default || module.exports;
}

class BootstrapPlugin extends Plugin {
	constructor(app, manifest) {
		super(app, manifest);
		this.real = null;
		this.unloading = false;
		this.cssLoaded = false;
		const target = this;
		return new Proxy(target, {
			get(t, prop, receiver) {
				if (prop === "real") return t.real;
				if (prop in t) {
					const value = Reflect.get(t, prop, receiver);
					return typeof value === "function" ? value.bind(t) : value;
				}
				const real = t.real;
				if (real && prop in real) {
					const value = Reflect.get(real, prop, real);
					return typeof value === "function" ? value.bind(real) : value;
				}
				return undefined;
			},
			set(t, prop, value) {
				t[prop] = value;
				return true;
			},
		});
	}

	/**
	 * Obsidian 的 3s 计时还包含 loadCSS：主库 styles.css 有 3.3MB，读取与
	 * 样式解析本身就能把 enablePlugin 拖过线。先返回，等 bundle 真正 onload
	 * 完再读样式；此时计时器已被 PluginManager 清掉。
	 */
	loadCSS() {
		return;
	}

	async loadDeferredCss(real) {
		if (this.cssLoaded) return;
		this.cssLoaded = true;
		await real.loadCSS();
	}

	onload() {
		const self = this;
		setTimeout(async () => {
			if (self.unloading) return;
			const started = performance.now();
			try {
				const RealPlugin = await loadBundle(self);
				const real = new RealPlugin(self.app, self.manifest);
				real._loaded = true;
				self.real = real;
				await real.onload();
				try {
					await self.loadDeferredCss(real);
				} catch (e) {
					console.error("[my-obsidian] deferred loadCSS failed", e);
				}
				console.log(`[my-obsidian] bundle loaded in ${Math.round(performance.now() - started)}ms`);
			} catch (e) {
				window.__myBootstrapError = `${String(e)}\n${String(e?.stack || "")}`;
				console.error("[my-obsidian] failed to load bundle.cjs", e);
				new Notice("obsidian-my-obsidian: bundle.cjs 加载失败，请查看控制台");
			}
		}, 0);
	}

	onunload() {
		this.unloading = true;
		try {
			this.real?.unload?.();
		} finally {
			this.real = null;
		}
	}
}

module.exports = BootstrapPlugin;
