import { describe, expect, it } from "vitest";
import { DEFAULT_KERNEL_DB_DIR, kernelDbPath, vaultSlugOf } from "../../../shared/kernelPaths";

describe("kernelPaths", () => {
  it("vaultSlugOf 与历史文件名一致（file-props / md-editor 共用）", () => {
    expect(vaultSlugOf("E:\\HOME\\Local\\logseq-e2e-vault")).toBe(
      "E__HOME_Local_logseq-e2e-vault-c9833d",
    );
  });

  it("默认目录 + sqliteDbDir 覆盖", () => {
    expect(kernelDbPath("E:\\HOME\\Local\\logseq-e2e-vault", "")).toBe(
      `${DEFAULT_KERNEL_DB_DIR}/E__HOME_Local_logseq-e2e-vault-c9833d.sqlite`,
    );
    expect(kernelDbPath("E:\\HOME\\Local\\logseq-e2e-vault", "D:\\idx\\")).toBe(
      "D:\\idx/E__HOME_Local_logseq-e2e-vault-c9833d.sqlite",
    );
  });

  it("不同 vault 不共享库文件", () => {
    expect(kernelDbPath("E:\\A", "")).not.toBe(kernelDbPath("E:\\B", ""));
  });
});
