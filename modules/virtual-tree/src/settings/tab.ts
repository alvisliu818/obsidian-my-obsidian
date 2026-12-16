/**
 * Settings tab for the virtual document tree module: mounts, the tree's
 * display toggles, the out-of-vault markdown default editor, and the media
 * viewer / "open with" configuration.
 *
 * 2026-10-27 module split: these rows used to live in logseq's setting tab
 * (renderMountsSection / renderViewersSection). The block-editor rows that
 * shared those sections (codeBlockPrewarm, externalCodeHybrid, the banner and
 * the references toggles) stayed behind in logseq's tab.
 */

import { PluginSettingTab, Setting, Notice, type App } from 'obsidian';
import type VirtualTreePlugin from '../main';
import { MountListModal } from '../panels/mountModals';
import { VIEW_TYPE_MOUNT_PANEL } from '../panels/mountPanel';
import { gitVerifyToken } from '../features/gitRepoApi';
import {
  isMergedMount,
  mergedSourcePaths,
  mountDisplayName,
  normalizeVaultFolder,
  VAULT_ROOT_MOUNT_ID,
  type EditorChoice,
  type ExternalUnrefScope,
  type RevealPreference,
  type VideoOpenMode,
} from '../types';
import { OpenWithEditModal } from '../features/openWithUi';
import { isDirectory } from '../features/extFs';
import { TrashManagerModal } from '../panels/trashModal';
import { invalidateVaultParentPlans } from '../features/vaultFs';
import { applyTitleRenameLock } from '../titleRename';
import {
  hasSystemPicker,
  pickExternalPath,
  rememberedDirFor,
  startDirFor,
} from '../features/systemDialog';

export class VirtualTreeSettingTab extends PluginSettingTab {
  plugin: VirtualTreePlugin;

