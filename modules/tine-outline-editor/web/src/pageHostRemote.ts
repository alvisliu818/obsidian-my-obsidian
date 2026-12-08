/**
 * Tine 的浏览器 mock page host → 常驻内核里的原生 `tine_store::PageHost`。
 *
 * 上游 `src/mockPageHost.ts` 把请求落在 iframe 的 WASM 内存图上，页面再经
 * `graphRemote.submit` 变成宿主的 `file.write`。这里把这层替换掉：每次
 * `page_open/submit/move/discard/close/delete/wait/save_now/owed/drafts_retry`
 * 都由内核的 PageHost 执行，页面的缓冲、版本、冲突、草稿、删除和落盘只有它
 * 一个写方。page-mail 由内核事件推回帧内。
 *
 * 前端调用面不变：替换的是 `backend()` 上的同名方法，Tine 的 document host
 * (`src/document/host/wiring.ts`) 完全不知道底下换了实现。
 */
import { backend } from "@tine/backend";
import type { PageDto, PageKind } from "@tine/types";
import type {
  DiskToken,
  OwedPage,
  PageMail,
  PageOperation,
  PageRefusal,
  PublishedNeed,
  PublishedRevision,
} from "@tine/document";
import { onHostEvent, rpc } from "./rpc";

type EditKinds = string[];

type BackendLike = Record<string, unknown>;

const WINDOW_RELOADED_ATTEMPTS = 3;
const WINDOW_RELOADED_TIMEOUT_MS = 20_000;

/**
 * The first bind can race the frame's own boot (a parked iframe may drop the
 * first postMessage). Retry a bounded number of times instead of letting the
 * 60s toast surface on a transient miss; a live kernel answers in milliseconds.
 */
async function windowReloadedWithRetry(): Promise<{ session: number; nextId: number }> {
  let last: unknown;
  for (let attempt = 0; attempt < WINDOW_RELOADED_ATTEMPTS; attempt++) {
    try {
      return await rpc<{ session: number; nextId: number }>(
        "page.windowReloaded",
        undefined,
        WINDOW_RELOADED_TIMEOUT_MS,
      );
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  throw last instanceof Error ? last : new Error(String(last ?? "page.windowReloaded failed"));
}

export function installPageHost(): void {
  const b = backend() as unknown as BackendLike;
  (window as unknown as Record<string, unknown>).__tinePageHostRemote = true;

  b.pageWindowReloaded = () => windowReloadedWithRetry();

  // Bullet-history hover needs git attribution; the host answers from the
  // vault's git work tree, and an absent repository stays Unknown.
  b.getPageLastChanged = (path: string, currentText: string) =>
    rpc("page.lastChanged", { path, currentText });

  b.pageOpen = (
    session: number,
    id: number,
    page: { name: string; kind: "journal" | "page"; path: string | null },
  ) =>
    rpc<{ key: string; baselineEntry: boolean } | PageRefusal>("page.open", {
      session,
      id,
      page,
    });

  b.pageSubmit = (
    session: number,
    id: number,
    key: string,
    dto: PageDto,
    version: number,
    resolve: DiskToken | null,
    kinds: EditKinds,
  ) =>
    rpc<PageRefusal | null>("page.submit", {
      session,
      id,
      key,
      dto,
      version,
      resolve,
      kinds,
    });

  b.pageMove = (
    session: number,
    id: number,
    source: [string, PageDto, number],
    receiver: [string, PageDto, number],
    kinds: EditKinds,
  ) =>
    rpc<PageRefusal | null>("page.move", { session, id, source, receiver, kinds });

  b.pageDiscard = (session: number, id: number, key: string) =>
    rpc<PageRefusal | null>("page.discard", { session, id, key });

  b.pageClose = (session: number, id: number, key: string) =>
    rpc<PageRefusal | null>("page.close", { session, id, key });

  b.pageDelete = (session: number, name: string, kind: PageKind, expectedPath?: string) =>
    rpc<PageOperation>("page.delete", { session, name, kind, expectedPath });

  b.pageDeleteFile = (session: number, path: string, baseRev: string) =>
    rpc<PageOperation>("page.deleteFile", { session, path, baseRev });

  b.pageWait = (
    session: number,
    needs: readonly PublishedNeed[],
    boundMs: number,
    departure: boolean,
  ) =>
    rpc<PublishedRevision[] | { refused: string[] } | false | null>("page.wait", {
      session,
      needs,
      boundMs,
      departure,
    });

  b.pageSaveNow = (session: number, keys: readonly string[]) =>
    rpc<null>("page.saveNow", { session, keys });

  b.pageOwed = (session: number, paths: readonly string[] | null) =>
    rpc<OwedPage[] | null>("page.owed", { session, paths });

  b.pageDraftsRetry = () => rpc<null>("page.draftsRetry");

  b.onPageMail = async (callback: (mail: PageMail) => void) => {
    const off = onHostEvent((name, payload) => {
      if (name === "page.mail") callback(payload as PageMail);
    });
    return () => {
      off();
    };
  };

  // 原生桌面在别的窗口/另一实例持有图时才有这两条；嵌入里没有第二写方，
  // 图打开不会被 owner 等待，返回空订阅保持接口形状。接口要求 Promise：
  // graph.ts 会直接 `.catch()`，同步返回裸函数会抛 not a function。
  b.onGraphOpenWaiting = async () => () => {};
  b.onGraphOpenOwnerWaiting = async () => () => {};
}
