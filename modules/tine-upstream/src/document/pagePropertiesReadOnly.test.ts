import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { initParser } from "../render/parse";
import { beginPageHeaderEdit, pageByName, promotePagePreamble, resetStore } from "./index";
import { pageToDto } from "./convert";
import { bindTestHost } from "./host/wiring.test.support";
import { loadSingle } from "./workingSet";
import { doc } from "./model";
import { setPagePropertiesReadOnly } from "../pagePropertiesReadOnly";

const PAGE = "Readonly props";
const BODY = { id: "body", raw: "Body", collapsed: false, children: [] };

beforeAll(async () => { await initParser(); });
beforeEach(() => { setPagePropertiesReadOnly(false); });
afterEach(() => { setPagePropertiesReadOnly(false); resetStore(); });

describe("page properties read-only", () => {
  it("refuses the page-header editor and leaves the property rows untouched", async () => {
    await bindTestHost();
    loadSingle({ name: PAGE, kind: "page", title: PAGE, pre_block: "tags:: project", format: "md", blocks: [BODY] });

    setPagePropertiesReadOnly(true);
    expect(beginPageHeaderEdit(PAGE)).toBeNull();
    expect(pageByName(PAGE)?.preBlock).toBe("tags:: project");

    setPagePropertiesReadOnly(false);
    const header = beginPageHeaderEdit(PAGE);
    expect(header).toBeTruthy();
    expect(doc.byId[header!].raw).toBe("tags:: project");
  });

  it("still promotes opening prose while the properties stay read-only", async () => {
    await bindTestHost();
    loadSingle({ name: PAGE, kind: "page", title: PAGE, pre_block: "tags:: project\n\nIntro", format: "md", blocks: [BODY] });

    setPagePropertiesReadOnly(true);
    expect(promotePagePreamble(PAGE)).toBeTruthy();
    expect(pageToDto(PAGE)?.pre_block).toBe("tags:: project");
    expect(pageByName(PAGE)?.roots.map((id) => doc.byId[id].raw)).toEqual(["Intro", "Body"]);
  });
});
