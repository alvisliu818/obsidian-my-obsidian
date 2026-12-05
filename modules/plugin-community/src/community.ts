/**
 * 社区插件弹窗的 DOM 增强——不 patch 任何核心类，纯观察 + 注入：
 *
 *   1. **可选中复制**：市场弹窗整棵树继承 body 的 `user-select: none`，详情
 *      顶部区（名称/下载量/版本/作者/仓库/更新/描述）没有任何元素显式开回
 *      text，所以选不中；README 区因为有 .markdown-rendered 规则能选。样式
 *      修复 = 给 .community-modal-meta 及其后代显式 user-select: text。
 *   2. **评价 + 标签**：注入到 `.community-modal-meta` 里（标签 chips + 输入
 *      框 + 备注），绑定到目录缓存反查出的插件 id。
 *   3. **按标签筛选**：侧栏搜索区下方注入「我的标签」chips；激活后把不匹配
 *      的 .community-item 卡片 display:none（核心重渲染列表后由观察器重套）。
 *   4. **一键克隆 + 模板复制**（2026-11-23）：详情页 GitHub 仓库链接旁注入
 *      「⚙ 克隆」按钮——git clone 到设置目录的 <目录>/<仓库名>；克隆完成按钮
 *      变为「已克隆」，旁边「复制」按钮变为可用——按设置里的模板复制内容
 *      （{dir}/{repo}/{name}/{id} 占位符，{dir}=插件目录）。
 *   5. **已合并标记**（2026-12-05）：上游插件若已并入聚合插件，在克隆/复制
 *      旁显示「✓ 已合并」，避免用户重复安装独立版；克隆/复制仍保留（可拉
 *      源码参考）。
 *
 * id 反查通道（见 store.ts）：详情页用 GitHub 仓库链接（精确），列表卡片用
 * 名字+作者（目录匹配，冲突极少）。反查失败 = 无标签无筛选，优雅退化。
 */

import { Notice, Platform } from 'obsidian';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { CommunityStore } from './store';
import { normRepo } from './store';
import { isMergedPlugin } from './mergedPlugins';

interface EnhanceCtx {
	store: CommunityStore;
	/** 弹窗实例捕获（main.ts onModalOpen）——空壳卡填充的精确数据源 */
	lastCommunityModal: {
		items?: Record<string, Record<string, unknown>>;
		itemsVisible?: string[];
		sortOrder?: string;
	} | null;
	/** 宿主全局代理（实时读取；空 = 直连）——克隆走它 */
	getProxy: () => string;
}

/** 空壳兜底的最小壳数：低于它视为核心正常填充的小列表（搜索结果等），不插手。 */
const SHELL_FILL_MIN = 20;

