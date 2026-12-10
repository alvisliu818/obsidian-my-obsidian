import {
    getAllTags,
    getLinkpath,
    normalizePath,
    Notice,
    Plugin,
    TFile,
    TFolder,
} from "obsidian";
import { CanvasData } from "obsidian/canvas";
import { ArchiveFilesModal } from "./archiveFilesModal";
import { DeleteFilesModal } from "./deleteFilesModal";
import { SettingsTab } from "./settingsTab";
import { normalizeFolderPath } from "./unreferencedCore";
import { collectReferencedPaths, collectUnreferencedFiles } from "./unreferencedScan";
import {
    ExternalLinkIndex,
    type ExternalPanelState,
    type ExternalScanResult,
} from "./unreferencedExternal";
import { UnreferencedFilesView, VIEW_TYPE_UNREFERENCED_FILES } from "./unreferencedView";
import { Utils } from "./utils";
import { applyNewNoteTemplate } from "../../shared/newNoteTemplate";

export type OrphanedFilesSortOrder = "alphabetical" | "size";

export interface Settings {
    outputFileName: string;
    orphanedFilesSortOrder: OrphanedFilesSortOrder;
    disableWorkingLinks: boolean;
    directoriesToIgnore: string[];
    filesToIgnore: string[];
    fileTypesToIgnore: string[];
    linksToIgnore: string[];
    tagsToIgnore: string[];
    fileTypesToDelete: string[];
    fileTypesToArchive: string[];
    archiveDirectory: string;
    ignoreFileTypes: boolean;
    ignoreDirectories: boolean;
    unresolvedLinksIgnoreDirectories: boolean;
    unresolvedLinksDirectoriesToIgnore: string[];
    unresolvedLinksFilesToIgnore: string[];
    unresolvedLinksFileTypesToIgnore: string[];
    unresolvedLinksLinksToIgnore: string[];
    unresolvedLinksTagsToIgnore: string[];
    unresolvedLinksOutputFileName: string;
    withoutTagsDirectoriesToIgnore: string[];
    withoutTagsFilesToIgnore: string[];
    withoutTagsOutputFileName: string;
    emptyFilesOutputFileName: string;
    emptyFilesDirectories: string[];
    emptyFilesFilesToIgnore: string[];
    emptyFilesIgnoreDirectories: boolean;
    emptyFoldersOutputFileName: string;
    emptyFoldersDirectories: string[];
    emptyFoldersIgnoreDirectories: boolean;
    openOutputFile: boolean;
}
const DEFAULT_SETTINGS: Settings = {
    outputFileName: "orphaned files output",
    orphanedFilesSortOrder: "size",
    disableWorkingLinks: false,
    directoriesToIgnore: [],
    filesToIgnore: [],
    fileTypesToIgnore: [],
    linksToIgnore: [],
    tagsToIgnore: [],
    fileTypesToDelete: [],
    fileTypesToArchive: [],
    archiveDirectory: "",
    ignoreFileTypes: true,
    ignoreDirectories: true,
    unresolvedLinksIgnoreDirectories: true,
    unresolvedLinksOutputFileName: "broken links output",
    unresolvedLinksDirectoriesToIgnore: [],
    unresolvedLinksFilesToIgnore: [],
    unresolvedLinksFileTypesToIgnore: [],
    unresolvedLinksLinksToIgnore: [],
    unresolvedLinksTagsToIgnore: [],
    withoutTagsDirectoriesToIgnore: [],
    withoutTagsFilesToIgnore: [],
    withoutTagsOutputFileName: "files without tags",
    emptyFilesOutputFileName: "empty files",
    emptyFilesDirectories: [],
    emptyFilesFilesToIgnore: [],
    emptyFilesIgnoreDirectories: true,
    emptyFoldersOutputFileName: "empty folders",
    emptyFoldersDirectories: [],
    emptyFoldersIgnoreDirectories: true,
    openOutputFile: true,
};

interface BrokenLink {
    link: string;
    files: string[];
}

