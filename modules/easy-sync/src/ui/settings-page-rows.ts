/**
 * 设置页（1.13+ 声明式页面）行实现。
 *
 * 每个函数把一行设置装配到一个宿主 `Setting` 上，供 `settings-tab.ts` 的
 * 声明式页面调用；写入一律走现役 plugin API，文案一律复用现役 i18n 键。
 * 本模块是设置页行与排除/大文件工具的单一实现（<1.13 弹框轨道已随
 * minAppVersion 1.13.4 退场，2026-11-07）。
 *
 * 宿主边界：`update()` 会重跑行渲染回调但不重建行节点（Resojot 1.13.7 实测），
 * 因此每个 applier 先把本行自己拥有的槽位复位（控件槽 `controlEl` 与自绘
 * desc 槽）再重画，保证反复重跑不重复追加。
 */
import {
  ExtraButtonComponent,
  FuzzySuggestModal,
  Notice,
  Setting,
  TFolder,
} from "obsidian";
import type { DropdownComponent, TextComponent } from "obsidian";
import type EasySyncPlugin from "../main";
import type { CommunityPluginInventoryItem } from "../sync/community-plugin-inventory";
import type { SyncPathSettings } from "../main";
import { SyncPathSettingsUpdateError } from "../sync/sync-path-settings-error";
import { isPluginSelected } from "../sync/community-plugin-sync-policy";
import { cloneCommunityPluginSyncPolicy } from "../sync/community-plugin-sync-policy";
import {
  updateAllCommunityPluginSelections,
  type CommunityPluginSelectionColumn,
} from "../sync/community-plugin-selection-update";
import {
  MAX_FILE_SIZE_PRESET_OPTIONS_MB,
  UNLIMITED_MAX_FILE_SIZE_MB,
} from "../sync/types";
import {
  isPathExcludedByFolders,
  normalizeExcludedFolders,
} from "../sync/local-scanner";
import { validatePathPatterns } from "../sync/path-pattern-filter";
import { getConfigDir, describeError } from "../obsidian-compat";
import {
  EXTERNAL_ROOT_PREFIX,
  mirrorSubpathFromAbsPath,
  normalizeSyncSlashPath,
} from "../sync/external-roots";
import { ConfirmModal, type I18nFn } from "./confirm-modal";
import { ConfigSyncModal, isPluginRowHiddenByCloudCleanup } from "./config-sync-modal";

/** 每个页面宿主自持一份的钩子（声明式页面用；弹框不经过本模块）。 */
export interface SettingsPageRowHost {
  readonly plugin: EasySyncPlugin;
  readonly t: I18nFn;
  /** 结构性变化后的宿主刷新（声明式＝`update()`）。 */
  refresh(): void;
  /** 已落盘的排除项变更（设置页在 `hide()` 统一触发计划重算）。 */
  noteExclusionChange(): void;
}

/** 幂等的自绘 desc 槽：按目标类名复用宿主节点，先清空再交给调用方重画。 */
function ensureDescSlot(setting: Setting, cls: string): HTMLElement {
  const existing = setting.descEl.querySelector<HTMLElement>(`:scope > .${cls}`);
  if (existing) {
    existing.empty();
    return existing;
  }
  return setting.descEl.createDiv({ cls });
}

/** 说明句的落点：`.setting-item-description` 文本元素（宿主形状随版本略有差异时回退到 descEl）。 */
function descTextEl(setting: Setting): HTMLElement {
  return setting.descEl.querySelector<HTMLElement>(
    ":scope > .setting-item-description",
  ) ?? setting.descEl;
}

