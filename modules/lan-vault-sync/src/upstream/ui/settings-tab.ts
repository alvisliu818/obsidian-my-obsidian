import { App, Notice, Platform, PluginSettingTab, Setting, TFolder } from "obsidian";
import type LANSyncPlugin from "../main";
import { getLocalIPv4Addresses } from "../utils/network";
import { supportsIncomingConnections } from "../utils/runtime";
import { buildPeerURI, renderQRCode } from "./qr-code";
import { generateSyncKey } from "../transport/auth";
import { randomVaultId } from "../utils/vault-id";
import { confirmDialog } from "./confirm-modal";
import { addStrings, t } from "../i18n";
import { FolderSuggestModal } from "./folder-suggest-modal";
import { normalizeSyncFolder } from "../sync/sync-scope";
import { normalizeAllowedExtensions } from "../watcher/file-filter";
import {
  defaultRemoteSubpath,
  isAbsoluteLocalPath,
  normalizeExternalMobileFolder,
  normalizeExternalSyncRoots,
  validateExternalRoot,
} from "../../../../easy-sync/src/sync/external-roots";
import type { LANExternalRoot } from "../types";

addStrings("en", {
  "set.maxReceiveMB": "Largest file to receive (MB)",
  "set.maxReceiveMBDesc": "Files from other devices larger than this are not taken on this device; the sync log says which. 0 for no limit. Phones start at 200, computers with no limit.",
  "set.maxFileSizeMB": "Largest file to send (MB)",
  "set.maxFileSizeMBDesc": "Files larger than this are not sent to other devices and stay on this device. 0 for no limit. Set 1 to match a OneDrive sync limited to 1 MB.",
  "set.manualHeading": "Manual three-way sync",
  "set.manualOpen": "Open task panel",
  "set.manualOpenDesc": "Preview and run explicit folder-to-folder tasks with the HTTP server/client engine. Real-time sync must be stopped while a manual task runs.",
  "set.externalHeading": "Folders outside the vault",
  "set.externalDesc": "Sync folders outside the vault through the reserved _external/ prefix, like OneDrive's external roots. The archive folder .lan-vault-sync-history inside each root is never synced.",
  "set.externalAdd": "Add external folder",
  "set.externalAddDesc": "Enter an absolute path. Its remote name is generated from the folder name; files appear as _external/<name>/... on other devices.",
  "set.externalPathPlaceholder": "D:\\Notes or /Users/me/Notes",
  "set.externalAddButton": "Add",
  "set.externalEmpty": "No external folders configured.",
  "set.externalRemove": "Remove",
  "set.externalEnabled": "Sync this folder",
  "set.externalInvalid": "Enter an absolute path outside the vault.",
  "set.externalDuplicate": "That folder is already in the list.",
  "set.externalMobile": "Phone mount folder",
  "set.externalMobileDesc": "On a phone, _external/... is read from and written to this vault folder. It is excluded from normal vault sync, so files are not sent twice.",
  "set.externalMobilePlaceholder": "external",
  "set.historyOpen": "Open sync history",
  "set.historyOpenDesc": "Changes grouped by sync time, with added/modified/deleted files and before/after differences.",
  "set.storageHeading": "Storage location",
  "set.storageRoot": "LAN sync storage root",
  "set.storageRootDesc": "Where LAN sync keeps .lan-vault-sync, plugin state and manual sync files. Empty = plugin global external storage root / <vault name> (current: {path}; default E:/HOME/Runtime/<vault name>); absolute path = override external storage root, actual folder = <path>/<vault name>; relative path (e.g. . or .lan-sync-data) = inside the vault. Existing files are moved when changed.",
  "set.storageRootPlaceholder": "Empty = <external storage root>\\<vault name>",
  "set.storageSave": "Save",
  "set.storageRootSaved": "LAN sync storage location updated and files migrated.",
});