/** 每个文档只注入一次的样式：可选中修复 + 增强块外观。 */
const STYLE_ID = 'lgp-pc-style';
const STYLE_CSS = `
.community-modal-info .community-modal-meta,
.community-modal-info .community-modal-meta * {
  user-select: text !important;
  -webkit-user-select: text !important;
}
.community-modal-info .community-modal-meta button {
  user-select: none !important;
  -webkit-user-select: none !important;
}
.lgp-mkt-block {
  border-top: 1px solid var(--background-modifier-border);
  margin-top: 10px;
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.lgp-mkt-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.lgp-mkt-label { color: var(--text-muted); font-size: var(--font-ui-small); flex: 0 0 auto; }
.lgp-mkt-note-row { align-items: flex-start; }
.lgp-mkt-note-wrap { flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.lgp-mkt-note {
  width: 100%; min-height: 44px; resize: vertical;
  background: var(--background-primary); color: var(--text-normal);
  border: 1px solid var(--background-modifier-border); border-radius: var(--radius-s, 4px);
  padding: 4px 8px; font-size: var(--font-ui-smaller); line-height: 1.4;
}
.lgp-mkt-note:focus { border-color: var(--color-accent); outline: none; }
.lgp-mkt-badge-note { color: var(--text-muted); }
.lgp-mkt-chip {
  display: inline-flex; align-items: center; gap: 4px;
  border: 1px solid var(--background-modifier-border);
  border-radius: 999px; padding: 1px 8px;
  font-size: var(--font-ui-smaller); cursor: pointer;
  background: var(--background-secondary); color: var(--text-normal);
}
.lgp-mkt-chip:hover { border-color: var(--background-modifier-border-hover); }
.lgp-mkt-chip.is-active {
  background: var(--color-accent); color: var(--text-on-accent);
  border-color: transparent;
}
.lgp-mkt-chip.is-active .lgp-mkt-chip-x { color: var(--text-on-accent); }
.lgp-mkt-chip-x { opacity: 0.55; cursor: pointer; font-size: 12px; padding: 0 1px; }
.lgp-mkt-chip-x:hover { opacity: 1; }
.lgp-mkt-input {
  width: 140px; font-size: var(--font-ui-smaller);
  background: var(--background-primary); color: var(--text-normal);
  border: 1px solid var(--background-modifier-border); border-radius: var(--radius-s, 4px);
  padding: 2px 8px;
}
.lgp-mkt-input:focus { border-color: var(--color-accent); outline: none; }
.lgp-mkt-filter { padding: 6px 2px 2px; border-top: 1px solid var(--background-modifier-border); margin-top: 6px; }
.lgp-mkt-status { font-size: var(--font-ui-smaller); color: var(--text-muted); }
.lgp-mkt-badge {
  display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;
  font-size: var(--font-ui-smaller); color: var(--text-muted);
  padding: 2px 4px 0;
}
.lgp-mkt-badge .lgp-mkt-badge-star { color: var(--color-accent); font-weight: 600; }
/* 一键克隆 + 模板复制（2026-11-23）：GitHub 链接旁的操作行 */
.lgp-pc-actions {
  display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  padding-top: 2px;
}
.lgp-pc-btn {
  display: inline-flex; align-items: center; gap: 4px;
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-s, 4px);
  background: var(--background-secondary); color: var(--text-normal);
  padding: 2px 10px; font-size: var(--font-ui-smaller);
  cursor: pointer; flex: 0 0 auto;
}
.lgp-pc-btn:hover { border-color: var(--background-modifier-border-hover); }
.lgp-pc-btn:disabled { opacity: 0.55; cursor: default; }
.lgp-pc-btn.is-done {
  background: transparent; color: var(--text-muted);
  border-color: var(--background-modifier-border);
}
.lgp-pc-hint { font-size: var(--font-ui-smaller); color: var(--text-muted); }
.lgp-pc-merged {
  display: inline-flex; align-items: center; flex: 0 0 auto;
  padding: 1px 8px; border-radius: 999px;
  border: 1px solid var(--background-modifier-success);
  background: var(--background-modifier-success);
  color: var(--text-success, var(--color-green));
  font-size: var(--font-ui-smaller); font-weight: 600;
}
`;

export function ensureMarketStyles(doc: Document): void {
	if (doc.getElementById(STYLE_ID)) return;
	const style = doc.createElement('style');
	style.id = STYLE_ID;
	style.textContent = STYLE_CSS;
	doc.head.appendChild(style);
}

/** 市场弹窗的一次增强：卡片兜底 + 筛选块 + 详情块 + 克隆操作。 */
export function enhanceCommunityModal(modal: HTMLElement, ctx: EnhanceCtx): void {
	ensureMarketStyles(modal.ownerDocument);
	// 1.15 的市场弹窗会先放 1 万多张空壳；兜底填充顺便让后面的筛选看到卡片身份。
	const filled = fillShellCards(modal, ctx);
	enhanceControls(modal, ctx);
	enhanceDetail(modal, ctx);
	enhanceClone(modal, ctx);
	// 关键：补壳是异步竞态——本次 fill=0 不代表上一轮补过的壳后来没被核心
	// 再填一遍。只要还有补丁卡，就每轮尝试收敛（cleanup 会清掉标记，不会无限扫）。
	const hasPatch = !!modal.querySelector<HTMLElement>(
		'.community-item[data-lgp-mkt-filled="1"]',
	);
	if (filled || hasPatch) cleanupShellFill(modal);
	applyFilter(modal, ctx);
}

// ---------------------------------------------------------------------------
// 详情页 GitHub 链接旁：一键克隆 + 模板复制（2026-11-23）
//
// 「克隆」= git clone https://github.com/<owner>/<repo>.git 到设置目录的
// <目录>/<仓库名>；克隆完成按钮变「已克隆」（此后打开详情页直接就是已克隆
// 态——按 <目录>/.git 是否存在判定，不额外记状态），旁边「复制」按钮变为
// 可用——按设置里的模板复制内容（占位符 {dir}/{repo}/{name}/{id}）。
// 仅桌面端提供（git/child_process）；克隆位置未配置时显示指引文字。
// ---------------------------------------------------------------------------

