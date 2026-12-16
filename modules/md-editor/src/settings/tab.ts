import { PluginSettingTab, Setting, Notice, type App } from 'obsidian';
import type LogseqEditorPlugin from '../main';
import { ExtensionMarketModal } from '../extensions/marketModal';
import { getLoadedThemes } from '../../../code-editor/src/extensions/themeLoader';
import { getLoadedIconThemes, activateIconThemeByPreference } from '../../../virtual-tree/src/extensions/iconThemeLoader';
import { applyCodeThemePreference } from '../../../code-editor/src/editor/monaco';
import { VIEW_TYPE_CONTENT_SEARCH } from '../panels/contentSearchPanel';
import { resetReferencesCollapse } from '../features/pageReferences';
import { VIEW_TYPE_BLOCK_EDITOR, type BlockEditorView } from '../view/BlockEditorView';
import { VIEW_TYPE_EXTERNAL_BLOCK } from '../views/ExternalBlockView';
import { SHORTCUT_GROUP_LABELS, type LspServerSpec, type PagePropsEditor, type ScopeMode, type ShortcutOverrides } from '../types';
import { effectiveLspServers } from '../../../code-editor/src/lsp/serverSpecs';
import { LspServerEditModal } from './lspServerModal';

export class LogseqEditorSettingTab extends PluginSettingTab {
  plugin: LogseqEditorPlugin;

  constructor(app: App, plugin: LogseqEditorPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /**
   * The master dropdown's value: 'all' when every group is on, 'none' when
   * every group is off, 'custom' for any mix in between.
   */
  private shortcutPresetValue(): 'all' | 'none' | 'custom' {
    const s = this.plugin.settings.shortcuts;
    const values = Object.values(s);
    if (values.every(Boolean)) return 'all';
    if (values.every((v) => !v)) return 'none';
    return 'custom';
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    // Obsidian 原生平铺布局:各分节拆成独立方法(按早期 h3 小节边界),这里
    // 顺序铺 h3 标题 + 调 builder。设置项多的插件同款做法。
    this.renderBlocksSection(containerEl);
    containerEl.createEl('h3', { text: '扩展市场' });
    this.renderMarketSection(containerEl);
    containerEl.createEl('h3', { text: 'LSP 语言服务器' });
    this.renderLspSection(containerEl);
    containerEl.createEl('h3', { text: '快捷键' });
    this.renderHotkeysSection(containerEl);
    containerEl.createEl('h3', { text: '安全（备份与日志）' });
    this.renderSafetySection(containerEl);
    containerEl.createEl('h3', { text: '日记（每日笔记）' });
    this.renderJournalSection(containerEl);
    containerEl.createEl('h3', { text: '库外文件视图' });
    this.renderMountsSection(containerEl);
    containerEl.createEl('h3', { text: '查看器与搜索' });
    this.renderViewersSection(containerEl);
    containerEl.createEl('h3', { text: '模板' });
    this.renderTemplatesSection(containerEl);
    containerEl.createEl('h3', { text: 'SQLite 二级索引' });
    this.renderSqliteSection(containerEl);
    containerEl.createEl('h3', { text: '代码运行' });
    this.renderCodeRunSection(containerEl);
    // 「代码编辑器」设置节已迁到 code-editor 模块自己的设置页(2026-11-22 用户)。
  }

  private renderBlocksSection(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName('接管 Markdown 文件')
      .setDesc('默认用 MD 块编辑器打开所有 .md 文件。单个文件随时可以切回原生编辑器。')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.takeOverByDefault).onChange(async (v) => {
          this.plugin.settings.takeOverByDefault = v;
          await this.plugin.saveSettings();
          this.display();
        }),
      );

    if (this.plugin.settings.takeOverByDefault) {
      new Setting(containerEl)
        .setName('接管范围')
        .setDesc('哪些文件默认用块编辑器打开：全部 Markdown 文件，或仅限下面列出的文件夹。')
        .addDropdown((d) =>
          d
            .addOptions({ all: '全部文件（排除项除外）', folders: '仅指定文件夹' })
            .setValue(this.plugin.settings.scopeMode)
            .onChange(async (v) => {
              this.plugin.settings.scopeMode = v as ScopeMode;
              await this.plugin.saveSettings();
              this.display();
            }),
        );
    }

    if (this.plugin.settings.takeOverByDefault && this.plugin.settings.scopeMode === 'folders') {
      new Setting(containerEl)
        .setName('包含的文件夹')
        .setDesc(
          '以逗号分隔的文件夹路径，其中的 .md 文件用块编辑器打开（例如 "journals, projects/notes"）。这些文件夹之外的文件仍使用原生编辑器。',
        )
        .addText((t) =>
          t
            .setPlaceholder('journals, projects/notes')
            .setValue(this.plugin.settings.includedFolders)
            .onChange(async (v) => {
              this.plugin.settings.includedFolders = v;
              await this.plugin.saveSettings();
            }),
        );
    }

    if (this.plugin.settings.takeOverByDefault && this.plugin.settings.scopeMode === 'all') {
      new Setting(containerEl)
        .setName('排除的文件夹')
        .setDesc('以逗号分隔的文件夹路径，其中的文件仍使用原生编辑器打开（例如 "templates, attachments/notes"）。')
        .addText((t) =>
          t
            .setPlaceholder('folder1, folder2')
            .setValue(this.plugin.settings.excludedFolders)
            .onChange(async (v) => {
              this.plugin.settings.excludedFolders = v;
              await this.plugin.saveSettings();
            }),
        );
    }