export default class FindOrphanedFilesPlugin extends Plugin {
    settings!: Settings;
    findExtensionRegex = /(\.[^.]+)$/;
    /** 库外链接索引（整个虚拟文档树；懒构建 + 落盘增量）。 */
    externalLinkIndex!: ExternalLinkIndex;
    async onload() {
        await this.loadSettings();
        // 未引用文件面板（本地增强，2026-11-30 用户需求）：虚拟文档树的
        // 文件夹右键经宿主 hostModule('find-unlinked-files') 调
        // openUnreferencedFilesPanel，把扫描结果开在主区标签页里。
        this.registerView(
            VIEW_TYPE_UNREFERENCED_FILES,
            (leaf) => new UnreferencedFilesView(leaf, this)
        );
        // 库外没有 Obsidian 链接索引：自己维护一份覆盖整个虚拟文档树的
        // 链接索引，落盘在插件目录（mtime 门增量，见 unreferencedExternal）。
        const dir = this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;
        this.externalLinkIndex = new ExternalLinkIndex(
            this.app,
            `${dir}/unreferenced-external-links.json`,
            () => this.listExternalTreeFiles()
        );
        this.addCommand({
            id: "find-unlinked-files",
            name: "Find orphaned files",
            callback: () => this.findOrphanedFiles(),
        });
        this.addCommand({
            id: "find-unresolved-link",
            name: "Find broken links",
            callback: () => this.findBrokenLinks(),
        });
        this.addCommand({
            id: "delete-unlinked-files",
            name: "Delete orphaned files with certain extension. See README",
            callback: () => this.deleteOrphanedFiles(),
        });
        this.addCommand({
            id: "archive-unlinked-files",
            name: "Move orphaned files with certain extension to archive directory. See readme",
            callback: () => this.archiveOrphanedFiles(),
        });
        this.addCommand({
            id: "create-files-of-broken-links",
            name: "Create files of broken links",
            callback: () => this.createFilesOfBrokenLinks(),
        });
        this.addCommand({
            id: "find-files-without-tags",
            name: "Find files without tags",
            callback: () => this.findFilesWithoutTags(),
        });
        this.addCommand({
            id: "find-empty-files",
            name: "Find empty files",
            callback: () => this.findEmptyFiles(),
        });
        this.addCommand({
            id: "delete-empty-files",
            name: "Delete empty files",
            callback: () => this.deleteEmptyFiles(),
        });
        this.addCommand({
            id: "find-empty-folders",
            name: "Find empty folders",
            callback: () => this.findEmptyFolders(),
        });
        this.addCommand({
            id: "delete-empty-folders",
            name: "Delete empty folders",
            callback: () => this.deleteEmptyFolders(),
        });
        this.addSettingTab(new SettingsTab(this.app, this, DEFAULT_SETTINGS));

        this.app.workspace.on("file-menu", (menu, file, _, __) => {
            if (file instanceof TFolder) {
                menu.addItem((cb) => {
                    cb.setIcon("search");
                    cb.setTitle("Find orphaned files");
                    // Add trailing slash to catch files named like the directory. See https://github.com/Vinzent03/find-unlinked-files/issues/24
                    cb.onClick(() => {
                        void this.findOrphanedFiles(file.path + "/");
                    });
                });
            }
        });
    }

    async createFilesOfBrokenLinks() {
        if (
            !(await this.app.vault.adapter.exists(
                this.settings.unresolvedLinksOutputFileName + ".md"
            ))
        ) {
            new Notice(
                "Can't find file - Please run the `Find broken files' command before"
            );
            return;
        }
        const links = this.app.metadataCache.getCache(
            this.settings.unresolvedLinksOutputFileName + ".md"
        )?.links;
        if (!links) {
            new Notice("No broken links found");
            return;
        }
        const filesToCreate: string[] = [];

        for (const link of links) {
            const file = this.app.metadataCache.getFirstLinkpathDest(
                link.link,
                "/"
            );
            if (file) continue;
            const foundType = this.findExtensionRegex.exec(link.link)?.[0];
            if ((foundType ?? ".md") == ".md") {
                if (foundType) {
                    filesToCreate.push(link.link);
                } else {
                    filesToCreate.push(link.link + ".md");
                }
            }
        }

        if (filesToCreate) {
            for (const file of filesToCreate) {
                const created = await this.app.vault.create(file, "");
                await applyNewNoteTemplate(this.app, created, undefined, {
                    waitForMetadata: false,
                });
            }
        }
    }