function enhanceClone(modal: HTMLElement, ctx: EnhanceCtx): void {
	if (!Platform.isDesktopApp) return;
	const info = modal.querySelector('.community-modal-info');
	if (!info) return;
	const repoAnchor = info.querySelector<HTMLAnchorElement>(
		'.community-modal-info-repo a[href*="github.com"]',
	);
	if (!repoAnchor) return;
	const repo = normRepo(repoAnchor.href);
	if (!repo) return;
	let row = info.querySelector<HTMLElement>('.lgp-pc-actions');
	const merged = isMergedPlugin(ctx.store.byRepoUrl(repo)?.id) ? '1' : '0';
	if (row && row.dataset['lgpRepo'] === repo && row.dataset['lgpMerged'] === merged) return; // 已就位且是同一插件
	if (row) row.remove();
	row = info.ownerDocument!.createElement('div');
	row.className = 'lgp-pc-actions';
	row.dataset['lgpRepo'] = repo;
	renderCloneRow(row as HTMLElement, repo, ctx);
	const repoRow = repoAnchor.closest('.community-modal-info-repo') ?? repoAnchor.parentElement;
	if (repoRow?.parentElement) {
		repoRow.parentElement.insertBefore(row, repoRow.nextSibling);
	} else {
		info.appendChild(row);
	}
}

/** 渲染克隆操作行（幂等：每次整体重画，按目录是否存在判定克隆态）。 */
export function renderCloneRow(row: HTMLElement, repo: string, ctx: EnhanceCtx): void {
	const doc = row.ownerDocument!;
	row.empty();
	const id = ctx.store.byRepoUrl(repo)?.id ?? null;
	const merged = isMergedPlugin(id);
	row.dataset['lgpMerged'] = merged ? '1' : '0';
	const cloneDir = (ctx.store.data.cloneDir ?? '').trim();
	const name = repo.split('/')[1] || repo;
	const dir = cloneDir ? `${cloneDir.replace(/[\\/]+$/, '')}/${name}` : '';
	const template = (ctx.store.data.template ?? '').trim() || '{dir}';
	const appendMergedBadge = (): void => {
		if (!merged) return;
		const badge = doc.createElement('span');
		badge.className = 'lgp-pc-merged';
		badge.textContent = '✓ 已合并';
		badge.title = '该插件已并入当前聚合插件；克隆/复制只用于查看或备份上游源码';
		row.appendChild(badge);
	};

	if (!cloneDir) {
		appendMergedBadge();
		const hint = doc.createElement('span');
		hint.className = 'lgp-pc-hint';
		hint.textContent = '（未配置克隆位置——在「Plugin Community」设置里填写后重开本页）';
		row.appendChild(hint);
		return;
	}

	const cloned = existsSync(path.join(dir, '.git'));
	const proxy = (ctx.getProxy() ?? '').trim();

	const cloneBtn = doc.createElement('button');
	cloneBtn.className = 'lgp-pc-btn';
	if (cloned) {
		cloneBtn.className += ' is-done';
		cloneBtn.textContent = '✓ 已克隆';
		cloneBtn.disabled = true;
		cloneBtn.title = dir;
	} else {
		cloneBtn.textContent = '⚙ 克隆';
		cloneBtn.title = proxy
			? `git clone（代理 ${proxy}）→ ${dir}`
			: `git clone ${repo} → ${dir}`;
		cloneBtn.addEventListener('click', () => {
			if (row.dataset['lgpCloning'] === '1') return;
			row.dataset['lgpCloning'] = '1';
			cloneBtn.disabled = true;
			cloneBtn.textContent = '克隆中…';
			// 目标根目录可能还不存在——先建好再克隆
			try {
				mkdirSync(path.dirname(dir), { recursive: true });
			} catch { /* git 自己也会报错 */ }
			// 代理（宿主全局设置）经每仓库 -c 注入，不改全局 git 配置
			const cloneArgs = [
				'clone',
				...(proxy
					? ['-c', `http.proxy=${proxy}`, '-c', `https.proxy=${proxy}`]
					: []),
				`https://github.com/${repo}.git`,
				dir,
			];
			execFile(
				'git',
				cloneArgs,
				{ windowsHide: true, timeout: 600_000 },
				(err, _stdout, stderr) => {
					row.dataset['lgpCloning'] = '0';
					if (err) {
						cloneBtn.disabled = false;
						cloneBtn.textContent = '⚙ 克隆';
						new Notice(`克隆失败：${String(stderr || err.message).slice(-300)}`);
						return;
					}
					new Notice(`已克隆到 ${dir}`);
					renderCloneRow(row, repo, ctx); // 重画：已克隆 + 复制可用
				},
			);
		});
	}
	row.appendChild(cloneBtn);

	const copyBtn = doc.createElement('button');
	copyBtn.className = 'lgp-pc-btn';
	copyBtn.textContent = '复制';
	if (!cloned) {
		copyBtn.disabled = true;
		copyBtn.title = '克隆后可用：按模板复制插件目录';
	} else {
		copyBtn.title = '按模板复制（{dir}=插件目录 {repo}=owner/repo {name}=仓库名 {id}=插件 id）';
		copyBtn.addEventListener('click', () => {
			const text = template
				.replace(/\{dir\}/g, dir)
				.replace(/\{repo\}/g, repo)
				.replace(/\{name\}/g, name)
				.replace(/\{id\}/g, id ?? '');
			void navigator.clipboard.writeText(text).then(
				() => new Notice('已复制：' + text),
				(e) => new Notice('复制失败：' + String(e)),
			);
		});
	}
	row.appendChild(copyBtn);
	appendMergedBadge();
}

