/**
 * 合并挂载编辑弹窗：两个独立来源，树上合成一个挂载项。
 *
 * 只保存来源路径与显示配置，不移动/复制任何文件。树上的叠加规则由
 * features/mergedMount.ts 负责；本文件只做输入校验和落配置。
 */
import { Modal, Notice, Setting, type TextComponent } from 'obsidian';
import type VirtualTreePlugin from '../main';
import { compileFilter, validateMountPath } from '../features/mountFilter';
import { exists, isDirectory } from '../features/extFs';
import { isRemotePath, validRemotePath } from '../features/remotePath';
import { isBaiduPath } from '../features/baiduPath';
import { isGitRepoPath } from '../features/gitRepoPath';
import { BaiduPanMountModal } from './baiduPanModal';
import { GitRepoMountModal } from './gitRepoModal';
import {
  hasSystemPicker,
  pickExternalPath,
  rememberedDirFor,
  startDirFor,
} from '../features/systemDialog';
import { isMergedMount, mergedSourcePaths, mountDisplayName, type ExternalMount } from '../types';

function normalizePath(raw: string): string {
  const s = raw.trim();
  // 远端虚拟路径的 `://` 不能被当成尾部分隔符剥掉（否则 bdpan:/// 会变成
  // `bdpan:`）；只剥路径主体末尾的斜杠，保留 scheme 的 `//`。
  if (isRemotePath(s)) {
    const m = s.match(/^([a-z][a-z0-9+.-]*:\/\/)(.*)$/i);
    if (m) return m[1] + m[2].replace(/\/+$/, '');
  }
  return s.replace(/[\\/]+$/, '');
}

function pathKey(raw: string): string {
  return normalizePath(raw).replace(/\\/g, '/').toLowerCase();
}

function containsPath(parent: string, child: string): boolean {
  const p = pathKey(parent);
  const c = pathKey(child);
  return c === p || c.startsWith(`${p}/`);
}

export class MergedMountModal extends Modal {
  private readonly plugin: VirtualTreePlugin;
  private readonly editing: ExternalMount | null;
  private sources: [string, string];
  private label: string;
  private include: string;
  private exclude: string;
  private refreshSeconds: string;
  private enabled: boolean;
  private sourceInputs: Array<TextComponent | null> = [null, null];
  private errorEl: HTMLElement | null = null;

  constructor(plugin: VirtualTreePlugin, mount?: ExternalMount) {
    super(plugin.app);
    this.plugin = plugin;
    this.editing = mount ?? null;
    const existing = mount && isMergedMount(mount) ? mergedSourcePaths(mount) : [];
    this.sources = [existing[0] ?? '', existing[1] ?? ''];
    this.label = mount?.label ?? '';
    this.include = mount?.include ?? '';
    this.exclude = mount?.exclude ?? 'node_modules|[\\\\/]\\.git[\\\\/]';
    this.refreshSeconds = String(mount?.refreshSeconds ?? 0);
    this.enabled = mount?.enabled ?? true;
  }

  onOpen(): void {
    this.titleEl.setText(this.editing ? '编辑合并挂载' : '合并挂载两个来源');
    this.display();
  }