    async findEmptyFiles() {
        const files = this.app.vault.getFiles();
        const emptyFiles: TFile[] = [];
        for (const file of files) {
            if (
                new Utils(
                    this.app,
                    file.path,
                    [],
                    [],
                    this.settings.emptyFilesDirectories,
                    this.settings.emptyFilesFilesToIgnore,
                    this.settings.emptyFilesIgnoreDirectories
                ).shouldIgnoreFile()
            ) {
                continue;
            }
            const content = await this.app.vault.read(file);
            const trimmedContent = content.trim();
            if (!trimmedContent) {
                emptyFiles.push(file);
            }
            const cache = this.app.metadataCache.getFileCache(file);
            const position = cache?.frontmatterPosition;
            if (position) {
                const lines = content.trimEnd().split("\n").length;
                if (position.end.line == lines - 1) {
                    emptyFiles.push(file);
                }
            }
        }
        let prefix: string;
        if (this.settings.disableWorkingLinks) prefix = "	";
        else prefix = "";
        const text = emptyFiles
            .map((file) => `${prefix}- [[${file.path}]]`)
            .join("\n");
        await Utils.writeAndOpenFile(
            this.app,
            this.settings.emptyFilesOutputFileName + ".md",
            text,
            this.settings.openOutputFile
        );
    }

    async findEmptyFolders() {
        const emptyFolders = this.app.vault.getAllLoadedFiles().filter(
            (file): file is TFolder =>
                file instanceof TFolder &&
                file.children.length === 0 &&
                !new Utils(
                    this.app,
                    // Directory settings include a trailing slash. Add one
                    // here so the folder itself is matched as well.
                    file.path + "/",
                    [],
                    [],
                    this.settings.emptyFoldersDirectories,
                    [],
                    this.settings.emptyFoldersIgnoreDirectories
                ).shouldIgnoreFile()
        );
        const prefix = this.settings.disableWorkingLinks ? "\t" : "";
        const text = emptyFolders
            .map((folder) => `${prefix}- [[${folder.path}]]`)
            .join("\n");
        await Utils.writeAndOpenFile(
            this.app,
            this.settings.emptyFoldersOutputFileName + ".md",
            text,
            this.settings.openOutputFile
        );
    }