// ---------------------------------------------------------------------------
// 弹窗市场空壳卡兜底填充（核心 1.15 bug 的补偿）
//
// 实测（2026-11-19，弹窗市场为独立窗口）：核心把目录全量渲染成
// .community-item.tappable 空壳（10563 张，无任何身份属性），只有首批 ~31 张
// 填了内容；滚容器/滚文档/显式 scroll 事件都触发不了继续填充（A/B 排除本
// 插件，禁用后依旧）——用户看到的就是「没加载过的插件一片空白」。
// 空壳没有身份信息，但实例的 itemsVisible 是条目对象数组（按当前显示顺序），
// 第 i 张卡 = itemsVisible[i]，精确对号；对象上还带核心预渲染的
// nameEl/authorEl/descEl，直接搬进壳里。核心后续自己填充时数据源相同无冲突。
// ---------------------------------------------------------------------------

function fillShellCards(modal: HTMLElement, ctx: EnhanceCtx): number {
	const doc = modal.ownerDocument;
	if (!doc) return 0;
	// 搜索结果是核心自己正常渲染的小列表：不要补壳。否则搜索前已铺开的
	// 一万张空壳会按旧 itemsVisible 顺序错填，核心随后再填真实结果，卡片
	// 内就会出现两份名称/描述（详情页「描述出现两次」）。
	const search = modal.querySelector<HTMLInputElement>(
		'input[type="search"], .search-input-container input',
	);
	if (search?.value.trim()) return 0;
	const cards = [...doc.querySelectorAll<HTMLElement>('.community-item.tappable')];
	// 只数一遍空壳，低于阈值视为核心正常填充的小列表，不插手。
	let shellCount = 0;
	for (const card of cards) {
		if (!card.querySelector('.community-item-name')?.textContent?.trim()) shellCount++;
	}
	if (shellCount < SHELL_FILL_MIN) return 0;
	// 精确数据源：弹窗实例的 itemsVisible——注意它是【条目对象数组】（不是 id
	// 数组），第 i 个对象就带 name/author/description/downloads/updated 与核心
	// 预渲染的 nameEl/authorEl/descEl。补丁在 onModalOpen 捕获实例（main.ts）。
	const inst = ctx.lastCommunityModal;
	const visible = inst?.itemsVisible as unknown as Record<string, unknown>[] | undefined;
	if (!Array.isArray(visible) || !visible.length) return 0; // 没数据 = 保持空壳，不猜
	let filled = 0;
	// 用 cards 的原始下标对号，不再在循环里 cards.indexOf(shell)——1 万张卡时
	// 后者是 O(n²)，会把整页拖死。
	for (let pos = 0; pos < cards.length; pos++) {
		const shell = cards[pos];
		if (shell.querySelector('.community-item-name')?.textContent?.trim()) continue;
		const item = visible[pos];
		if (!item) continue;
		if (shell.querySelector('.community-item-name')) continue; // 竞态防护
		const name = typeof item.name === 'string' ? item.name : '';
		if (!name) continue;
		const author = typeof item.author === 'string' ? item.author : '';
		const description = typeof item.description === 'string' ? item.description : '';
		const downloads = typeof item.downloads === 'number' ? item.downloads : undefined;
		const updated = typeof item.updated === 'string' ? item.updated : undefined;
		const own = (k: string): HTMLElement | undefined => {
			const v = item[k];
			// 预制元素活在弹窗 document（跨 realm instanceof 不可用）——按 doc 校验
			if (v && typeof v === 'object' && (v as HTMLElement).ownerDocument === doc) {
				return v as HTMLElement;
			}
			return undefined;
		};
		// 补丁塞入的元素统一打标记——cleanupShellFill 据此与核心自己渲染的
		// 内容区分（竞态发生后拆补丁组时只拆自己的）
		const put = (el: HTMLElement): void => {
			el.dataset['lgpMktShellEl'] = '1';
			shell.appendChild(el);
		};
		const nameEl = own('nameEl');
		if (nameEl) {
			put(nameEl);
		} else {
			const el = doc.createElement('div');
			el.className = 'community-item-name';
			el.textContent = name;
			put(el);
		}
		const authorEl = own('authorEl');
		if (authorEl) {
			put(authorEl);
		} else {
			const el = doc.createElement('div');
			el.className = 'community-item-author';
			el.textContent = author ? `作者：${author}` : '';
			put(el);
		}
		if (downloads !== undefined) {
			const dlEl = doc.createElement('div');
			dlEl.className = 'community-item-downloads';
			dlEl.textContent = String(downloads);
			put(dlEl);
		}
		if (updated) {
			const upEl = doc.createElement('div');
			upEl.className = 'community-item-updated';
			upEl.textContent = updated;
			put(upEl);
		}
		const descEl = own('descEl');
		if (descEl) {
			put(descEl);
		} else {
			const el = doc.createElement('div');
			el.className = 'community-item-desc';
			el.textContent = description;
			put(el);
		}
		shell.dataset.lgpMktFilled = '1';
		filled++;
	}
	return filled;
}

