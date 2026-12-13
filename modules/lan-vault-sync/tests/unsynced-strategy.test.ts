import { describe, expect, it } from "vitest";
import { chooseStrategySide } from "../src/upstream/sync/unsynced-strategy";

describe("chooseStrategySide", () => {
  it("keeps the local copy for the local strategy", () => {
    expect(chooseStrategySide("local", { exists: true }, { exists: true })).toBe("local");
    expect(chooseStrategySide("local", { exists: false }, { exists: true })).toBe("skip");
  });

  it("keeps the peer copy for the peer strategy", () => {
    expect(chooseStrategySide("peer", { exists: true }, { exists: true })).toBe("peer");
    expect(chooseStrategySide("peer", { exists: true }, { exists: false })).toBe("skip");
  });

  it("lets the newer copy win", () => {
    expect(
      chooseStrategySide("newer", { exists: true, mtime: 100 }, { exists: true, mtime: 200 }),
    ).toBe("peer");
    expect(
      chooseStrategySide("newer", { exists: true, mtime: 300 }, { exists: true, mtime: 200 }),
    ).toBe("local");
    expect(
      chooseStrategySide("newer", { exists: true, mtime: 200 }, { exists: true, mtime: 200 }),
    ).toBe("skip");
  });

  it("lets the larger copy win", () => {
    expect(chooseStrategySide("larger", { exists: true, size: 10 }, { exists: true, size: 20 })).toBe("peer");
    expect(chooseStrategySide("larger", { exists: true, size: 30 }, { exists: true, size: 20 })).toBe("local");
    expect(chooseStrategySide("larger", { exists: true, size: 20 }, { exists: true, size: 20 })).toBe("skip");
  });

  it("uses the existing side when the other copy is gone", () => {
    expect(chooseStrategySide("newer", { exists: false }, { exists: true, mtime: 1 })).toBe("peer");
    expect(chooseStrategySide("larger", { exists: true, size: 1 }, { exists: false })).toBe("local");
    expect(chooseStrategySide("newer", { exists: false }, { exists: false })).toBe("skip");
  });

  it("reports unknown when a comparison field is missing", () => {
    expect(chooseStrategySide("newer", { exists: true }, { exists: true })).toBe("unknown");
    expect(chooseStrategySide("larger", { exists: true }, { exists: true })).toBe("unknown");
  });
});
