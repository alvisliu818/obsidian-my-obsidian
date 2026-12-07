import type { BlockDto, PageDto, TemplateDto } from "../types";
import { backend } from "../backend";
import { graphMeta } from "../graphSession";
import { prepareTemplateVars, applyTemplateVars } from "../editor/templateVars";
import { emptyPage } from "./convert";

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
 *  expanded for `pageName`. Shared by every path that seeds a new page, so the
 *  switch-as-create path and the link-as-create path insert the same content. */
export function expandTemplateBlocks(template: TemplateDto, pageName: string): BlockDto[] {
  const resolve = (block: BlockDto): BlockDto => ({
    id: "",
    raw: applyTemplateVars(block.raw, pageName),
    collapsed: block.collapsed,
    children: block.children.map(resolve),
  });
  return template.blocks.map(resolve);
}

/** A not-yet-written page: the template body when there is one, otherwise the
 *  single empty block every new page starts with. */
export function newPageWith(name: string, kind: "journal" | "page", blocks: BlockDto[] | null): PageDto {
  const page = emptyPage(name, kind);
  return blocks?.length ? { ...page, blocks } : page;
}