  private display(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.sourceInputs = [null, null];
    this.errorEl = null;

    contentEl.createEl('p', {
      cls: 'setting-item-description',
      text:
        '两个来源在磁盘/云端上仍然独立，虚拟文档树里会合成一个挂载项。来源可以是本地文件夹、百度网盘目录（bdpan://），也可以是 GitHub/Gitee 仓库目录（github:// / gitee://）。同名文件夹会递归合并；同名文件按来源顺序保留第一个，被遮盖的会在行尾标“同名”。',
    });

    for (let i = 0; i < 2; i += 1) {
      const row = new Setting(contentEl)
        .setName(`来源 ${i + 1}`)
        .setDesc(i === 0 ? '主来源：同名文件/目录优先取这一边。' : '副来源：补充主来源没有的条目。');
      row.addText((t) => {
        this.sourceInputs[i] = t;
        t
          .setPlaceholder('D:\\资料\\项目A、bdpan://sync 或 github://owner/repo@main')
          .setValue(this.sources[i])
          .onChange((v) => {
            this.sources[i] = v;
          });
        t.inputEl.style.width = '100%';
        return t;
      });
      row.addButton((b) =>
        b
          .setButtonText('本地')
          .setTooltip('从系统资源管理器选择本地文件夹')
          .onClick(() => void this.pickSource(i)),
      );
      row.addButton((b) =>
        b
          .setButtonText('百度网盘')
          .setTooltip('从百度网盘选择一个云端目录')
          .onClick(() => this.pickBaiduSource(i)),
      );
      row.addButton((b) =>
        b
          .setButtonText('Git 仓库')
          .setTooltip('从 GitHub / Gitee 选择一个仓库目录')
          .onClick(() => this.pickGitSource(i)),
      );
    }

    new Setting(contentEl)
      .setName('显示名称')
      .setDesc('留空则显示两个来源名，例如“项目A + 同步空间”。')
      .addText((t) =>
        t
          .setPlaceholder('项目合集')
          .setValue(this.label)
          .onChange((v) => {
            this.label = v;
          }),
      );

    new Setting(contentEl)
      .setName('包含正则')
      .setDesc('只保留相对路径或文件名匹配的条目；留空 = 全部。')
      .addText((t) =>
        t
          .setPlaceholder('例如 \\.(md|pdf)$')
          .setValue(this.include)
          .onChange((v) => {
            this.include = v;
          }),
      );

    new Setting(contentEl)
      .setName('排除正则')
      .setDesc('命中即隐藏（目录命中会整棵剪掉）；默认排除 node_modules 与 .git。')
      .addText((t) =>
        t
          .setPlaceholder('例如 node_modules|[\\\\/]\\.git[\\\\/]')
          .setValue(this.exclude)
          .onChange((v) => {
            this.exclude = v;
          }),
      );

    new Setting(contentEl)
      .setName('自动刷新')
      .setDesc('秒数；0 = 只手动刷新。')
      .addText((t) =>
        t
          .setPlaceholder('0')
          .setValue(this.refreshSeconds)
          .onChange((v) => {
            this.refreshSeconds = v;
          }),
      );

    new Setting(contentEl)
      .setName('启用')
      .setDesc('关闭后不显示这个合并挂载，配置保留。')
      .addToggle((t) =>
        t.setValue(this.enabled).onChange((v) => {
          this.enabled = v;
        }),
      );

    this.errorEl = contentEl.createDiv({ cls: 'logseq-mount-modal-error' });

    new Setting(contentEl)
      .addButton((b) =>
        b
          .setButtonText(this.editing ? '保存' : '创建合并挂载')
          .setCta()
          .onClick(() => void this.save()),
      )
      .addButton((b) => b.setButtonText('取消').onClick(() => this.close()));
  }

  private async pickSource(index: number): Promise<void> {
    if (!hasSystemPicker()) {
      new Notice('当前环境没有系统文件夹选择器，请直接输入绝对路径。');
      return;
    }
    const current = this.sources[index].trim();
    const picked = await pickExternalPath({
      kind: 'folder',
      title: `选择来源文件夹 ${index + 1}`,
      startDir: startDirFor(
        isRemotePath(current) ? '' : current,
        isRemotePath(current) ? false : isDirectory(current),
        this.plugin.settings.mountPickDir ?? '',
      ),
    });
    if (!picked) return;
    this.sources[index] = picked;
    this.sourceInputs[index]?.setValue(picked);
    this.plugin.settings.mountPickDir = rememberedDirFor(picked, 'folder') || this.plugin.settings.mountPickDir;
    await this.plugin.saveSettings();
  }