addStrings("zh", {
  "set.maxReceiveMB": "接收文件的大小上限（MB）",
  "set.maxReceiveMBDesc": "其他设备发来的文件超过此大小时，本设备不接收，同步日志会记下是哪些文件。填 0 表示不限。手机默认 200，电脑默认不限。",
  "set.maxFileSizeMB": "发送文件的大小上限（MB）",
  "set.maxFileSizeMBDesc": "超过此大小的文件不发送给其他设备，只留在本机。填 0 表示不限。填 1 可与限制为 1 MB 的 OneDrive 同步范围保持一致。",
  "set.manualHeading": "手动三方同步",
  "set.manualOpen": "打开任务面板",
  "set.manualOpenDesc": "用 HTTP 服务端/客户端引擎预览并执行明确的本机文件夹到对端共享根任务。执行手动任务时必须先停止实时同步。",
  "set.externalHeading": "库外文件夹",
  "set.externalDesc": "通过保留前缀 _external/ 同步库外目录，和 OneDrive 的库外根一致。每个根内的 .lan-vault-sync-history 归档目录不会参与同步。",
  "set.externalAdd": "添加库外文件夹",
  "set.externalAddDesc": "填绝对路径。远端名称按文件夹名生成，其他设备看到的是 _external/<名称>/...。",
  "set.externalPathPlaceholder": "D:\\Notes 或 /Users/me/Notes",
  "set.externalAddButton": "添加",
  "set.externalEmpty": "还没有配置库外文件夹。",
  "set.externalRemove": "移除",
  "set.externalEnabled": "同步这个文件夹",
  "set.externalInvalid": "请填一个库外的绝对路径。",
  "set.externalDuplicate": "这个文件夹已经在列表里了。",
  "set.externalMobile": "手机挂载文件夹",
  "set.externalMobileDesc": "手机上的 _external/... 会读写这个库内文件夹。它不参与普通库同步，避免同一批文件被发送两次。",
  "set.externalMobilePlaceholder": "external",
  "set.historyOpen": "打开同步历史",
  "set.historyOpenDesc": "按同步时间分组显示新增、修改、删除，以及修改前后的差异。",
  "set.storageHeading": "存储位置",
  "set.storageRoot": "局域网同步存储根目录",
  "set.storageRootDesc": "局域网同步保存 .lan-vault-sync、插件状态和手动同步配置的位置。留空 = 跟随插件总设置「库外存储根目录」并落到 <根目录>\\<库名>（当前：{path}；默认 E:\\HOME\\Runtime\\<库名>）；填绝对路径作为覆盖根，实际存到 <配置路径>\\<库名>；填相对路径（如 . 或 .lan-sync-data）= 存到库内该目录。修改后会自动迁移现有文件。",
  "set.storageRootPlaceholder": "留空 = <库外存储根目录>\\<库名>",
  "set.storageSave": "保存",
  "set.storageRootSaved": "已更新局域网同步存储位置并迁移文件。",
});

function makeCopyable(el: HTMLElement, getText: () => string): void {
  el.addClass("lan-sync-copyable");
  el.setAttribute("title", t("common.clickToCopy"));
  el.addEventListener("click", () => {
    navigator.clipboard
      .writeText(getText())
      .then(() => {
        new Notice(t("common.copied"), 1500);
      })
      .catch(() => {
        new Notice(t("common.copyFailed"), 2000);
      });
  });
}

