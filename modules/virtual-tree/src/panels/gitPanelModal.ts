/**
 * 本地 Git 管理弹窗(思源 git-dock + git-local-dialogs 的面板对齐):
 * 状态列表(暂存/取消暂存/diff 预览)+ 提交 + 拉取/推送 + 提交历史。
 *
 * 入口:挂载面板 external 目录行/挂载头行右键「Git 管理…」(目录在仓库里才有
 * 这一项——findRepoRoot 探测;探测在点击时做,菜单构建不等 git)。
 */

import { Modal, Notice, type App } from 'obsidian';
import {
  findRepoRoot,
  gitLocalCommit,
  gitLocalCommitFiles,
  gitLocalDiff,
  gitLocalFileAt,
  gitLocalHistoryFiles,
  gitLocalLog,
  gitLocalPull,
  gitLocalPushCurrent,
  gitLocalShow,
  gitLocalShowStat,
  gitLocalStage,
  gitLocalStatus,
  gitLocalUnstage,
  isGitLocalAvailable,
  type GitLogEntry,
  type GitStatus,
  type GitStatusEntry,
} from '../features/gitLocal';
import { openContentDiffInVSCode } from '../../../shared/vscodeDiff';

/** 目录历史里一次提交改了多个文件时，选一个文件用 VS Code 比较。 */
class GitCommitFilesModal extends Modal {
  constructor(
    app: App,
    private readonly shortSha: string,
    private readonly files: string[],
    private readonly onPick: (filePath: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('lgp-git-modal');
    this.contentEl.createEl('h3', { text: `用 VSCode 比较差异 · ${this.shortSha}` });
    const list = this.contentEl.createDiv({ cls: 'lgp-git-modal__list' });
    for (const file of this.files) {
      const row = list.createDiv({ cls: 'lgp-git-modal__row' });
      row.createSpan({ cls: 'lgp-git-modal__path', text: file, attr: { title: file } });
      const btn = row.createEl('button', { text: '用 VSCode 打开比较', cls: 'lgp-git-modal__diffbtn' });
      row.addEventListener('click', () => this.onPick(file));
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.onPick(file);
      });
    }
    if (!this.files.length) {
      list.createDiv({ cls: 'lgp-git-modal__empty', text: '该提交没有文件变更。' });
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** 状态码 → 展示徽标(暂存区 X 优先,其次工作区 Y,?? 未跟踪)。 */
function badgeOf(e: GitStatusEntry): { text: string; cls: string } {
  if (e.untracked) return { text: '??', cls: 'lgp-git__badge--untracked' };
  if (e.conflicted) return { text: e.index + e.worktree, cls: 'lgp-git__badge--conflict' };
  const code = e.index !== ' ' && e.index !== '?' ? e.index : e.worktree;
  return { text: code, cls: 'lgp-git__badge' };
}

export class GitPanelModal extends Modal {
  private repoRoot: string | null = null;
  private status: GitStatus | null = null;
  private logEntries: GitLogEntry[] = [];
  private busy = false;
  /** 目录历史：目录相对仓库根的路径 + 历史里出现过的文件（懒加载一次）。 */
  private historyBase = '';
  private historyFiles: string[] | null = null;
  private historyFilter = '';

  constructor(
    app: App,
    private targetAbs: string,
    private title: string,
    /** history = 只读版本历史（虚拟文档树右键入口），不显示暂存/提交区。 */
    private readonly mode: 'manage' | 'history' = 'manage',
    /** 目标是文件夹：历史包含子文件，并提供按文件筛选。 */
    private readonly targetIsDir = false,
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    // 宽度/滚动类必须加在最外层 .modal 上，加在 .modal-content 上会被宿主窄弹窗裁切。
    this.modalEl.addClass('lgp-git-modal');
    contentEl.createEl('h3', {
      text: `${this.mode === 'history' ? 'Git 版本历史' : 'Git 管理'}:${this.title}`,
    });
    if (!(await isGitLocalAvailable())) {
      contentEl.createEl('p', { text: 'git 不可用:请确认本机安装了 Git 并在 PATH 中(Obsidian 桌面端)。' });
      return;
    }
    this.repoRoot = await findRepoRoot(this.targetAbs);
    if (!this.repoRoot) {
      contentEl.createEl('p', { text: '该目录不在 Git 仓库里。' });
      return;
    }
    if (this.mode === 'history') {
      this.historyBase = this.repoRelativePath();
      await this.showLog(this.historyBase);
    } else await this.refresh();
  }

  /** 目标相对仓库根的路径（文件/目录都在仓库根时为空，表示整个仓库）。 */
  private repoRelativePath(): string {
    if (!this.repoRoot) return '';
    const abs = this.targetAbs.replace(/\\/g, '/').replace(/\/+$/, '');
    const root = this.repoRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    if (abs === root) return '';
    return abs.startsWith(root + '/') ? abs.slice(root.length + 1) : '';
  }

  private async refresh(): Promise<void> {
    if (!this.repoRoot) return;
    try {
      this.status = await gitLocalStatus(this.repoRoot);
    } catch (e) {
      new Notice(`git status 失败:${(e as Error)?.message ?? '未知错误'}`);
      return;
    }
    this.renderStatus();
  }

  /** busy 包装:进行中禁点,结束按需重渲。 */
  private async run(fn: () => Promise<string | void>, done?: () => void): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const info = this.contentEl.querySelector('.lgp-git-modal__info') as HTMLElement | null;
    // history 模式的 info 是「版本历史(N) · path」标题,不能被执行态覆盖。
    if (this.mode === 'manage' && info) info.textContent = '执行中…';
    try {
      const out = await fn();
      if (typeof out === 'string' && out.trim()) new Notice(out.trim().slice(0, 400));
    } catch (e) {
      new Notice(`${(e as Error)?.message ?? '操作失败'}`, 8000);
    } finally {
      this.busy = false;
      done?.();
    }
  }

  private renderStatus(): void {
    const { contentEl } = this;
    contentEl.empty();
    const st = this.status;
    if (!st || !this.repoRoot) return;
    const head = contentEl.createDiv({ cls: 'lgp-git-modal__info' });
    const branchText = st.detached
      ? `HEAD detached @ ${st.head || '(空仓库)'}`
      : `${st.branch || '(无分支)'}${st.upstream ? ` → ${st.upstream}` : ''}${
          st.ahead || st.behind ? ` [↑${st.ahead} ↓${st.behind}]` : ''
        }`;
    head.textContent = `${branchText} · ${st.entries.length} 个变更 · ${this.repoRoot}`;

    const bar = contentEl.createDiv({ cls: 'lgp-git-modal__bar' });
    const mkBtn = (text: string, cls: string, fn: () => void) => {
      const b = bar.createEl('button', { text, cls });
      b.addEventListener('click', () => {
        if (this.busy) return;
        fn();
      });
      return b;
    };
    mkBtn('刷新', '', () => void this.refresh());
    mkBtn('拉取', '', () =>
      void this.run(() => gitLocalPull(this.repoRoot!), () => void this.refresh()),
    );
    mkBtn('推送', '', () =>
      void this.run(() => gitLocalPushCurrent(this.repoRoot!).then(() => '已推送'), () => void this.refresh()),
    );
    mkBtn('历史', '', () => void this.showLog());

    // 提交区:信息输入 + 提交(只提交已暂存;没有暂存条目时给提示)
    const commitBox = contentEl.createDiv({ cls: 'lgp-git-modal__commit' });
    const msgInput = commitBox.createEl('textarea', {
      cls: 'lgp-git-modal__msg',
      attr: { placeholder: '提交信息(只提交已暂存的变更)…', rows: '2', spellcheck: 'false' },
    });
    const commitBtn = commitBox.createEl('button', { cls: 'mod-cta', text: '提交' });
    commitBtn.addEventListener('click', () => {
      const msg = msgInput.value.trim();
      if (!msg) {
        new Notice('请填写提交信息');
        return;
      }
      void this.run(async () => {
        await gitLocalCommit(this.repoRoot!, msg);
        return '已提交';
      }, () => {
        msgInput.value = '';
        void this.refresh();
      });
    });

    // 变更列表
    const list = contentEl.createDiv({ cls: 'lgp-git-modal__list' });
    if (!st.entries.length) {
      list.createDiv({ cls: 'lgp-git-modal__empty', text: '工作区干净,没有变更。' });
      return;
    }
    for (const e of st.entries) {
      const row = list.createDiv({ cls: 'lgp-git-modal__row' });
      const badge = badgeOf(e);
      row.createSpan({ cls: `lgp-git-modal__badge ${badge.cls}`, text: badge.text });
      const nameEl = row.createSpan({ cls: 'lgp-git-modal__path', text: e.origPath ? `${e.origPath} → ${e.path}` : e.path });
      if (e.staged) nameEl.addClass('lgp-git-modal__path--staged');
      // 点击条目 = 暂存/取消暂存(思源 git 面板同款);diff 按钮独立
      row.addEventListener('click', () => {
        void this.run(
          async () => {
            if (e.staged) await gitLocalUnstage(this.repoRoot!, [e.path]);
            else await gitLocalStage(this.repoRoot!, [e.path]);
          },
          () => void this.refresh(),
        );
      });
      const diffBtn = row.createEl('button', { text: 'diff', cls: 'lgp-git-modal__diffbtn' });
      diffBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const existed = row.nextElementSibling?.classList.contains('lgp-git-modal__patch');
        list.querySelectorAll('.lgp-git-modal__patch').forEach((el) => el.remove());
        if (existed) return;
        void this.run(async () => {
          const text = await gitLocalDiff(this.repoRoot!, {
            staged: e.staged && !e.unstaged,
            path: e.path,
            untracked: e.untracked,
          });
          const pre = document.createElement('pre');
          pre.className = 'lgp-git-modal__patch';
          pre.textContent = text || '(无差异)';
          row.after(pre);
        });
      });
    }
  }

  /** 把某个文件在提交前后两个版本的全文写入临时文件，交给 VS Code 并排比较。 */
  private async openCommitFileInVSCode(sha: string, short: string, filePath: string): Promise<void> {
    if (!this.repoRoot || !filePath) return;
    try {
      const oldContent = await gitLocalFileAt(this.repoRoot, `${sha}^`, filePath);
      const newContent = await gitLocalFileAt(this.repoRoot, sha, filePath);
      await openContentDiffInVSCode({
        fileName: filePath.split('/').pop() || filePath,
        leftContent: oldContent,
        rightContent: newContent,
        leftLabel: `${short}^`,
        rightLabel: short,
      });
    } catch (e) {
      new Notice(`用 VSCode 打开比较失败:${(e as Error)?.message ?? '未知错误'}`, 8000);
    }
  }

  /** 目录聚合历史：一次提交可能改多个文件，先让用户挑一个再打开比较。 */
  private async pickCommitFileForVSCode(sha: string, short: string, pathFilter: string): Promise<void> {
    if (!this.repoRoot) return;
    try {
      const files = await gitLocalCommitFiles(this.repoRoot, sha, pathFilter || undefined);
      if (!files.length) {
        new Notice('该提交在此目录下没有文件变更。');
        return;
      }
      if (files.length === 1) {
        await this.openCommitFileInVSCode(sha, short, files[0]);
        return;
      }
      new GitCommitFilesModal(this.app, short, files.slice(0, 300), (file) => {
        void this.openCommitFileInVSCode(sha, short, file);
      }).open();
    } catch (e) {
      new Notice(`读取提交文件列表失败:${(e as Error)?.message ?? '未知错误'}`, 8000);
    }
  }

  private async showLog(filterPath = this.historyBase): Promise<void> {
    if (!this.repoRoot) return;
    this.historyFilter = filterPath;
    try {
      this.logEntries = await gitLocalLog(this.repoRoot, {
        limit: 100,
        path: filterPath || undefined,
      });
    } catch (e) {
      new Notice(`git log 失败:${(e as Error)?.message ?? '未知错误'}`);
      return;
    }
    // 目录历史：懒加载「历史里出现过的文件」，供下拉按文件筛选。只扫一次。
    const folderHistory = this.mode === 'history' && this.targetIsDir;
    if (folderHistory && this.historyFiles === null) {
      try {
        this.historyFiles = await gitLocalHistoryFiles(this.repoRoot, this.historyBase, 300);
      } catch {
        this.historyFiles = [];
      }
    }
    const folderAll = folderHistory && filterPath === this.historyBase;

    const { contentEl } = this;
    contentEl.empty();
    const head = contentEl.createDiv({ cls: 'lgp-git-modal__info' });
    if (this.mode === 'history') {
      const label = folderAll
        ? `${filterPath || '仓库根'}(含子文件)`
        : filterPath || '仓库根';
      head.textContent = `版本历史(${this.logEntries.length}) · ${label}`;
    } else {
      head.textContent = filterPath
        ? `提交历史(${this.logEntries.length}) · ${filterPath}`
        : `提交历史(${this.logEntries.length})`;
    }
    const bar = contentEl.createDiv({ cls: 'lgp-git-modal__bar' });
    if (this.mode === 'manage') {
      const backBtn = bar.createEl('button', { text: '← 返回状态' });
      backBtn.addEventListener('click', () => this.renderStatus());
    } else {
      const refreshBtn = bar.createEl('button', { text: '刷新' });
      refreshBtn.addEventListener('click', () => {
        // 目录可能新增/删除了文件，刷新时一并重扫文件清单。
        if (folderHistory) this.historyFiles = null;
        void this.showLog(this.historyFilter);
      });
      if (folderHistory) {
        // 目录历史默认聚合子文件；选中某个文件后只看该文件的提交与 patch。
        const files = this.historyFiles ?? [];
        const select = bar.createEl('select', {
          cls: 'dropdown lgp-git-modal__filefilter',
          attr: { title: '按文件筛选；最多列出最近 400 个有提交的文件' },
        });
        const allOpt = document.createElement('option');
        allOpt.value = '';
        allOpt.textContent = '全部文件（含子目录）';
        select.appendChild(allOpt);
        for (const f of files) {
          if (f === this.historyBase) continue;
          const rel = this.historyBase && f.startsWith(this.historyBase + '/')
            ? f.slice(this.historyBase.length + 1)
            : f;
          const opt = document.createElement('option');
          opt.value = f;
          opt.textContent = rel;
          opt.title = f;
          select.appendChild(opt);
        }
        select.value = filterPath === this.historyBase ? '' : filterPath;
        if (select.value !== (filterPath === this.historyBase ? '' : filterPath)) {
          // 目标文件不在最近 300 条历史的文件清单里：补一个选项，别让筛选静默失效。
          const opt = document.createElement('option');
          opt.value = filterPath;
          opt.textContent = filterPath;
          opt.title = filterPath;
          select.appendChild(opt);
          select.value = filterPath;
        }
        select.addEventListener('change', () => {
          void this.showLog(select.value || this.historyBase);
        });
      }
    }
    const list = contentEl.createDiv({ cls: 'lgp-git-modal__list' });
    if (!this.logEntries.length) {
      list.createDiv({
        cls: 'lgp-git-modal__empty',
        text: folderAll
          ? '该目录没有 Git 提交记录(含子文件)。'
          : filterPath
            ? '该路径没有 Git 提交记录。'
            : '空仓库,还没有提交。',
      });
      return;
    }
    for (const c of this.logEntries) {
      const row = list.createDiv({ cls: 'lgp-git-modal__row' });
      row.createSpan({ cls: 'lgp-git-modal__badge', text: c.short });
      const main = row.createDiv({ cls: 'lgp-git-modal__logmain' });
      main.createDiv({ cls: 'lgp-git-modal__logsubject', text: c.subject });
      main.createDiv({ cls: 'lgp-git-modal__logmeta', text: `${c.author} · ${c.date}` });
      const directPath = !folderAll && filterPath ? filterPath : '';
      const compareTitle = directPath
        ? `在 VS Code 中比较 ${directPath} 的 ${c.short}^ 与 ${c.short}`
        : '选择该提交改到的文件，用 VS Code 并排比较';
      const triggerVscodeCompare = (btn: HTMLButtonElement) => {
        if (btn.disabled) return;
        btn.disabled = true;
        const job = directPath
          ? this.openCommitFileInVSCode(c.sha, c.short, directPath)
          : this.pickCommitFileForVSCode(c.sha, c.short, filterPath);
        void job.finally(() => {
          btn.disabled = false;
        });
      };
      // 行内直接给出入口，不必先展开 patch 才能看到。
      const rowVscodeBtn = row.createEl('button', {
        text: '用 VSCode 打开差异',
        cls: 'lgp-git-modal__diffbtn lgp-git-modal__vscode-btn',
        attr: { title: compareTitle },
      });
      rowVscodeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        triggerVscodeCompare(rowVscodeBtn);
      });
      // 点击 = 展开 patch(git show)。目录聚合视图用 --stat 概览，避免把整棵
      // 子树的几十 MB patch 拉进 DOM；选定单文件后仍是完整 patch。
      row.addEventListener('click', () => {
        const existed = row.nextElementSibling?.hasAttribute('data-git-patch');
        list.querySelectorAll('[data-git-patch]').forEach((el) => el.remove());
        if (existed) return;
        void this.run(async () => {
          const path = filterPath || undefined;
          const text = folderAll
            ? await gitLocalShowStat(this.repoRoot!, c.sha, path)
            : await gitLocalShow(this.repoRoot!, c.sha, path);
          const box = document.createElement('div');
          box.className = 'lgp-git-modal__patchbox';
          box.dataset.gitPatch = '1';
          const actions = document.createElement('div');
          actions.className = 'lgp-git-modal__patch-actions';
          const vscodeBtn = document.createElement('button');
          vscodeBtn.textContent = '用 VSCode 打开差异';
          vscodeBtn.title = compareTitle;
          vscodeBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            triggerVscodeCompare(vscodeBtn);
          });
          actions.appendChild(vscodeBtn);
          box.appendChild(actions);
          const pre = document.createElement('pre');
          pre.className = 'lgp-git-modal__patch';
          pre.textContent = text || '(空提交)';
          box.appendChild(pre);
          row.after(box);
        });
      });
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
