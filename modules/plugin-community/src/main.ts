/**
 * plugin-community —— 社区插件页增强（2026-11-23 自 plugin-market 抽出更名）。
 *
 * 面向 Obsidian 核心的社区插件市场弹窗（1.15 起总是开成独立弹窗窗口）：
 * 详情顶部区可选中复制（核心把整棵树 user-select:none 了）；详情页可写备注
 * 与标签（绑定社区插件 id，存模块数据片）；侧栏按标签筛选列表卡片，卡片上
 * 给备注/标签徽标；详情页 GitHub 仓库链接旁一键克隆插件源码到设置目录
 * （克隆完成按钮变「已克隆」，旁边「复制」按钮按模板复制插件目录）。
 *
 * 捕获点：市场弹窗不走 workspace window（`window-open` 不触发、`window.open`
 * 也不经过主 realm，实测均空），唯一公开捕获点是 `Modal.prototype.open`——
 * open 返回时 modalEl 已就位，从 `modalEl.ownerDocument` 拿到弹窗文档挂
 * MutationObserver，之后看到 `.modal.mod-community-modal` 就做一次幂等增强
 * （核心重渲染列表/详情后自动补位）。插件 id 由目录缓存反查（官方
 * community-plugins.json：repo→id 精确、名字+作者→id 兜底），缓存放插件
 * 目录独立文件，7 天刷新。
 */

import { Modal, Plugin, PluginSettingTab, Setting } from 'obsidian';
import type { App } from 'obsidian';
import type { HostServices } from '../../../src/settings';
import { CommunityStore, DEFAULT_TEMPLATE } from './store';
import { enhanceCommunityModal } from './community';

export default class PluginCommunityPlugin extends Plugin {
	/** 宿主 startModule 注入的全局服务（代理等全局配置的读取通道）。 */
	hostServices?: HostServices;
	private store!: CommunityStore;
	/**
	 * 最近一次打开的社区市场弹窗实例（Modal.prototype.open 补丁捕获）。
	 * 弹窗实例带 items（id→完整条目,含 downloads/updated）与 itemsVisible
	 * （当前显示顺序）——空壳卡兜底填充靠它精确对号,不用猜。
	 */
	lastCommunityModal: { items?: Record<string, Record<string, unknown>>; itemsVisible?: string[]; sortOrder?: string } | null = null;
	/** 每个弹窗文档的空壳兜底重试计数（key=文档 href）。 */
	private shellRetry = new Map<string, number>();
	/** 每个已观察文档 → 它的 MutationObserver。 */
	private docs = new Map<Document, MutationObserver>();
	/** 每个文档的去抖定时器。 */
	private timers = new Map<Document, number>();
	/** 注入过 <style> 的文档（卸载时摘样式）。 */
	private stylesDocs = new Set<Document>();

	async onload(): Promise<void> {
		this.store = new CommunityStore(
			this.app,
			this.manifest,
			() => this.loadData(),
			(data) => this.saveData(data),
		);
		await this.store.load();
		// 市场目录（约 2MB / 1.1 万条）不在启动时预拉：只有真正打开社区市场
		// 弹窗才 ensureCatalog。原先启动即拉网络并常驻目录+两张反查表，属于
		// 「不用也付内存/流量」。

		this.attachWindow(window);
		this.patchModalOpen();
		this.addSettingTab(new CommunitySettingTab(this.app, this, this.store));
	}

	onunload(): void {
		for (const mo of this.docs.values()) mo.disconnect();
		this.docs.clear();
		for (const t of this.timers.values()) window.clearTimeout(t);
		this.timers.clear();
		for (const doc of new Set<Document>([window.document, ...this.stylesDocs])) {
			doc.getElementById('lgp-pc-style')?.remove();
		}
		this.stylesDocs.clear();
		this.store.flush();
	}

	/**
	 * 市场弹窗的捕获点：patch 公开 API 的 Modal.prototype.open（唯一可靠钩子，
	 * 见文件头）。open 返回时 modalEl 已就位；弹出若发生在 open 之后（先渲染
	 * 后换 document）由分帧重查兜底。
	 */
	private patchModalOpen(): void {
		const proto = Modal.prototype as unknown as {
			open: (...args: unknown[]) => unknown;
			__lgpPcPatched?: boolean;
		};
		if (proto.__lgpPcPatched) return;
		const orig = proto.open;
		proto.__lgpPcPatched = true;
		const self = this;
		proto.open = function (this: { modalEl?: HTMLElement }, ...args: unknown[]) {
			const result = orig.apply(this, args);
			self.onModalOpen(this);
			return result;
		};
		this.register(() => {
			proto.open = orig;
			delete proto.__lgpPcPatched;
		});
	}