// ---------------------------------------------------------------------------
// 竞态善后：核心接管后的去重
//
// 补丁填壳后核心可能接着自己填（搜索场景填充正常,见 SHELL_FILL_MIN 注释;
// 阈值挡不住的残留壳错填也一样）。两种症状,对应两种清理:
//   ① 卡内双份内容（names×2）——移除补丁标记的元素组,核心组完整保留
//     （带搜索高亮/downloads/updated,后续归核心管理）;
//   ② 列表同名同作者出现两张卡（残留壳被错填 + 核心真卡）——隐藏补丁卡,
//     只留核心真卡。核心自己的重复（无补丁卡参与）不动,不猜。
//
// 本函数不看「本次 fill 是否成功」：核心接管可能在下一轮才发生，只要卡上
// 还留着 lgpMktFilled 标记，每轮增强都要继续收敛。
// ---------------------------------------------------------------------------

export function cleanupShellFill(modal: HTMLElement): void {
	// 只碰补丁过的卡，避免每轮扫一万张；核心可能在本轮 fill 之后才填内容，
	// 所以不能再用「本次 filled>0」作为是否收敛的条件。
	const marked = [...modal.querySelectorAll<HTMLElement>(
		'.community-item[data-lgp-mkt-filled="1"]',
	)];
	if (!marked.length) return;

	const resolved = new Set<HTMLElement>();
	for (const card of marked) {
		const patched = [...card.querySelectorAll<HTMLElement>('[data-lgp-mkt-shell-el="1"]')];
		// 核心把壳整个替换掉了：补丁痕迹已不存在，清标记即可。
		if (!patched.length) {
			delete card.dataset.lgpMktFilled;
			continue;
		}
		// 核心还没填：继续等下一轮，不提前拆补丁内容。
		if (card.querySelectorAll('.community-item-name').length <= 1) continue;
		for (const el of patched) el.remove();
		resolved.add(card);
	}
	if (!resolved.size) return;

	const byIdent = new Map<string, HTMLElement[]>();
	for (const card of modal.querySelectorAll<HTMLElement>('.community-item.tappable')) {
		if (card.dataset.lgpMktDup === '1') continue; // 已隐藏的重复卡不再参与分组
		const name = card.querySelector('.community-item-name')?.textContent?.trim() ?? '';
		if (!name) continue;
		const author = (card.querySelector('.community-item-author')?.textContent?.trim() ?? '').replace(
			/^(?:作者|by)\s*[：:]\s*/i,
			'',
		);
		const k = `${name}\n${author}`;
		const arr = byIdent.get(k) ?? [];
		arr.push(card);
		byIdent.set(k, arr);
	}
	for (const arr of byIdent.values()) {
		if (arr.length < 2) continue;
		// 有核心真卡就保留核心卡；没有核心卡时保第一张，其余补丁卡隐藏。
		const keep = arr.find((c) => !resolved.has(c)) ?? arr[0];
		for (const card of arr) {
			if (card === keep || !resolved.has(card)) continue;
			card.style.display = 'none';
			card.dataset.lgpMktDup = '1';
		}
	}
	for (const card of resolved) delete card.dataset.lgpMktFilled;
}

