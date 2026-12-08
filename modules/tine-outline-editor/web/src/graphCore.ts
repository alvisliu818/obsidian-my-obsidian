/**
 * Bring Tine's Rust core settings into the embed.
 *
 * The browser mock has no graph config: `graphMeta()` stays null, so every
 * setting that lives in the core (`logical_outdenting`, `enable_tooltip`) was
 * silently stuck at its default. The resident kernel opens the same vault with
 * `tine-store`, so its `GraphMeta` is the real one — this module pulls it in,
 * and routes the two toggles back to the kernel, which writes `logseq/config.edn`
 * exactly like the desktop app.
 *
 * Everything else in meta (journal formats, favorites, workflows …) rides along
 * for free, which is what makes the rest of Tine's settings page show true
 * values instead of defaults.
 */
import { backend } from "@tine/backend";
import { setGraphMeta } from "@tine/graphSession";
import type { GraphMeta } from "@tine/types";
import { onHostEvent, rpc } from "./rpc";

type CoreMetaReply = { json?: GraphMeta } | GraphMeta | null;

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

/** Write one core setting; the kernel reloads the graph and returns fresh meta. */
async function writeFlag(key: string, enabled: boolean): Promise<void> {
  const reply = await rpc<CoreMetaReply>("graph.config", { key, enabled });
  const meta = metaOf(reply);
  if (meta) {
    setGraphMeta(meta);
    rememberCoreMeta(meta);
  }
}

/** The meta the embed last accepted (a probe target for the host's self-checks). */
export function rememberCoreMeta(meta: GraphMeta): void {
  (window as unknown as { __tineCoreMeta?: GraphMeta }).__tineCoreMeta = meta;
}

export function installGraphCore(): void {
  const core = backend() as unknown as Record<string, unknown>;
  // Same member names the frontend calls (`changeGraphSetting` → these).
  core.setLogicalOutdenting = (enabled: boolean) => writeFlag("logical_outdenting", enabled);
  core.setEnableTooltip = (enabled: boolean) => writeFlag("enable_tooltip", enabled);

  // 插件设置页（或 Tine 自己的设置页）改完核心开关后，宿主把新 meta 推过来。
  onHostEvent((name, payload) => {
    if (name !== "graph.meta") return;
    const meta = metaOf(payload);
    if (!meta) return;
    setGraphMeta(meta);
    rememberCoreMeta(meta);
  });

  void readMeta()
    .then((meta) => {
      if (meta) {
        setGraphMeta(meta);
        rememberCoreMeta(meta);
      }
    })
    .catch((error) => console.error("Tine outline: core meta unavailable", error));
}
