/**
 * Bring Tine's Rust core settings into the embed.
 *
 * The browser mock has no graph config: `graphMeta()` stays null, so every
 * setting that lives in the core was silently stuck at its default. The
 * resident kernel opens the same vault with `tine-store`, so its `GraphMeta` is
 * the real one — this module pulls it in, and routes Tine's *entire* config
 * surface back to `tine_graph_features::config`, which writes `logseq/config.edn`
 * exactly like the desktop app.
 *
 * That is the whole setter list in `src/backend.ts`: favorites, home page,
 * workflow, timetracking, brackets, tooltip, doc mode, logical outdenting,
 * guide, preferred format, journal title format, both templates, start of week.
 */
import { backend } from "@tine/backend";
import { graphMeta, setGraphMeta } from "@tine/graphSession";
import type { GraphMeta } from "@tine/types";
import { onHostEvent, rpc } from "./rpc";

type CoreMetaReply = { json?: GraphMeta; result?: unknown } | GraphMeta | null;

/** The kernel answers `meta` with the serialized GraphMeta under `json`. */
function metaOf(reply: unknown): GraphMeta | null {
  if (!reply || typeof reply !== "object") return null;
  const wrapped = reply as { json?: GraphMeta };
  if (wrapped.json && typeof wrapped.json === "object") return wrapped.json;
  // A bare meta object is only credible when it carries a graph root.
  const direct = reply as GraphMeta;
  return typeof direct.root === "string" ? direct : null;
}

async function readMeta(): Promise<GraphMeta | null> {
  const reply = await rpc<CoreMetaReply>("graph.meta", {});
  return metaOf(reply);
}

/**
 * Adopt a kernel GraphMeta. Besides the signal Tine's settings read, the
 * journal formats are derived state: Tine's own graph open applies them once
 * from its (browser-default) meta, so an embed that supplies the real meta
 * later must re-apply them or every existing journal keeps its old title.
 * The import stays lazy: journal.ts reaches back into graph state, and a
 * static edge here would be a boot cycle.
 */
let journalFormatsModule: Promise<typeof import("@tine/graph")> | null = null;

function adoptMeta(meta: GraphMeta): void {
  const previous = graphMeta();
  setGraphMeta(meta);
  if (typeof meta.journal_page_title_format === "string"
      || typeof meta.journal_file_name_format === "string") {
    journalFormatsModule ??= import("@tine/graph");
    void journalFormatsModule
      .then((module) => module.applyConfigDerivedState(meta, previous))
      .catch((error) => console.error("Tine outline: journal formats unavailable", error));
  }
  rememberCoreMeta(meta);
}

/** Write one core setting; the kernel reloads the graph and returns fresh meta. */
async function writeSetting(
  key: string,
  value: unknown,
  extra: { page?: string } = {},
): Promise<Record<string, unknown>> {
  const reply = await rpc<CoreMetaReply>("graph.config", { key, value, ...extra });
  const meta = metaOf(reply);
  if (meta) adoptMeta(meta);
  return (reply && typeof reply === "object" ? reply : {}) as Record<string, unknown>;
}

async function writeFlag(key: string, enabled: boolean): Promise<void> {
  await writeSetting(key, enabled);
}

/** The meta the embed last accepted (a probe target for the host's self-checks). */
export function rememberCoreMeta(meta: GraphMeta): void {
  (window as unknown as { __tineCoreMeta?: GraphMeta }).__tineCoreMeta = meta;
}

