import { describe, expect, it } from "vitest";
import { externalFileLink } from "./externalFileLink";

describe("externalFileLink", () => {
  it("authors a Windows path as an encoded file: URL", () => {
    expect(externalFileLink("C:\\Users\\me\\Paper one.pdf")).toBe(
      "[Paper one.pdf](file:///C:/Users/me/Paper%20one.pdf)",
    );
  });

  it("keeps a percent, hash and question mark inside the file name", () => {
    expect(externalFileLink("C:\\notes\\100% #1?.txt")).toBe(
      "[100% #1?.txt](file:///C:/notes/100%25%20%231%3F.txt)",
    );
  });

  it("keeps a POSIX path and a UNC share absolute", () => {
    expect(externalFileLink("/home/me/a b.pdf")).toBe("[a b.pdf](file:///home/me/a%20b.pdf)");
    expect(externalFileLink("\\\\server\\share\\a.pdf")).toBe("[a.pdf](file://server/share/a.pdf)");
  });

  it("writes the Org link shape when the block is Org", () => {
    expect(externalFileLink("/tmp/a.pdf", "org")).toBe("[[file:///tmp/a.pdf][a.pdf]]");
  });

  it("leaves a non-path URI as it came", () => {
    expect(externalFileLink("content://media/external/file/42", "org")).toBe(
      "[[content://media/external/file/42][42]]",
    );
  });

  it("decodes a file URL's name without re-encoding its destination", () => {
    expect(externalFileLink("file:///E:/HOME/x/Agentic%20AI%E6%BC%AB.pdf")).toBe(
      "[Agentic AI漫.pdf](file:///E:/HOME/x/Agentic%20AI%E6%BC%AB.pdf)",
    );
  });

  it("cannot close the label early", () => {
    expect(externalFileLink("/tmp/a]b.pdf")).toBe("[a\\]b.pdf](file:///tmp/a%5Db.pdf)");
  });
});