/** 库外同步根：桌面端列表/添加表单；移动端只展示库内挂载设置。 */
export function applyExternalRootsRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  const { plugin, t } = host;
  // 行类把宿主的两栏设置行改成整块全宽（规则见 styles.css）。
  setting.setClass("easy-sync-external-roots-setting");
  setting
    .setName(t("settings.externalRoots.name"))
    .setDesc(t("settings.externalRoots.desc"));
  setting.controlEl.empty();
  const wrap = setting.controlEl.createDiv({ cls: "easy-sync-external-roots" });
  wrap.setCssStyles({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    width: "100%",
  });

  const roots = plugin.getExternalSyncRoots();
  new Setting(wrap)
    .setName(t("settings.externalRoots.masterEnabled"))
    .setDesc(t("settings.externalRoots.masterDesc"))
    .addToggle((toggle) =>
      toggle
        .setValue(plugin.externalSyncEnabled)
        .onChange(async (value) => {
          try {
            await plugin.setExternalSyncEnabled(value);
            host.noteExclusionChange();
          } catch (error) {
            new Notice(
              `${t("settings.externalRoots.error")}: ${describeError(error)}`,
            );
          }
          host.refresh();
        }));
  if (!plugin.externalSyncEnabled) {
    const off = wrap.createDiv({
      text: t("settings.externalRoots.masterOff"),
    });
    off.setCssStyles({ opacity: "0.8", fontSize: "12px" });
  }
  const desktop = plugin.platformFacts.isDesktopApp;
  if (desktop) {
    if (roots.length === 0) {
      wrap.createDiv({ text: t("settings.externalRoots.empty") });
    }
    for (const root of roots) {
    const block = wrap.createDiv({ cls: "easy-sync-external-root" });
    block.setCssStyles({
      display: "flex",
      flexDirection: "column",
      gap: "6px",
    });
    const row = block.createDiv();
    row.setCssStyles({ display: "flex", alignItems: "center", gap: "8px" });
    const info = row.createDiv();
    info.setCssStyles({ flex: "1", minWidth: "0" });
    info.createDiv({ text: root.label });
    const detail = info.createDiv({
      text: `${root.absPath} → ${root.remoteSubpath}`,
    });
    detail.setCssStyles({ opacity: "0.7", fontSize: "12px" });
    detail.setAttr("title", `${root.absPath} → ${root.remoteSubpath}`);
    new Setting(row)
      .addToggle((toggle) =>
        toggle
          .setTooltip(t("settings.externalRoots.enabled"))
          .setValue(root.enabled)
          .onChange(async (value) => {
            try {
              await plugin.setExternalRootEnabled(root.absPath, value);
              host.noteExclusionChange();
            } catch (error) {
              new Notice(
                `${t("settings.externalRoots.error")}: ${describeError(error)}`,
              );
            }
            host.refresh();
          }))
      .addButton((button) =>
        button
          .setButtonText(t("settings.externalRoots.remove"))
          .onClick(async () => {
            try {
              await plugin.removeExternalRootFromSync(root.absPath);
              new Notice(t("settings.externalRoots.removedNotice", {
                path: root.label,
              }));
              host.noteExclusionChange();
            } catch (error) {
              new Notice(
                `${t("settings.externalRoots.error")}: ${describeError(error)}`,
              );
            }
            host.refresh();
          }));

    const scope = block.createDiv({ cls: "easy-sync-external-root-scope" });
    scope.setCssStyles({
      marginLeft: "12px",
      paddingLeft: "10px",
      borderLeft: "2px solid var(--background-modifier-border)",
      display: "flex",
      flexDirection: "column",
      gap: "4px",
    });
    scope.createDiv({
      text: root.includePaths.length === 0
        ? t("settings.externalRoots.scope.full")
        : t("settings.externalRoots.scope.selected", {
            count: String(root.includePaths.length),
          }),
    }).setCssStyles({ fontSize: "12px", opacity: "0.8" });
    for (const includePath of root.includePaths) {
      const scopeRow = scope.createDiv();
      scopeRow.setCssStyles({
        display: "flex",
        alignItems: "center",
        gap: "6px",
        minWidth: "0",
      });
      const pathText = scopeRow.createDiv({ text: includePath });
      pathText.setCssStyles({
        flex: "1",
        minWidth: "0",
        fontSize: "12px",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      });
      pathText.setAttr("title", includePath);
      new ExtraButtonComponent(scopeRow)
        .setIcon("x")
        .setTooltip(t("settings.externalRoots.scope.remove"))
        .onClick(async () => {
          try {
            await plugin.removeExternalRootScopeFromSync(
              root.absPath,
              includePath,
            );
            new Notice(t("settings.externalRoots.scope.removedNotice", {
              path: includePath,
            }));
            host.noteExclusionChange();
          } catch (error) {
            new Notice(
              `${t("settings.externalRoots.error")}: ${describeError(error)}`,
            );
          }
          host.refresh();
        });
    }

    let scopeValue = "";
    new Setting(scope)
      .addText((text) =>
        text
          .setPlaceholder(t("settings.externalRoots.scope.addPlaceholder"))
          .onChange((value) => {
            scopeValue = value;
          }))
      .addButton((button) =>
        button
          .setButtonText(t("settings.externalRoots.scope.add"))
          .onClick(async () => {
            try {
              if (!scopeValue.trim()) {
                throw new Error(t("settings.externalRoots.scope.addPlaceholder"));
              }
              await plugin.addExternalRootScopeToSync(
                root.absPath,
                scopeValue,
              );
              new Notice(t("settings.externalRoots.scope.addedNotice", {
                path: scopeValue.trim(),
              }));
              host.noteExclusionChange();
            } catch (error) {
              new Notice(
                `${t("settings.externalRoots.error")}: ${describeError(error)}`,
              );
            }
            host.refresh();
          }));
    if (root.includePaths.length > 0) {
      new Setting(scope)
        .addButton((button) =>
          button
            .setButtonText(t("settings.externalRoots.scope.clear"))
            .onClick(async () => {
              try {
                await plugin.clearExternalRootScope(root.absPath);
                new Notice(t("settings.externalRoots.scope.clearedNotice", {
                  path: root.label,
                }));
                host.noteExclusionChange();
              } catch (error) {
                new Notice(
                  `${t("settings.externalRoots.error")}: ${describeError(error)}`,
                );
              }
              host.refresh();
            }));
    }
  }
  }

  if (!desktop) {
    const mobile = wrap.createDiv({ cls: "easy-sync-external-mobile" });
    mobile.setCssStyles({
      display: "flex",
      flexDirection: "column",
      gap: "6px",
      marginTop: "8px",
      paddingTop: "8px",
      borderTop: "1px solid var(--background-modifier-border)",
    });
    mobile.createDiv({
      text: t("settings.externalRoots.mobileMountTitle"),
    }).setCssStyles({ fontWeight: "600" });
    mobile.createDiv({
      text: t("settings.externalRoots.mobileMountDesc"),
    }).setCssStyles({ opacity: "0.8", fontSize: "12px" });

    new Setting(mobile)
      .setName(t("settings.externalRoots.mobileMountEnabled"))
      .setDesc(t("settings.externalRoots.mobileMountEnabledDesc"))
      .addToggle((toggle) =>
        toggle
          .setValue(plugin.externalMobileSyncEnabled)
          .onChange(async (value) => {
            try {
              await plugin.setExternalMobileSyncEnabled(value);
              host.noteExclusionChange();
            } catch (error) {
              new Notice(
                `${t("settings.externalRoots.error")}: ${describeError(error)}`,
              );
            }
            host.refresh();
          }));

    let mobileFolder = plugin.externalMobileFolder;
    new Setting(mobile)
      .setName(t("settings.externalRoots.mobileMountFolder"))
      .setDesc(t("settings.externalRoots.mobileMountFolderDesc"))
      .addText((text) =>
        text
          .setPlaceholder(t("settings.externalRoots.mobileMountFolderPlaceholder"))
          .setValue(mobileFolder)
          .onChange((value) => {
            mobileFolder = value;
          }))
      .addButton((button) =>
        button
          .setButtonText(t("settings.externalRoots.mobileMountSave"))
          .setCta()
          .onClick(async () => {
            try {
              await plugin.setExternalMobileFolder(mobileFolder);
              new Notice(t("settings.externalRoots.mobileMountSavedNotice", {
                path: plugin.externalMobileFolder,
              }));
              host.noteExclusionChange();
            } catch (error) {
              new Notice(
                `${t("settings.externalRoots.error")}: ${describeError(error)}`,
              );
            }
            host.refresh();
          }));

    mobile.createDiv({
      text: t("settings.externalRoots.mobileMountPreview", {
        path: plugin.externalMobileFolder,
      }),
    }).setCssStyles({ opacity: "0.7", fontSize: "12px" });
    return;
  }

  let pathValue = "";
  let mode = "default";
  let customValue = "";
  let addScopeValue = "";
  new Setting(wrap)
    .addText((text) =>
      text
        .setPlaceholder(t("settings.externalRoots.pathPlaceholder"))
        .onChange((value) => {
          pathValue = value;
        }))
    .addDropdown((dropdown) =>
      dropdown
        .addOption("default", t("settings.externalRoots.mode.default"))
        .addOption("mirror", t("settings.externalRoots.mode.mirror"))
        .addOption("custom", t("settings.externalRoots.mode.custom"))
        .setValue("default")
        .onChange((value) => {
          mode = value;
        }))
    .addText((text) =>
      text
        .setPlaceholder(t("settings.externalRoots.customPlaceholder"))
        .onChange((value) => {
          customValue = value;
        }))
    .addButton((button) =>
      button
        .setButtonText(t("settings.externalRoots.add"))
        .setCta()
        .onClick(async () => {
          try {
            const absPath = pathValue.trim();
            if (!absPath) {
              throw new Error(t("settings.externalRoots.pathPlaceholder"));
            }
            let remoteSubpath: string | undefined;
            if (mode === "mirror") {
              remoteSubpath = mirrorSubpathFromAbsPath(absPath) ?? undefined;
            } else if (mode === "custom") {
              const custom = normalizeSyncSlashPath(customValue);
              if (!custom) {
                throw new Error(t("settings.externalRoots.customPlaceholder"));
              }
              remoteSubpath = `${EXTERNAL_ROOT_PREFIX}/${custom}`;
            }
            await plugin.addExternalRootToSync(absPath, {
              remoteSubpath,
              includePaths: addScopeValue.trim()
                ? [addScopeValue.trim()]
                : undefined,
            });
            new Notice(t("settings.externalRoots.addedNotice", { path: absPath }));
            host.noteExclusionChange();
          } catch (error) {
            new Notice(
              `${t("settings.externalRoots.error")}: ${describeError(error)}`,
            );
          }
          host.refresh();
        }));

  new Setting(wrap)
    .setName(t("settings.externalRoots.scope.optionalName"))
    .setDesc(t("settings.externalRoots.scope.optionalDesc"))
    .addText((text) =>
      text
        .setPlaceholder(t("settings.externalRoots.scope.addPlaceholder"))
        .onChange((value) => {
          addScopeValue = value;
        }));
}


