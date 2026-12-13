import type { BlockDto, PageDto, TemplateDto } from "../types";
import { backend } from "../backend";
import { graphMeta } from "../graphSession";
import { prepareTemplateVars, applyTemplateVars } from "../editor/templateVars";
import { emptyPage } from "./convert";
import { externalTemplateBlocks } from "./externalTemplate";

/** What a not-yet-written page starts with. `preBlock` is Tine's `key::`
 *  preamble; `blocks` is the outline below it. */
export interface PageTemplateSeed {
  preBlock: string | null;
  blocks: BlockDto[];
}

/** The configured `:default-templates {:pages "Name"}` body, expanded for
 *  `pageName`, or null when no template is configured, the named template does
 *  not exist, or the read failed. One read of the template inventory per new
 *  page, which is the only time this runs. */
export async function defaultPageTemplateBlocks(pageName: string): Promise<BlockDto[] | null> {
  const templateName = graphMeta()?.default_page_template;
  if (!templateName) return null;
  const templates = await backend().listTemplates(templateName);
  const template = templates.find((candidate) => candidate.name === templateName);
  if (!template) return null;
  await prepareTemplateVars();
  return expandTemplateBlocks(template, pageName);
}

/** A template's blocks as insertable page blocks: fresh ids, template variables
 * expanded for `pageName`. Shared by every path that seeds a new page, so the
 * switch-as-create path and the link-as-create path insert the same content. */
export function expandTemplateBlocks(template: TemplateDto, pageName: string): BlockDto[] {
  const resolve = (block: BlockDto): BlockDto => ({
    id: "",
    raw: applyTemplateVars(block.raw, pageName),
    collapsed: block.collapsed,
    children: block.children.map(resolve),
  });
  return template.blocks.map(resolve);
}

/**
 * The two templates a new Tine page starts from, merged in one read:
 *
 * - the external note template (`templates/tp-Tine新建笔记.md`, rendered by the
 *   host's Templater) supplies the Obsidian YAML properties and, when it has
 *   one, a Markdown body;
 * - Tine's `:default-templates {:pages …}` supplies the outline.
 *
 * The external body is the base and Tine's template blocks follow it, so a
 * global note template can add frontmatter/prose while a page-type template
 * still appends its own sections. `null` means neither exists.
 */
export async function pageTemplateSeed(pageName: string): Promise<PageTemplateSeed | null> {
  const [builtin, external] = await Promise.all([
    defaultPageTemplateBlocks(pageName).catch(() => null),
    Promise.resolve()
      .then(() => backend().externalPageTemplate(`${pageName}.md`))
      .catch(() => null),
  ]);
  const blocks = [
    ...(external ? externalTemplateBlocks(external.body) : []),
    ...(builtin ?? []),
  ];
  const preBlock = external?.preBlock?.replace(/\s+$/, "") || null;
  return preBlock || blocks.length ? { preBlock, blocks } : null;
}

/** A not-yet-written page: the merged template when there is one, otherwise the
 *  single empty block every new page starts with. */
export function newPageWith(name: string, kind: "journal" | "page", seed: PageTemplateSeed | null): PageDto {
  const page = emptyPage(name, kind);
  if (!seed) return page;
  return {
    ...page,
    pre_block: seed.preBlock,
    blocks: seed.blocks.length ? seed.blocks : page.blocks,
  };
}
