/**
 * Host-driven page switch.
 *
 * Opening another note in the same Obsidian tab must not reload this frame:
 * a fresh frame rebuilds Tine's graph from the whole vault, which is the slow
 * part of opening a page. The host sends the note's name and current text; the
 * page is refreshed in the graph (no write back) and opened in place.
 */
import { firstLoadDone, graphMeta } from "@tine/graphSession";
import { mainPaneRouter } from "@tine/router";
import { forgetPage } from "@tine/document";
import { graphSession } from "./graphRemote";
import { onHostEvent, rpc } from "./rpc";

interface OpenRequest {
  id?: number;
  path?: string;
  name?: string;
  kind?: "journal" | "page";
  text?: string;
}

/** The app's router only knows pages once its first graph load has landed. */
async function waitForFirstLoad(timeoutMs = 90_000): Promise<boolean> {
  const started = Date.now();
  while (!firstLoadDone() && Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return firstLoadDone();
}

export function installPageSwitch(hostReady: Promise<void> = Promise.resolve()): void {
  /** 上一次已经注入图的文本：换页时文本没变就别再 refresh —— 大笔记（百万
   *  字符）每切一次都重新解析整篇，是「换页还是慢」的主要来源。 */
  const injected = new Map<string, string>();
  onHostEvent((name, payload) => {
    if (name === "page.ping") {
      // A parked frame can be frozen by the browser; the host asks first and
      // rebuilds at once instead of waiting out a page request that will never
      // be read. The answer also carries the lost page.ready state.
      void rpc("page.pong", {
        nonce: (payload as { nonce?: number })?.nonce,
        ready: firstLoadDone(),
      }).catch(() => undefined);
      return;
    }
    if (name === "journal.format") {
      // The host is about to open Journals and wants the graph's real title
      // format, not the host setting. A stale preload answers the default and
      // is rebuilt rather than left showing `Dec 9th, 2026`.
      void rpc("journal.format", {
        id: (payload as { id?: number })?.id,
        format: graphMeta()?.journal_page_title_format ?? "",
      }).catch(() => undefined);
      return;
    }
    if (name === "route.journals") {
      // The host's Obsidian command asks for Tine's own Journals feed. This is
      // a router change in the already-running app, not a page open, so the
      // iframe and its graph survive untouched.
      const request = (payload ?? {}) as { id?: number };
      void (async () => {
        let ok = false;
        let reason = "";
        try {
          // `page.ready` already implies the first graph load in a live frame;
          // a cold frame reaches this handler only after the same gate.
          await hostReady;
          mainPaneRouter.openJournals({ inPlace: true });
          ok = true;
        } catch (error) {
          reason = (error as Error)?.message ?? String(error);
          console.error("Tine outline: could not switch to Journals", error);
        }
        await rpc("route.opened", { id: request.id, ok, reason }).catch(() => undefined);
      })();
      return;
    }
    if (name === "page.forget") {
      // 完整 YAML 保存后宿主会重新 page.open；先把旧页从 working set 清掉，
      // 否则旧 document 的 active edit 会让同一物理页拒绝重开。
      const request = (payload ?? {}) as { id?: number; name?: string };
      const pageName = typeof request.name === "string" ? request.name : "";
      void (async () => {
        let ok = false;
        let reason = "";
        try {
          await waitForFirstLoad();
          await hostReady;
          mainPaneRouter.openJournals({ inPlace: true });
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (!pageName) throw new Error("missing page name");
          forgetPage(pageName);
          ok = true;
        } catch (error) {
          reason = (error as Error)?.message ?? String(error);
          console.error("Tine outline: could not forget page", pageName, error);
        }
        await rpc("page.forgotten", { id: request.id, ok, reason }).catch(() => undefined);
      })();
      return;
    }
    if (name !== "page.open") return;
    const request = (payload ?? {}) as OpenRequest;
    const path = typeof request.path === "string" ? request.path : "";
    if (!path) return;
    const started = Date.now();
    const diag = (line: string) =>
      void rpc("page.diag", { line: `page.open ${line}` }).catch(() => undefined);
    diag(`received path=${path} text=${typeof request.text === "string" ? request.text.length : -1}`);
    void (async () => {
      let ok = false;
      let reason = "";
      try {
        await waitForFirstLoad();
        await hostReady;
        const session = graphSession();
        if (!session) {
          reason = "graph session is not open";
        } else {
          // A page the graph has never seen (a note written after this frame
          // was built) is injected from the text the host sends, rather than
          // making the host rebuild the frame and re-parse the whole vault.
          // 已在图里且文本没变 → 跳过 refresh（整篇重解析），直接开页。
          const text = typeof request.text === "string" ? request.text : null;
          const known =
            (await session.page(path)).page ??
            null;
          if (text !== null && text !== injected.get(path)) {
            await session.refresh(path, text);
            injected.set(path, text);
          }
          const knownNow = known ?? (await session.page(path)).page;
          if (!knownNow) {
            reason = "the graph has no page at this path";
          } else {
            await mainPaneRouter.openFile(
              path,
              request.name || knownNow.name || "Untitled",
              request.kind ?? (knownNow.kind === "journal" ? "journal" : "page"),
              { inPlace: true },
            );
            ok = true;
          }
        }
      } catch (error) {
        reason = (error as Error)?.message ?? String(error);
        console.error("Tine outline: could not switch to", path, error);
      }
      await rpc("page.opened", { id: request.id, ok, reason }).catch(() => undefined);
      diag(`done path=${path} ok=${String(ok)} reason=${reason} ${Date.now() - started}ms`);
    })();
  });
  // The host waits for this before asking for a page: a frame that is still
  // booting, or has not finished its first graph load, would drop the request.
  void (async () => {
    await waitForFirstLoad();
    await hostReady;
    await rpc("page.ready").catch(() => undefined);
  })();
}