// ---------------------------------------------------------------------------
// 侧栏：我的标签 chips + 筛选状态
// ---------------------------------------------------------------------------

function enhanceControls(modal: HTMLElement, ctx: EnhanceCtx): void {
	const controls = modal.querySelector('.community-modal-controls');
	if (!controls) return;
	let block = controls.querySelector<HTMLElement>('.lgp-mkt-filter');
	if (!block) {
		block = modal.ownerDocument.createElement('div');
		block.className = 'lgp-mkt-filter';
		// 插在搜索摘要下面（核心把摘要放在 controls 末尾）
		controls.appendChild(block);
	}
	const tags = ctx.store.allTags();
	const active = ctx.store.data.activeTag;
	// 签名不变就不重建。否则 empty()+重建本身会触发 MutationObserver，再进
	// enhanceDoc，形成每 120ms 一次、每次扫 1 万张卡的死循环（主库实测）。
	const sig = `${tags.join('\u001f')}\u001e${active ?? ''}`;
	if (block.dataset['lgpCtrlSig'] === sig) return;
	block.dataset['lgpCtrlSig'] = sig;
	block.empty();
	const label = block.createDiv({ cls: 'lgp-mkt-row' });
	label.createSpan({ cls: 'lgp-mkt-label', text: '我的标签' });
	if (!tags.length) {
		label.createSpan({ cls: 'lgp-mkt-status', text: '（还没有标签——在详情页给插件打上）' });
		return;
	}
	for (const tag of tags) {
		const chip = label.createSpan({
			cls: 'lgp-mkt-chip' + (active === tag ? ' is-active' : ''),
			text: tag,
		});
		chip.addEventListener('click', () => {
			ctx.store.setActiveTag(active === tag ? undefined : tag);
			enhanceCommunityModal(modal, ctx); // 重画 chips + 重套筛选
		});
	}
	if (active) {
		const clear = label.createSpan({ cls: 'lgp-mkt-clear', text: '清除筛选 ✕' });
		clear.addEventListener('click', () => {
			ctx.store.setActiveTag(undefined);
			enhanceCommunityModal(modal, ctx);
		});
	}
	const status = block.createDiv({ cls: 'lgp-mkt-status' });
	if (active) {
		const shown = countMatchingCards(modal, ctx);
		status.textContent = `按标签「${active}」筛选：显示 ${shown.matched} / ${shown.total} 个插件`;
	}
}

// ---------------------------------------------------------------------------
// 详情页：备注 + 标签编辑
// ---------------------------------------------------------------------------

function enhanceDetail(modal: HTMLElement, ctx: EnhanceCtx): void {
	const info = modal.querySelector('.community-modal-info');
	if (!info) return;
	const meta = info.querySelector('.community-modal-meta');
	if (!meta) return;
	const id = idFromDetail(info as HTMLElement, ctx);
	let block = meta.querySelector<HTMLElement>('.lgp-mkt-block');
	if (block && block.dataset['lgpId'] === (id ?? '')) return; // 已就位且是同一插件
	if (block) block.remove();
	block = meta.ownerDocument!.createElement('div');
	block.className = 'lgp-mkt-block';
	block.dataset['lgpId'] = id ?? '';
	renderDetailBlock(block as HTMLElement, id, ctx);
	meta.appendChild(block);
}