  private pickBaiduSource(index: number): void {
    new BaiduPanMountModal(this.plugin, {
      onPick: ({ vPath }) => {
        this.sources[index] = vPath;
        this.sourceInputs[index]?.setValue(vPath);
      },
    }).open();
  }

  private pickGitSource(index: number): void {
    new GitRepoMountModal(this.plugin, {
      onPick: ({ vPath, isDir }) => {
        if (!isDir) {
          new Notice('合并挂载只能选择 Git 仓库里的目录，不能选择单个文件。');
          return;
        }
        this.sources[index] = vPath;
        this.sourceInputs[index]?.setValue(vPath);
      },
    }).open();
  }

  private showError(text: string): void {
    if (!this.errorEl) {
      this.errorEl = this.contentEl.createDiv({ cls: 'logseq-mount-modal-error' });
    }
    this.errorEl.setText(text);
  }

  private async save(): Promise<void> {
    const paths = this.sources.map(normalizePath);
    for (let i = 0; i < paths.length; i += 1) {
      const p = paths[i];
      if (!p) {
        this.showError(`来源 ${i + 1} 不能为空。`);
        return;
      }
      if (isRemotePath(p)) {
        if (!isBaiduPath(p) && !isGitRepoPath(p)) {
          this.showError(`来源 ${i + 1}：云端来源只支持百度网盘 bdpan:// 或 GitHub/Gitee 仓库目录。`);
          return;
        }
        if (!validRemotePath(p)) {
          this.showError(`来源 ${i + 1}：不是合法的云端路径：${p}`);
          return;
        }
        continue;
      }
      const pathError = validateMountPath(p);
      if (pathError) {
        this.showError(`来源 ${i + 1}：${pathError}`);
        return;
      }
      if (!exists(p) || !isDirectory(p)) {
        this.showError(`来源 ${i + 1} 不是存在的文件夹：${p}`);
        return;
      }
    }
    if (pathKey(paths[0]) === pathKey(paths[1])) {
      this.showError('两个来源不能是同一个文件夹。');
      return;
    }
    // 父子目录检查只对本地路径有意义：云端虚拟路径无法与本地目录形成
    // 磁盘父子关系，而且百度目录也不能被本地路径包含。
    if (!isRemotePath(paths[0]) && !isRemotePath(paths[1])) {
      if (containsPath(paths[0], paths[1]) || containsPath(paths[1], paths[0])) {
        this.showError('两个来源不能互相包含（父子目录会让叠加树无限重复）。');
        return;
      }
    }

    const compiled = compileFilter({ include: this.include, exclude: this.exclude });
    if (compiled.errors.include) {
      this.showError(`包含正则无效：/${compiled.errors.include}/`);
      return;
    }
    if (compiled.errors.exclude) {
      this.showError(`排除正则无效：/${compiled.errors.exclude}/`);
      return;
    }
    const secs = Number(this.refreshSeconds);
    if (!Number.isFinite(secs) || secs < 0) {
      this.showError('自动刷新必须是秒数（0 表示关闭）。');
      return;
    }

    if (this.editing) {
      const m = this.editing;
      m.kind = 'merged';
      m.sources = paths;
      m.path = paths[0];
      m.label = this.label;
      m.include = this.include;
      m.exclude = this.exclude;
      m.refreshSeconds = Math.min(secs, 3600);
      m.enabled = this.enabled;
      await this.plugin.saveSettings();
      this.plugin.refreshMounts();
      new Notice(`已更新 ${mountDisplayName(m)}`);
      this.close();
      return;
    }

    await this.plugin.addMount({
      kind: 'merged',
      path: paths[0],
      sources: paths,
      label: this.label,
      include: this.include,
      exclude: this.exclude,
      refreshSeconds: Math.min(secs, 3600),
      pinned: false,
    });
    new Notice('合并挂载已创建');
    this.close();
  }
}
