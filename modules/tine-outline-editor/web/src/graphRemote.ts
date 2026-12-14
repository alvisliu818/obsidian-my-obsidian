/**
 * The Obsidian-backed replacement for Tine's browser mock graph.
 *
 * Tine's whole browser runtime (PageView, Block, Cm6BlockEditor, document
 * store, renderer, Markdown serializer, WASM graph core) is reused unchanged.
 * The one boundary swapped here is `src/mockGraph.ts`: instead of a fixture
 * file map, the graph opens from a vault snapshot supplied by the Obsidian
 * host, and every write goes back through RPC to the real file.
 */
import { loadBrowserCore } from "@tine/browserCore";
import type { GraphRead } from "@tine/publishedGraphRpc";
import type { BrowserGraph } from "@tine/render/wasm-core/lsdoc_wasm";
import type { PageDto, PageRead, PageReadSource, ResolvedPage } from "@tine/types";
import type { PageRefusal } from "@tine/document";
import { graphMeta, setGraphMeta } from "@tine/graphSession";
import { onHostEvent, rpc } from "./rpc";

// `.obsidian/types.json` 改过之后宿主会推一份新 meta；只更新类型表，
// 不碰 Tine 自己维护的其它图配置。
onHostEvent((name, payload) => {
  if (name !== "graph.meta") return;
  const types = (payload as { obsidian_property_types?: unknown } | null)?.obsidian_property_types;
  if (!types || typeof types !== "object") return;
  const current = graphMeta();
  if (current) setGraphMeta({ ...current, obsidian_property_types: types as Record<string, string> });
});

/** A call on a session a window reload retired: refused before the core runs. */
export class RetiredGraph extends Error {}

export interface VaultSnapshot {
  paths: string[];
  texts: string[];
  times: Record<string, number>;
  /** Absolute vault root, for display and for resolving embed targets. */
  root: string;
  /** 图在后端（路线二）：反链/清单/未链接引用改走内核。 */
  kernelGraph?: boolean;
}

export type MockGraph = ReturnType<typeof openMockGraph>;
export type MockGraphSession = ReturnType<typeof openSession>;

/** Kept for the upstream signature; the remote graph has no fixture files. */
export function mockGraphFiles(_search?: string): Map<string, string> {
  return new Map();
}

/**
 * The session the running editor is on, for the host's page switch: the graph
 * is expensive to build, so switching notes reuses it instead of reloading.
 *
 * It is published on the frame's global as well as kept in this module: the
 * app reaches the graph through a lazily imported chunk, so a second copy of
 * this module must still see the one session that actually holds the graph.
 */
let latestSession: ReturnType<typeof openSession> | null = null;

const published = globalThis as { __tineOutlineGraphSession?: ReturnType<typeof openSession> };

function publish(session: ReturnType<typeof openSession>) {
  latestSession = session;
  published.__tineOutlineGraphSession = session;
}

export function graphSession(): ReturnType<typeof openSession> | null {
  return published.__tineOutlineGraphSession ?? latestSession;
}

export function openMockGraph(_files: Map<string, string>) {
  let current = openSession(1);
  publish(current);
  return {
    read: ((call) => current.read(call)) as GraphRead,
    current: () => current,
    reset() {
      current.retire();
      current = openSession(current.session + 1);
      publish(current);
    },
  };
}

