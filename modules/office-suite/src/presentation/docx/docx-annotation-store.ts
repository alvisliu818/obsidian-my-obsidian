/**
 * Vault storage for Word annotations.
 *
 * One Markdown note per .docx lives under `Office标注`; the note is the source
 * of truth so a user can edit the note body in Obsidian and press "刷新" in the
 * Word view. The note name carries a short hash of the source path, so two
 * files with the same basename in different folders do not share annotations.
 */
import { App, Notice, TFile, TFolder, normalizePath } from "obsidian";
import { DocxAnnotation, parseDocxAnnotations, serializeDocxAnnotations } from "./docx-annotation-format";

export const DOCX_ANNOTATION_FOLDER = "Office标注";

function safeSegment(value: string): string {
  const cleaned = String(value || "")
    .replace(/[\\/:*?"<>|#^\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "未命名").slice(0, 48);
}

function shortHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 8);
}

function sourceBaseName(sourcePath: string): string {
  const name = sourcePath.split("/").pop() || "未命名";
  return name.replace(/\.docx$/i, "");
}

export class DocxAnnotationStore {
  readonly notePath: string;
  readonly displayName: string;

  constructor(private readonly app: App, readonly sourcePath: string) {
    const base = safeSegment(sourceBaseName(sourcePath));
    this.displayName = `${base}.docx`;
    this.notePath = normalizePath(
      `${DOCX_ANNOTATION_FOLDER}/Word · ${base}（${shortHash(sourcePath.toLowerCase())}）.md`,
    );
  }

  async load(): Promise<DocxAnnotation[]> {
    const existing = this.app.vault.getAbstractFileByPath(this.notePath);
    if (!(existing instanceof TFile)) return [];
    try {
      return parseDocxAnnotations(await this.app.vault.read(existing));
    } catch (error) {
      console.warn("Office Word annotations: could not read note", error);
      return [];
    }
  }

  private async ensureNote(): Promise<TFile> {
    const existing = this.app.vault.getAbstractFileByPath(this.notePath);
    if (existing instanceof TFile) return existing;
    if (!(this.app.vault.getAbstractFileByPath(DOCX_ANNOTATION_FOLDER) instanceof TFolder)) {
      try {
        await this.app.vault.createFolder(DOCX_ANNOTATION_FOLDER);
      } catch (error) {
        // Another view may have created it between the check and the call.
        if (!(this.app.vault.getAbstractFileByPath(DOCX_ANNOTATION_FOLDER) instanceof TFolder)) {
          throw error;
        }
      }
    }
    const content = serializeDocxAnnotations(this.sourcePath, this.displayName, []);
    try {
      return await this.app.vault.create(this.notePath, content);
    } catch (error) {
      const raced = this.app.vault.getAbstractFileByPath(this.notePath);
      if (raced instanceof TFile) return raced;
      throw error;
    }
  }

  async save(annotations: DocxAnnotation[]): Promise<void> {
    const note = await this.ensureNote();
    const content = serializeDocxAnnotations(this.sourcePath, this.displayName, annotations);
    await this.app.vault.modify(note, content);
  }

  async openNote(): Promise<void> {
    try {
      const note = await this.ensureNote();
      await this.app.workspace.getLeaf("tab").openFile(note);
    } catch (error) {
      new Notice(`打开 Word 标注文档失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  hasNote(): boolean {
    return this.app.vault.getAbstractFileByPath(this.notePath) instanceof TFile;
  }
}