/** 同步范围族写入失败的统一提示（与弹框 `showSyncPathSettingsError` 同口径）。 */
function noticeForSyncPathSettingsError(
  plugin: EasySyncPlugin,
  error: unknown,
): void {
  const key = error instanceof SyncPathSettingsUpdateError
    ? error.code === "busy"
      ? "notice.syncPathSettings.busy"
      : error.code === "invalid-pattern"
        ? "notice.syncPathSettings.invalidPattern"
        : "notice.syncPathSettings.recovery"
    : "notice.syncPathSettings.failed";
  new Notice(plugin.i18n.t(key));
}

// ===========================================================================
// 排除与大型文件工具（原 <1.13 弹框实现，随旧轨退场迁入；现役唯一入口在本页行）
// ===========================================================================

export interface SyncExclusionFolderCandidate {
  path: string;
}

export function buildSyncExclusionFolderCandidates(
  localFolderPaths: readonly string[],
  remoteFolderPaths: readonly string[],
  excludedFolders: readonly string[],
  configDir: string,
): SyncExclusionFolderCandidate[] {
  const unique = new Map<string, SyncExclusionFolderCandidate>();
  for (const candidate of [...localFolderPaths, ...remoteFolderPaths]) {
    const [normalized] = normalizeExcludedFolders([candidate], configDir);
    if (
      !normalized
      || isPathExcludedByFolders(normalized, excludedFolders)
    ) continue;
    const key = normalized.toLocaleLowerCase("en-US");
    if (!unique.has(key)) unique.set(key, { path: normalized });
  }
  return [...unique.values()].sort(
    (left, right) => left.path.localeCompare(right.path),
  );
}

type MaxFileSizeSelection =
  | { kind: "preset"; value: number }
  | { kind: "unlimited" }
  | { kind: "custom" };

export function resolveMaxFileSizeSelection(currentMb: number): MaxFileSizeSelection {
  if (currentMb === UNLIMITED_MAX_FILE_SIZE_MB) return { kind: "unlimited" };
  if (MAX_FILE_SIZE_PRESET_OPTIONS_MB.includes(currentMb)) {
    return { kind: "preset", value: currentMb };
  }
  return { kind: "custom" };
}

/** Accepts only positive whole MiB values; everything else is a visible rejection. */
export function parseMaxFileSizeInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return value > 0 ? value : null;
}

class SyncExclusionFolderPicker
  extends FuzzySuggestModal<SyncExclusionFolderCandidate> {
  constructor(
    private plugin: EasySyncPlugin,
    private remoteFolderPaths: readonly string[],
    private onChoose: (folder: SyncExclusionFolderCandidate) => void,
  ) {
    super(plugin.app);
    this.setPlaceholder(plugin.i18n.t("settings.syncExclusion.pickerPlaceholder"));
  }

  getItems(): SyncExclusionFolderCandidate[] {
    const configDir = getConfigDir(this.plugin.app.vault);
    const localFolderPaths = this.plugin.app.vault.getAllLoadedFiles()
      .filter((file): file is TFolder => file instanceof TFolder)
      .map((folder) => folder.path);
    return buildSyncExclusionFolderCandidates(
      localFolderPaths,
      this.remoteFolderPaths,
      this.plugin.excludedFolders,
      configDir,
    );
  }

  getItemText(folder: SyncExclusionFolderCandidate): string {
    return folder.path;
  }

  onChooseItem(folder: SyncExclusionFolderCandidate): void {
    this.onChoose(folder);
  }
}

/**
 * 按需打开文件夹排除选择器（设置页行专用入口；候选由调用方先取好，
 * 因为选择器的候选读取是同步的）。
 */
export function openSyncExclusionFolderPicker(
  plugin: EasySyncPlugin,
  remoteFolderPaths: readonly string[],
  onChoose: (folder: SyncExclusionFolderCandidate) => void,
): void {
  new SyncExclusionFolderPicker(plugin, remoteFolderPaths, onChoose).open();
}

interface ExclusionChipOptions {
  disabled?: boolean;
  removeLabel: (path: string) => string;
  onRemove: (path: string) => Promise<boolean>;
}

