import { defineConfig, type Plugin } from "vite";
import solid from "vite-plugin-solid";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const vendorSrc = path.resolve(here, "../../../../../tine/src");
const outDir = path.resolve(here, "../../../../../tine/.obsidian-build/tine-outline-editor-web-dist");

/**
 * Tine's browser build reaches its graph through `src/mockGraph.ts`. The
 * Obsidian host cannot hand a browser build a synchronous file map, so this
 * module replaces that one boundary with `web/src/graphRemote.ts`: the same
 * BrowserGraph, opened lazily from a vault snapshot and writing edits back
 * through RPC. Every block/editor/document/render file stays upstream.
 */
function remoteGraph(): Plugin {
  const remote = path.resolve(here, "src/graphRemote.ts");
  return {
    name: "tine-obsidian-remote-graph",
    enforce: "pre",
    resolveId(source, importer) {
      if (source !== "./mockGraph" && source !== "../mockGraph") return null;
      if (!importer) return null;
      const normalized = importer.split(path.sep).join("/");
      if (!normalized.includes("/tine/src/")) return null;
      return remote;
    },
  };
}

/** Tine renders emoji as Twemoji SVGs served from /twemoji/<codepoint>.svg. */function twemojiAssets(): Plugin {
  const dir = path.resolve(here, "../node_modules/@twemoji/svg");
  return {
    name: "tine-obsidian-twemoji",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url || "";
        if (!url.startsWith("/twemoji/")) return next();
        const name = path.basename(url.split("?")[0]);
        const file = path.join(dir, name);
        if (name.endsWith(".svg") && fs.existsSync(file)) {
          res.setHeader("Content-Type", "image/svg+xml");
          res.setHeader("Cache-Control", "max-age=31536000, immutable");
          fs.createReadStream(file).pipe(res);
          return;
        }
        next();
      });
    },
    async writeBundle() {
      const dest = path.join(outDir, "twemoji");
      await fsp.mkdir(dest, { recursive: true });
      if (!fs.existsSync(dir)) return;
      const files = (await fsp.readdir(dir)).filter((f) => f.endsWith(".svg"));
      await Promise.all(files.map((f) => fsp.copyFile(path.join(dir, f), path.join(dest, f))));
    },
  };
}

/** Tine's Inter faces live in the upstream repo's node_modules; serve them
 *  from the built app instead of a path outside the served root. */
function interFonts(): Plugin {
  const dir = path.resolve(here, "../node_modules/inter-ui/variable");
  return {
    name: "tine-obsidian-inter-fonts",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url || "";
        if (!url.startsWith("/fonts/")) return next();
        const file = path.join(dir, path.basename(url.split("?")[0]));
        if (fs.existsSync(file)) {
          res.setHeader("Content-Type", "font/woff2");
          res.setHeader("Cache-Control", "max-age=31536000, immutable");
          fs.createReadStream(file).pipe(res);
          return;
        }
        next();
      });
    },
    transform(code, id) {
      if (!id.replace(/\\/g, "/").endsWith("/styles/inter.css")) return null;
      return code.replace(
        /url\("\.\.\/\.\.\/node_modules\/inter-ui\/variable\/([^"?]+)\?v=[^"]+"\)/g,
        'url("/fonts/$1")'
      );
    },
    async writeBundle() {
      const dest = path.join(outDir, "fonts");
      await fsp.mkdir(dest, { recursive: true });
      for (const name of ["InterVariable.woff2", "InterVariable-Italic.woff2"]) {
        const source = path.join(dir, name);
        if (fs.existsSync(source)) await fsp.copyFile(source, path.join(dest, name));
      }
    },
  };
}

/** An embedded view has no "what's new" tour; keep Tine's guide toast quiet. */
function embedDefaults(): Plugin {
  return {
    name: "tine-obsidian-embed-defaults",
    enforce: "pre",
    transform(code, id) {
      if (!id.replace(/\\/g, "/").endsWith("/tine/src/mock.ts")) return null;
      return code.replace("let mockGuideAnnounced = false;", "let mockGuideAnnounced = true;");
    },
  };
}

export default defineConfig({
  root: here,
  base: "./",
  publicDir: false,
  plugins: [remoteGraph(), interFonts(), embedDefaults(), solid(), twemojiAssets()],
  resolve: {
    alias: [
      { find: /^@tine$/, replacement: vendorSrc },
      { find: /^@tine\//, replacement: `${vendorSrc}/` },
      {
        find: /^pdfjs-dist$/,
        replacement: path.resolve(here, "../node_modules/pdfjs-dist/legacy/build/pdf.mjs"),
      },
    ],
  },
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __GIT_COMMIT__: JSON.stringify("tine-0.10.0-beta.2"),
    __TINE_COMMUNITY_REGISTRY__: JSON.stringify(false),
  },
  worker: {
    format: "es",
  },
  build: {
    target: "esnext",
    cssTarget: "safari15.4",
    outDir,
    emptyOutDir: true,
    assetsInlineLimit: 4096,
    rollupOptions: {
      input: path.resolve(here, "index.html"),
    },
  },
});