    async findOrphanedFiles(dir?: string) {
        const startTime = Date.now();
        const outFileName = this.settings.outputFileName + ".md";
        let outFile: TFile | null = null;
        const allFiles = this.app.vault.getFiles();
        const markdownFiles = this.app.vault.getMarkdownFiles();
        const canvasFiles = allFiles.filter(
            (file) => file.extension === "canvas"
        );
        const links: Set<string> = new Set();
        const findLinkInTextRegex = /\[\[(.*?)\]\]|\[.*?\]\((.*?)\)/g;

        // get a list of all links within canvas files
        const canvasParsingPromises = canvasFiles.map(
            async (canvasFile: TFile) => {
                // Read the canvas file as JSON
                const canvasFileContent = JSON.parse(
                    (await this.app.vault.cachedRead(canvasFile)) || "{}"
                ) as CanvasData;
                // Get a list of all links within the canvas file
                canvasFileContent.nodes?.forEach((node) => {
                    let linkTexts: string[] = [];

                    if (node.type === "file") {
                        linkTexts.push(node.file);
                    } else if (node.type === "text") {
                        // There could be zero or more links in the text. Use a regex to extract all the text between "[[" and "]]"
                        let match;
                        while (
                            (match = findLinkInTextRegex.exec(node.text)) !==
                            null
                        ) {
                            const linkText = match[1] ?? match[2];
                            if (linkText) {
                                linkTexts.push(linkText);
                            }
                        }
                    } else {
                        return; // Skip other types (e.g. "group")
                    }

                    linkTexts.forEach((linkText: string) => {
                        const targetFile =
                            this.app.metadataCache.getFirstLinkpathDest(
                                linkText.split("|")[0]?.split("#")[0] ?? "",
                                canvasFile.path
                            );
                        if (targetFile != null) links.add(targetFile.path);
                    });
                });
            }
        );

        // Get a list of all links within markdown files
        markdownFiles.forEach((mdFile: TFile) => {
            if (outFile === null && mdFile.path == outFileName) {
                outFile = mdFile;
                return;
            }
            const cache = this.app.metadataCache.getFileCache(mdFile);
            if (!cache) {
                return;
            }
            for (const ref of [
                ...(cache.embeds ?? []),
                ...(cache.links ?? []),
                ...(cache.frontmatterLinks ?? []),
            ]) {
                const txt = this.app.metadataCache.getFirstLinkpathDest(
                    getLinkpath(ref.link),
                    mdFile.path
                );
                if (txt != null) links.add(txt.path);
            }
        });

        // Ensure the canvas files have all been parsed before continuing.
        await Promise.all(canvasParsingPromises);

        const notLinkedFiles = allFiles.filter((file) =>
            this.isFileAnOrphan(file, links, dir)
        );
        if (outFile) {
            notLinkedFiles.remove(outFile);
        }

        let text = "";
        let prefix: string;
        if (this.settings.disableWorkingLinks) prefix = "	";
        else prefix = "";

        this.sortOrphanedFiles(notLinkedFiles);

        notLinkedFiles.forEach((file) => {
            text +=
                prefix +
                "- [[" +
                this.app.metadataCache.fileToLinktext(file, "/", false) +
                "]]\n";
        });
        await Utils.writeAndOpenFile(
            this.app,
            outFileName,
            text,
            this.settings.openOutputFile
        );
        const endTime = Date.now();
        const diff = endTime - startTime;
        if (diff > 1000) {
            new Notice(
                `Found ${notLinkedFiles.length} orphaned files in ${diff}ms`
            );
        }
    }

    /**
     * 虚拟文档树文件夹右键入口：在标签页面板里列出该文件夹的未引用文件。
     * 已有面板就复用（同类型只保留一个标签），否则在主区新开一个标签。
     * folderPath 是库内相对路径（'' = 库根）。
     */
    async openUnreferencedFilesPanel(folderPath: string): Promise<void> {
        const folder = normalizeFolderPath(folderPath);
        const workspace = this.app.workspace;
        const existing = workspace.getLeavesOfType(VIEW_TYPE_UNREFERENCED_FILES)[0];
        const leaf = existing ?? workspace.getLeaf("tab");
        if (!leaf) return;
        await leaf.setViewState({
            type: VIEW_TYPE_UNREFERENCED_FILES,
            active: true,
            state: { folder },
        });
        // 标签标题来自视图的 getDisplayText，而 folder 要等 setState 才落定；
        // Obsidian 只在布局变化时刷新标题，这里显式补一拍。
        const withHeader = leaf as unknown as { updateHeader?: () => void };
        withHeader.updateHeader?.();
        workspace.revealLeaf(leaf);
    }

    /** 面板数据源：folder 内未被引用、且未被本模块忽略规则排除的文件。 */
    async scanUnreferencedFiles(folderPath: string): Promise<TFile[]> {
        const folder = normalizeFolderPath(folderPath);
        const linked = await collectReferencedPaths(this.app);
        const dir = folder ? folder + "/" : undefined;
        return collectUnreferencedFiles(this.app, folder, linked, (file) =>
            this.isFileAnOrphan(file, linked, dir)
        );
    }