export function renderExcludedFolderChips(
  containerEl: HTMLElement,
  paths: readonly string[],
  options: ExclusionChipOptions,
): void {
  containerEl.empty();
  containerEl.addClass("easy-sync-exclusion-chips");
  containerEl.setAttribute("role", "list");

  for (const path of paths) {
    const chipEl = containerEl.createDiv({
      cls: "easy-sync-exclusion-chip",
      attr: { role: "listitem" },
    });
    chipEl.createSpan({
      cls: "easy-sync-exclusion-chip-label",
      text: path,
    });

    let removing = false;
    const removeLabel = options.removeLabel(path);
    const removeButton = new ExtraButtonComponent(chipEl)
      .setIcon("x")
      .setTooltip(removeLabel)
      .setDisabled(options.disabled ?? false)
      .onClick(async () => {
        if (removing) return;
        removing = true;
        removeButton.setDisabled(true);
        const removed = await options.onRemove(path);
        if (!removed && removeButton.extraSettingsEl.isConnected) {
          removing = false;
          removeButton.setDisabled(options.disabled ?? false);
        }
      });
    removeButton.extraSettingsEl.addClass("easy-sync-exclusion-chip-remove");
    removeButton.extraSettingsEl.setAttribute("aria-label", removeLabel);
  }
}

export async function updateExcludedFoldersFromUi(
  plugin: EasySyncPlugin,
  paths: readonly string[],
): Promise<boolean> {
  try {
    await plugin.updateExcludedFolders(paths);
    return true;
  } catch (error) {
    noticeForSyncPathSettingsError(plugin, error);
    return false;
  }
}

/** 黑/白名单模式片写入失败的统一提示（与排除文件夹同口径）。 */
async function updatePathPatternsFromUi(
  plugin: EasySyncPlugin,
  patch: { pathBlacklist?: string[]; pathWhitelist?: string[] },
): Promise<boolean> {
  try {
    await plugin.updateSyncPathSettings(patch);
    return true;
  } catch (error) {
    noticeForSyncPathSettingsError(plugin, error);
    return false;
  }
}

// ===========================================================================
// 黑名单 / 白名单模式行（obsidian-my-obsidian 扩展）
//
// 条目语法（两个列表相同，见 sync/path-pattern-filter.ts）：
//   普通文本       = 目录/文件路径（边界前缀匹配，大小写不敏感）
//   /正则/flags    = 对整条 vault 相对路径做正则匹配
// 语义：黑名单命中即排除（压过白名单，安全优先）；白名单非空时内容文件
// 须至少命中一条才参与同步，插件/配置文件仍由同步范围开关管辖。
// ===========================================================================

interface PathPatternRowOptions {
  descKey: string;
  emptyKey: string;
  removeKey: string;
  addPlaceholderKey: string;
  invalidEntryKey: string;
  getCurrent: (plugin: EasySyncPlugin) => readonly string[];
  save: (
    plugin: EasySyncPlugin,
    patterns: readonly string[],
  ) => Promise<boolean>;
}

/** 黑/白名单模式行的共享实现（settings-tab 的两行都走这里）：现值用可
 *  移除 chips 展示，输入框（回车或「添加」）新增；坏条目在保存前拒绝并
 *  提示原因，与 updateSyncPathSettings 的保存期校验互为两道闸。 */
function applyPathPatternFilterRow(
  setting: Setting,
  host: SettingsPageRowHost,
  options: PathPatternRowOptions,
): void {
  const { plugin, t } = host;

  // update() 重跑渲染回调但不重建行节点：先复位控件槽，且 setDesc() 必须
  // 早于 ensureDescSlot()——setDesc(string) 会 empty(descEl)，若在其后
  // 调用会把刚建好的 chips 容器从 DOM 抹掉，renderChips() 就写进游离
  // 节点，界面上一条都不显示（添加后不反显）。
  setting.controlEl.empty();
  setting.setDesc(t(options.descKey));
  const chipHost = ensureDescSlot(setting, "easy-sync-exclusion-chips-host");
  const renderChips = (): void => {
    const current = options.getCurrent(plugin);
    if (current.length === 0) {
      chipHost.setText(t(options.emptyKey));
      chipHost.removeClass("easy-sync-exclusion-chips");
      return;
    }
    renderExcludedFolderChips(chipHost, current, {
      removeLabel: (pattern) => t(options.removeKey, { pattern }),
      onRemove: async (pattern) => {
        const saved = await options.save(
          plugin,
          current.filter((entry) => entry !== pattern),
        );
        if (saved) {
          host.noteExclusionChange();
          renderChips();
          host.refresh();
        }
        return saved;
      },
    });
  };

  let inputRef: TextComponent | null = null;
  const commitInput = (): void => {
    const input = inputRef;
    if (!input) return;
    const raw = input.getValue().trim();
    if (!raw) return;
    const validation = validatePathPatterns([raw]);
    if (validation.invalid.length > 0) {
      new Notice(
        t(options.invalidEntryKey, { reason: validation.invalid[0].reason }),
      );
      return;
    }
    const current = options.getCurrent(plugin);
    // 重复条目静默忽略（归一化去重的同款判据：小写比较）。
    if (current.some((entry) => entry.toLowerCase() === raw.toLowerCase())) {
      input.setValue("");
      return;
    }
    input.setValue("");
    void (async () => {
      const saved = await options.save(plugin, [...current, raw]);
      if (saved) {
        host.noteExclusionChange();
        renderChips();
        host.refresh();
      } else {
        // 保存失败（busy/recovery 等已提示）：把内容还给输入框，别丢。
        input.setValue(raw);
      }
    })();
  };

  setting
    .addText((text) => {
      inputRef = text;
      text.setPlaceholder(t(options.addPlaceholderKey));
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commitInput();
        }
      });
    })
    .addButton((button) => {
      button
        .setButtonText(t("settings.syncExclusion.add"))
        .onClick(() => commitInput());
    });
  renderChips();
}

/** 黑名单模式行：命中的路径（含 /正则/flags 条目）一律不同步。 */
export function applyPathBlacklistRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  applyPathPatternFilterRow(setting, host, {
    descKey: "settings.syncExclusion.patterns.blacklist.desc",
    emptyKey: "settings.syncExclusion.patterns.empty",
    removeKey: "settings.syncExclusion.patterns.remove",
    addPlaceholderKey: "settings.syncExclusion.patterns.addPlaceholder",
    invalidEntryKey: "settings.syncExclusion.patterns.invalidEntry",
    getCurrent: (plugin) => plugin.pathBlacklist,
    save: (plugin, patterns) =>
      updatePathPatternsFromUi(plugin, { pathBlacklist: [...patterns] }),
  });
}

