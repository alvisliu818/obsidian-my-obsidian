/**
 * Word annotation format round-trip tests.
 * The annotation UI itself is DOM/vault bound; this verifies the durable
 * Markdown representation that reopens with the sidebar.
 */

import { strict as assert } from "node:assert";
import { DocxAnnotation, parseDocxAnnotations, serializeDocxAnnotations } from "../src/presentation/docx/docx-annotation-format";

export function runDocxAnnotationTestSuite() {
  console.log("\n=== RUNNING WORD ANNOTATION FORMAT SUITE ===");

  const annotations: DocxAnnotation[] = [
    {
      id: "ann-1",
      target: "word",
      quote: "这是一个--需要标注的句子",
      prefix: "前文 ",
      suffix: " 后文",
      start: 10,
      end: 23,
      note: "第一条批注\n第二行",
      color: "yellow",
      createdAt: 1,
      updatedAt: 2,
      label: "正文",
    },
    {
      id: "ann-2",
      target: "word",
      quote: "Second quote",
      prefix: "",
      suffix: "",
      note: "",
      color: "blue",
      createdAt: 3,
      updatedAt: 4,
    },
  ];

  const markdown = serializeDocxAnnotations("Notes/demo.docx", "demo.docx", annotations);
  assert.ok(markdown.includes("office-annotation-source"));
  assert.ok(!markdown.includes("--><!--"), "metadata must not terminate the HTML comment early");
  assert.ok(markdown.includes("第一条批注"));
  assert.ok(markdown.includes("第二行"));

  const parsed = parseDocxAnnotations(markdown);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].quote, annotations[0].quote);
  assert.equal(parsed[0].note, "第一条批注\n第二行");
  assert.equal(parsed[0].color, "yellow");
  assert.equal(parsed[1].quote, "Second quote");
  assert.equal(parsed[1].note, "");
  assert.equal(parsed[1].color, "blue");

  // A user edit in the companion note is read back on "刷新".
  const edited = markdown.replace("第一条批注", "用户改过的批注");
  assert.equal(parseDocxAnnotations(edited)[0].note, "用户改过的批注\n第二行");

  // Damaged metadata is skipped, not fatal.
  assert.deepEqual(parseDocxAnnotations("<!-- office-annotation:{not-json} -->\n> x"), []);

  console.log("✓ Word annotation format: serialize, parse, user edit, malformed metadata");
  console.log("=== WORD ANNOTATION FORMAT SUITE PASSED ===");
}