    // ---------- Block index: 索引忽略（黑白名单正则，2026-11-28） ----------
    containerEl.createEl('h3', { text: '索引忽略（黑白名单）' });
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text:
        '命中的文件不进块索引/统一搜索（块级反链、标签、卡片、搜索都看不到它们）。' +
        '库内文件按库内相对路径匹配，库外挂载文件按绝对路径匹配。每行一条：' +
        '纯文本按名字/路径段整段相等（Notes 不误伤 Notes2），也可以直接写正则，如 ^\\. 或 /\\.tmp$/。',
    });

    new Setting(containerEl)
      .setName('忽略名单（黑名单）')
      .setDesc('命中即不进索引；目录命中时整棵不收录。留空 = 不启用索引忽略。')
      .addTextArea((text) => {
        text
          .setPlaceholder('backups\n^\\.trash/\n/未命名.*\\.md$/')
          .setValue((this.plugin.settings.indexIgnoreBlacklist ?? []).join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.indexIgnoreBlacklist = value
              .split('\n')
              .map((p) => p.trim())
              .filter((p) => p !== '');
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 4;
        text.inputEl.style.width = '100%';
        // 不在每次击键时热同步（全库扫描有成本）：失焦时一次性应用。
        text.inputEl.addEventListener('blur', () => void this.plugin.applyIndexIgnoreRules());
      });

    new Setting(containerEl)
      .setName('例外名单（白名单）')
      .setDesc(
        '命中即照常收录，优先于忽略名单（给黑名单开洞），所以被忽略目录里的个别文件也能救回来。' +
          '每行一条，语法同忽略名单。',
      )
      .addTextArea((text) => {
        text
          .setPlaceholder('重要资料.md\n/^projects\\/keep/')
          .setValue((this.plugin.settings.indexIgnoreWhitelist ?? []).join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.indexIgnoreWhitelist = value
              .split('\n')
              .map((p) => p.trim())
              .filter((p) => p !== '');
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 4;
        text.inputEl.style.width = '100%';
        text.inputEl.addEventListener('blur', () => void this.plugin.applyIndexIgnoreRules());
      });

    // ---------- Page properties editor ----------
    new Setting(containerEl)
      .setName('页面属性编辑器')
      .setDesc(
        '页面属性块（文件开头的 key:: value 行，或 frontmatter）在块编辑器里如何编辑。"原生（Obsidian 属性）"会挂载 Obsidian 自带的属性界面，' +
          '带有它的属性类型控件和你已安装的属性插件。无论选哪种，文件格式都不会变。',
      )
      .addDropdown((d) =>
        d
          .addOptions({ logseq: 'Logseq（key:: value 文本）', native: '原生（Obsidian 属性）' })
          .setValue(this.plugin.settings.pagePropsEditor)
          .onChange(async (v) => {
            this.plugin.settings.pagePropsEditor = v as PagePropsEditor;
            await this.plugin.saveSettings();
            if (v === 'native') void this.plugin.resolveNativePropsCtor();
          }),
      );

    // ---------- Heading numbers (SiYuan editor.headingNumber, batch 24) ----------
    new Setting(containerEl)
      .setName('标题编号')
      .setDesc('在块编辑器里给标题块显示层级编号（1.1、一、（一）…）。编号只是显示装饰，不会写进文件。')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.headingNumberEnabled).onChange(async (v) => {
          this.plugin.settings.headingNumberEnabled = v;
          await this.plugin.saveSettings();
          this.display();
        }),
      );

    if (this.plugin.settings.headingNumberEnabled) {
      new Setting(containerEl)
        .setName('编号格式')
        .setDesc('思源同款九种格式。')
        .addDropdown((d) =>
          d
            .addOptions({
              'decimal-hierarchical': '1.2 / 1.2.1（层级）',
              'decimal-parenthesized': '1）2）3）',
              'chinese-document': '一、（一）1.（1）① A.（中文文档）',
              'upper-alpha-hierarchical': 'A.B / A.B.C',
              'lower-alpha-hierarchical': 'a.b / a.b.c',
              'upper-roman-hierarchical': 'I.II / I.II.III',
              'lower-roman-hierarchical': 'i.ii / i.ii.iii',
              'upper-greek-hierarchical': 'Α.Β / Α.Β.Γ',
              'lower-greek-hierarchical': 'α.β / α.β.γ',
            })
            .setValue(this.plugin.settings.headingNumberFormat)
            .onChange(async (v) => {
              this.plugin.settings.headingNumberFormat = v;
              await this.plugin.saveSettings();
            }),
        );
    }

  }

  private renderMarketSection(containerEl: HTMLElement): void {

    new Setting(containerEl)
      .setName('扩展市场')
      .setDesc('从 Open VSX / VSCode Marketplace 搜索并安装 VSCode 扩展（TextMate 语法等），供块编辑器消费。')
      .addButton((b) => b.setButtonText('打开扩展市场').onClick(() => new ExtensionMarketModal(this.plugin).open()));

    // 代码配色主题偏好（'' 自动 / '__none__' 内置配色 / Monaco 主题名）
    new Setting(containerEl)
      .setName('代码配色主题')
      .setDesc('应用已安装扩展的颜色主题到代码编辑器；未装或指定主题不可用时回退内置 Obsidian 配色。')
      .addDropdown((d) => {
        const themes = getLoadedThemes();
        const options: Record<string, string> = { '': '自动（扩展主题优先）', __none__: '内置 Obsidian 配色' };
        for (const t of themes) options[t.name] = `${t.label}（${t.base === 'vs' ? '亮' : '暗'}）`;
        // 偏好指向的主题当前未加载（扩展被禁用等）也列出，避免显示成值本身
        if (this.plugin.settings.codeThemePref && !(this.plugin.settings.codeThemePref in options)) {
          options[this.plugin.settings.codeThemePref] = this.plugin.settings.codeThemePref;
        }
        d.addOptions(options).setValue(this.plugin.settings.codeThemePref).onChange(async (v) => {
          this.plugin.settings.codeThemePref = v;
          await this.plugin.saveSettings();
          applyCodeThemePreference(v);
        });
      });

    // 文件图标主题偏好（'' 自动 / '__none__' 不使用 / 扩展 id）
    new Setting(containerEl)
      .setName('文件图标主题')
      .setDesc('应用已安装扩展的图标主题到外部挂载面板；未装时用默认图标。')
      .addDropdown((d) => {
        const themes = getLoadedIconThemes();
        const options: Record<string, string> = { '': '自动（第一个已装主题）', __none__: '不使用扩展图标主题' };
        for (const t of themes) options[t.extensionId] = t.label;
        if (this.plugin.settings.iconThemePref && !(this.plugin.settings.iconThemePref in options)) {
          options[this.plugin.settings.iconThemePref] = this.plugin.settings.iconThemePref;
        }
        d.addOptions(options).setValue(this.plugin.settings.iconThemePref).onChange(async (v) => {
          this.plugin.settings.iconThemePref = v;
          await this.plugin.saveSettings();
          activateIconThemeByPreference(v);
        });
      });

  }

  private renderLspSection(containerEl: HTMLElement): void {

    new Setting(containerEl)
      .setName('LSP（补全/悬停/诊断）')
      .setDesc(
        '库外代码文件的补全、悬停提示与诊断。语言服务器随下面配置的 Python 环境解析代码（如 ai 环境的 numpy/torch），' +
          '切换环境后自动重启。内置 pyright（Python）开箱即用；其他语言用下方列表接入任意 --stdio 语言服务器。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.lspEnabled !== false).onChange(async (v) => {
          this.plugin.settings.lspEnabled = v;
          await this.plugin.saveSettings();
          this.plugin.rerenderExternalViews();
        }),
      );

    const lspServers = effectiveLspServers(this.plugin.settings.lspServers);
    for (const s of lspServers) {
      const covered = (this.plugin.settings.lspServers ?? []).find((u) => u.id === s.id);
      const enabledNow = s.enabled;
      const row = new Setting(containerEl)
        .setName(`${s.builtin ? '内置 ' : ''}${s.id}${enabledNow ? '' : '（已停用）'}`)
        .setDesc(`${s.languages.join(', ')} → ${s.launch === 'node' ? `node ${s.command}` : s.command} ${s.args.join(' ')}`.trim());
      row.addToggle((t) =>
        t.setValue(enabledNow).onChange(async (v) => {
          if (s.builtin) {
            // 内置 pyright 的开关存在用户覆盖条目里，升级不丢
            const list = this.plugin.settings.lspServers ?? [];
            const i = list.findIndex((u) => u.id === s.id);
            if (i >= 0) list[i] = { ...list[i], enabled: v };
            else list.push({ id: s.id, languages: [...s.languages], launch: s.launch, command: s.command, args: [...s.args], enabled: v });
            this.plugin.settings.lspServers = list;
          } else {
            s.enabled = v;
          }
          await this.plugin.saveSettings();
          this.plugin.rerenderExternalViews();
          this.display();
        }),
      );
      if (!s.builtin) {
        row
          .addExtraButton((b) =>
            b.setIcon('settings').setTooltip('编辑').onClick(() => {
              new LspServerEditModal(this.plugin.app, s, async (next: LspServerSpec) => {
                const list = this.plugin.settings.lspServers ?? [];
                const i = list.findIndex((u) => u.id === covered?.id);
                if (i >= 0) list[i] = next;
                else list.push(next);
                this.plugin.settings.lspServers = list;
                await this.plugin.saveSettings();
                this.plugin.rerenderExternalViews();
                this.display();
              }).open();
            }),
          )
          .addExtraButton((b) =>
            b.setIcon('trash').setTooltip('删除').onClick(async () => {
              this.plugin.settings.lspServers = (this.plugin.settings.lspServers ?? []).filter((u) => u.id !== s.id);
              await this.plugin.saveSettings();
              this.plugin.rerenderExternalViews();
              this.display();
            }),
          );
      }
    }

    new Setting(containerEl).setName('添加').addButton((b) =>
      b
        .setButtonText('添加语言服务器')
        .onClick(() => {
          new LspServerEditModal(this.plugin.app, null, async (next: LspServerSpec) => {
            const list = this.plugin.settings.lspServers ?? [];
            list.push(next);
            this.plugin.settings.lspServers = list;
            await this.plugin.saveSettings();
            this.plugin.rerenderExternalViews();
            this.display();
          }).open();
        }),
    );

  }

  private renderHotkeysSection(containerEl: HTMLElement): void {

    new Setting(containerEl)
      .setName('Logseq 快捷键')
      .setDesc(
        '下面这些 Logseq 专属快捷键的总开关。"全部"保留 Logseq 的默认绑定；"无"把它们全部交还给 Obsidian/CodeMirror，' +
          '块编辑器就像纯文本编辑器一样工作。之后可以再逐组单独开启。本项只影响块编辑器——原生 Obsidian 编辑器始终使用 Obsidian 的快捷键。',
      )
      .addDropdown((d) =>
        d
          .addOptions({
            all: '全部分组（Logseq 默认）',
            none: '无（使用 Obsidian 快捷键）',
            custom: '自定义——在下面逐组选择',
          })
          .setValue(this.shortcutPresetValue())
          .onChange(async (v) => {
            if (v === 'custom') return; // driven by the per-group toggles
            const value = v === 'all';
            for (const k of Object.keys(this.plugin.settings.shortcuts) as (keyof ShortcutOverrides)[]) {
              this.plugin.settings.shortcuts[k] = value;
            }
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text: '每一组都是独立的。关闭其中一组，只把这些键交还给 Obsidian，其余保持不变。',
    });

    for (const key of Object.keys(SHORTCUT_GROUP_LABELS) as (keyof ShortcutOverrides)[]) {
      new Setting(containerEl)
        .setName(SHORTCUT_GROUP_LABELS[key])
        .setClass('lgp-shortcut-group')
        .addToggle((t) =>
          t.setValue(this.plugin.settings.shortcuts[key]).onChange(async (v) => {
            this.plugin.settings.shortcuts[key] = v;
            await this.plugin.saveSettings();
            // Re-render so the master dropdown flips to "Custom".
            this.display();
          }),
        );
    }

    // ---------- Outline guide line ----------
    const levelOptions = {
      '1': '1 级',
      '2': '2 级',
      '3': '3 级',
      '4': '4 级',
      '5': '5 级',
      '0': '全部层级',
    };

    new Setting(containerEl)
      .setName('任意块折叠')
      .setDesc(
        '在正文超过一行的块上显示折叠箭头——标题、代码围栏、表格、引用、图片和多行段落——而不只是带子块的列表项。' +
          '点击折叠为一行摘要；Alt+点击直接折叠成类型标签。折叠状态会像列表块那样，以 `collapsed::` 属性的形式存进你的 Markdown。',
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.foldEnabled !== false)
          .onChange(async (v) => {
            this.plugin.settings.foldEnabled = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          }),
      );
    new Setting(containerEl)
      .setName('[TOC] 标记渲染目录')
      .setDesc(
        '块文本为 [TOC] 时渲染为可点击的标题目录（收集全文档的标题块，点击跳转到对应块）。关掉则按字面文本显示。',
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.tocEnabled !== false)
          .onChange(async (v) => {
            this.plugin.settings.tocEnabled = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          }),
      );
    new Setting(containerEl)
      .setName('双链提示权重')
      .setDesc(
        '逐行一条:权重:正则——路径命中正则的候选加该权重,越大越靠前。例:10:^Important/ 或 5:项目',
      )
      .addTextArea((text) => {
        const rules = this.plugin.settings.linkWeightPatterns ?? [];
        text
          .setPlaceholder('10:^Important/')
          .setValue(rules.join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.linkWeightPatterns = value
              .split('\n')
              .map((p) => p.trim())
              .filter((p) => p !== '');
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 4;
        text.inputEl.style.width = '100%';
      });

    new Setting(containerEl)
      .setName('第三方补全（Various Complements 等）')
      .setDesc(
        '块编辑器里打字时把按键转交给 Obsidian 的 editorSuggest 管线，让 Various Complements 等基于 EditorSuggest 的' +
          '补全插件在块编辑器里原生生效——触发条件、词库、弹层行为全部由那些插件自己的设置管理。' +
          '关掉即恢复「块编辑器不接第三方补全」的行为。',
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.thirdPartySuggestsEnabled !== false)
          .onChange(async (v) => {
            this.plugin.settings.thirdPartySuggestsEnabled = v;
            await this.plugin.saveSettings();
          }),
      );

    // ---- 虚拟链接（fakelink/Virtual Linker 并入,2026-11-19） ----
    new Setting(containerEl)
      .setName('虚拟链接（fakelink 并入）')
      .setDesc(
        '正文里出现其他笔记的标题、别名或标题头时，动态渲染成可点击的链接——不写回 Markdown 文件。' +
          '点击打开目标（标题头条目跳到对应标题），右键可转换为真实链接或排除该词。' +
          '词库来自 metadataCache（文件改名/元数据变更后自动重建）。',
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.virtualLinksEnabled !== false)
          .onChange(async (v) => {
            this.plugin.settings.virtualLinksEnabled = v;
            await this.plugin.saveSettings();
            this.plugin.scheduleVirtualLinkRebuild();
            this.plugin.refreshAllViews();
          }),
      );

    new Setting(containerEl)
      .setName('虚拟链接收录别名与标题头')
      .setDesc('别名 = frontmatter aliases；标题头 = 目标笔记内的各级标题（剥「1.」「三、」等编号后也参与匹配），点击跳到对应标题。')
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.virtualLinksIncludeAliases !== false)
          .onChange(async (v) => {
            this.plugin.settings.virtualLinksIncludeAliases = v;
            await this.plugin.saveSettings();
            this.plugin.scheduleVirtualLinkRebuild();
            this.plugin.refreshAllViews();
          }),
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.virtualLinksIncludeHeaders !== false)
          .setTooltip('收录标题头')
          .onChange(async (v) => {
            this.plugin.settings.virtualLinksIncludeHeaders = v;
            await this.plugin.saveSettings();
            this.plugin.scheduleVirtualLinkRebuild();
            this.plugin.refreshAllViews();
          }),
      );

    new Setting(containerEl)
      .setName('虚拟链接排除词')
      .setDesc('每行一个（也支持逗号分隔），大小写不敏。右键虚拟链接 → 「排除该词」会写到这里。')
      .addTextArea((t) =>
        t
          .setValue(this.plugin.settings.virtualLinksExcludedKeywords ?? '')
          .onChange(async (v) => {
            this.plugin.settings.virtualLinksExcludedKeywords = v;
            await this.plugin.saveSettings();
            this.plugin.scheduleVirtualLinkRebuild();
            this.plugin.refreshAllViews();
          }),
      );

    new Setting(containerEl)
      .setName('虚拟链接排除目录')
      .setDesc('每行一个库内路径前缀；这些目录下的笔记不作为虚拟链接目标。')
      .addTextArea((t) =>
        t
          .setValue(this.plugin.settings.virtualLinksExcludedDirectories ?? '')
          .onChange(async (v) => {
            this.plugin.settings.virtualLinksExcludedDirectories = v;
            await this.plugin.saveSettings();
            this.plugin.scheduleVirtualLinkRebuild();
            this.plugin.refreshAllViews();
          }),
      );

    new Setting(containerEl)
      .setName('虚拟链接部分匹配')
      .setDesc(
        '默认仅整词命中（CJK 文字恒为子串匹配，不受这些开关影响）。' +
          '「前缀」允许词首部分命中（如 Ant 命中 Ants），「后缀」允许词尾部分命中，「任意片段」允许词中子串（误报最多）。',
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.virtualLinksMatchBeginningOfWords === true)
          .setTooltip('前缀匹配')
          .onChange(async (v) => {
            this.plugin.settings.virtualLinksMatchBeginningOfWords = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          }),
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.virtualLinksMatchEndOfWords === true)
          .setTooltip('后缀匹配')
          .onChange(async (v) => {
            this.plugin.settings.virtualLinksMatchEndOfWords = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          }),
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.virtualLinksMatchAnyPartsOfWords === true)
          .setTooltip('任意片段')
          .onChange(async (v) => {
            this.plugin.settings.virtualLinksMatchAnyPartsOfWords = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          }),
      );

    // ---- VC 式词补全（Various Complements 原生吸收,2026-11-19） ----
    new Setting(containerEl)
      .setName('词补全（Various Complements 并入）')
      .setDesc(
        '块编辑器里打字时按前缀补词：候选来自当前页面词频、全库标题/别名（与虚拟链接同一索引）、' +
          '下方自定义词典，以及 `:` 触发的 emoji 补全。默认前缀 ≥2 字符触发；行内代码/链接内不触发。',
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.wordCompleteEnabled !== false)
          .onChange(async (v) => {
            this.plugin.settings.wordCompleteEnabled = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('词补全触发长度与上限')
      .setDesc('前缀最短字符数（最小 2）与候选上限。')
      .addText((t) =>
        t
          .setValue(String(this.plugin.settings.wordCompleteMinChars ?? 2))
          .onChange(async (v) => {
            this.plugin.settings.wordCompleteMinChars = Math.max(2, parseInt(v, 10) || 2);
            await this.plugin.saveSettings();
          }),
      )
      .addText((t) =>
        t
          .setValue(String(this.plugin.settings.wordCompleteMaxSuggestions ?? 8))
          .onChange(async (v) => {
            this.plugin.settings.wordCompleteMaxSuggestions = Math.max(1, parseInt(v, 10) || 8);
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('词补全自定义词典')
      .setDesc('库内相对路径的文本文件（如 .obsidian/my-dict.txt），每行一词，可 `词<TAB>说明`；# 开头的行是注释。文件改动自动重读。')
      .addText((t) =>
        t
          .setValue(this.plugin.settings.wordCompleteDictionaryPath ?? '')
          .setPlaceholder('.obsidian/my-dict.txt')
          .onChange(async (v) => {
            this.plugin.settings.wordCompleteDictionaryPath = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('文末添加块')
      .setDesc(
        '大纲最后一块下方那条可点击的空白提示行——鼠标移过去会浮现一条横线和一个加号（与思源文档底部一致），' +
          '点击就在末尾追加新块并聚焦。关掉它，页面滚到底就是最后一块，不再多一行占位；' +
          '在最后一块里按 Enter 仍然照常分裂出新块，所以只是少了这个视觉入口，不影响接着写。',
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.addBlockAffordance !== false)
          .onChange(async (v) => {
            this.plugin.settings.addBlockAffordance = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
            // 外部视图(壳/code/外部段)不归 refreshAllViews 管——一并重渲染,
            // 让开关立即作用于已打开的外部文件。
            this.plugin.rerenderExternalViews();
            // 下一项（装饰开关）只在总开关开启时渲染——切换后重建设置页，
            // 让它跟着出现/消失（同「接管 Markdown」的做法）。
            this.display();
          }),
      );

    if (this.plugin.settings.addBlockAffordance !== false) {
      new Setting(containerEl)
        .setName('文末加号与横线')
        .setDesc(
          '上面那条文末空白行里的提示装饰——鼠标移过去浮现的一条横线和一个加号。' +
            '关掉后空白行保留，仍可点击在文末追加新块并聚焦，只是不再显示装饰。',
        )
        .addToggle((t) =>
          t
            .setValue(this.plugin.settings.addBlockMarks !== false)
            .onChange(async (v) => {
              this.plugin.settings.addBlockMarks = v;
              await this.plugin.saveSettings();
              this.plugin.refreshAllViews();
              // 同总开关:外部视图立即生效
              this.plugin.rerenderExternalViews();
            }),
        );
    }

    new Setting(containerEl)
      .setName('隐藏的块属性')
      .setDesc(
        '以逗号分隔的属性名，它们仍保留在你的 Markdown 里，但不渲染成 `key:: value` 行。隐藏只是显示层面的：' +
          '属性照样会被解析、照样参与查询索引，也照样能在块属性菜单里编辑。`collapsed` 默认隐藏，以免折叠标记弄乱视图。',
      )
      .addText((t) =>
        t
          .setPlaceholder('collapsed')
          .setValue(this.plugin.settings.hiddenProps ?? '')
          .onChange(async (v) => {
            this.plugin.settings.hiddenProps = v;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          }),
      );

    new Setting(containerEl)
      .setName('竖线折叠深度')
      .setDesc(
        '点击竖直参考线会折叠它里面的内容：一级块仍以折叠行的形式可见，其下的一切都隐藏起来。' +
          '这一项决定有多少层级承载折叠状态（直接子块算第 1 级）；更深的层级在再次展开时保持折叠。"全部层级"表示第 1 级以下全部折叠。',
      )
      .addDropdown((d) =>
        d
          .addOptions(levelOptions)
          .setValue(String(this.plugin.settings.guideLineCollapseLevels))
          .onChange(async (v) => {
            this.plugin.settings.guideLineCollapseLevels = Number(v);
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('竖线展开深度')
      .setDesc(
        '点击已折叠的内容时，一次展开多少层级（直接子块算第 1 级；被点击的块本身若已折叠总会打开）。' +
          '"1 级"表示每点一次展开一步；"全部层级"表示第 1 级以下全部展开。',
      )
      .addDropdown((d) =>
        d
          .addOptions(levelOptions)
          .setValue(String(this.plugin.settings.guideLineExpandLevels))
          .onChange(async (v) => {
            this.plugin.settings.guideLineExpandLevels = Number(v);
            await this.plugin.saveSettings();
          }),
      );

  }

  private renderSafetySection(containerEl: HTMLElement): void {

    new Setting(containerEl)
      .setName('自动备份')
      .setDesc('在插件写入笔记之前，先把原文件存到 .logseq-editor/backups/（每个文件保留最近 10 份）。通过命令面板恢复。')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.backupsEnabled).onChange(async (v) => {
          this.plugin.settings.backupsEnabled = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('操作日志')
      .setDesc('把每次同步/写入操作（时间、文件、结果）记录到 .logseq-editor/log.jsonl，并通过"显示操作日志"查看。')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.opLogEnabled).onChange(async (v) => {
          this.plugin.settings.opLogEnabled = v;
          await this.plugin.saveSettings();
        }),
      );

  }

  private renderJournalSection(containerEl: HTMLElement): void {

    new Setting(containerEl)
      .setName('日记文件夹')
      .setDesc('每日笔记所在文件夹。留空则使用核心 Daily notes 插件的设置，或库根目录。')
      .addText((t) =>
        t
          .setPlaceholder('例如 journals')
          .setValue(this.plugin.settings.journalFolder)
          .onChange(async (v) => {
            this.plugin.settings.journalFolder = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('日记日期格式')
      .setDesc('可用标记：YYYY MM DD HH mm ss。留空则使用核心 Daily notes 插件的设置，或 YYYY-MM-DD。')
      .addText((t) =>
        t
          .setPlaceholder('YYYY-MM-DD')
          .setValue(this.plugin.settings.journalFormat)
          .onChange(async (v) => {
            this.plugin.settings.journalFormat = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('日记模板')
      .setDesc('新建日记文件时写入的文本（Markdown，支持 Logseq 块语法）。')
      .addTextArea((t) => {
        t.setValue(this.plugin.settings.journalTemplate).onChange(async (v) => {
          this.plugin.settings.journalTemplate = v;
          await this.plugin.saveSettings();
        });
        t.inputEl.rows = 4;
        t.inputEl.cols = 40;
      });

  }

  private renderMountsSection(containerEl: HTMLElement): void {
    // 2026-10-27 模块拆分:挂载/查看器/打开方式各节迁 virtual-tree 模块的设置页;
    // 这里留下的是渲染在本模块视图上的开关——代码块预热、注释区混合、
    // 库外提示栏与底部引用区的默认折叠。

    new Setting(containerEl)
      .setName('默认以只读模式打开文件')
      .setDesc(
        '开启（默认）：笔记与代码文件打开即锁定，不能输入，先点工具栏「只读」按钮解锁。' +
          '工具栏只在手机端显示；电脑上用命令面板的「切换只读/编辑」或标签页 ⋮ 菜单解锁。' +
          '关闭：打开即可编辑，与以前一致。切换只读只对当前标签生效，重开文件回到本设置的默认值。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.defaultReadOnly !== false).onChange(async (v) => {
          this.plugin.settings.defaultReadOnly = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('启动时预建代码块编辑器')
      .setDesc(
        '文档里的代码块共用一个 Monaco 编辑器实例（聚焦时搬进来、提交后搬回池里，' +
          '不销毁），但第一次使用前实例还不存在——那一次创建是插件里最贵的一步，' +
          '表现为「第一次点进代码块要顿一下」。开启后 Obsidian 启动完成就把实例建好，' +
          '第一次点进代码块也就是搬一下 DOM。代价是启动阶段多占一份内存。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.codeBlockPrewarm === true).onChange(async (v) => {
          this.plugin.settings.codeBlockPrewarm = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('代码文件注释用 MD 编辑器编辑（可选）')
      .setDesc(
        '默认关闭：代码文件整台是一个 Monaco 纯代码编辑器，注释即语法高亮。' +
          '开启后，注释区（连续的整行注释，以及 /* */ 与 """ 块注释、docstring）' +
          '以 Logseq 块编辑器呈现，嵌在代码行的对应位置：可编辑、按 Markdown 渲染、' +
          '可写 [[双链]]；代码区仍由 Monaco 编辑，未编辑时保存完全无损。' +
          '单个文件可在视图头部按钮临时切换到另一种呈现。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.externalCodeHybrid === true).onChange(async (v) => {
          this.plugin.settings.externalCodeHybrid = v;
          await this.plugin.saveSettings();
          this.plugin.rerenderExternalViews();
        }),
      );

    new Setting(containerEl)
      .setName('显示文件顶部提示栏')
      .setDesc(
        '在库内/库外文件顶部显示提示栏（文件名、相对路径、「库内/库外」标记与保存按钮）。' +
          '默认关闭，提示栏完全不显示、内容区更高；文件仍按原有的自动保存节奏写回，' +
          '随时可按 Ctrl+S（手机端工具栏「保存」）手动保存。想看它可手动开启。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.externalBanner === true).onChange(async (v) => {
          this.plugin.settings.externalBanner = v;
          await this.plugin.saveSettings();
          this.plugin.rerenderExternalViews();
        }),
      );

    new Setting(containerEl)
      .setName('链接引用默认折叠（Linked references）')
      .setDesc(
        '打开文件时，底部的 Linked references 默认收起，只留标题栏；点标题栏展开（并执行查询）。' +
          '关闭则默认展开。折叠只是当前会话的显示状态，不会写进文件。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.refsLinkedDefaultCollapsed === true).onChange(async (v) => {
          this.plugin.settings.refsLinkedDefaultCollapsed = v;
          await this.plugin.saveSettings();
          // 丢掉会话里的折叠记忆，让新默认值作用到所有已打开的编辑器
          // （库内视图 + 库外 shell 托管的那个）。
          resetReferencesCollapse(this.plugin);
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BLOCK_EDITOR)) {
            (leaf.view as BlockEditorView | null)?.refreshReferences?.();
          }
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXTERNAL_BLOCK)) {
            (leaf.view as { blockEditor?: BlockEditorView | null } | null)?.blockEditor?.refreshReferences?.();
          }
        }),
      );

    new Setting(containerEl)
      .setName('未链接引用默认折叠（Unlinked references）')
      .setDesc(
        '打开文件时，底部的 Unlinked references 默认收起，只留标题栏；点标题栏展开（并执行查询）。' +
          '关闭则默认展开。与上面的 Linked references 开关互相独立。' +
          '注意：未链接引用需要在整个库的文本里查找提及，库越大展开越慢，因此默认收起。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.refsUnlinkedDefaultCollapsed === true).onChange(async (v) => {
          this.plugin.settings.refsUnlinkedDefaultCollapsed = v;
          await this.plugin.saveSettings();
          resetReferencesCollapse(this.plugin);
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BLOCK_EDITOR)) {
            (leaf.view as BlockEditorView | null)?.refreshReferences?.();
          }
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXTERNAL_BLOCK)) {
            (leaf.view as { blockEditor?: BlockEditorView | null } | null)?.blockEditor?.refreshReferences?.();
          }
        }),
      );

    new Setting(containerEl)
      .setName('底部链接引用区')
      .setDesc(
        '页面底部的 Linked references / Unlinked references 区总开关，默认关闭：' +
          '底部更干净，也省掉展开查询的开销。需要时用命令面板的' +
          '「Open the linked/unlinked references panel」打开侧栏面板；' +
          '想让区重新出现在每篇笔记底部可手动开启本开关。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.pageReferencesEnabled === true).onChange(async (v) => {
          this.plugin.settings.pageReferencesEnabled = v;
          await this.plugin.saveSettings();
          resetReferencesCollapse(this.plugin);
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BLOCK_EDITOR)) {
            (leaf.view as BlockEditorView | null)?.refreshReferences?.();
          }
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXTERNAL_BLOCK)) {
            (leaf.view as { blockEditor?: BlockEditorView | null } | null)?.blockEditor?.refreshReferences?.();
          }
        }),
      );


    new Setting(containerEl)
      .setName('后台预热未链接引用索引')
      .setDesc(
        '布局就绪后，在后台把未链接引用的查询索引提前建好，这样第一次展开该区也不用多等。' +
          '预热按 8 毫秒分片让出主线程，开着不影响操作；代价是十几 MB 常驻内存。' +
          '关掉则回到「第一次展开时才建」，那一次在主库约 0.5 秒，之后每次查询仍是十几毫秒。',
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.unlinkedScanPrewarm !== false).onChange(async (v) => {
          this.plugin.settings.unlinkedScanPrewarm = v;
          await this.plugin.saveSettings();
          // 打开时立刻补做一次（原来为了省内存而没建的，现在建）。
          if (v) void this.plugin.blockIndex?.prewarmSignatures();
        }),
      );

  }

  private renderViewersSection(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName('文件内容搜索')
      .setDesc(
        '跨整个库搜索文件内容：支持正则表达式、区分大小写、全词匹配，可按文件夹与扩展名过滤，' +
          '结果带上下文并可直接跳转到对应行。',
      )
      .addButton((b) =>
        b
          .setButtonText('打开面板')
          .setCta()
          .onClick(() => void this.plugin.activatePanel(VIEW_TYPE_CONTENT_SEARCH)),
      );

    const cs = this.plugin.settings.contentSearch;
    new Setting(containerEl)
      .setName('搜索：默认扩展名')
      .setDesc('逗号分隔，点号可省略。留空则回退到一组常用文本扩展名。')
      .addText((t) =>
        t.setValue(cs.extensions).onChange(async (v) => {
          this.plugin.settings.contentSearch = { ...cs, extensions: v };
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('搜索：单文件大小上限（KB）')
      .setDesc('超过此大小的文件不参与搜索，避免大文件拖慢整库扫描。')
      .addText((t) =>
        t.setValue(String(cs.maxFileKB)).onChange(async (v) => {
          const n = Number(v);
          this.plugin.settings.contentSearch = {
            ...cs,
            maxFileKB: Number.isFinite(n) && n >= 1 ? Math.min(n, 10240) : 1024,
          };
          await this.plugin.saveSettings();
        }),
      );

    // 库外内容倒排索引开关(2026-11-19 round2):关 = 清空 ext_fts(实测省
    // ~300MB——代码文本 trigram 放大 9×),内容搜索回落按需读盘扫描。
    new Setting(containerEl)
      .setName('搜索：库外文件内容索引（FTS）')
      .setDesc(
        '挂载的库外文件（代码仓等）内容建全文倒排索引：搜索毫秒级，但盘上索引体积约为文本的 9 倍' +
          '（实测 ~30MB 文本占 ~300MB）。关掉 = 立即清空该索引并改用按需读盘扫描' +
          '（~30MB 文本单次搜索 ≈ 百毫秒级）。默认开。',
      )
      .addToggle((t) =>
        t.setValue(cs.extFtsEnabled !== false).onChange(async (v) => {
          this.plugin.settings.contentSearch = { ...cs, extFtsEnabled: v };
          await this.plugin.saveSettings();
          const d = this.plugin.daemonIndex as unknown as { pushRuntimeConfig?: () => Promise<void> } | null;
          if (d?.pushRuntimeConfig) {
            await d.pushRuntimeConfig();
            new Notice(v ? '库外内容索引已重建' : '库外内容索引已清空（搜索改按需扫描）');
          }
        }),
      );

  }

  private renderTemplatesSection(containerEl: HTMLElement): void {

    new Setting(containerEl)
      .setName('自定义模板变量')
      .setDesc('每行一个 "名称 = 值"。可在任意块中用 <% 名称 %> 引用。内置变量：today、yesterday、tomorrow、now、time、current page。')
      .addTextArea((t) => {
        t.setValue(this.plugin.settings.customTemplateVars).onChange(async (v) => {
          this.plugin.settings.customTemplateVars = v;
          await this.plugin.saveSettings();
        });
        t.inputEl.rows = 4;
        t.inputEl.cols = 40;
      });

  }

  private renderSqliteSection(containerEl: HTMLElement): void {
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text:
        '从 Markdown 派生出的可重建数据库。Markdown 始终是唯一真值——' +
        '数据库绝不回写笔记，「重建」也完全从文件重新推导。',
    });

    new Setting(containerEl)
      .setName('启用 SQLite 索引')
      .setDesc('维护一个可查询的数据库，收录块、标签、链接、属性和块引用。')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.sqliteIndexEnabled).onChange(async (v) => {
          this.plugin.settings.sqliteIndexEnabled = v;
          await this.plugin.saveSettings();
          this.plugin.applySqliteSettings();
          this.display();
        }),
      );

    if (this.plugin.settings.sqliteIndexEnabled) {
      new Setting(containerEl)
        .setName('索引文件位置')
        .setDesc(
          '数据库快照的存放目录。留空 = 跟随插件总设置「库外存储根目录」下的 <库名>\\unified-index（默认 E:\\HOME\\Runtime\\<库名>\\unified-index）；' +
            '填写绝对路径作为覆盖根，实际存到 <路径>\\<库名>\\unified-index。' +
            '改动后立即用新位置重开索引；与磁盘上的旧快照不迁移——删掉旧文件即可。',
        )
        .addText((t) => {
          t.setPlaceholder('留空 = 总设置库外存储根目录\\<库名>\\unified-index');
          t.setValue(this.plugin.settings.sqliteDbDir);
          t.onChange(async (v) => {
            this.plugin.settings.sqliteDbDir = v.trim();
            await this.plugin.saveSettings();
            this.plugin.restartSqliteIndex();
          });
        });

      new Setting(containerEl)
        .setName('在磁盘保留快照')
        .setDesc('把数据库保存到会话之间，让重启只重新索引变化的部分。')
        .addToggle((t) =>
          t.setValue(this.plugin.settings.sqlitePersist).onChange(async (v) => {
            this.plugin.settings.sqlitePersist = v;
            await this.plugin.saveSettings();
          }),
        );

      new Setting(containerEl)
        .setName('文件变化时同步')
        .setDesc('文件一被编辑、新建、重命名或删除就重新索引——包括其他应用造成的改动。')
        .addToggle((t) =>
          t.setValue(this.plugin.settings.sqliteAutoSync).onChange(async (v) => {
            this.plugin.settings.sqliteAutoSync = v;
            await this.plugin.saveSettings();
          }),
        );

      new Setting(containerEl)
        .setName('惰性索引')
        .setDesc(
          '默认开启：启动不再全库扫描，只把 Markdown 排进低优先级队列分批补索引；' +
            '打开文件、虚拟文档树右键「索引当前文件/文件夹」会立即插队。' +
            '大库（数万文件）建议保持开启；面板在「运行情况 → 索引管理」。',
        )
        .addToggle((t) =>
          t.setValue(this.plugin.settings.lazyIndexEnabled).onChange(async (v) => {
            await this.plugin.setLazyIndexEnabled(v);
            this.display();
          }),
        );

      new Setting(containerEl)
        .setName('惰性索引每批文件数')
        .setDesc('每批 upsert 到内核的文件数；越大越快，越小越不抢磁盘。范围 10–500。')
        .addSlider((s) =>
          s
            .setLimits(10, 200, 10)
            .setValue(this.plugin.settings.lazyIndexBatchSize)
            .onChange(async (v) => {
              this.plugin.settings.lazyIndexBatchSize = v;
              await this.plugin.saveSettings();
            }),
        );

      new Setting(containerEl)
        .setName('常驻内核')
        .setDesc(
          '索引守护进程脱离 Obsidian 常驻（独立进程，重开秒连、崩溃不丢索引态）。' +
            '关闭后退出 Obsidian 时一并停掉。内核空闲 10 分钟无客户端会自动退出。',
        )
        .addToggle((t) =>
          t.setValue(this.plugin.settings.kernelResident !== false).onChange(async (v) => {
            this.plugin.settings.kernelResident = v;
            await this.plugin.saveSettings();
          }),
        );

      new Setting(containerEl)
        .setName('内核托盘')
        .setDesc(
          '系统托盘图标：打开 Obsidian / 增量索引 / 退出内核 / 退出内核并退出 Obsidian。' +
            '开启后空闲自退关闭（托盘即常驻语义）。切换后自动重启索引内核。',
        )
        .addToggle((t) =>
          t.setValue(this.plugin.settings.kernelTray === true).onChange(async (v) => {
            this.plugin.settings.kernelTray = v;
            await this.plugin.saveSettings();
            this.plugin.restartSqliteIndex();
          }),
        );

      const d = this.plugin.daemonIndex;
      const detail = d
        ? '索引内核运行中（tine-kernel.exe，库文件在 unified-index）。'
        : '索引内核未运行——daemon-only 模式下没有索引（反链/标签/搜索不可用）。';
      const actions = new Setting(containerEl).setName('索引内核').setDesc(detail);
      actions.addButton((b) =>
        b.setButtonText('同步').onClick(async () => {
          if (!this.plugin.daemonIndex) return;
          await this.plugin.daemonIndex.sync();
          new Notice('已触发守护进程增量同步');
        }),
      );
      actions.addButton((b) =>
        b.setButtonText('重建').onClick(async () => {
          if (!this.plugin.daemonIndex) return;
          await this.plugin.daemonIndex.rebuild();
          new Notice('已触发守护进程全量重建');
        }),
      );
      // 碎片回收(2026-11-19):主库索引实测 freelist 237MB——长期 delete+insert
      // churn 的页碎片,VACUUM 回收;1.6GB 库约 1-2 分钟(超时放宽 10 分钟)。
      actions.addButton((b) =>
        b.setButtonText('碎片回收').onClick(async () => {
          const d = this.plugin.daemonIndex as unknown as { vacuum?: () => Promise<{ ms: number } | null> };
          if (!d?.vacuum) return;
          new Notice('索引碎片回收中(可能需要 1-2 分钟,期间索引写暂停)…');
          const r = await d.vacuum();
          new Notice(r ? `索引碎片回收完成(${(r.ms / 1000).toFixed(0)} 秒)` : '碎片回收失败(守护进程未运行或正忙)');
        }),
      );
      // 狂暴模式(用户指定,2026-10-25):尽可能多占资源跑索引,进度在
      // 可更新 Notice 里(狂暴重建: 123/456 (27%))。与命令面板同一条
      // runTurbo 路径(daemon 并发池 os.cpus()*2 + synchronous=OFF)。
      actions.addButton((b) =>
        b.setButtonText('狂暴重建').onClick(async () => {
          if (!this.plugin.daemonIndex) return;
          void this.plugin.runTurbo('rebuild');
        }),
      );
      actions.addButton((b) =>
        b.setButtonText('狂暴增量').onClick(async () => {
          if (!this.plugin.daemonIndex) return;
          void this.plugin.runTurbo('sync');
        }),
      );
      actions.addButton((b) =>
        b.setButtonText('停用内核').onClick(async () => {
          if (!this.plugin.daemonIndex) return;
          await this.plugin.daemonIndex.stopKernel();
          this.plugin.daemonIndex = null;
          new Notice('索引内核已停用（daemon-only 模式下索引不可用）');
          this.display();
        }),
      );
    }

  }

  private renderCodeRunSection(containerEl: HTMLElement): void {
    containerEl.createEl('p', {
      text: '代码块与代码文件的 ▶ 运行使用这里选中的 Python 环境（conda / venv / 系统）。切换后对下一次运行生效。',
      cls: 'setting-item-description',
    });

    const envs = this.plugin.discoveredPythonEnvs();
    const envSetting = new Setting(containerEl)
      .setName('Python 环境')
      .setDesc(this.plugin.activePythonEnvLabel())
      .addDropdown((d) => {
        d.addOption('', '自动探测（PATH → py.exe → Program Files）');
        for (const e of envs) {
          d.addOption(e.id, `${e.name}${e.version ? ' · ' + e.version : ''}`);
        }
        d.setValue(this.plugin.settings.pythonEnvId);
        d.onChange(async (v) => {
          this.plugin.settings.pythonEnvId = v;
          await this.plugin.saveSettings();
          await this.plugin.applyPythonEnv();
          // 就地刷新描述,不重建整页(整页 this.display() 会把设置页滚回顶部)
          envSetting.setDesc(this.plugin.activePythonEnvLabel());
        });
      })
      .addExtraButton((b) =>
        b
          .setIcon('refresh-cw')
          .setTooltip('重新扫描环境')
          .onClick(async () => {
            await this.plugin.refreshPythonEnvs();
            const st = this.containerEl.scrollTop;
            this.display();
            this.containerEl.scrollTop = st;
            new Notice(`已扫描到 ${this.plugin.discoveredPythonEnvs().length} 个 Python 环境`);
          }),
      );

    new Setting(containerEl)
      .setName('自定义解释器路径')
      .setDesc('留空使用上面的下拉选择。填了就优先用它（例如 D:\programs\anaconda3\envs\ai\python.exe）')
      .addText((t) =>
        t
          .setPlaceholder('例如 D:\programs\anaconda3\envs\ai\python.exe')
          .setValue(this.plugin.settings.pythonEnvCustomPath)
          .onChange(async (v) => {
            this.plugin.settings.pythonEnvCustomPath = v.trim();
            await this.plugin.saveSettings();
            this.plugin.applyPythonEnv();
          }),
      );

  }

}