/** 白名单模式行：非空时只同步命中的内容路径。 */
export function applyPathWhitelistRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  applyPathPatternFilterRow(setting, host, {
    descKey: "settings.syncExclusion.patterns.whitelist.desc",
    emptyKey: "settings.syncExclusion.patterns.empty",
    removeKey: "settings.syncExclusion.patterns.remove",
    addPlaceholderKey: "settings.syncExclusion.patterns.addPlaceholder",
    invalidEntryKey: "settings.syncExclusion.patterns.invalidEntry",
    getCurrent: (plugin) => plugin.pathWhitelist,
    save: (plugin, patterns) =>
      updatePathPatternsFromUi(plugin, { pathWhitelist: [...patterns] }),
  });
}

// ===========================================================================
// 同步范围页
// ===========================================================================

export interface ScopeToggleRowConfig {
  key: string;
  get: () => boolean;
  patch: (value: boolean) => Partial<SyncPathSettings>;
}

/** 范围开关行（核心插件／编辑器设置／外观设置／主题与代码片段／快捷键／书签）。 */
export function applyScopeToggleRow(
  setting: Setting,
  host: SettingsPageRowHost,
  config: ScopeToggleRowConfig,
): void {
  const { plugin, t } = host;
  setting.controlEl.empty();
  setting
    .setName(t(`${config.key}.name`))
    .setDesc(t(`${config.key}.desc`))
    .addToggle((toggle) => {
      toggle.setValue(config.get()).onChange(async (value) => {
        const previous = config.get();
        toggle.setDisabled(true);
        try {
          await plugin.updateSyncPathSettings(config.patch(value));
        } catch (error) {
          toggle.setValue(previous);
          noticeForSyncPathSettingsError(plugin, error);
        } finally {
          toggle.setDisabled(false);
        }
      });
    });
}

/** 社区插件范围缓存（跨行共享；进入范围页后台加载一次）。 */
const scopeInventoryCache = new WeakMap<
  EasySyncPlugin,
  CommunityPluginInventoryItem[]
>();

function isScopeParticipationEnabled(
  plugin: EasySyncPlugin,
  pluginId: string,
  column: CommunityPluginSelectionColumn,
): boolean {
  const filesEnabled = plugin.isCommunityPluginFilesParticipationEnabled(pluginId);
  if (column === "files") return filesEnabled;
  return plugin.syncPluginData
    && filesEnabled
    && isPluginSelected(plugin.communityPluginSyncPolicy.data, pluginId);
}

/** 社区插件／社区插件数据行：管理齿轮＋开关＋选项 chip（与弹框同口径）。 */
export function applyCommunityPluginScopeRow(
  setting: Setting,
  host: SettingsPageRowHost,
  column: CommunityPluginSelectionColumn,
): void {
  const { plugin, t } = host;
  let busy = false;
  let pending: boolean | null = null;
  setting.controlEl.empty();
  const getEnabled = (): boolean =>
    column === "files" ? plugin.syncCommunityPlugins : plugin.syncPluginData;

  let toggleRef: { setValue: (v: boolean) => unknown; setDisabled: (v: boolean) => unknown } | null = null;
  let manageRef: { setDisabled: (v: boolean) => unknown } | null = null;

  const setChipText = (text: string): void => {
    chipEl.setText(text);
    if (text === "") chipEl.addClass("is-hidden");
    else chipEl.removeClass("is-hidden");
  };

  const computeChipText = (): string => {
    const inventory = scopeInventoryCache.get(plugin);
    if (!inventory) {
      void plugin.getCommunityPluginInventory().then((items) => {
        scopeInventoryCache.set(plugin, items);
        renderChip();
      }).catch(() => {
        // 清单加载失败：保持 chip 隐藏（与弹框同口径，错误由管理面承接）。
      });
      return "";
    }
    const cleaned = plugin.getCommunityPluginCloudCleanupMarkers();
    const rows = (column === "files"
      ? inventory
      : inventory.filter((item) =>
        isScopeParticipationEnabled(plugin, item.id, "files")))
      .filter((item) => !isPluginRowHiddenByCloudCleanup(
        column,
        item.local,
        cleaned.some((marker) => marker.pluginId === item.id),
      ));
    if (rows.length === 0) return "";
    const enabledCount = rows.filter((item) =>
      isScopeParticipationEnabled(plugin, item.id, column)).length;
    return t("settings.communityPlugins.selectionSummary", {
      enabled: enabledCount,
      total: rows.length,
    });
  };

  const renderChip = (): void => {
    const enabled = pending ?? getEnabled();
    const active = enabled && !busy;
    if (!active) {
      setChipText("");
      return;
    }
    setChipText(computeChipText());
  };

  const refreshRow = (): void => {
    const enabled = pending ?? getEnabled();
    toggleRef?.setValue(enabled);
    toggleRef?.setDisabled(busy);
    manageRef?.setDisabled(busy);
    renderChip();
  };

  // 行类与弹框同源（styles.css 的 .setting-item-name flex+gap），没有它 chip
  // 会紧贴行名。chip 挂点必须在最后一次 setName 之后：setName 会重写 nameEl
  // 内容，先挂上去的 chip 节点会被冲掉（真机 1.13：同步 chip 消失）；
  // update() 重跑时同样由 setName 先清场再重建。
  setting.setClass("easy-sync-community-plugin-scope-setting");
  setting
    .setName(t(`${column === "files" ? "settings.syncCommunityPlugins" : "settings.syncPluginData"}.name`))
    .setDesc(t(`${column === "files" ? "settings.syncCommunityPlugins" : "settings.syncPluginData"}.desc`))
    .addButton((button) => {
      manageRef = button;
      button
        .setIcon("settings")
        .setTooltip(t(
          column === "files"
            ? "settings.communityPlugins.manage.files"
            : "settings.communityPlugins.manage.data",
        ))
        .onClick(() => {
          new ConfigSyncModal(
            plugin,
            column === "files" ? "community-plugin-files" : "community-plugin-data",
            () => renderChip(),
          ).open();
        });
      button.buttonEl.addClass("clickable-icon");
      button.buttonEl.setAttribute(
        "aria-label",
        t(
          column === "files"
            ? "settings.communityPlugins.manage.files"
            : "settings.communityPlugins.manage.data",
        ),
      );
    })
    .addToggle((toggle) => {
      toggleRef = toggle;
      toggle.setValue(getEnabled()).onChange((value) => {
        void (async () => {
          if (busy) return;
          // 宿主重绘触发的 onChange（值已一致）不是用户动作。
          if (value === getEnabled()) return;
          if (column === "data" && value && !plugin.syncCommunityPlugins) {
            refreshRow();
            new Notice(t("notice.communityPlugins.enableFilesFirst"));
            return;
          }
          const requiresExperimentalConfirmation = column === "data" && value;
          if (!requiresExperimentalConfirmation) pending = value;
          busy = true;
          refreshRow();
          try {
            if (column === "files") {
              await plugin.updateCommunityPluginFilesScope(value);
              return;
            }
            let inventory = scopeInventoryCache.get(plugin) ?? [];
            if (value && !scopeInventoryCache.has(plugin)) {
              inventory = await plugin.getCommunityPluginInventory();
              scopeInventoryCache.set(plugin, inventory);
            }
            const knownPluginIds = inventory
              .filter((item) =>
                isScopeParticipationEnabled(plugin, item.id, "files")
                && (
                  item.dataLocally
                  || item.dataRemotely
                  || item.dataHistoricallyPresent === true
                ))
              .map((item) => item.id);
            if (requiresExperimentalConfirmation) {
              const confirmed = await new ConfirmModal(
                plugin.app,
                t("settings.communityPlugins.data.experimentalConfirmTitle"),
                t("settings.communityPlugins.data.experimentalConfirm"),
                t("confirm.cancel"),
                t,
                {
                  steps: [
                    t(
                      "settings.communityPlugins.data.experimentalBulkStep.shared",
                    ),
                    t("settings.communityPlugins.data.experimentalBulkStep.replace"),
                    t("settings.communityPlugins.data.experimentalBulkStep.conflict"),
                  ],
                  warning: t("settings.communityPlugins.data.experimentalWarning"),
                  danger: true,
                },
              ).awaitConfirm();
              if (!confirmed) return;
              pending = value;
              refreshRow();
            }
            const next = updateAllCommunityPluginSelections(
              {
                filesEnabled: plugin.syncCommunityPlugins,
                dataEnabled: plugin.syncPluginData,
                policy: cloneCommunityPluginSyncPolicy(plugin.communityPluginSyncPolicy),
              },
              column,
              value,
              knownPluginIds,
            );
            await plugin.updateSyncPathSettings({
              syncCommunityPlugins: next.filesEnabled,
              syncPluginData: next.dataEnabled,
              communityPluginSyncPolicy: next.policy,
            });
          } catch (error) {
            noticeForSyncPathSettingsError(plugin, error);
          } finally {
            pending = null;
            busy = false;
            refreshRow();
          }
        })();
      });
    });

  const chipEl = setting.nameEl.createSpan("easy-sync-plugin-selection-chip");
  chipEl.addClass("is-hidden");
  renderChip();
}