export class LANSyncSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: LANSyncPlugin,
  ) {
    super(app, plugin);
  }

  private async addPeerFromInput(
    value: string,
    container: HTMLElement,
    clear: () => void,
  ): Promise<void> {
    const added = await this.plugin.addManualPeer(value);
    if (!added) return;

    clear();
    this._renderPeerList(container);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const canAcceptIncoming = supportsIncomingConnections();


    new Setting(containerEl)
      .setName(t("set.enable"))
      .setDesc(t("set.enableDesc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enabled)
          .onChange(async (value) => {
            this.plugin.settings.enabled = value;
            if (!value) this.plugin.settings.paused = false;
            await this.plugin.saveSettings();
            if (value) {
              await this.plugin.startSync();
            } else {
              await this.plugin.stopSync();
            }
          }),
      );

    new Setting(containerEl)
      .setName(t("set.deviceName"))
      .setDesc(t("set.deviceNameDesc"))
      .addText((text) =>
        text
          .setPlaceholder(t("set.deviceNamePlaceholder"))
          .setValue(this.plugin.settings.deviceName)
          .onChange(async (value) => {
            this.plugin.settings.deviceName = value;
            await this.plugin.saveSettings();
            this.plugin.restartSyncSoon();
          }),
      );

    // Plan 6.3: a device whose settings were copied from another has its ID.
    new Setting(containerEl)
      .setName(t("set.deviceId"))
      .setDesc(t("set.deviceIdDesc", { id: this.plugin.settings.deviceId }))
      .addButton((button) =>
        button.setButtonText(t("set.regenerateId")).onClick(async () => {
          const ok = await confirmDialog(this.app, t("set.regenerateId"), [t("set.regenerateIdConfirm")], t("set.regenerateId"));
          if (!ok) return;
          await this.plugin.regenerateDeviceId();
          this.display();
        }),
      );

    new Setting(containerEl)
      .setName(t("set.port"))
      .setDesc(
        canAcceptIncoming
          ? t("set.portDesc")
          : t("set.portDescOutbound"),
      )
      .addText((text) =>
        text
          .setPlaceholder(t("set.portPlaceholder"))
          .setValue(String(this.plugin.settings.port))
          .onChange(async (value) => {
            const port = parseInt(value, 10);
            if (!isNaN(port) && port > 1024 && port < 65536) {
              this.plugin.settings.port = port;
              await this.plugin.saveSettings();
              this.plugin.restartSyncSoon();
            }
          }),
      );

    // ─── Sync key ───────────────────────────────────────
    new Setting(containerEl).setName(t("set.syncKey")).setHeading();
    containerEl.createEl("p", {
      text: t("set.syncKeyIntro"),
      cls: "setting-item-description",
    });
    let keyInput: { setValue(v: string): unknown } | null = null;
    new Setting(containerEl)
      .setName(t("set.syncKey"))
      .setDesc(t("set.syncKeyDesc"))
      .addText((text) => {
        keyInput = text;
        text.setValue(this.plugin.settings.syncKey);
        text.inputEl.addEventListener("change", () => {
          void (async () => {
            const ok = await this.plugin.setSyncKey(text.getValue());
            if (!ok) {
              new Notice(t("set.syncKeyTooShort"));
              text.setValue(this.plugin.settings.syncKey);
            } else {
              this.display();
            }
          })();
        });
      })
      .addButton((button) =>
        button.setButtonText(t("common.copy")).onClick(async () => {
          await navigator.clipboard.writeText(this.plugin.settings.syncKey);
          new Notice(t("set.syncKeyCopied"));
        }),
      )
      .addButton((button) =>
        button.setButtonText(t("set.newKey")).onClick(async () => {
          // A new key starts a new group of devices: it gets its own vault
          // ID, which pairing passes on (plan 6.3).
          this.plugin.settings.vaultId = randomVaultId();
          await this.plugin.setSyncKey(generateSyncKey());
          keyInput?.setValue(this.plugin.settings.syncKey);
          new Notice(t("set.newKeySet"));
          this.display();
        }),
      );

    // ─── QR Code (Share This Device) ───────────────────
    new Setting(containerEl).setName(t("set.qrHeading")).setHeading();
    if (!canAcceptIncoming) {
      containerEl.createEl("p", {
        text: t("set.qrOutbound"),
        cls: "setting-item-description",
      });
    } else {
      containerEl.createEl("p", {
        text: t("set.qrIntro"),
        cls: "setting-item-description",
      });

      const ips = getLocalIPv4Addresses();

      if (ips.length === 0) {
        containerEl.createEl("p", {
          text: t("set.qrNoIp"),
          cls: "setting-item-description",
        });
      } else {
        const qrWrapper = containerEl.createDiv({ cls: "lan-sync-qr-section" });

        // Dropdown comes first so user picks IP before seeing the QR
        const qrCanvas = qrWrapper.createDiv({ cls: "lan-sync-qr-canvas" });
        const qrInfo = qrWrapper.createDiv({ cls: "lan-sync-qr-info" });

        let selectedIP = ips[0];

        const updateQR = async (ip: string) => {
          selectedIP = ip;
          // Always read the current port from settings (may have changed on this page)
          const currentPort = this.plugin.settings.port;
          const uri = buildPeerURI(ip, currentPort, this.plugin.settings.syncKey, this.plugin.getVaultId());
          qrInfo.empty();
          const addrEl = qrInfo.createEl("p", {
            text: t("set.qrAddress", { address: `${ip}:${currentPort}` }),
            cls: "lan-sync-qr-address",
          });
          makeCopyable(addrEl, () => `${ip}:${currentPort}`);
          const uriEl = qrInfo.createEl("p", {
            text: uri,
            cls: "lan-sync-qr-uri setting-item-description",
          });
          makeCopyable(uriEl, () => uri);
          await renderQRCode(qrCanvas, uri);
        };

        if (ips.length > 1) {
          new Setting(qrWrapper)
            .setName(t("set.networkInterface"))
            .setDesc(t("set.networkInterfaceDesc"))
            .addDropdown((drop) => {
              for (const ip of ips) {
                drop.addOption(ip, ip);
              }
              drop.setValue(selectedIP);
              drop.onChange(async (value) => {
                await updateQR(value);
              });
            });
          // Move the QR canvas/info below the dropdown
          qrWrapper.appendChild(qrCanvas);
          qrWrapper.appendChild(qrInfo);
        }

        // Initial render — fire-and-forget (renderQRCode errors are non-critical)
        void updateQR(selectedIP);
      }
    }

    // ─── Manual Peers ───────────────────────────────────
    new Setting(containerEl)
      .setName(t("set.autoSwitch"))
      .setDesc(t("set.autoSwitchDesc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoNetworkSwitch !== false)
          .onChange(async (value) => {
            this.plugin.settings.autoNetworkSwitch = value;
            await this.plugin.saveSettings();
            this.plugin.applyAutoNetworkSwitch();
          }),
      );

    new Setting(containerEl).setName(t("set.peersHeading")).setHeading();
    containerEl.createEl("p", {
      text: t("set.peersIntro"),
      cls: "setting-item-description",
    });

    const peerContainer = containerEl.createDiv();
    this._renderPeerList(peerContainer);

    let peerTextInput: import("obsidian").TextComponent;
    new Setting(containerEl)
      .setName(t("set.addDevice"))
      .addText((text) => {
        peerTextInput = text;
        text.setPlaceholder("192.168.1.100:53712");
        text.inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter") {
            void this.addPeerFromInput(text.getValue(), peerContainer, () => {
              text.setValue("");
            });
          }
        });
      })
      .addButton((btn) =>
        btn.setButtonText(t("common.add")).onClick(async () => {
          await this.addPeerFromInput(
            peerTextInput.getValue(),
            peerContainer,
            () => {
              peerTextInput.setValue("");
            },
          );
        }),
      );

    // ─── What to sync: one folder, ignored paths ────────
    new Setting(containerEl).setName(t("set.scopeHeading")).setHeading();

    this._renderSyncFolder(containerEl);
    this._renderFileTypes(containerEl);
    this._renderExternalSettings(containerEl);

    new Setting(containerEl)
      .setName(t("set.ignoredHeading"))
      .setDesc(
        t("set.ignoredDesc"),
      )
      .addTextArea((text) =>
        text
          .setPlaceholder(`${this.app.vault.configDir}/\n.trash/`)
          .setValue(this.plugin.settings.ignoredPaths.join("\n"))
          .onChange(async (value) => {
            this.plugin.settings.ignoredPaths = value
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean);
            await this.plugin.saveSettings();
            this.plugin.applyIgnoredPaths();
          }),
      );

    // ─── Manual Sync ─────────────────────────────────────
    new Setting(containerEl).setName(t("set.manualHeading")).setHeading();

    const syncContainer = containerEl.createDiv({
      cls: "lan-sync-manual-sync",
    });

    const progressBarOuter = syncContainer.createDiv({
      cls: "lan-sync-progress-bar-outer",
    });
    const progressBarInner = progressBarOuter.createDiv({
      cls: "lan-sync-progress-bar-inner",
    });
    progressBarInner.setCssProps({ "--lan-sync-progress": "0%" });

    const progressLabel = syncContainer.createDiv({
      cls: "lan-sync-progress-label",
    });
    progressLabel.setText(t("set.manualHint"));

    let isSyncing = false;

    new Setting(syncContainer)
      .setName(t("set.fullSync"))
      .setDesc(t("set.fullSyncDesc"))
      .addButton((btn) => {
        btn
          .setButtonText(t("set.syncNow"))
          .setCta()
          .onClick(async () => {
            if (isSyncing) return;
            isSyncing = true;
            btn.setDisabled(true);
            btn.setButtonText(t("set.syncing"));
            progressBarInner.setCssProps({ "--lan-sync-progress": "0%" });
            progressBarInner.removeClass("lan-sync-progress-complete");
            progressLabel.setText(t("set.starting"));

            try {
              await this.plugin.manualFullSync(
                (percent: number, message: string) => {
                  progressBarInner.setCssProps({ "--lan-sync-progress": `${percent}%` });
                  progressLabel.setText(`${Math.round(percent)}% — ${message}`);
                  if (percent >= 100) {
                    progressBarInner.addClass("lan-sync-progress-complete");
                  }
                },
              );
              new Notice(t("set.syncDone"));
            } catch {
              progressLabel.setText(t("set.syncFailedLabel"));
              progressBarInner.setCssProps({ "--lan-sync-progress": "100%" });
              progressBarInner.addClass("lan-sync-progress-error");
              new Notice(t("set.syncFailed"));
            } finally {
              isSyncing = false;
              btn.setDisabled(false);
              btn.setButtonText(t("set.syncNow"));
            }
          });
      });

    // ─── Advanced ───────────────────────────────────────
    new Setting(containerEl).setName(t("set.advanced")).setHeading();

    new Setting(containerEl)
      .setName(t("set.interval"))
      .setDesc(
        t("set.intervalDesc"),
      )
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.syncIntervalMs / 1000))
          .onChange(async (value) => {
            const secs = parseInt(value, 10);
            if (!isNaN(secs) && secs >= 0) {
              this.plugin.settings.syncIntervalMs = secs * 1000;
              await this.plugin.saveSettings();
              this.plugin.applySyncInterval();
            }
          }),
      );

    new Setting(containerEl)
      .setName(t("set.debug"))
      .setDesc(t("set.debugDesc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableDebugLog)
          .onChange(async (value) => {
            this.plugin.settings.enableDebugLog = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(t("set.maxReceiveMB"))
      .setDesc(t("set.maxReceiveMBDesc"))
      .addText((text) =>
        text.setValue(String(this.plugin.settings.maxReceiveMB)).onChange(async (value) => {
          const num = parseInt(value, 10);
          if (!isNaN(num) && num >= 0) {
            this.plugin.settings.maxReceiveMB = num;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(containerEl)
      .setName(t("set.maxFileSizeMB"))
      .setDesc(t("set.maxFileSizeMBDesc"))
      .addText((text) =>
        text.setValue(String(this.plugin.settings.maxFileSizeMB ?? 0)).onChange(async (value) => {
          const num = parseInt(value, 10);
          if (!isNaN(num) && num >= 0) {
            this.plugin.settings.maxFileSizeMB = num;
            await this.plugin.saveSettings();
            this.plugin.applyMaxFileSize();
          }
        }),
      );

    // ─── Storage location ───────────────────────────────
    new Setting(containerEl).setName(t("set.storageHeading")).setHeading();
    let storageInput: { getValue(): string; setValue(v: string): unknown } | null = null;
    const saveStorageRoot = async (): Promise<void> => {
      const input = storageInput;
      if (!input) return;
      const ok = await this.plugin.setStorageRoot(input.getValue());
      if (ok) {
        new Notice(t("set.storageRootSaved"));
        this.display();
      } else {
        input.setValue(this.plugin.settings.storageRoot ?? "");
      }
    };
    new Setting(containerEl)
      .setName(t("set.storageRoot"))
      .setDesc(t("set.storageRootDesc", { path: this.plugin.getEffectiveStorageRoot() }))
      .addText((text) => {
        storageInput = text;
        text
          .setPlaceholder(t("set.storageRootPlaceholder"))
          .setValue(this.plugin.settings.storageRoot ?? "");
        text.inputEl.addEventListener("change", () => {
          void saveStorageRoot();
        });
      })
      .addButton((btn) =>
        btn.setButtonText(t("set.storageSave")).onClick(() => {
          void saveStorageRoot();
        }),
      );

    // ─── Version history ────────────────────────────────
    new Setting(containerEl).setName(t("set.historyHeading")).setHeading();

    new Setting(containerEl)
      .setName(t("set.historyKeepDays"))
      .setDesc(t("set.historyKeepDaysDesc"))
      .addText((text) =>
        text.setValue(String(this.plugin.settings.historyKeepDays)).onChange(async (value) => {
          const num = parseInt(value, 10);
          if (!isNaN(num) && num >= 1 && num <= 3650) {
            this.plugin.settings.historyKeepDays = num;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(containerEl)
      .setName(t("set.historyMaxMB"))
      .setDesc(t("set.historyMaxMBDesc"))
      .addText((text) =>
        text.setValue(String(this.plugin.settings.historyMaxMB)).onChange(async (value) => {
          const num = parseInt(value, 10);
          if (!isNaN(num) && num >= 0) {
            this.plugin.settings.historyMaxMB = num;
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(containerEl)
      .setName(t("set.recoveryOpen"))
      .setDesc(t("set.recoveryOpenDesc"))
      .addButton((btn) =>
        btn.setButtonText(t("common.open")).onClick(() => {
          void this.plugin.activateRecoveryCenter();
        }),
      );

    new Setting(containerEl)
      .setName(t("set.historyOpen"))
      .setDesc(t("set.historyOpenDesc"))
      .addButton((btn) =>
        btn.setButtonText(t("common.open")).onClick(() => {
          void this.plugin.activateSyncHistoryView();
        }),
      );

    // ─── Sync Log ───────────────────────────────────────
    new Setting(containerEl).setName(t("set.logHeading")).setHeading();

    new Setting(containerEl)
      .setName(t("set.logEnable"))
      .setDesc(t("set.logEnableDesc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableSyncLog)
          .onChange(async (value) => {
            this.plugin.settings.enableSyncLog = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(t("set.logMax"))
      .setDesc(t("set.logMaxDesc"))
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.maxSyncLogEntries))
          .onChange(async (value) => {
            const num = parseInt(value, 10);
            if (!isNaN(num) && num > 0 && num <= 10000) {
              this.plugin.settings.maxSyncLogEntries = num;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName(t("set.logOpen"))
      .setDesc(t("set.logOpenDesc"))
      .addButton((btn) =>
        btn.setButtonText(t("common.open")).onClick(() => {
          void this.plugin.activateSyncLogView();
        }),
      );

    new Setting(containerEl)
      .setName(t("set.logClear"))
      .setDesc(t("set.logClearDesc"))
      .addButton((btn) =>
        btn
          .setButtonText(t("common.clear"))
          .setWarning()
          .onClick(async () => {
            await this.plugin.syncLogService?.clearAll();
            new Notice(t("set.logCleared"));
          }),
      );

    // ─── Manual three-way sync (merged module only) ─────
    new Setting(containerEl).setName(t("set.manualHeading")).setHeading();
    new Setting(containerEl)
      .setName(t("set.manualOpen"))
      .setDesc(t("set.manualOpenDesc"))
      .addButton((btn) =>
        btn.setButtonText(t("common.open")).onClick(() => {
          this.plugin.openManualSyncPanel();
        }),
      );
  }

  /**
   * 库外根：桌面端保存绝对路径；手机端只保存一个库内挂载目录。
   * 远端路径始终是 `_external/<安全名称>`，与 EasySync 的 OneDrive 库外目录
   * 使用同一套路径约定。
   */
  private _renderExternalSettings(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t("set.externalHeading")).setHeading();
    containerEl.createEl("p", {
      text: t("set.externalDesc"),
      cls: "setting-item-description",
    });

    if (Platform.isMobileApp) {
      new Setting(containerEl)
        .setName(t("set.externalMobile"))
        .setDesc(t("set.externalMobileDesc"))
        .addText((text) =>
          text
            .setPlaceholder(t("set.externalMobilePlaceholder"))
            .setValue(this.plugin.settings.mobileExternalFolder)
            .onChange(async (value) => {
              const normalized = normalizeExternalMobileFolder(value);
              if (!normalized) return;
              this.plugin.settings.mobileExternalFolder = normalized;
              await this.plugin.saveSettings();
              this.plugin.restartSyncSoon();
            }),
        );
      return;
    }

    this.plugin.settings.externalRoots = normalizeExternalSyncRoots(
      this.plugin.settings.externalRoots,
    ) as LANExternalRoot[];
    if (this.plugin.settings.externalRoots.length === 0) {
      containerEl.createEl("p", { text: t("set.externalEmpty"), cls: "lan-sync-muted" });
    }
    for (const root of this.plugin.settings.externalRoots) {
      new Setting(containerEl)
        .setName(root.label)
        .setDesc(`${root.absPath} → ${root.remoteSubpath}`)
        .addToggle((toggle) =>
          toggle.setValue(root.enabled).onChange(async (value) => {
            root.enabled = value;
            await this.plugin.saveSettings();
            this.plugin.restartSyncSoon();
          }),
        )
        .addButton((button) =>
          button
            .setButtonText(t("set.externalRemove"))
            .setWarning()
            .onClick(async () => {
              this.plugin.settings.externalRoots = this.plugin.settings.externalRoots.filter(
                (item) => item.id !== root.id,
              );
              await this.plugin.saveSettings();
              this.plugin.restartSyncSoon();
              this.display();
            }),
        );
    }

    let pathInput: { getValue(): string; setValue(value: string): unknown } | null = null;
    new Setting(containerEl)
      .setName(t("set.externalAdd"))
      .setDesc(t("set.externalAddDesc"))
      .addText((text) => {
        pathInput = text;
        text.setPlaceholder(t("set.externalPathPlaceholder"));
      })
      .addButton((button) =>
        button.setButtonText(t("set.externalAddButton")).onClick(async () => {
          const raw = pathInput?.getValue().trim() ?? "";
          if (!raw || !isAbsoluteLocalPath(raw)) {
            new Notice(t("set.externalInvalid"));
            return;
          }
          const existing = this.plugin.settings.externalRoots;
          const normalizedAbs = raw.replace(/[\\/]+$/, "").toLowerCase();
          if (existing.some((root) => root.absPath.replace(/[\\/]+$/, "").toLowerCase() === normalizedAbs)) {
            new Notice(t("set.externalDuplicate"));
            return;
          }
          const label = raw.split(/[\\/]/).filter(Boolean).pop() || "external";
          const remoteSubpath = defaultRemoteSubpath(label, existing);
          const validation = validateExternalRoot({
            absPath: raw,
            remoteSubpath,
            existingRoots: existing,
            vaultBasePath: this._vaultBasePath(),
            vaultPrefixConflict: this.app.vault.getAbstractFileByPath("_external") !== null,
          });
          if (!validation.ok) {
            new Notice(validation.reason);
            return;
          }
          existing.push({
            id: `external-${Date.now()}`,
            absPath: raw,
            label,
            remoteSubpath,
            includePaths: [],
            enabled: true,
          });
          await this.plugin.saveSettings();
          this.plugin.restartSyncSoon();
          this.display();
        }),
      );
  }

  private _vaultBasePath(): string | undefined {
    const adapter = this.app.vault.adapter as { getBasePath?: () => string };
    try {
      return typeof adapter.getBasePath === "function" ? adapter.getBasePath() : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Sync only one folder (settings.syncFolder). The folder is picked from
   * the vault's own folders, the same on a computer and a phone; one set
   * before that no longer exists is marked.
   */
  private _renderSyncFolder(containerEl: HTMLElement): void {
    const raw = this.plugin.settings.syncFolder ?? "";
    const folder = normalizeSyncFolder(raw);
    const setting = new Setting(containerEl).setName(t("set.syncFolder")).setDesc(t("set.syncFolderDesc"));
    const current = setting.controlEl.createSpan({
      text: folder === "" ? t("set.syncFolderWhole") : raw.trim(),
      cls: "lan-sync-sync-folder",
    });
    current.setAttribute("title", folder === "" ? t("set.syncFolderWhole") : raw.trim());
    if (folder !== "" && !(folder !== null && this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) {
      setting.controlEl.createSpan({ text: t("set.syncFolderMissing"), cls: "lan-sync-state-error" });
    }
    setting.addButton((button) =>
      button.setButtonText(t("set.syncFolderChoose")).onClick(() => {
        new FolderSuggestModal(this.app, (path) => {
          void this._setSyncFolder(path);
        }).open();
      }),
    );
    setting.addButton((button) =>
      button.setButtonText(t("scope.open")).onClick(() => {
        void this.plugin.activateSyncScopeView();
      }),
    );
  }

  private async _setSyncFolder(path: string): Promise<void> {
    if (path === (this.plugin.settings.syncFolder ?? "")) return;
    this.plugin.settings.syncFolder = path;
    await this.plugin.saveSettings();
    this.plugin.restartSyncSoon();
    this.display();
  }

  /** Extensions are separated by commas or whitespace; empty = all types. */
  private _renderFileTypes(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName(t("set.fileTypes"))
      .setDesc(t("set.fileTypesDesc"))
      .addTextArea((text) =>
        text
          .setPlaceholder("md, png, jpg, docx, pptx, py, ts")
          .setValue((this.plugin.settings.allowedExtensions ?? []).join(", "))
          .onChange(async (value) => {
            const extensions = normalizeAllowedExtensions(
              value.split(/[,，\s]+/u),
            );
            this.plugin.settings.allowedExtensions = extensions;
            await this.plugin.saveSettings();
            this.plugin.applyAllowedExtensions();
          }),
      );
  }

  private _renderPeerList(container: HTMLElement): void {
    container.empty();
    for (let i = 0; i < this.plugin.settings.manualPeers.length; i++) {
      const peer = this.plugin.settings.manualPeers[i];
      const row = container.createDiv({ cls: "lan-sync-peer-row" });
      const peerSpan = row.createSpan({ text: peer });
      makeCopyable(peerSpan, () => peer);
      const removeBtn = row.createEl("button", {
        text: "✕",
        cls: "lan-sync-peer-remove",
      });
      removeBtn.addEventListener("click", () => {
        void (async () => {
          await this.plugin.removeManualPeer(peer);
          this._renderPeerList(container);
        })();
      });
    }
  }
}
