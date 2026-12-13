type CommonHljs = typeof import("highlight.js/lib/common").default;

// The common bundle carries the mainstream languages. These extras are split
// into their own lazy chunks, loaded together on the first code block. Each id
// is the canonical name written into the fence; highlight.js supplies aliases.
const EXTRA_LANGUAGES = {
  powershell: () => import("highlight.js/lib/languages/powershell"),
  dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
  nginx: () => import("highlight.js/lib/languages/nginx"),
  cmake: () => import("highlight.js/lib/languages/cmake"),
  protobuf: () => import("highlight.js/lib/languages/protobuf"),
  scala: () => import("highlight.js/lib/languages/scala"),
  dart: () => import("highlight.js/lib/languages/dart"),
  elixir: () => import("highlight.js/lib/languages/elixir"),
  haskell: () => import("highlight.js/lib/languages/haskell"),
  clojure: () => import("highlight.js/lib/languages/clojure"),
  julia: () => import("highlight.js/lib/languages/julia"),
  groovy: () => import("highlight.js/lib/languages/groovy"),
  gradle: () => import("highlight.js/lib/languages/gradle"),
  http: () => import("highlight.js/lib/languages/http"),
  latex: () => import("highlight.js/lib/languages/latex"),
  nix: () => import("highlight.js/lib/languages/nix"),
} as const;

/**
 * The single highlighter used by both the rendered block and the CM6 editor
 * worker. The common bundle deliberately omits several useful languages, so
 * register the extras once after the lazy common import. A missing/failed
 * extra grammar must not disable highlighting for every other language.
 */
let common: Promise<CommonHljs> | null = null;

export function loadHljs(): Promise<CommonHljs> {
  if (!common) {
    common = import("highlight.js/lib/common").then(async (module) => {
      const hljs = module.default;
      await Promise.all(
        Object.entries(EXTRA_LANGUAGES).map(async ([id, load]) => {
          if (hljs.getLanguage(id)) return;
          try {
            const language = await load();
            hljs.registerLanguage(id, language.default);
          } catch {
            /* Keep the bundled common languages working. */
          }
        })
      );
      return hljs;
    });
  }
  return common;
}