    /**
     * 库外文件夹入口：scope 由虚拟树按设置算好（当前/父/祖父/整个树），
     * 面板复用同一个标签页类型，标题/状态都带库外绝对路径。
     */
    async openExternalUnreferencedFilesPanel(
        state: ExternalPanelState
    ): Promise<void> {
        const workspace = this.app.workspace;
        const existing = workspace.getLeavesOfType(VIEW_TYPE_UNREFERENCED_FILES)[0];
        const leaf = existing ?? workspace.getLeaf("tab");
        if (!leaf) return;
        await leaf.setViewState({
            type: VIEW_TYPE_UNREFERENCED_FILES,
            active: true,
            state: { folder: "", external: state },
        });
        const withHeader = leaf as unknown as { updateHeader?: () => void };
        withHeader.updateHeader?.();
        workspace.revealLeaf(leaf);
    }

    /** 面板数据源：库外文件夹候选 + 整个虚拟文档树的库外链接索引。 */
    async scanExternalUnreferenced(
        state: ExternalPanelState,
        force = false
    ): Promise<ExternalScanResult> {
        return this.externalLinkIndex.scan(
            {
                mode: state.mode,
                folderAbs: state.folderAbs,
                scopeAbs: state.scopeAbs,
                scopeLabel: state.scopeLabel,
            },
            force
        );
    }

    /**
     * 枚举整个虚拟文档树的库外文件。优先用 virtual-tree 的异步版（行走
     * 让出主线程、按挂载 include/exclude 剪枝）；模块未启用时索引不可用，
     * 面板会显示明确错误而不是把「读不到」当成「没被引用」。
     */
    private async listExternalTreeFiles(): Promise<
        Array<{ path: string; name: string; mtime: number }>
    > {
        const plugins = (
            this.app as unknown as {
                plugins?: { plugins?: Record<string, unknown> };
            }
        ).plugins?.plugins;
        const host = plugins?.["obsidian-my-obsidian"] as
            | { moduleInstance?: (id: string) => unknown }
            | undefined;
        const vt = host?.moduleInstance?.("virtual-tree") as
            | {
                  listExternalSearchFilesAsync?: () => Promise<
                      Array<{ abs: string; name: string; mtime: number }>
                  >;
              }
            | undefined;
        if (!vt?.listExternalSearchFilesAsync) {
            throw new Error("虚拟文档树模块未启用，无法枚举库外挂载");
        }
        const files = await vt.listExternalSearchFilesAsync();
        return files.map((file) => ({
            path: file.abs,
            name: file.name,
            mtime: file.mtime,
        }));
    }

    sortOrphanedFiles(files: TFile[]) {
        if (this.settings.orphanedFilesSortOrder == "alphabetical") {
            files.sort((a, b) => {
                const aLinkText = this.app.metadataCache.fileToLinktext(
                    a,
                    "/",
                    false
                );
                const bLinkText = this.app.metadataCache.fileToLinktext(
                    b,
                    "/",
                    false
                );
                return (
                    aLinkText.localeCompare(bLinkText, undefined, {
                        sensitivity: "base",
                        numeric: true,
                    }) || a.path.localeCompare(b.path)
                );
            });
            return;
        }

        files.sort((a, b) => b.stat.size - a.stat.size);
    }

    async deleteOrphanedFiles() {
        const filesToDelete = await this.getOrphanedFilesFromOutput(
            this.settings.fileTypesToDelete
        );
        if (filesToDelete.length > 0)
            new DeleteFilesModal(this.app, filesToDelete).open();
    }