/** BigInt day cursors cross the host RPC as plain JSON numbers. */
function dayArg(value: unknown): number | null {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function openSession(session: number) {
  const encoder = new TextEncoder();
  let opening: Promise<BrowserGraph> | undefined;
  let retired = false;
  let kernelMode = false;

  async function open(): Promise<BrowserGraph> {
    // The cold-boot URL carries the page Tine should show. In kernel graph
    // mode the host seeds that page (and the journal format) into the WASM
    // graph; otherwise the route checks an empty graph and refuses the page
    // before the host ever gets a `page.open`.
    const initialPath = new URLSearchParams(globalThis.location?.search ?? "").get("path") ?? undefined;
    const snapshot = await rpc<VaultSnapshot>("graph.snapshot", { path: initialPath }, 180_000);
    kernelMode = snapshot.kernelGraph === true;
    const { BrowserGraph } = await loadBrowserCore();
    return new BrowserGraph(
      snapshot.paths,
      snapshot.texts.map((text) => encoder.encode(text)),
      JSON.stringify({ editable: true, times: snapshot.times })
    );
  }

  async function use<T>(answer: (graph: BrowserGraph) => T | Promise<T>): Promise<T> {
    if (retired) throw new RetiredGraph();
    const graph = await (opening ??= open());
    if (retired) throw new RetiredGraph();
    try {
      return await answer(graph);
    } catch (error) {
      throw typeof error === "string" ? new Error(error) : error;
    }
  }

  const persist = (path: string, text: string | null) => rpc("file.write", { path, text });

  return {
    session,
    get retired() {
      return retired;
    },
    read: ((call) =>
      use(async (graph) => {
        const method = String(call[0]);
        // Tine 的 GraphMeta 来自 WASM 图，不知道 Obsidian 的 `.obsidian/types.json`。
        // 在宿主适配层补一次只读类型表，页面属性行才能显示 text/number 徽标。
        if (method === "graph_meta_json") {
          const local = JSON.parse(graph.graph_meta_json()) as Record<string, unknown>;
          const host = await rpc<{ obsidian_property_types?: Record<string, string> }>(
            "graph.meta",
            {},
          ).catch(() => null);
          const types = host?.obsidian_property_types;
          return JSON.stringify(
            types && Object.keys(types).length
              ? { ...local, obsidian_property_types: types }
              : local,
          );
        }
        // 路线二：图只有当前页，全库读由常驻内核回答。形状与 wasm 一致
        // （反链是裸 RefGroup[]，清单是 {rev,entries,unreadable}），已取样核对。
        if (kernelMode) {
          // 路线二：按 name 读页也走内核。WASM 图只有冷启动页，否则
          // 今天日记的 sections 页（以及任何未在本地种入的页）读成 null。
          if (method === "get_page_json") {
            const name = String(call[1] ?? "");
            const kind = call[2] === true ? "journal" : "page";
            try {
              const dto = await rpc<PageDto | null>("graph.page", { name, kind }, 60_000);
              if (dto) return JSON.stringify(dto);
            } catch (error) {
              void rpc("page.diag", {
                line: `kernel page by name failed name=${name} ${String((error as Error)?.message ?? error)}`,
              }).catch(() => undefined);
            }
            return JSON.stringify(null);
          }
          // 路线二：本地 WASM 图只种入冷启动页，其它页由常驻内核提供。按路径
          // 打开（例如从 Journals 流 Alt+Down 到某一天的块）时，本地图没有该页，
          // 会误报 "The selected physical page is no longer available at that
          // path."。先查内核按 name 读同路径页，校验 id 完全一致才采用。
          if (method === "get_page_by_path_json") {
            const path = String(call[1] ?? "");
            let local: { page: PageRead | null; source: PageReadSource | null } | null = null;
            try {
              local = JSON.parse(graph.get_page_by_path_json(path)) as {
                page: PageRead | null;
                source: PageReadSource | null;
              };
            } catch {
              local = null;
            }
            // 本地 WASM 图按 basename 索引：同名文件（例如根目录 test.md 与
            // resources/.../test.md）会返回另一篇。只有 id 与请求路径完全
            // 一致才采信，否则交给常驻内核按精确路径查。
            if (local?.page && String(local.page.id).toLowerCase() === path.toLowerCase()) {
              return JSON.stringify(local);
            }
            const fileName = path.replace(/\\/g, "/").split("/").pop() ?? "";
            const name = fileName.replace(/\.md$/i, "");
            const kind: "journal" | "page" = /\/journals\//i.test(path) ? "journal" : "page";
            try {
              const dto = await rpc<PageDto | null>("graph.pageByPath", { path }, 60_000);
              if (dto && String(dto.id).toLowerCase() === path.toLowerCase()) {
                void rpc("page.diag", {
                  line: `kernel page by path hit path=${path}`,
                }).catch(() => undefined);
                return JSON.stringify({ page: dto, source: null });
              }
            } catch (error) {
              void rpc("page.diag", {
                line: `kernel page by path failed ${String((error as Error)?.message ?? error)}`,
              }).catch(() => undefined);
            }
            try {
              const dto = await rpc<PageDto | null>("graph.page", { name, kind }, 60_000);
              if (dto && String(dto.id).toLowerCase() === path.toLowerCase()) {
                void rpc("page.diag", {
                  line: `kernel page by path hit name=${name} path=${path}`,
                }).catch(() => undefined);
                return JSON.stringify({ page: dto, source: null });
              }
            } catch (error) {
              void rpc("page.diag", {
                line: `kernel page by name failed name=${name} ${String((error as Error)?.message ?? error)}`,
              }).catch(() => undefined);
            }
            return JSON.stringify({ page: null, source: null });
          }
          if (method === "journal_feed_page_json") {
            try {
              const reply = await rpc<{ json?: unknown }>(
                "graph.journalFeed",
                {
                  limit: typeof call[1] === "number" ? call[1] : 3,
                  beforeDay: dayArg(call[2]),
                  waitForReferences: call[3] === true,
                  throughDay: dayArg(call[4]),
                },
                60_000,
              );
              return JSON.stringify(reply.json ?? { pages: [] });
            } catch (error) {
              void rpc("page.diag", {
                line: `kernel journalFeed failed ${String((error as Error)?.message ?? error)}`,
              }).catch(() => undefined);
            }
          }
          if (method === "journal_content_days_json") {
            try {
              const reply = await rpc<{ json?: unknown }>("graph.journalContentDays", {}, 60_000);
              return JSON.stringify(reply.json ?? []);
            } catch (error) {
              void rpc("page.diag", {
                line: `kernel journalContentDays failed ${String((error as Error)?.message ?? error)}`,
              }).catch(() => undefined);
            }
          }
          const kernelOp =
            method === "get_backlinks_json"
              ? "graph.backlinks"
              : method === "get_unlinked_refs_json"
                ? "graph.unlinked"
                : method === "page_inventory_json"
                  ? "inv"
                  : null;
          if (kernelOp) {
            try {
              if (kernelOp === "inv") {
                const wire = await rpc<{ rev: string; entries: unknown[]; unreadable: unknown[] }>(
                  "graph.inventory",
                );
                const json = JSON.stringify(wire);
                void rpc("page.diag", {
                  line: `kernel inventory hit entries=${wire.entries.length} len=${json.length}`,
                }).catch(() => undefined);
                return json;
              }
              const groups = await rpc<unknown[]>(kernelOp, { name: String(call[1] ?? "") });
              const json = JSON.stringify(groups);
              void rpc("page.diag", {
                line: `kernel ${kernelOp} hit name=${String(call[1] ?? "")} groups=${groups.length} len=${json.length}`,
              }).catch(() => undefined);
              return json;
            } catch (error) {
              void rpc("page.diag", {
                line: `kernel ${kernelOp} failed ${String((error as Error)?.message ?? error)}`,
              }).catch(() => undefined);
            }
          }
        }
        return Reflect.apply(graph[call[0]], graph, call.slice(1)) as string;
      })) as GraphRead,
    /** The page at `path` (null: none) and the core's version of the file. */
    page: (path: string) =>
      use((graph) => {
        const answer = JSON.parse(graph.get_page_by_path_json(path)) as { page: PageRead | null };
        return { page: answer.page, version: Number(graph.version(path)) };
      }),
    resolve: (name: string, kind: "journal" | "page") =>
      use(
        (graph) => JSON.parse(graph.resolve_page_json(name, kind === "journal")) as ResolvedPage
      ),
    /** Submit at the file's current version and write the serialized text home. */
    submit: (key: string, dto: PageDto) =>
      use(
        async (
          graph
        ): Promise<{ version: number } | { refused: PageRefusal }> => {
          const answer = JSON.parse(
            graph.submit_page_json(key, JSON.stringify(dto), graph.version(key))
          ) as
            | { written: { path: string; text: string; version: number } }
            | { refused: PageRefusal };
          if ("written" in answer) {
            await persist(answer.written.path, answer.written.text);
            // A page created after the snapshot is not in the WASM graph yet;
            // insert the written text so the route that opens it right after
            // the create does not fall back to an empty prospective page.
            let known = false;
            try {
              known =
                JSON.parse(graph.get_page_by_path_json(answer.written.path)).page != null;
            } catch {
              known = false;
            }
            if (!known) {
              graph.replace_files(
                [answer.written.path],
                [encoder.encode(answer.written.text)]
              );
            }
            return { version: answer.written.version };
          }
          return answer;
        }
      ),
    /** Whether the core deleted the file at `version`; the host deletes too. */
    deleteFile: (path: string, version: number) =>
      use(async (graph) => {
        const answer = JSON.parse(graph.delete_file_json(path, BigInt(version))) as
          | { deleted: { pages?: Array<{ path: string; removed: boolean }> } | null }
          | { refused: PageRefusal };
        if (!("deleted" in answer)) return false;
        await rpc("file.delete", { path });
        return true;
      }),
    /** Whether the core admitted the delete by name; the host deletes too. */
    deleteName: (name: string, kind: "journal" | "page", expectedPath?: string) =>
      use(async (graph) => {
        const answer = JSON.parse(
          graph.delete_page_json(name, kind === "journal", expectedPath ?? null)
        ) as
          | { deleted: { pages?: Array<{ path: string; removed: boolean }> } | null }
          | { refused: PageRefusal };
        if (!("deleted" in answer)) return false;
        const pages = answer.deleted?.pages ?? [];
        for (const page of pages) {
          if (page.removed) await rpc("file.delete", { path: page.path });
        }
        return true;
      }),
    /** Replace (null: delete) one file locally and on disk. */
    write: (path: string, text: string | null) =>
      use(async (graph) => {
        graph.replace_files([path], [text === null ? null : encoder.encode(text)]);
        await persist(path, text);
      }),
    /** Put the file's current text into the graph without writing it back. */
    refresh: (path: string, text: string) =>
      use((graph) => {
        graph.replace_files([path], [encoder.encode(text)]);
      }),
    retire() {
      retired = true;
      void opening?.then((graph) => graph.free(), () => undefined);
    },
  };
}