  constructor(app: App, plugin: VirtualTreePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /** 名单输入去抖：每次按键都重扫全部挂载（远端还要发网络请求）会卡。 */
  private rulesRefreshTimer: number | null = null;

  private scheduleRulesRefresh(): void {
    if (this.rulesRefreshTimer !== null) window.clearTimeout(this.rulesRefreshTimer);
    this.rulesRefreshTimer = window.setTimeout(() => {
      this.rulesRefreshTimer = null;
      // 规则变了必须重扫：已加载层的 children 是过滤后的结果，不清缓存不会重算
      this.plugin.refreshMounts();
    }, 400);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl('h3', { text: '外部挂载' });
    this.renderMountsSection(containerEl);
    // 定位当前文件：同一文件同时出现在多个挂载里时（主库 260817 场景），
    // 让用户决定优先落到哪一份（2026-11-24）。
    containerEl.createEl('h3', { text: '定位当前文件' });
    new Setting(containerEl)
      .setName('多处命中时优先定位到')
      .setDesc(
        '当前文件同时出现在库内和库外挂载时的处理方式。「已展开的路径」会跳到树里已经展开/加载了该文件的那一份；' +
          '固定选库内/库外则忽略展开状态。设置后点工具栏的定位按钮立即生效。',
      )
      .addDropdown((d) =>
        d
          .addOptions({
            expanded: '已展开的路径（推荐）',
            vault: '库内挂载（含库根）',
            external: '库外挂载',
          })
          .setValue(this.plugin.settings.revealPrefer ?? 'expanded')
          .onChange(async (value) => {
            this.plugin.settings.revealPrefer = value as RevealPreference;
            await this.plugin.saveSettings();
          }),
      );
    // 只读路径模式（用户 2026-11-20：文件夹/文件只读,支持正则）——textarea
    // 逐行条目,语法与挂载 include/exclude 一致（纯文本前缀/段 + /正则/）。
    containerEl.createEl('h3', { text: '只读路径' });
    new Setting(containerEl)
      .setName('只读名单')
      .setDesc(
        '命中即只读（编辑入口强制走只读视图）。每行一条：纯文本 = 名字/路径段整段相等' +
          '（Notes 不误伤 Notes2）；也可写正则，如 ^\\. 或 /\\.secret$/。' +
          '目前只作用于库外与远端挂载的文件。',
      )
      .addTextArea((text) => {
        const patterns = this.plugin.settings.readOnlyPatterns ?? [];
        text
          .setPlaceholder('秘密\n/\\.secret$/i')
          .setValue(patterns.join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.readOnlyPatterns = value
              .split('\n')
              .map((p) => p.trim())
              .filter((p) => p !== '');
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 5;
        text.inputEl.style.width = '100%';
      });
    containerEl.createEl('h3', { text: 'Git 仓库' });
    this.renderGitSection(containerEl);
    containerEl.createEl('h3', { text: 'IMAP 邮箱（挂载凭据）' });
    const imapCfg = this.plugin.settings.imapMail ?? { provider: 'qq', user: '', pass: '' };
    new Setting(containerEl)
      .setName('邮箱地址')
      .addText((tx) => {
        tx.setValue(imapCfg.user).onChange((v) => {
          imapCfg.user = v.trim();
          this.plugin.settings.imapMail = imapCfg;
          this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName('IMAP 授权码')
      .addText((tx) => {
        tx.inputEl.type = 'password';
        tx.setValue(imapCfg.pass).onChange((v) => {
          imapCfg.pass = v.trim();
          this.plugin.settings.imapMail = imapCfg;
          this.plugin.saveSettings();
        });
      });
        containerEl.createEl('h3', { text: '查看器' });
    this.renderViewersSection(containerEl);
    containerEl.createEl('h3', { text: '代码编辑器（库外代码文件）' });
    this.renderCodeEditorSection(containerEl);
    containerEl.createEl('h3', { text: '新标签页' });
    this.renderNewTabSection(containerEl);
  }

  /** 新标签页（启动台）：接管「+」、分区显隐与顺序、启动时自动打开。 */
  private renderNewTabSection(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    new Setting(containerEl)
      .setName('接管主区「+」按钮')
      .setDesc('点击主工作区标签条右侧的「+」打开新标签页（搜索 / 固定 / 最近打开 / 收藏）；关闭后恢复 Obsidian 原生新建空标签。')
      .addToggle((t) =>
        t.setValue(s.newTabReplacePlus !== false).onChange(async (v) => {
          s.newTabReplacePlus = v;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName('启动时自动打开')
      .setDesc('Obsidian 布局就绪后打开一次新标签页；已有启动台时只聚焦，不重复开。')
      .addToggle((t) =>
        t.setValue(s.newTabOpenOnStartup === true).onChange(async (v) => {
          s.newTabOpenOnStartup = v;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName('显示「固定」区')
      .addToggle((t) =>
        t.setValue(s.newTabShowPinned !== false).onChange(async (v) => {
          s.newTabShowPinned = v;
          await this.plugin.saveSettings();
          this.plugin.refreshNewTabViews();
        }),
      );
    new Setting(containerEl)
      .setName('显示「最近打开」区')
      .addToggle((t) =>
        t.setValue(s.newTabShowRecent !== false).onChange(async (v) => {
          s.newTabShowRecent = v;
          await this.plugin.saveSettings();
          this.plugin.refreshNewTabViews();
        }),
      );
    new Setting(containerEl)
      .setName('显示「收藏」区')
      .addToggle((t) =>
        t.setValue(s.newTabShowFavorites !== false).onChange(async (v) => {
          s.newTabShowFavorites = v;
          await this.plugin.saveSettings();
          this.plugin.refreshNewTabViews();
        }),
      );
    new Setting(containerEl)
      .setName('分区顺序')
      .setDesc('逗号分隔：pinned, recent, favorites。未写出的分区自动补在末尾；隐藏的分区自动跳过。')
      .addText((tx) =>
        tx
          .setValue(s.newTabSectionOrder || 'pinned,recent,favorites')
          .onChange(async (v) => {
            s.newTabSectionOrder = v.trim() || 'pinned,recent,favorites';
            await this.plugin.saveSettings();
            this.plugin.refreshNewTabViews();
          }),
      );
    new Setting(containerEl)
      .setName('条目排序')
      .setDesc('固定 / 最近打开 / 收藏分区内的排序方式；时间倒序为原有行为。')
      .addDropdown((d) =>
        d
          .addOptions({
            time: '时间倒序',
            name: '名称',
            type: '类型',
          })
          .setValue(s.newTabItemSort || 'time')
          .onChange(async (v) => {
            s.newTabItemSort = v === 'name' || v === 'type' ? v : 'time';
            await this.plugin.saveSettings();
            this.plugin.refreshNewTabViews();
          }),
      );
    new Setting(containerEl)
      .setName('网页搜索 URL')
      .setDesc('顶部「网页搜索」按钮和搜索建议使用的 URL 模板，{q} 为关键词；留空关闭。')
      .addText((tx) =>
        tx
          .setValue(s.newTabWebSearchUrl || '')
          .setPlaceholder('https://www.bing.com/search?q={q}')
          .onChange(async (v) => {
            s.newTabWebSearchUrl = v.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshNewTabViews();
          }),
      );
  }

  /** 代码编辑器（库外代码文件）设置（思源虚拟文档树「代码编辑器」节对齐，
   *  取 Obsidian 侧常用的三项：字号/自动换行/行号，落 ExternalCodeView 的
   *  Monaco options）。 */
  private renderCodeEditorSection(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    new Setting(containerEl)
      .setName('字号')
      .setDesc('库外代码文件的 Monaco 字号（px），默认 13')
      .addText((t) =>
        t.setValue(String(s.codeFontSize ?? 13)).onChange((v) => {
          const n = Number(v);
          s.codeFontSize = Number.isFinite(n) && n >= 8 && n <= 32 ? n : 13;
          this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName('自动换行')
      .setDesc('长行折行显示（默认关闭，横向滚动）')
      .addToggle((t) =>
        t.setValue(s.codeWordWrap === true).onChange((v) => {
          s.codeWordWrap = v;
          this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName('显示行号')
      .addToggle((t) =>
        t.setValue(s.codeLineNumbers !== false).onChange((v) => {
          s.codeLineNumbers = v;
          this.plugin.saveSettings();
        }),
      );
  }

  /** remote 挂载（github:// / gitee://）的访问令牌。百度网盘凭据不在这里 ——
   *  设备码授权是一段交互流程,只在挂载对话框里做。 */
  private renderGitSection(containerEl: HTMLElement): void {
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text: '挂载面板支持把 GitHub / Gitee 仓库（某个分支或标签）挂成虚拟文档树：浏览、编辑、保存自动提交回远端。公开仓库不填令牌也能浏览，但匿名配额仅 60 次/小时；私有仓库与写回提交必须填令牌。挂载入口在面板工具栏「挂载 Git 仓库…」。',
    });

    const gh = new Setting(containerEl)
      .setName('GitHub 访问令牌')
      .setDesc(
        'Settings → Developer settings → Personal access tokens。classic 勾 repo，细粒度给 Contents 读写。仅保存在本地插件数据。',
      );
    gh.addText((t) => {
      t.setPlaceholder('ghp_… / github_pat_…(可留空)').setValue(this.plugin.settings.gitGithubToken);
      t.inputEl.type = 'password';
      t.onChange(async (v) => {
        this.plugin.settings.gitGithubToken = v.trim();
        await this.plugin.saveSettings();
      });
    });
    gh.addButton((b) =>
      b.setButtonText('验证').setTooltip('验证令牌并显示登录名').onClick(async () => {
        const token = this.plugin.settings.gitGithubToken.trim();
        if (!token) {
          new Notice('未填写 GitHub 令牌');
          return;
        }
        new Notice('验证中…');
        try {
          const login = await gitVerifyToken('github');
          new Notice(`GitHub 令牌有效:${login || '已连接'}`);
        } catch (e) {
          new Notice(`GitHub 令牌无效:${(e as Error)?.message || e}`, 6000);
        }
      }),
    );

    const ge = new Setting(containerEl)
      .setName('Gitee 访问令牌')
      .setDesc('Gitee → 设置 → 私人令牌,勾 projects。仅保存在本地插件数据。');
    ge.addText((t) => {
      t.setPlaceholder('Gitee 私人令牌(可留空)').setValue(this.plugin.settings.gitGiteeToken);
      t.inputEl.type = 'password';
      t.onChange(async (v) => {
        this.plugin.settings.gitGiteeToken = v.trim();
        await this.plugin.saveSettings();
      });
    });
    ge.addButton((b) =>
      b.setButtonText('验证').setTooltip('验证令牌并显示登录名').onClick(async () => {
        const token = this.plugin.settings.gitGiteeToken.trim();
        if (!token) {
          new Notice('未填写 Gitee 令牌');
          return;
        }
        new Notice('验证中…');
        try {
          const login = await gitVerifyToken('gitee');
          new Notice(`Gitee 令牌有效:${login || '已连接'}`);
        } catch (e) {
          new Notice(`Gitee 令牌无效:${(e as Error)?.message || e}`, 6000);
        }
      }),
    );
  }

  private renderMountsSection(containerEl: HTMLElement): void {
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text:
        '把库外的文件夹挂到挂载面板。Markdown 在原地编辑并存回原文件，不会复制进库。' +
        '每个挂载可以用包含 / 排除两条正则过滤；在面板里右键任意条目还可以把它链接进库，' +
        '之后就能用原生块编辑器打开（反链、块引用、搜索全部生效）。',
    });

    new Setting(containerEl)
      .setName('库外 Markdown 默认编辑器')
      .setDesc(
        '点击挂载面板（及搜索结果）里的库外 .md 文件时用哪个编辑器打开。"Obsidian 原生编辑器"走' +
          'Obsidian 自己的库外文件打开路线（需要 1.14.4+ 桌面版安装器，反链、大纲、链接解析都是原生行为）；' +
          '"Logseq 块编辑器"是本插件的块编辑器（折叠 / 缩放 / 块引用可用，没有反链）。' +
          '单个文件可在自己的属性里覆盖此默认：frontmatter 写 editor: logseq 或 editor: native，' +
          'Logseq 格式写文件顶部的 editor:: 同样有效。' +
          '本机不支持库外原生打开时，选了原生也会落回块编辑器。',
      )
      .addDropdown((d) =>
        d
          .addOptions({ native: 'Obsidian 原生编辑器', logseq: 'Logseq 块编辑器' })
          .setValue(this.plugin.settings.externalMarkdownEditor ?? 'native')
          .onChange(async (v) => {
            this.plugin.settings.externalMarkdownEditor = v as EditorChoice;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('库内 Markdown 默认编辑器')
      .setDesc(
        '点击虚拟文档树里的库内 .md 文件时用哪个编辑器打开。默认"Obsidian 原生编辑器"' +
          '——即使全局开了块编辑器接管，虚拟树的点击也会绕开它直进原生编辑器（反链、引用、' +
          '大纲都是原生行为）；选"Logseq 块编辑器"则照常被接管。' +
          '单个页面仍可在自己的属性里覆盖此默认：frontmatter 写 editor: logseq 或 editor: native。',
      )
      .addDropdown((d) =>
        d
          .addOptions({ native: 'Obsidian 原生编辑器', logseq: 'Logseq 块编辑器' })
          .setValue(this.plugin.settings.vaultMarkdownEditor ?? 'native')
          .onChange(async (v) => {
            this.plugin.settings.vaultMarkdownEditor = v as EditorChoice;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('挂载面板工具栏自动隐藏')
      .setDesc(
        '默认收起挂载面板顶部的工具栏，鼠标移到面板顶部停留一下再展开，移出后自动收起；' +
          '与 Abstract Folder 的顶部栏交互一致。关闭后工具栏常驻显示。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountToolbarAutoHide !== false).onChange(async (v) => {
          this.plugin.settings.mountToolbarAutoHide = v;
          await this.plugin.saveSettings();
          this.plugin.applyMountToolbarAutoHide();
        }),
      );

    new Setting(containerEl)
      .setName('最近使用面板工具栏自动隐藏')
      .setDesc(
        '单独控制「最近使用」面板顶部的「最近使用 / 清空」栏：默认收起，鼠标移到面板顶部展开，' +
          '移出后收起。关闭后该栏常驻显示，与挂载面板的开关互不影响。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.recentToolbarAutoHide !== false).onChange(async (v) => {
          this.plugin.settings.recentToolbarAutoHide = v;
          await this.plugin.saveSettings();
          this.plugin.applyMountToolbarAutoHide();
        }),
      );

    new Setting(containerEl)
      .setName('启用挂载过滤')
      .setDesc(
        '默认关闭：虚拟文档树显示挂载文件夹下的全部内容，不做任何过滤。' +
          '开启后，每个挂载自己的包含 / 排除正则才会生效；正则原样保留，' +
          '随时开关都不用重新填写。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountFilterEnabled === true).onChange(async (v) => {
          this.plugin.settings.mountFilterEnabled = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
          this.display();
        }),
      );

    new Setting(containerEl)
      .setName('文件名点击重命名')
      .setDesc(
        '默认开：原生编辑器顶部的文件名（.view-header-title）是可编辑的，' +
          '点一下就聚焦进重命名。关闭后文件名不可编辑——点击只弹出该目录的' +
          '同级文件面板，重命名走右键菜单或文件列表。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.titleRenameEnabled !== false).onChange(async (v) => {
          this.plugin.settings.titleRenameEnabled = v;
          await this.plugin.saveSettings();
          applyTitleRenameLock(this.plugin.app, v);
        }),
      );

    new Setting(containerEl)
      .setName('右键菜单接入原生文件列表菜单')
      .setDesc(
        '默认开：在虚拟树里右键库内文件/文件夹，菜单除本插件自己的项外，还会带上 ' +
          'Obsidian 文件列表里看到的其它项——核心（书签、笔记合并、移动文件）与其它插件' +
          '（Git、文件属性/标签、加密、保存历史、终端、外部编辑器…）贡献的条目。' +
          '关掉只留本插件自己的菜单项（菜单更短）。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.nativeFileMenu !== false).onChange(async (v) => {
          this.plugin.settings.nativeFileMenu = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('虚拟文件浏览器')
      .setDesc(
        '默认开：侧栏文件浏览器换成虚拟滚动版——只渲染视口内的行，' +
          '几万文件的库也只花固定内存（原生版给每个文件建一整行 DOM 并永久持有，' +
          '5.5 万文件 ≈ 16.5 万个 DOM 节点）。关闭后还原 Obsidian 原生浏览器。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.vaultVirtualExplorer !== false).onChange(async (v) => {
          this.plugin.settings.vaultVirtualExplorer = v;
          await this.plugin.saveSettings();
          this.plugin.applyVaultExplorerSetting();
        }),
      );

    new Setting(containerEl)
      .setName('parent 属性挂载')
      .setDesc(
        '笔记的 frontmatter 写 parent: [[某笔记]]（纯名称或库内路径也认，多值取第一项）时，' +
          '虚拟树自动把笔记挂到那篇笔记名下作为子文档显示——文件的真实位置不动，' +
          '纯树形展示；可以逐级嵌套，链成环的笔记保持原位。' +
          '约束：父目标必须是挂载根内的 md 文件（根外父页无法展示，保持原位）。' +
          '不需要的话可以关掉。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.parentMountEnabled !== false).onChange(async (v) => {
          this.plugin.settings.parentMountEnabled = v;
          await this.plugin.saveSettings();
          invalidateVaultParentPlans();
          this.plugin.refreshMounts();
        }),
      );

    new Setting(containerEl)
      .setName('聚焦方式')
      .setDesc(
        '树行右键「聚集到此」后树里保留什么。「保留上级与兄弟」（默认）会保留目标的' +
          '祖先链和同级条目，方便在上下文中翻看；「仅目标与子树」只显示聚集的那个条目' +
          '和它下面的全部内容，目标的父级与兄弟都不展示。',
      )
      .addDropdown((d) =>
        d
          .addOptions({
            context: '保留上级与兄弟（默认）',
            subtree: '仅目标与子树（父级不展示）',
          })
          .setValue(this.plugin.settings.focusMode === 'subtree' ? 'subtree' : 'context')
          .onChange(async (v) => {
            this.plugin.settings.focusMode = v === 'subtree' ? 'subtree' : 'context';
            await this.plugin.saveSettings();
            this.plugin.refreshMounts();
          }),
      );

    new Setting(containerEl)
      .setName('显示「已加载」统计')
      .setDesc(
        '挂载标题下方的「已加载 N 文件 · M 文件夹」提示。' +
          '树是逐层懒加载的，这只是已读取层的统计，不是总数；' +
          '嫌它占地方可以关掉。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountShowLoadedCount !== false).onChange(async (v) => {
          this.plugin.settings.mountShowLoadedCount = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
        }),
      );

    new Setting(containerEl)
      .setName('显示文件修改时间标注')
      .setDesc(
        '文件行右侧的「MM-DD HH:mm」修改时间小字。' +
          '嫌它占地方可以关掉；关掉不影响任何功能，行会更清爽。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountShowMtime !== false).onChange(async (v) => {
          this.plugin.settings.mountShowMtime = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
        }),
      );

    new Setting(containerEl)
      .setName('始终高亮当前文档')
      .setDesc(
        '当前打开的文档在虚拟文档树里保持高亮，切换文档时高亮跟随；' +
          '文件出现在多个挂载里时，优先高亮已展开/已加载的那一份。' +
          '关闭后只保留点击选中与「定位当前文件」的短暂高亮。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountHighlightActiveFile !== false).onChange(async (v) => {
          this.plugin.settings.mountHighlightActiveFile = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
        }),
      );

    new Setting(containerEl)
      .setName('显示隐藏项（.obsidian 等）')
      .setDesc(
        '库内挂载里列出 Obsidian 索引外的隐藏目录/文件（.obsidian、.git、.trash 等点开头路径）。' +
          'Obsidian 的文件索引会剔除这些路径，所以默认视图里它们完全不存在——' +
          '比如 Obsidian/ObsidianNotes 下只有一个 .obsidian 时，树里就是空文件夹。' +
          '打开这类文件走库外文件路由（代码编辑器 / 原生编辑器 / 查看器），可正常查看与保存。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountShowHidden !== false).onChange(async (v) => {
          this.plugin.settings.mountShowHidden = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
        }),
      );

    containerEl.createEl('h3', { text: '隐藏 / 例外名单' });
    new Setting(containerEl)
      .setName('忽略 Office 临时锁文件')
      .setDesc(
        'Word / Excel / PowerPoint 打开文档时会生成以 ~$ 开头的临时锁文件，LibreOffice 会生成 .~lock.… #。' +
          '开启后这些文件不显示在虚拟文档树里，不产生「新增 / 修改」徽标，也不会因为打开、关闭文档而触发树刷新。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.ignoreOfficeLocks !== false).onChange(async (v) => {
          this.plugin.settings.ignoreOfficeLocks = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
        }),
      );
    // 逐行条目：纯文本按 名字/路径段 匹配，也接受裸正则与 /正则/flags。
    // 作用于所有挂载（库内 / 库外 / 远端），rel 用挂载内相对路径。
    new Setting(containerEl)
      .setName('隐藏名单')
      .setDesc(
        '命中即从虚拟文档树里隐藏；文件夹命中时整棵不显示。每行一条：' +
          '纯文本按名字/路径段匹配（Notes 不误伤 Notes2），也可以直接写正则，' +
          '如 ^\\. 或 /\\.tmp$/。作用于全部挂载。',
      )
      .addTextArea((text) => {
        text
          .setPlaceholder('node_modules\n^\\.\n/\\.draft\\.md$/')
          .setValue((this.plugin.settings.hidePatterns ?? []).join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.hidePatterns = value
              .split('\n')
              .map((p) => p.trim())
              .filter((p) => p !== '');
            await this.plugin.saveSettings();
            this.scheduleRulesRefresh();
          });
        text.inputEl.rows = 4;
        text.inputEl.style.width = '100%';
      });

    new Setting(containerEl)
      .setName('例外名单（白名单）')
      .setDesc(
        '命中即始终显示，优先于隐藏名单（给黑名单开洞）。注意：目录一旦命中隐藏名单就' +
          '整棵不显示，例外救不回里面的子项——要保留目录里的个别文件，请别隐藏目录本身，' +
          '改用文件级规则。每行一条，语法同隐藏名单。',
      )
      .addTextArea((text) => {
        text
          .setPlaceholder('重要不要隐藏.md\n/^projects\\/keep/')
          .setValue((this.plugin.settings.showPatterns ?? []).join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.showPatterns = value
              .split('\n')
              .map((p) => p.trim())
              .filter((p) => p !== '');
            await this.plugin.saveSettings();
            this.scheduleRulesRefresh();
          });
        text.inputEl.rows = 3;
        text.inputEl.style.width = '100%';
      });

    new Setting(containerEl)
      .setName('显示「已固定」徽标')
      .setDesc(
        '顶部挂载标题旁的「已固定」小标签。固定的挂载本来就排在最前面，' +
          '徽标只是重复这个信息；默认不展示，想看到标记再打开。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountShowPinnedBadge === true).onChange(async (v) => {
          this.plugin.settings.mountShowPinnedBadge = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
        }),
      );

    // 删除方式(思源同款:删除必须可恢复,没有"直接删除"选项;2026-11-18 对齐)
    new Setting(containerEl)
      .setName('删除方式')
      .setDesc(
        '删除文件时进入哪条可恢复通道。插件回收站按原路径镜像暂存（位置见下一项，' +
          '默认与 Obsidian 共用 .trash），面板工具栏「回收站」里可恢复/彻底删除/清空；' +
          '系统回收站由操作系统管理（无法在本插件里枚举恢复）。' +
          '库内挂载：回收站位置留空（即 .trash）时走 Obsidian 自己的回收站，不受此设置影响；' +
          '配了自定义位置且方式是「插件回收站」时，库内删除也收进该位置。',
      )
      .addDropdown((d) =>
        d
          .addOption('plugin', '插件回收站（可在本插件中恢复）')
          .addOption('system', '系统回收站')
          .setValue(this.plugin.settings.deleteMode === 'system' ? 'system' : 'plugin')
          .onChange(async (v) => {
            this.plugin.settings.deleteMode = v === 'system' ? 'system' : 'plugin';
            await this.plugin.saveSettings();
          }),
      )
      .addButton((b) =>
        b.setButtonText('打开回收站').setTooltip('管理回收站:恢复/彻底删除/清空').onClick(() => {
          const base = this.plugin.vaultBasePath();
          if (!base) {
            new Notice('无法确定库根路径');
            return;
          }
          new TrashManagerModal(this.app, base, () => this.plugin.refreshMounts(), this.plugin.settings.trashPath).open();
        }),
      );

    // 回收站位置(2026-11-27 用户需求:默认用 Obsidian 的 .trash,且允许放到库外)
    const trashDir = new Setting(containerEl)
      .setName('回收站位置')
      .setDesc(
        '留空 = 使用 Obsidian 的回收站（<库根>/.trash）。也可以选库外目录（如 D:\\Trash\\obsidian）；' +
          '全局默认的 .vt 目录会跟随插件总设置「库外存储根目录」按 <根目录>\\<库名>\\.vt 落盘。' +
          '插件删除的文件（库外与库内挂载）直接按原路径镜像铺在该目录下，index.json 记录原始路径用于恢复；' +
          '面板「回收站」与上面的「打开回收站」都读这个位置。' +
          '注意：该目录会被回收站条目和 index.json 直接占用，不要选一个已有其他文件的目录（清空只动回收站条目）。',
      )
      .addText((t) =>
        t
          .setPlaceholder('留空 = <库根>/.trash')
          .setValue(this.plugin.settings.trashPath ?? '')
          .onChange(async (v) => {
            this.plugin.settings.trashPath = v.trim();
            await this.plugin.saveSettings();
          }),
      )
      .addExtraButton((b) =>
        b
          .setIcon('rotate-ccw')
          .setTooltip('恢复默认（Obsidian 的 .trash）')
          .onClick(async () => {
            this.plugin.settings.trashPath = '';
            await this.plugin.saveSettings();
            this.display();
          }),
      );
    if (hasSystemPicker()) {
      trashDir.addButton((b) =>
        b.setButtonText('浏览').setTooltip('选择回收站目录（可放库外）').onClick(() => {
          void (async () => {
            const current = this.plugin.settings.trashPath ?? '';
            const picked = await pickExternalPath({
              kind: 'folder',
              title: '选择回收站目录',
              startDir: startDirFor(current, isDirectory(current), this.plugin.settings.mountPickDir ?? ''),
            });
            if (!picked) return;
            this.plugin.settings.trashPath = picked;
            await this.plugin.saveSettings();
            this.display();
          })();
        }),
      );
    }

    new Setting(containerEl)
      .setName('库根挂载')
      .setDesc(
        '面板第一行的整库树挂载（库名即挂载名）。右键「卸载」它之后从这里重新打开；' +
          '对它拖拽排序或固定后，它的位置/状态会落成配置条目，与其他挂载同一套机制。',
      )
      .addToggle((t) => {
        const entry = (this.plugin.settings.externalMounts ?? []).find(
          (m) => m.id === VAULT_ROOT_MOUNT_ID,
        );
        t.setValue(!entry || entry.enabled !== false).onChange(async (v) => {
          await this.plugin.setVaultRootMountEnabled(v);
        });
        return t;
      });

    new Setting(containerEl)
      .setName('显示挂载路径')
      .setDesc(
        '挂载标题下方 meta 行的路径（库内挂载以 / 开头，库外为磁盘绝对路径）。' +
          '统计、过滤、截断信息优先占位，meta 行没有别的内容时才落路径；' +
          '嫌路径行占地方可以整行关掉。默认开。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountShowPath !== false).onChange(async (v) => {
          this.plugin.settings.mountShowPath = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
        }),
      );

    new Setting(containerEl)
      .setName('显示库根路径')
      .setDesc(
        '库根挂载（面板第一行的库名）meta 行的「/」。纯占位信息，' +
          '默认不展示；打开后仍受上面的「显示挂载路径」总开关约束。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountShowRootPath === true).onChange(async (v) => {
          this.plugin.settings.mountShowRootPath = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
        }),
      );

    new Setting(containerEl)
      .setName('显示「链接到库」')
      .setDesc(
        '右键菜单里的链接进库入口（目录联接 / 硬链接到 Mounts/，' +
          '含「链接整个上级文件夹」和「从库中取消链接」）。' +
          '不需要把库外文件链接进库的话可以关掉；' +
          '已经建立的链接不受影响，仍会照常打开。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.mountLinkEnabled !== false).onChange(async (v) => {
          this.plugin.settings.mountLinkEnabled = v;
          await this.plugin.saveSettings();
          this.plugin.refreshMounts();
        }),
      );

    // 库外「查找未引用文件」的引用来源范围（2026-11-30）：库外没有
    // Obsidian 链接索引，需要自己扫文本；范围越大越能发现上级/兄弟目录
    // 甚至其它挂载里的引用，但首次建索引也更慢。
    new Setting(containerEl)
      .setName('库外「查找未引用文件」范围')
      .setDesc(
        '右键库外文件夹时，按哪个范围统计引用来源：' +
          '当前文件夹 / 父文件夹 / 祖父文件夹（不越过挂载根）/ 整个虚拟文档树（所有启用的库外挂载）。' +
          '候选文件始终是被点文件夹里的文件；范围只决定去哪里找链接。',
      )
      .addDropdown((d) =>
        d
          .addOption('folder', '当前文件夹')
          .addOption('parent', '父文件夹')
          .addOption('grandparent', '祖父文件夹')
          .addOption('all', '整个虚拟文档树')
          .setValue(this.plugin.settings.externalUnrefScope)
          .onChange(async (value) => {
            this.plugin.settings.externalUnrefScope = value as ExternalUnrefScope;
            await this.plugin.saveSettings();
            this.plugin.refreshMounts();
          }),
      );

    // 「同步到库」的目标位置（2026-11-10）：固定一个库内文件夹，或每次
    // 右键后弹窗选择 + 填链接名。旧的「链接到库」不受影响，恒落 Mounts/。
    new Setting(containerEl)
      .setName('同步到库：目标位置')
      .setDesc(
        '右键「同步到库」用 mklink 把库外文件/文件夹链接进库：文件夹目录联接 /J、' +
          '同盘文件硬链接 /H、跨盘文件自动降级为符号链接（需 Windows 开发者模式或管理员权限）。' +
          '选「每次选择文件夹」会在右键后弹窗挑库内目录并填链接名；选「固定文件夹」则每次都落到下面设置的目录。',
      )
      .addDropdown((d) =>
        d
          .addOptions({ fixed: '固定文件夹', prompt: '每次选择文件夹' })
          .setValue(this.plugin.settings.syncTargetMode ?? 'fixed')
          .onChange(async (v) => {
            this.plugin.settings.syncTargetMode = v as 'fixed' | 'prompt';
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    if ((this.plugin.settings.syncTargetMode ?? 'fixed') === 'fixed') {
      const folderSetting = new Setting(containerEl)
        .setName('同步到库：固定文件夹')
        .setDesc(
          `当前：${this.plugin.settings.syncTargetFolder || '/（库根）'}。` +
            '留空 = 库根；点「选择…」可以从库内文件夹里挑，也可以直接填库内相对路径。',
        )
        .addText((t) =>
          t
            .setPlaceholder('Mounts（留空 = 库根）')
            .setValue(this.plugin.settings.syncTargetFolder ?? 'Mounts')
            .onChange(async (v) => {
              const norm = normalizeVaultFolder(v);
              if (norm === null) {
                new Notice('目标必须是库内相对路径：不能是绝对路径、.. 或点开头的隐藏目录');
                return;
              }
              this.plugin.settings.syncTargetFolder = norm;
              await this.plugin.saveSettings();
            }),
        );
      folderSetting.addButton((b) =>
        b
          .setButtonText('选择…')
          .setTooltip('从库内文件夹里挑一个')
          .onClick(() => {
            this.plugin.pickSyncFolder((folder) => {
              this.plugin.settings.syncTargetFolder = folder;
              void this.plugin.saveSettings().then(() => this.display());
            });
          }),
      );
    }

    const mounts = this.plugin.settings.externalMounts ?? [];
    if (mounts.length === 0) {
      containerEl.createDiv({ cls: 'setting-item-description', text: '暂无外部挂载。' });
    }
    for (const m of mounts) {
      new Setting(containerEl)
        .setName(mountDisplayName(m))
        .setDesc(isMergedMount(m) ? mergedSourcePaths(m).join('  +  ') : m.path)
        .addExtraButton((b) =>
          b
            .setIcon('settings')
            .setTooltip('编辑这个挂载')
            .onClick(() => this.plugin.editMount(m)),
        )
        .addExtraButton((b) =>
          b
            .setIcon('trash')
            .setTooltip('卸载')
            .onClick(async () => {
              await this.plugin.removeMount(m);
              this.display();
            }),
        );
    }

    // 新建笔记的落盘目录：与它在树上出现的位置解耦（attachTo 决定位置，
    // 这里只决定文件写在哪 —— 见 features/extFs 与 mountPanel.promptNewNote）。
    const noteDir = new Setting(containerEl)
      .setName('新建笔记的位置')
      .setDesc(
        '虚拟文档树右键「新建笔记…」时，文件实际写入的目录；留空 = 库根目录。' +
          '新建的笔记同时挂成你右键那个条目的子文档，所以磁盘位置和树上的位置互不牵连。',
      )
      .addText((t) =>
        t
          .setPlaceholder('留空 = 库根目录')
          .setValue(this.plugin.settings.mountNewNotePath ?? '')
          .onChange(async (v) => {
            this.plugin.settings.mountNewNotePath = v;
            await this.plugin.saveSettings();
          }),
      );
    if (hasSystemPicker()) {
      noteDir.addButton((b) =>
        b.setButtonText('浏览').setTooltip('打开系统资源管理器选择目录').onClick(() => {
          void (async () => {
            const current = this.plugin.settings.mountNewNotePath ?? '';
            const picked = await pickExternalPath({
              kind: 'folder',
              title: '选择新建笔记的保存目录',
              startDir: startDirFor(current, isDirectory(current), this.plugin.settings.mountPickDir ?? ''),
            });
            if (!picked) return;
            this.plugin.settings.mountNewNotePath = picked;
            this.plugin.settings.mountPickDir = rememberedDirFor(picked, 'folder') || this.plugin.settings.mountPickDir;
            await this.plugin.saveSettings();
            this.display();
          })();
        }),
      );
    }

    new Setting(containerEl)
      .setName('新建笔记模板')
      .setDesc(
        '虚拟文档树所有新建笔记入口在打开前统一应用的 Templater 模板（库内相对路径，例如 templates/tp-Tine新建笔记.md）：' +
          '挂载面板右键「新建笔记…」、新建文件时扩展名为 md/markdown、新标签页顶部按钮与搜索建议「新建笔记」、文件浏览器顶部按钮与文件夹右键「新建笔记」；' +
          '库外目录会先在库内临时渲染模板，再把结果写入目标文件。' +
          '留空 = 跟随 Templater 的文件夹模板；模板不存在时仍创建空笔记。',
      )
      .addText((t) =>
        t
          .setPlaceholder('templates/tp-Tine新建笔记.md')
          .setValue(this.plugin.settings.mountNewNoteTemplate ?? '')
          .onChange(async (v) => {
            this.plugin.settings.mountNewNoteTemplate = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    const mountActions = new Setting(containerEl).setName('管理');
    mountActions.addButton((b) =>
      b
        .setButtonText('打开挂载面板')
        .setCta()
        .onClick(() => void this.plugin.activatePanel(VIEW_TYPE_MOUNT_PANEL)),
    );
    mountActions.addButton((b) =>
      // 分流菜单：库内（选择器）/库外（路径弹窗），与面板工具栏同一入口
      b.setButtonText('添加挂载').onClick((ev) => this.plugin.promptAddMountSplit(ev)),
    );
    mountActions.addButton((b) =>
      b.setButtonText('管理全部').onClick(() => new MountListModal(this.plugin).open()),
    );
    mountActions.addButton((b) => b.setButtonText('重新扫描').onClick(() => this.plugin.refreshMounts()));

    new Setting(containerEl)
      .setName('库外文件分栏打开')
      .setDesc(
        '在侧边分栏中打开库外文件，不替换当前标签页。' +
          '关闭则直接用当前标签页打开（默认）——窗口更整洁，' +
          '但若该标签页正显示着别的笔记，会被替换掉。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.externalSplitView === true).onChange(async (v) => {
          this.plugin.settings.externalSplitView = v;
          await this.plugin.saveSettings();
        }),
      );
  }

  private renderViewersSection(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName('接管 Office 文件')
      .setDesc(
        '用内置预览器打开 .docx / .xlsx / .pptx（以及 .odt / .rtf / .csv 等）文件，' +
          '只读渲染。Obsidian 本身对这类文件没有预览能力，所以开启不挤占任何现有功能；' +
          '需要编辑时点预览器工具栏的「用外部应用打开」。修改后需重启 Obsidian 生效。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.officeViewerEnabled !== false).onChange(async (v) => {
          this.plugin.settings.officeViewerEnabled = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('接管图片文件')
      .setDesc(
        '用增强图片查看器打开图片：滚轮 / 按钮缩放、旋转 90°、按住拖拽平移、' +
          '同目录上一张 / 下一张、复制与另存为。Obsidian 自带图片预览，因此默认关闭；' +
          '命令面板与右键菜单里的入口无论是否开启都可用。修改后需重启 Obsidian 生效。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.imageViewerTakeOver === true).onChange(async (v) => {
          this.plugin.settings.imageViewerTakeOver = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('视频打开方式')
      .setDesc(
        '点击库内视频文件时用哪个播放器。"视频播放器"是本插件的增强播放器：' +
          '倍速（0.5–2x）、循环、截图到剪贴板、同目录上一个 / 下一个、时间戳标记；' +
          '"Obsidian 原生播放器"是 Obsidian 自带的裸视频预览。' +
          '库外视频（挂载树、命令面板的「打开库外视频…」）始终走内置播放器，不受此设置影响。' +
          '启用 my Media Extended 模块时，它会在本插件之后接管 mp4 / webm / ogv / mov / mkv。' +
          '修改后需重启 Obsidian 生效。',
      )
      .addDropdown((d) =>
        d
          .addOptions({ player: '视频播放器（本插件）', native: 'Obsidian 原生播放器' })
          .setValue(this.plugin.settings.videoOpenMode)
          .onChange(async (v) => {
            this.plugin.settings.videoOpenMode = v as VideoOpenMode;
            await this.plugin.saveSettings();
          }),
      );

    // ---------- 视频时间戳标记 ----------
    new Setting(containerEl)
      .setName('视频时间戳标记')
      .setDesc(
        '播放器工具栏与命令(Ctrl/Cmd+Shift+M,可在热键设置改)在当前播放时间打标记:' +
          '优先插入当前活动笔记的光标处;没有活动笔记时写入标记笔记' +
          '(笔记里点时间戳跳回视频该时刻;播放器的「标记列表」读它,即双向链接)。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.videoTimestampsEnabled !== false).onChange(async (v) => {
          this.plugin.settings.videoTimestampsEnabled = v;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName('标记笔记目录')
      .setDesc('没有活动笔记时,标记自动写入这个库内目录下的《视频名.md》。留空用默认 Video Marks。')
      .addText((t) =>
        t
          .setPlaceholder('Video Marks')
          .setValue(this.plugin.settings.videoMarksFolder ?? '')
          .onChange(async (v) => {
            this.plugin.settings.videoMarksFolder = v.trim() || 'Video Marks';
            await this.plugin.saveSettings();
          }),
      );

    // ---------- Open with ----------
    containerEl.createEl('h4', { text: '打开方式' });
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text:
        '为文件配置「用 XX 打开」的入口。%1 替换为文件绝对路径，%d 替换为所在文件夹。' +
          '配置后出现在文件右键菜单、图片查看器与 Office 预览器的菜单里，' +
          '命令面板中也会生成对应命令（需重启后刷新命令列表）。',
    });

    const apps = this.plugin.settings.openWithApps ?? [];
    if (apps.length === 0) {
      containerEl.createDiv({ cls: 'setting-item-description', text: '暂无配置。' });
    }
    for (const a of apps) {
      new Setting(containerEl)
        .setName(a.name)
        .setDesc(
          `${a.command} ${a.args}` +
            (a.extensions && a.extensions.length ? ` · 扩展名: ${a.extensions.join(', ')}` : ' · 所有文件') +
            (a.forDirs ? ' · 含文件夹' : '') +
            (a.enabled ? '' : '（已停用）'),
        )
        .addExtraButton((b) =>
          b
            .setIcon('settings')
            .setTooltip('编辑')
            .onClick(() => {
              new OpenWithEditModal(this.plugin.app, a, async (next) => {
                const list = this.plugin.settings.openWithApps ?? [];
                const i = list.findIndex((x) => x.id === a.id);
                if (i >= 0) list[i] = next;
                await this.plugin.saveSettings();
                this.display();
              }).open();
            }),
        )
        .addExtraButton((b) =>
          b
            .setIcon(a.enabled ? 'toggle-right' : 'toggle-left')
            .setTooltip(a.enabled ? '停用' : '启用')
            .onClick(async () => {
              a.enabled = !a.enabled;
              await this.plugin.saveSettings();
              this.display();
            }),
        )
        .addExtraButton((b) =>
          b
            .setIcon('trash')
            .setTooltip('删除')
            .onClick(async () => {
              this.plugin.settings.openWithApps = (this.plugin.settings.openWithApps ?? []).filter(
                (x) => x.id !== a.id,
              );
              await this.plugin.saveSettings();
              this.display();
            }),
        );
    }

    new Setting(containerEl).setName('添加').addButton((b) =>
      b.setButtonText('添加打开方式').onClick(() => {
        new OpenWithEditModal(this.plugin.app, null, async (next) => {
          this.plugin.settings.openWithApps = [...(this.plugin.settings.openWithApps ?? []), next];
          await this.plugin.saveSettings();
          this.display();
        }).open();
      }),
    );
  }
}