    async archiveOrphanedFiles() {
        const archiveDirectory = normalizePath(this.settings.archiveDirectory);
        if (!archiveDirectory) {
            new Notice(
                "Please set an archive directory in the plugin settings"
            );
            return;
        }

        const existingFile =
            this.app.vault.getAbstractFileByPath(archiveDirectory);
        if (existingFile instanceof TFile) {
            new Notice("Archive directory points to a file");
            return;
        }
        if (!(existingFile instanceof TFolder)) {
            new Notice("Archive directory does not exist");
            return;
        }

        const filesToArchive = await this.getOrphanedFilesFromOutput(
            this.settings.fileTypesToArchive
        );
        if (filesToArchive.length > 0)
            new ArchiveFilesModal(
                this.app,
                filesToArchive,
                archiveDirectory
            ).open();
    }

    private async getOrphanedFilesFromOutput(
        fileTypes: string[]
    ): Promise<TFile[]> {
        if (
            !(await this.app.vault.adapter.exists(
                this.settings.outputFileName + ".md"
            ))
        ) {
            new Notice(
                "Can't find file - Please run the `Find orphaned files' command before"
            );
            return [];
        }
        const links =
            this.app.metadataCache.getCache(
                this.settings.outputFileName + ".md"
            )?.links ?? [];
        const files: TFile[] = [];
        links.forEach((link) => {
            const file = this.app.metadataCache.getFirstLinkpathDest(
                link.link,
                "/"
            );
            if (!file) return;

            if (fileTypes.contains("*") || fileTypes.contains(file.extension)) {
                files.push(file);
            }
        });
        return files;
    }

    async deleteEmptyFiles() {
        if (
            !(await this.app.vault.adapter.exists(
                this.settings.emptyFilesOutputFileName + ".md"
            ))
        ) {
            new Notice(
                "Can't find file - Please run the `Find orphaned files' command before"
            );
            return;
        }
        const links =
            this.app.metadataCache.getCache(
                this.settings.emptyFilesOutputFileName + ".md"
            )?.links ?? [];
        const filesToDelete: TFile[] = [];
        for (const link of links) {
            const file = this.app.metadataCache.getFirstLinkpathDest(
                link.link,
                "/"
            );
            if (!file) return;

            filesToDelete.push(file);
        }
        if (filesToDelete.length > 0)
            new DeleteFilesModal(this.app, filesToDelete).open();
    }

    async deleteEmptyFolders() {
        const outputFileName = this.settings.emptyFoldersOutputFileName + ".md";
        if (!(await this.app.vault.adapter.exists(outputFileName))) {
            new Notice(
                "Can't find file - Please run the `Find empty folders' command before"
            );
            return;
        }

        const links =
            this.app.metadataCache.getCache(outputFileName)?.links ?? [];
        const foldersToDelete = [...new Set(links.map((link) => link.link))]
            .map((path) => this.app.vault.getAbstractFileByPath(path))
            .filter(
                (file): file is TFolder =>
                    file instanceof TFolder && file.children.length === 0
            );

        if (foldersToDelete.length > 0) {
            new DeleteFilesModal(this.app, foldersToDelete, "folders").open();
        }
    }

    async findBrokenLinks() {
        const outFileName = this.settings.unresolvedLinksOutputFileName + ".md";
        const links: BrokenLink[] = [];
        const brokenLinks = this.app.metadataCache.unresolvedLinks;

        for (const sourceFilepath in brokenLinks) {
            if (
                sourceFilepath ==
                this.settings.unresolvedLinksOutputFileName + ".md"
            )
                continue;

            const fileType = sourceFilepath.substring(
                sourceFilepath.lastIndexOf(".") + 1
            );

            const utils = new Utils(
                this.app,
                sourceFilepath,
                this.settings.unresolvedLinksTagsToIgnore,
                this.settings.unresolvedLinksLinksToIgnore,
                this.settings.unresolvedLinksDirectoriesToIgnore,
                this.settings.unresolvedLinksFilesToIgnore,
                this.settings.unresolvedLinksIgnoreDirectories
            );
            if (utils.shouldIgnoreFile()) continue;

            for (const link in brokenLinks[sourceFilepath]) {
                const linkFileType = link.substring(link.lastIndexOf(".") + 1);

                if (
                    this.settings.unresolvedLinksFileTypesToIgnore.contains(
                        linkFileType
                    )
                )
                    continue;

                let formattedFilePath = sourceFilepath;
                if (fileType == "md") {
                    formattedFilePath = sourceFilepath.substring(
                        0,
                        sourceFilepath.lastIndexOf(".md")
                    );
                }
                const brokenLink: BrokenLink = {
                    files: [formattedFilePath],
                    link: link,
                };
                if (links.contains(brokenLink)) continue;
                const duplication = links.find((e) => e.link == link);
                if (duplication) {
                    duplication.files.push(formattedFilePath);
                } else {
                    links.push(brokenLink);
                }
            }
        }
        await Utils.writeAndOpenFile(
            this.app,
            outFileName,
            [
                "Don't forget that creating the file from here may create the file in the wrong directory!",
                ...links.map(
                    (e) => `- [[${e.link}]] in [[${e.files.join("]], [[")}]]`
                ),
            ].join("\n"),
            this.settings.openOutputFile
        );
    }