	private onModalOpen(modal: { modalEl?: HTMLElement; items?: Record<string, Record<string, unknown>>; itemsVisible?: string[]; sortOrder?: string }): void {
		// 核心会先在主文档渲染 modal 再把它**搬进弹窗文档**（1.15 市场弹窗是
		// 独立窗口）。此前 class 一匹配就 return,只挂了主文档观察器——弹窗文档
		// 的后续变更（数据到达→填充首批→重排）永远看不到,空壳卡没人兜底
		// （用户实报「没加载过的插件显示空白」的机制）。改为周期重查:每次都
		// attach 当时的 ownerDocument（docs map 去重）并对新文档补一轮增强,
		// 跟随文档迁移直到稳定。
		const seen = new Set<Document>();
		const check = (retries: number): void => {
			const el = modal.modalEl;
			if (el?.classList.contains('mod-community-modal')) {
				// 捕获实例引用（不快照字段——open 时 items 还没加载,填充时活读）
				this.lastCommunityModal = modal;
				const doc = el.ownerDocument;
				if (doc && !seen.has(doc)) {
					seen.add(doc);
					this.attachWindow(doc.defaultView);
					this.timers.delete(doc);
					this.enhanceDoc(doc); // 列表可能已渲染完，观察器看不到过去
					// 目录按需加载：打开市场弹窗才拉 2MB 目录；到达后补一轮增强。
					void this.store
						.ensureCatalog()
						.then(() => {
							if (this.docs.has(doc)) this.enhanceDoc(doc);
						})
						.catch(() => {
							/* 离线时用本地旧目录；失败不影响弹窗本身 */
						});
				}
			}
			if (retries > 0) window.setTimeout(() => check(retries - 1), 500);
		};
		check(10);
	}

	private attachWindow(win: Window | undefined | null): void {
		if (!win?.document) return;
		const doc = win.document;
		if (this.docs.has(doc)) return;
		const mo = new MutationObserver(() => this.schedule(doc));
		mo.observe(doc.documentElement, { childList: true, subtree: true });
		this.docs.set(doc, mo);
		this.stylesDocs.add(doc);
		this.schedule(doc);
	}

	/** 弹窗/主窗任意 DOM 变化都来一次（去抖 120ms），增强函数自身幂等。 */
	private schedule(doc: Document): void {
		if (this.timers.has(doc)) return;
		this.timers.set(
			doc,
			window.setTimeout(() => {
				this.timers.delete(doc);
				this.enhanceDoc(doc);
			}, 120),
		);
	}

	private enhanceDoc(doc: Document): void {
		const modal = doc.querySelector<HTMLElement>('.modal.mod-community-modal');
		if (!modal) return;
		try {
			enhanceCommunityModal(modal, {
				store: this.store,
				lastCommunityModal: this.lastCommunityModal,
				getProxy: () => this.hostServices?.getProxy() ?? '',
			});
		} catch (e) {
			// 核心 DOM 结构变动不应拖垮设置弹窗——增强失败静默跳过
			console.error('[plugin-community] enhance failed', e);
		}
		// 兜底重试：数据在途（目录网络拉取）时首轮 enhance 空手而归——只要还有
		// 空壳就限时补跑（2s × 15 次 ≈ 30s 覆盖慢网;每次真增强都会消掉一批空壳，
		// 空壳清零即停）。观察器是主通道，这里只兜「变更恰好都错过」的窗口。
		// 用 :has 只找第一张空壳，不要每轮把 1 万多张卡全扫一遍。
		const hasShell = modal.querySelector<HTMLElement>(
			'.community-item.tappable:not(:has(.community-item-name))',
		);
		if (!hasShell) return;
		const key = `${doc.location?.href ?? 'main'}`;
		const attempts = (this.shellRetry.get(key) ?? 0) + 1;
		if (attempts > 15) return;
		this.shellRetry.set(key, attempts);
		window.setTimeout(() => {
			if (this.docs.has(doc)) this.enhanceDoc(doc);
		}, 2000);
	}
}

/** 模块设置页：克隆位置 + 复制模板（宿主 shim 截获后进「Plugin Community」二级页）。 */
class CommunitySettingTab extends PluginSettingTab {
	constructor(app: App, plugin: Plugin, private readonly store: CommunityStore) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl('h2', { text: 'Plugin Community' });

		new Setting(containerEl)
			.setName('克隆位置')
			.setDesc(
				'git clone 的目标根目录：插件源码会克隆到 <该目录>/<仓库名>。例如 E:\\dev\\obsidian-plugins。留空则详情页只显示指引。',
			)
			.addText((text) =>
				text
					.setPlaceholder('E:\\dev\\obsidian-plugins')
					.setValue(this.store.data.cloneDir ?? '')
					.onChange((value) => this.store.setCloneDir(value)),
			);

		new Setting(containerEl)
			.setName('复制模板')
			.setDesc(
				'克隆后「复制」按钮渲染的模板。占位符：{dir}=插件目录、{repo}=owner/repo、{name}=仓库名、{id}=插件 id。默认 {dir}。',
			)
			.addTextArea((text) => {
				text.inputEl.rows = 2;
				text.setPlaceholder(DEFAULT_TEMPLATE)
					.setValue(this.store.data.template ?? DEFAULT_TEMPLATE)
					.onChange((value) => this.store.setTemplate(value));
			});
	}
}
