import { test } from "node:test";
import assert from "node:assert/strict";
import { tableRows, textBlocks } from "../src/lib/pdd/textBlocks.ts";

test("a markdown table is one block between the paragraphs around it", () => {
  const blocks = textBlocks("Intro\r\n\r\n| Year | Area |\r\n|---|:---:|\r\n| 2027 | 6,600 |\r\n| 2028 | |\r\nAfter");
  assert.deepEqual(blocks, ["Intro", "| Year | Area |\n| 2027 | 6,600 |\n| 2028 | |", "After"]);
  assert.deepEqual(tableRows(blocks[1]), [["Year", "Area"], ["2027", "6,600"], ["2028", ""]]);
  assert.equal(tableRows(blocks[0]), null);
});

test("rows are padded to the widest one, and an escaped pipe stays in its cell", () => {
  assert.deepEqual(tableRows(textBlocks("| a | b |\n| x \\| y |")[0]), [["a", "b"], ["x | y", ""]]);
});

test("two tables with a blank line between them stay two", () => {
  assert.equal(textBlocks("| a |\n| b |\n\n| c |\n| d |").length, 2);
});

test("a lone pipe row is a plain line, and dashes in prose are kept", () => {
  assert.deepEqual(textBlocks("| Date | 2026 |\n|---|---|"), ["Date: 2026"]);
  assert.deepEqual(textBlocks("| a | b | c |"), ["a — b — c"]);
  assert.deepEqual(textBlocks("-----\nx | y"), ["-----", "x | y"]);
});