    async findFilesWithoutTags() {
        const outFileName = this.settings.withoutTagsOutputFileName + ".md";
        let outFile: TFile | null = null;
        const files = this.app.vault.getMarkdownFiles();
        let withoutFiles = files.filter((file) => {
            if (outFile === null && file.path == outFileName) {
                outFile = file;
                return false;
            }
            const utils = new Utils(
                this.app,
                file.path,
                [],
                [],
                this.settings.withoutTagsDirectoriesToIgnore,
                this.settings.withoutTagsFilesToIgnore,
                true
            );

            if (utils.shouldIgnoreFile()) {
                return false;
            }
            const cache = this.app.metadataCache.getFileCache(file);
            return (cache ? (getAllTags(cache)?.length ?? 0) : 0) <= 0;
        });
        if (outFile) {
            withoutFiles.remove(outFile);
        }

        let prefix: string;
        if (this.settings.disableWorkingLinks) prefix = "	";
        else prefix = "";
        const text = withoutFiles
            .map((file) => `${prefix}- [[${file.path}]]`)
            .join("\n");
        await Utils.writeAndOpenFile(
            this.app,
            outFileName,
            text,
            this.settings.openOutputFile
        );
    }

    /**
     * Checks if the given file in an orphaned file
     *
     * @param file file to check
     * @param links all links in the vault
     * @param dir optional directory to check if the file is in
     */
    isFileAnOrphan(file: TFile, links: Set<string>, dir?: string): boolean {
        if (links.has(file.path)) return false;

        //filetypes to ignore by default
        if (file.extension == "css") return false;

        if (this.settings.fileTypesToIgnore.length > 0) {
            const containsFileType = this.settings.fileTypesToIgnore.contains(
                file.extension
            );
            if (this.settings.ignoreFileTypes) {
                if (containsFileType) return false;
            } else {
                if (!containsFileType) return false;
            }
        }

        const utils = new Utils(
            this.app,
            file.path,
            this.settings.tagsToIgnore,
            this.settings.linksToIgnore,
            this.settings.directoriesToIgnore,
            this.settings.filesToIgnore,
            this.settings.ignoreDirectories,
            dir
        );
        if (utils.shouldIgnoreFile()) return false;

        return true;
    }
    async loadSettings() {
        const loadedData = (await this.loadData()) as Partial<Settings> | null;
        this.settings = {
            ...DEFAULT_SETTINGS,
            ...loadedData,
        };

        this.settings.fileTypesToIgnore = Utils.normalizeStringList(
            this.settings.fileTypesToIgnore
        );
        this.settings.fileTypesToDelete = Utils.normalizeStringList(
            this.settings.fileTypesToDelete
        );
        this.settings.fileTypesToArchive = Utils.normalizeStringList(
            this.settings.fileTypesToArchive
        );
        this.settings.unresolvedLinksFileTypesToIgnore =
            Utils.normalizeStringList(
                this.settings.unresolvedLinksFileTypesToIgnore
            );
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }
}