/** 不同步的文件夹行：添加按钮（候选按需拉取）＋可移除 chips。 */
export function applyExcludedFoldersRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  const { plugin, t } = host;
  let loading = false;
  setting.controlEl.empty();

  const chipHost = ensureDescSlot(setting, "easy-sync-exclusion-chips-host");
  const renderChips = (): void => {
    if (plugin.excludedFolders.length === 0) {
      chipHost.setText(t("settings.syncExclusion.empty"));
      chipHost.removeClass("easy-sync-exclusion-chips");
      return;
    }
    renderExcludedFolderChips(chipHost, plugin.excludedFolders, {
      removeLabel: (path) => t("settings.syncExclusion.removeFolder", { path }),
      onRemove: async (path) => {
        const saved = await updateExcludedFoldersFromUi(
          plugin,
          plugin.excludedFolders.filter((current) => current !== path),
        );
        if (saved) {
          host.noteExclusionChange();
          renderChips();
          // 根级入口的「排除 {n} 项」现值随之重估（声明式＝update()）。
          host.refresh();
        }
        return saved;
      },
    });
  };

  setting
    .setName(t("settings.syncExclusion.folders.name"))
    .addButton((button) => {
      button.setButtonText(t("settings.syncExclusion.add")).onClick(() => {
        void (async () => {
          if (loading) return;
          loading = true;
          button.setDisabled(true);
          try {
            const snapshot = await plugin.createSyncExclusionFolderSnapshot();
            openSyncExclusionFolderPicker(
              plugin,
              snapshot.remoteFolderPaths,
              (folder) => {
                void (async () => {
                  const saved = await updateExcludedFoldersFromUi(
                    plugin,
                    [...plugin.excludedFolders, folder.path],
                  );
                  if (saved) {
                    host.noteExclusionChange();
                    renderChips();
                  }
                })();
              },
            );
          } catch (error) {
            plugin.diag.warn(
              "state",
              "failed to prepare cloud folder exclusion candidates",
              error,
            );
            // 失败回退沿用现役：以本机候选打开选择器。
            openSyncExclusionFolderPicker(plugin, [], (folder) => {
              void (async () => {
                const saved = await updateExcludedFoldersFromUi(
                  plugin,
                  [...plugin.excludedFolders, folder.path],
                );
                if (saved) {
                  host.noteExclusionChange();
                  renderChips();
                }
              })();
            });
          } finally {
            loading = false;
            button.setDisabled(false);
          }
        })();
      });
    });
  renderChips();
}