function renderDetailBlock(block: HTMLElement, id: string | null, ctx: EnhanceCtx): void {
	const doc = block.ownerDocument!;
	block.empty();
	if (!id) {
		block.createSpan({
			cls: 'lgp-mkt-status',
			text: '（目录缓存未就绪或未收录——稍等片刻或等下次联网刷新后重开）',
		});
		return;
	}
	const rec = ctx.store.reviewOf(id);

	// —— 备注行（文字评价，输入即自动保存；重建块会重画标签行，textarea 不重建）——
	const noteRow = block.createDiv({ cls: 'lgp-mkt-row lgp-mkt-note-row' });
	noteRow.createSpan({ cls: 'lgp-mkt-label', text: '备注' });
	const noteWrap = noteRow.createDiv({ cls: 'lgp-mkt-note-wrap' });
	const note = doc.createElement('textarea');
	note.className = 'lgp-mkt-note';
	note.placeholder = '写点备注…（输入自动保存）';
	note.rows = 2;
	note.value = rec?.note ?? '';
	let noteTimer = 0;
	note.addEventListener('input', () => {
		if (noteTimer) window.clearTimeout(noteTimer);
		noteTimer = window.setTimeout(() => {
			noteTimer = 0;
			// 只落数据，不重建块——重建会打断正在输入的光标
			ctx.store.setNote(id, (note as HTMLTextAreaElement).value);
			refreshAround(block, ctx);
		}, 600);
	});
	noteWrap.appendChild(note);

	// —— 标签行 ——
	const tagRow = block.createDiv({ cls: 'lgp-mkt-row' });
	tagRow.createSpan({ cls: 'lgp-mkt-label', text: '标签' });
	for (const tag of rec?.tags ?? []) {
		const chip = tagRow.createSpan({ cls: 'lgp-mkt-chip', text: tag });
		chip.title = '点击按此标签筛选列表';
		const x = doc.createElement('span');
		x.className = 'lgp-mkt-chip-x';
		x.textContent = '✕';
		x.title = '移除这个标签';
		x.addEventListener('click', (ev) => {
			ev.stopPropagation();
			ctx.store.removeTag(id, tag);
			renderDetailBlock(block, id, ctx);
			refreshAround(block, ctx);
		});
		chip.appendChild(x);
		chip.addEventListener('click', () => {
			ctx.store.setActiveTag(tag);
			refreshAround(block, ctx);
		});
	}
	const input = doc.createElement('input');
	input.className = 'lgp-mkt-input';
	input.placeholder = '添加标签，回车确认';
	input.addEventListener('keydown', (ev) => {
		if ((ev as KeyboardEvent).key === 'Enter') {
			ev.preventDefault();
			const v = (input as HTMLInputElement).value;
			if (v.trim()) {
				ctx.store.addTag(id, v);
				renderDetailBlock(block, id, ctx);
				refreshAround(block, ctx);
			}
		}
	});
	tagRow.appendChild(input);
}

/** 详情块变化后连带重画：所在弹窗的筛选块 + 卡片筛选（新标签可能改变筛选集）。 */
function refreshAround(block: HTMLElement, ctx: EnhanceCtx): void {
	const modal = block.closest('.modal.mod-community-modal');
	if (modal) enhanceCommunityModal(modal as HTMLElement, ctx);
}

// ---------------------------------------------------------------------------
// 卡片：筛选 + 徽标
// ---------------------------------------------------------------------------

function cardId(card: HTMLElement, ctx: EnhanceCtx): string | null {
	const name = card.querySelector('.community-item-name')?.textContent?.trim() ?? '';
	const authorRaw = card.querySelector('.community-item-author')?.textContent?.trim() ?? '';
	const author = authorRaw.replace(/^(?:作者|by)\s*[：:]\s*/i, '');
	const entry = ctx.store.lookupNameAuthor(name, author);
	return entry?.id ?? null;
}