export function installGraphCore(): void {
  const core = backend() as unknown as Record<string, unknown>;
  (window as unknown as { __tineCoreBackend?: unknown }).__tineCoreBackend = core;
  // The browser mock has no graph templates. Read a Tine template page through
  // the host's page reader so `:default-templates {:pages …}` works in the embed.
  core.listTemplates = async (name?: string) => {
    if (!name) return [];
    const dto = await rpc<{ name: string; blocks: unknown[] } | null>("graph.page", {
      name,
      kind: "page",
    });
    return dto
      ? [{ name, page: dto.name, kind: "page" as const, blocks: dto.blocks }]
      : [];
  };
  core.externalPageTemplate = (path: string) =>
    rpc("external_page_template", { key: path });
  // Page routes open through `backend().getPage`; the browser mock knows no
  // vault files, so a page created after the graph snapshot read as absent and
  // the route fell back to a blank prospective page. The host reader has the
  // real file.
  core.getPage = async (name: string, kind: "journal" | "page") => {
    let dto = await rpc("graph.page", { name, kind });
    // A page written through `file.write` can reach the index a beat after the
    // route opens it; one short retry avoids showing a blank prospective page.
    if (!dto) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      dto = await rpc("graph.page", { name, kind });
    }
    return dto;
  };
  // A path-pinned route reads by file; the browser mock has no vault files.
  // 必须按物理路径查：同名 basename（根目录 test.md 与
  // resources/.../test.md）在本地图/按 name 查询里会串到另一篇，
  // 而 Tine 会因此判定“physical page no longer available”并拒绝打开。
  core.getPageByPath = async (path: string) => {
    const matches = (dto: { id?: string } | null | undefined) =>
      !!dto && String(dto.id).toLowerCase() === path.toLowerCase();
    let dto = await rpc<{ id?: string } | null>("graph.pageByPath", { path });
    if (!matches(dto)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      dto = await rpc<{ id?: string } | null>("graph.pageByPath", { path });
    }
    if (matches(dto)) return dto;
    // 老宿主没有 graph.pageByPath 时退回按 name 查，但仍然校验 id。
    const fileName = path.replace(/\\/g, "/").split("/").pop() ?? "";
    const name = fileName.replace(/\.md$/i, "");
    const kind: "journal" | "page" = /\/journals\//i.test(path) ? "journal" : "page";
    const named = await rpc<{ id?: string } | null>("graph.page", { name, kind });
    return matches(named) ? named : null;
  };
  // `tine-link-paths` 的两个圆点：文件存在性、资源管理器、虚拟文档树。
  core.blockLinkState = (paths: string[]) => rpc("blockLink.state", { paths });
  core.blockLinkReveal = (path: string) => rpc<boolean>("blockLink.reveal", { path });
  core.blockLinkLocate = (path: string) => rpc<boolean>("blockLink.locate", { path });
  // Same member names the frontend calls (`changeGraphSetting` → these).
  core.setLogicalOutdenting = (enabled: boolean) => writeFlag("logical_outdenting", enabled);
  core.setEnableTooltip = (enabled: boolean) => writeFlag("enable_tooltip", enabled);
  core.setShowBrackets = (enabled: boolean) => writeFlag("show_brackets", enabled);
  core.setTimetrackingEnabled = (enabled: boolean) =>
    writeFlag("timetracking_enabled", enabled);
  core.setDocModeEnterForNewBlock = (enabled: boolean) =>
    writeFlag("doc_mode_enter_for_new_block", enabled);
  core.setGuideAnnounced = (announced: boolean) => writeFlag("guide_announced", announced);
  core.setPreferredWorkflow = (workflow: "now" | "todo") =>
    writeSetting("preferred_workflow", workflow);
  core.setPreferredFormat = (format: "md" | "org") => writeSetting("preferred_format", format);
  core.setStartOfWeek = (n: number) => writeSetting("start_of_week", n);
  core.setDefaultHome = (name: string | null) => writeSetting("default_home", name);
  core.setDefaultJournalTemplate = (name: string | null) =>
    writeSetting("default_journal_template", name);
  core.setDefaultPageTemplate = (name: string | null) =>
    writeSetting("default_page_template", name);
  core.setFavorites = (names: string[], page: string | null = null) =>
    writeSetting("favorites", names, page == null ? {} : { page });
  core.setJournalTitleFormat = async (format: string): Promise<string[]> => {
    const reply = await writeSetting("journal_title_format", format);
    return Array.isArray(reply.result) ? (reply.result as string[]) : [];
  };

  // 插件设置页（或 Tine 自己的设置页）改完核心开关后，宿主把新 meta 推过来。
  onHostEvent((name, payload) => {
    if (name !== "graph.meta") return;
    const meta = metaOf(payload);
    if (!meta) return;
    adoptMeta(meta);
  });

  void readMeta()
    .then((meta) => {
      if (meta) adoptMeta(meta);
    })
    .catch((error) => console.error("Tine outline: core meta unavailable", error));
}