/** 大型文件排除行（预设下拉＋自定义输入；超限文件不参与同步）。 */
export function applyMaxFileSizeRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  const { plugin, t } = host;
  setting.controlEl.empty();
  let textRef: TextComponent | null = null;
  let dropdownRef: DropdownComponent | null = null;
  let descEl: HTMLElement | null = null;
  const descText = (): string =>
    plugin.syncMaxFileSizeMb === UNLIMITED_MAX_FILE_SIZE_MB
      ? t("settings.maxFileSize.descUnlimited")
      : t("settings.maxFileSize.desc", { size: `${plugin.syncMaxFileSizeMb} MB` });

  const syncDropdown = (): void => {
    const selection = resolveMaxFileSizeSelection(plugin.syncMaxFileSizeMb);
    dropdownRef?.setValue(
      selection.kind === "preset" ? String(selection.value) : selection.kind,
    );
  };
  const refreshDesc = (): void => {
    if (descEl) descEl.setText(descText());
  };
  const syncCustomText = (): void => {
    if (!textRef) return;
    const selection = resolveMaxFileSizeSelection(plugin.syncMaxFileSizeMb);
    textRef.inputEl.hidden = selection.kind !== "custom";
    textRef.setValue(
      selection.kind === "custom" ? String(plugin.syncMaxFileSizeMb) : "",
    );
    syncDropdown();
    refreshDesc();
  };
  const persist = async (value: number): Promise<void> => {
    const previous = plugin.syncMaxFileSizeMb;
    plugin.syncMaxFileSizeMb = value;
    try {
      await plugin.saveSyncSettings();
    } catch {
      plugin.syncMaxFileSizeMb = previous;
      plugin.applyMaxFileSize();
      syncDropdown();
      new Notice(t("notice.settingsSaveFailed"));
      return;
    }
    plugin.applyMaxFileSize();
    refreshDesc();
  };

  setting
    .setName(t("settings.maxFileSize.name"))
    .setDesc(descText())
    .addText((text) => {
      textRef = text;
      const selection = resolveMaxFileSizeSelection(plugin.syncMaxFileSizeMb);
      text.setValue(selection.kind === "custom" ? String(plugin.syncMaxFileSizeMb) : "");
      text.setPlaceholder(t("settings.maxFileSize.customPlaceholder"));
      text.inputEl.inputMode = "numeric";
      text.inputEl.hidden = selection.kind !== "custom";
      text.inputEl.setAttribute(
        "aria-label",
        t("settings.maxFileSize.customPlaceholder"),
      );
      text.inputEl.addEventListener("blur", () => {
        if (parseMaxFileSizeInput(text.getValue()) === null) {
          new Notice(t("settings.maxFileSize.invalidValue"));
          text.setValue(
            plugin.syncMaxFileSizeMb > 0 ? String(plugin.syncMaxFileSizeMb) : "",
          );
        }
        syncCustomText();
      });
      text.onChange((raw) => {
        const parsed = parseMaxFileSizeInput(raw);
        if (parsed !== null) void persist(parsed);
      });
    })
    .addDropdown((dropdown) => {
      dropdownRef = dropdown;
      for (const preset of MAX_FILE_SIZE_PRESET_OPTIONS_MB) {
        dropdown.addOption(
          String(preset),
          t("settings.maxFileSize.optionMb", { size: preset }),
        );
      }
      dropdown.addOption("unlimited", t("settings.maxFileSize.optionUnlimited"));
      dropdown.addOption("custom", t("settings.maxFileSize.optionCustom"));
      syncDropdown();
      dropdown.onChange((value) => {
        if (value === "custom") {
          if (textRef) {
            textRef.inputEl.hidden = false;
            textRef.inputEl.focus();
          }
          return;
        }
        if (textRef) textRef.inputEl.hidden = true;
        const next = value === "unlimited"
          ? UNLIMITED_MAX_FILE_SIZE_MB
          : Number.parseInt(value, 10);
        if (!Number.isFinite(next)) return;
        void persist(next);
      });
    });
  descEl = descTextEl(setting);
  refreshDesc();
}

/** 大文件例外模式行：与黑/白名单同语法，但只豁免大小阈值，不改同步范围。 */
async function updateLargeFileExceptionsFromUi(
  plugin: EasySyncPlugin,
  patterns: readonly string[],
): Promise<boolean> {
  try {
    await plugin.updateLargeFileExceptions(patterns);
    return true;
  } catch (error) {
    noticeForSyncPathSettingsError(plugin, error);
    return false;
  }
}

export function applyLargeFileExceptionsRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  applyPathPatternFilterRow(setting, host, {
    descKey: "settings.largeFileExceptions.desc",
    emptyKey: "settings.syncExclusion.patterns.empty",
    removeKey: "settings.syncExclusion.patterns.remove",
    addPlaceholderKey: "settings.syncExclusion.patterns.addPlaceholder",
    invalidEntryKey: "settings.syncExclusion.patterns.invalidEntry",
    getCurrent: (plugin) => plugin.largeFileExceptions,
    save: (plugin, patterns) =>
      updateLargeFileExceptionsFromUi(plugin, patterns),
  });
}

// ===========================================================================
// 自动同步页
// ===========================================================================

/** 定时同步滑条（0＝关闭该项；滑条填充与数值读出由宿主 1.13+ 自绘）。 */
export function applySyncIntervalRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  const { plugin, t } = host;
  setting.controlEl.empty();
  let lastValue = plugin.syncInterval;
  let descEl: HTMLElement | null = null;
  const describe = (minutes: number): string =>
    minutes === 0
      ? t("settings.syncInterval.disabledDesc")
      : t("settings.syncInterval.desc", { minutes });
  const renderDesc = (): void => descEl?.setText(describe(lastValue));

  setting
    .setName(t("settings.syncInterval.name"))
    .setDesc(describe(lastValue))
    .addSlider((slider) => {
      slider
        .setLimits(0, 10, 1)
        .setValue(plugin.syncInterval)
        .onChange(async (value) => {
          lastValue = value;
          renderDesc();
          const previous = plugin.syncInterval;
          plugin.syncInterval = value;
          try {
            await plugin.saveSyncSettings();
          } catch {
            plugin.syncInterval = previous;
            lastValue = previous;
            slider.setValue(previous);
            renderDesc();
            new Notice(t("notice.settingsSaveFailed"));
            return;
          }
          plugin.restartAutoSync();
          host.refresh();
        });
    });
  descEl = descTextEl(setting);
  renderDesc();
}

/** 修改后触发同步滑条（0＝关闭该项；滑条填充与数值读出由宿主 1.13+ 自绘）。 */
export function applyAutoSyncChangeDelayRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  const { plugin, t } = host;
  setting.controlEl.empty();
  let lastValue = plugin.autoSyncChangeDelaySeconds;
  let descEl: HTMLElement | null = null;
  const describe = (seconds: number): string =>
    seconds === 0
      ? t("settings.autoSyncChangeDelay.disabledDesc")
      : t("settings.autoSyncChangeDelay.desc", { seconds });
  const renderDesc = (): void => descEl?.setText(describe(lastValue));

  setting
    .setName(t("settings.autoSyncChangeDelay.name"))
    .setDesc(describe(lastValue))
    .addSlider((slider) => {
      slider
        .setLimits(0, 10, 1)
        .setValue(plugin.autoSyncChangeDelaySeconds)
        .onChange(async (value) => {
          lastValue = value;
          renderDesc();
          const previous = plugin.autoSyncChangeDelaySeconds;
          const masterWasOn = plugin.isAutoSyncMasterEnabled();
          plugin.setAutoSyncChangeDelaySeconds(value);
          try {
            await plugin.saveSyncSettings();
          } catch {
            plugin.setAutoSyncChangeDelaySeconds(previous);
            lastValue = previous;
            slider.setValue(previous);
            renderDesc();
            new Notice(t("notice.settingsSaveFailed"));
            return;
          }
          // 延迟通道翻转总开关（最后一条通道开/关）时重挂自动同步面；
          // 普通微调保留在途脏窗口，不重挂。
          if (plugin.isAutoSyncMasterEnabled() !== masterWasOn) {
            plugin.restartAutoSync();
          }
          host.refresh();
        });
    });
  descEl = descTextEl(setting);
  renderDesc();
}

