import { describe, expect, it } from "vitest";
import { loadHljs } from "./hljs";

describe("loadHljs", () => {
  it("registers PowerShell and its aliases for fenced code blocks", async () => {
    const hljs = await loadHljs();
    expect(hljs.getLanguage("powershell")?.name).toBe("PowerShell");
    expect(hljs.getLanguage("pwsh")?.name).toBe("PowerShell");
    expect(hljs.getLanguage("ps1")?.name).toBe("PowerShell");
  });

  it("registers the extra language set and its aliases", async () => {
    const hljs = await loadHljs();
    expect(hljs.getLanguage("dockerfile")?.name).toBe("Dockerfile");
    expect(hljs.getLanguage("docker")?.name).toBe("Dockerfile");
    expect(hljs.getLanguage("protobuf")?.name).toBe("Protocol Buffers");
    expect(hljs.getLanguage("proto")?.name).toBe("Protocol Buffers");
    expect(hljs.getLanguage("nginx")?.name).toBe("Nginx config");
    expect(hljs.getLanguage("nginxconf")?.name).toBe("Nginx config");
    expect(hljs.getLanguage("cmake")?.name).toBe("CMake");
    expect(hljs.getLanguage("haskell")?.name).toBe("Haskell");
    expect(hljs.getLanguage("hs")?.name).toBe("Haskell");
    expect(hljs.getLanguage("clojure")?.name).toBe("Clojure");
    expect(hljs.getLanguage("clj")?.name).toBe("Clojure");
    expect(hljs.getLanguage("latex")?.name).toBe("LaTeX");
    expect(hljs.getLanguage("tex")?.name).toBe("LaTeX");
    expect(hljs.getLanguage("nix")?.name).toBe("Nix");
    expect(hljs.getLanguage("nixos")?.name).toBe("Nix");
  });

  it("highlights PowerShell instead of falling back to auto detection", async () => {
    const hljs = await loadHljs();
    const html = hljs.highlight("Get-ChildItem -Path .\\src | Select-Object Name", {
      language: "powershell",
    }).value;
    expect(html).toContain('class="hljs-built_in"');
    expect(html).toContain("Get-ChildItem");
  });

  it("highlights Dockerfile instructions", async () => {
    const hljs = await loadHljs();
    const html = hljs.highlight("FROM node:22\nRUN pnpm build", {
      language: "dockerfile",
    }).value;
    expect(html).toContain('class="hljs-keyword"');
    expect(html).toContain("FROM");
    expect(html).toContain("RUN");
  });
});