function idFromDetail(info: HTMLElement, ctx: EnhanceCtx): string | null {
	// 仓库链接最可靠
	const repoAnchor = info.querySelector<HTMLAnchorElement>(
		'.community-modal-info-repo a[href*="github.com"]',
	);
	if (repoAnchor) {
		const entry = ctx.store.byRepoUrl(repoAnchor.href);
		if (entry) return entry.id;
	}
	// 兜底：名字+作者
	const name = info.querySelector('.community-modal-info-name')?.textContent?.trim() ?? '';
	const authorRaw =
		info.querySelector('.community-modal-info-author')?.textContent?.trim() ?? '';
	const author = authorRaw.replace(/^(?:作者|by)\s*[：:]\s*/i, '');
	return ctx.store.lookupNameAuthor(name, author)?.id ?? null;
}

function countMatchingCards(modal: HTMLElement, ctx: EnhanceCtx): { matched: number; total: number } {
	const tag = ctx.store.data.activeTag;
	let matched = 0;
	let total = 0;
	for (const card of modal.querySelectorAll<HTMLElement>('.community-item.tappable')) {
		if (card.dataset.lgpMktDup === '1') continue;
		total++;
		if (cardMatches(card, tag, ctx)) matched++;
	}
	return { matched, total };
}

/**
 * 标签筛选的单卡判定。
 *
 * 两条不隐藏的宽限（反查失败 = 优雅退化，见 store.ts 文件头）：
 *  - **懒加载占位卡**：核心分批渲染列表，未滚到的卡片还没有 name/author
 *    （实测 300 张卡里只有视口带约 31 张有内容）。它们反查必失败——
 *    若按"查无此 id = 不匹配"处理，开筛选后整个未渲染区全部消失
 *    （实测 9933/9934 被藏），滚动到哪藏到哪。占位卡一律可见。
 *  - **目录未收录**：官方目录快照之外的插件（目录刷新间隙新增的等）。
 *    同理可见——筛选只对"确认无此标签"的卡片生效。
 */
function cardMatches(card: HTMLElement, tag: string | undefined, ctx: EnhanceCtx): boolean {
	if (!tag) return true;
	const id = cardId(card, ctx);
	if (!id) return true;
	return !!ctx.store.reviewOf(id)?.tags?.includes(tag);
}

function applyFilter(modal: HTMLElement, ctx: EnhanceCtx): void {
	const doc = modal.ownerDocument;
	if (!doc) return;
	const tag = ctx.store.data.activeTag;
	const hasReviews = Object.keys(ctx.store.data.reviews).length > 0;
	const hasBadge = !!modal.querySelector('.lgp-mkt-badge');
	// 没标签、没评价、也没旧徽标时直接跳过——全量浏览有 1 万多张卡，这一轮
	// 每卡两次 querySelector 的代价没必要付。
	if (!tag && !hasReviews && !hasBadge) return;
	for (const card of modal.querySelectorAll<HTMLElement>('.community-item.tappable')) {
		// 补壳去重后隐藏的副本不参与筛选，也不允许筛选把它重新显示出来。
		if (card.dataset.lgpMktDup === '1') {
			if (card.style.display !== 'none') card.style.display = 'none';
			continue;
		}
		const match = cardMatches(card, tag, ctx);
		const display = match ? '' : 'none';
		if (card.style.display !== display) card.style.display = display;
		const id = cardId(card, ctx);
		const review = id ? ctx.store.reviewOf(id) : undefined;
		const existing = card.querySelector<HTMLElement>('.lgp-mkt-badge');
		if (review && (review.note || review.tags?.length)) {
			// 徽标内容没变就不动 DOM；重复 remove+append 会再次触发观察器。
			const sig = `${review.note ?? ''}\u001e${(review.tags ?? []).join('\u001f')}`;
			if (existing?.dataset['lgpBadgeSig'] === sig) continue;
			existing?.remove();
			const badge = doc.createElement('div');
			badge.className = 'lgp-mkt-badge';
			badge.dataset['lgpBadgeSig'] = sig;
			if (review.note) {
				const n = doc.createElement('span');
				n.className = 'lgp-mkt-badge-note';
				n.textContent = `📝 ${review.note.replace(/\s+/g, ' ').slice(0, 24)}${review.note.length > 24 ? '…' : ''}`;
				badge.appendChild(n);
			}
			for (const t of (review.tags ?? []).slice(0, 3)) {
				const c = doc.createElement('span');
				c.textContent = `#${t}`;
				badge.appendChild(c);
			}
			card.appendChild(badge);
		} else {
			existing?.remove();
		}
	}
}