/** 启动后立即同步开关（默认开启；翻总开关时与两条滑条同规重挂自动同步面）。 */
export function applyAutoSyncOnStartupRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  const { plugin, t } = host;
  setting.controlEl.empty();
  setting
    .setName(t("settings.autoSyncOnStartup.name"))
    .setDesc(t("settings.autoSyncOnStartup.desc"))
    .addToggle((toggle) => {
      toggle
        .setValue(plugin.autoSyncOnStartup)
        .onChange(async (value) => {
          const previous = plugin.autoSyncOnStartup;
          const masterWasOn = plugin.isAutoSyncMasterEnabled();
          plugin.setAutoSyncOnStartup(value);
          try {
            await plugin.saveSyncSettings();
          } catch {
            plugin.setAutoSyncOnStartup(previous);
            toggle.setValue(previous);
            new Notice(t("notice.settingsSaveFailed"));
            return;
          }
          // 本通道可以独自决定总开关（它是唯一开着、或最后关掉的通道时）：
          // 翻转总开关时与两条滑条同规重挂自动同步面，普通微调不动。
          if (plugin.isAutoSyncMasterEnabled() !== masterWasOn) {
            plugin.restartAutoSync();
          }
          host.refresh();
        });
    });
}

/** 自动处理开关行（policy 键直接落盘，失败回滚）。 */
export function applyAutomaticHandlingRow(
  setting: Setting,
  host: SettingsPageRowHost,
  policyKey: "autoDeleteLocalFiles" | "mergeNonOverlappingText",
): void {
  const { plugin, t } = host;
  setting.controlEl.empty();
  setting
    .setName(t(`settings.automaticHandling.${policyKey}.name`))
    .setDesc(t(`settings.automaticHandling.${policyKey}.desc`))
    .addToggle((toggle) => {
      toggle
        .setValue(plugin.automaticHandlingPolicy[policyKey])
        .onChange(async (value) => {
          try {
            await plugin.updateAutomaticHandlingPolicy({
              ...plugin.automaticHandlingPolicy,
              [policyKey]: value,
            });
          } catch {
            // 写入失败时策略已在内存回滚，直接读现值把控件拨回。
            toggle.setValue(plugin.automaticHandlingPolicy[policyKey]);
            new Notice(t("notice.settingsSaveFailed"));
          }
        });
    });
}

// ===========================================================================
// 显示页
// ===========================================================================

/** 通知弹窗档位行（下拉＋档位说明句）。 */
export function applyNotificationPopupsRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  const { plugin, t } = host;
  setting.controlEl.empty();
  const hintEl = ensureDescSlot(setting, "easy-sync-notification-popups-hint");
  const renderHint = (): void => {
    hintEl.setText(t(`settings.notificationPopups.hint.${plugin.notificationPopups}`));
  };
  setting
    .setName(t("settings.notificationPopups.name"))
    .addDropdown((dropdown) => {
      dropdown
        .addOption("all", t("settings.notificationPopups.option.all"))
        .addOption("important", t("settings.notificationPopups.option.important"))
        .addOption("off", t("settings.notificationPopups.option.off"))
        .setValue(plugin.notificationPopups)
        .onChange(async (value) => {
          const previous = plugin.notificationPopups;
          plugin.notificationPopups =
            value === "important" || value === "off" ? value : "all";
          try {
            await plugin.saveSyncSettings();
          } catch {
            plugin.notificationPopups = previous;
            dropdown.setValue(previous);
            new Notice(t("notice.settingsSaveFailed"));
            return;
          }
          plugin.applyNotificationPopups();
          renderHint();
          // 根级「显示」入口的现值随档位重估。
          host.refresh();
        });
    });
    renderHint();
}

/** 移动端常驻状态图标开关行（仅移动端渲染与生效；桌面端不进强显路径）。 */
export function applyMobileStatusBarRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  const { plugin, t } = host;
  setting.controlEl.empty();
  setting
    .setName(t("settings.mobileStatusBar.name"))
    .setDesc(t("settings.mobileStatusBar.desc"))
    .addToggle((toggle) => {
      toggle
        .setValue(plugin.mobileStatusBar)
        .onChange(async (value) => {
          const previous = plugin.mobileStatusBar;
          plugin.mobileStatusBar = value;
          try {
            await plugin.saveSyncSettings();
          } catch {
            // 写入失败时内存已回滚，直接读现值把控件拨回。
            plugin.mobileStatusBar = previous;
            toggle.setValue(previous);
            new Notice(t("notice.settingsSaveFailed"));
            return;
          }
          plugin.applyMobileStatusBar();
        });
    });
}

// ===========================================================================
// 维护页
// ===========================================================================

/**
 * 件③ 反转入口：「不再提醒的本机文件」行（名＋说明＋一个按钮）。按钮只清空忽略
 * 记忆（忽略记忆本来就只影响提醒）；不并入「重置同步状态」——重置仍是最后
 * 兜底，不吸收常规动作。行本身的显示条件由页面声明侧判定（单向且计数 > 0）。
 */
export function applyLocalOnlyIgnoredRow(
  setting: Setting,
  host: SettingsPageRowHost,
): void {
  const { plugin, t } = host;
  setting.controlEl.empty();
  setting
    .setName(t("settings.localOnlyIgnored.name"))
    .setDesc(t("settings.localOnlyIgnored.desc", {
      count: plugin.getIgnoredLocalOnlyCount(),
    }))
    .addButton((button) => {
      button.setButtonText(t("settings.localOnlyIgnored.button")).onClick(() => {
        void (async () => {
          await plugin.clearLocalOnlyIgnores();
          // 清空后这一行按条件自己退场（说明里的计数也随宿主重画重估）。
          host.refresh();
        })();
      });
    });
}
