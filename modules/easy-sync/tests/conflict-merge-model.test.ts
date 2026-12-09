import { describe, expect, it } from "vitest";
import {
  buildConflictMergeModel,
  mergeConflictModel,
} from "../src/ui/conflict-merge-model";

describe("conflict merge model", () => {
  it("groups changed lines into selectable hunks and keeps context", () => {
    const model = buildConflictMergeModel(
      "title\nlocal one\nsame\nlocal two\nend",
      "title\ncloud one\nsame\ncloud two\nend",
    );

    expect(model.truncated).toBe(false);
    expect(model.changeCount).toBe(2);
    expect(model.hunks.map((hunk) => hunk.type)).toEqual([
      "same",
      "change",
      "same",
      "change",
      "same",
    ]);
    expect(model.hunks[1].left).toEqual(["local one"]);
    expect(model.hunks[1].right).toEqual(["cloud one"]);
    expect(model.hunks[3].left).toEqual(["local two"]);
    expect(model.hunks[3].right).toEqual(["cloud two"]);
  });

  it("materializes the selected side per hunk", () => {
    const model = buildConflictMergeModel(
      "a\nleft 1\nsame\nleft 2\nz",
      "a\nright 1\nsame\nright 2\nz",
    );
    const choices: Array<"local" | "remote"> = model.hunks.map(() => "local");
    choices[1] = "remote";
    choices[3] = "remote";

    expect(mergeConflictModel(model, choices)).toBe(
      "a\nright 1\nsame\nright 2\nz",
    );
  });

  it("preserves a leading/trailing newline shape", () => {
    const model = buildConflictMergeModel("a\nb\n", "a\nB\n");
    const choices = model.hunks.map(() => "remote" as const);
    expect(mergeConflictModel(model, choices)).toBe("a\nB\n");
  });

  it("reports truncation instead of pretending the sample is complete", () => {
    const local = Array.from({ length: 3000 }, (_, index) => `local ${index}`).join("\n");
    const remote = Array.from({ length: 3000 }, (_, index) => `remote ${index}`).join("\n");
    const model = buildConflictMergeModel(local, remote);

    expect(model.truncated).toBe(true);
    expect(model.hunks).toEqual([]);
    expect(model.changeCount).toBe(0);
  });
});
