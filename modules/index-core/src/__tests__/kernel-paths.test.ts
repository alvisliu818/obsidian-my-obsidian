import { afterEach, describe, expect, it } from "vitest";
import { setExternalStorageRoot } from "../../../shared/vaultRuntime";
import {
	LEGACY_KERNEL_DB_DIR,
	defaultKernelDbDir,
	kernelDbDir,
	kernelDbPath,
	vaultSlugOf,
} from "../../../shared/kernelPaths";

afterEach(() => setExternalStorageRoot(""));

describe("kernelPaths", () => {
	it("vaultSlugOf 与历史文件名一致（file-props / md-editor 共用）", () => {
		expect(vaultSlugOf("E:\\HOME\\Local\\logseq-e2e-vault")).toBe(
			"E__HOME_Local_logseq-e2e-vault-c9833d",
		);
	});

	it("默认目录按库隔离到 Runtime/<库名>/unified-index", () => {
		expect(defaultKernelDbDir("E:\\HOME\\Local\\logseq-e2e-vault")).toBe(
			"E:/HOME/Runtime/logseq-e2e-vault/unified-index",
		);
		expect(defaultKernelDbDir("E:\\HOME\\BaiduSyncdisk")).toBe(
			"E:/HOME/Runtime/BaiduSyncdisk/unified-index",
		);
		expect(kernelDbPath("E:\\HOME\\Local\\logseq-e2e-vault", "")).toBe(
			"E:/HOME/Runtime/logseq-e2e-vault/unified-index/E__HOME_Local_logseq-e2e-vault-c9833d.sqlite",
		);
	});

	it("旧共享默认路径视为未配置，自动切到按库目录；绝对自定义路径作为库外根", () => {
		expect(kernelDbDir("E:\\HOME\\BaiduSyncdisk", LEGACY_KERNEL_DB_DIR)).toBe(
			"E:/HOME/Runtime/BaiduSyncdisk/unified-index",
		);
		expect(kernelDbDir("E:\\HOME\\BaiduSyncdisk", "e:\\home\\runtime\\unified-index\\")).toBe(
			"E:/HOME/Runtime/BaiduSyncdisk/unified-index",
		);
		expect(kernelDbPath("E:\\HOME\\Local\\logseq-e2e-vault", "D:\\idx\\")).toBe(
			"D:/idx/logseq-e2e-vault/unified-index/E__HOME_Local_logseq-e2e-vault-c9833d.sqlite",
		);
	});

	it("跟随宿主总设置库外存储根（留空或旧按库默认路径都改走新根）", () => {
		setExternalStorageRoot("D:\\RuntimeRoot");
		expect(defaultKernelDbDir("E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk")).toBe(
			"D:/RuntimeRoot/BaiduSyncdisk/unified-index",
		);
		expect(kernelDbDir("E:\\HOME\\BaiduSyncdisk", "", "BaiduSyncdisk")).toBe(
			"D:/RuntimeRoot/BaiduSyncdisk/unified-index",
		);
		expect(
			kernelDbDir("E:\\HOME\\BaiduSyncdisk", "E:/HOME/Runtime/BaiduSyncdisk/unified-index", "BaiduSyncdisk"),
		).toBe("D:/RuntimeRoot/BaiduSyncdisk/unified-index");
		expect(
			kernelDbDir("E:\\HOME\\BaiduSyncdisk", "D:/Custom/BaiduSyncdisk/unified-index", "BaiduSyncdisk"),
		).toBe("D:/Custom/BaiduSyncdisk/unified-index");
	});

	it("不同 vault 不共享库文件", () => {
		expect(kernelDbPath("E:\\A", "")).not.toBe(kernelDbPath("E:\\B", ""));
	});
});