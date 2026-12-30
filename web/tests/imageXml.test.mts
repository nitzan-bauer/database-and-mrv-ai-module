import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  imageExtent,
  inDocumentOrder,
  insertAfterHeading,
  placeImages,
  readImageInfo,
} from "../src/lib/pdd/imageXml.ts";

test("the type and size are read from the file itself", () => {
  const logo = fs.readFileSync(new URL("../../docs/source/CarboNature_Logo.png", import.meta.url));
  assert.equal(readImageInfo(logo)?.mimeType, "image/png");
  // SOI, an APP0 segment, then a progressive frame header: height 300, width 400.
  const jpeg = Buffer.from("ffd8ffe000040000ffc2000b08012c01900301110000", "hex");
  assert.deepEqual(readImageInfo(jpeg), { mimeType: "image/jpeg", widthPx: 400, heightPx: 300 });
  assert.equal(readImageInfo(Buffer.from("<svg/>")), null);
  assert.equal(readImageInfo(Buffer.from("ffd8ffe0", "hex")), null);
});

test("an image keeps its proportions and fits on one page", () => {
  assert.deepEqual(imageExtent({ widthPct: 50, widthPx: 1000, heightPx: 500 }), { cx: 2_971_800, cy: 1_485_900 });
  const tall = imageExtent({ widthPct: 100, widthPx: 500, heightPx: 2000 });
  assert.equal(tall.cy, 7_315_200);
  assert.equal(tall.cx, 1_828_800);
});

test("each image lands in its place, and past the last paragraph means the end", () => {
  const images = [
    { position: null, xml: "[end]" },
    { position: 0, xml: "[top]" },
    { position: 1, xml: "[one]" },
    { position: 9, xml: "[late]" },
  ];
  assert.deepEqual(placeImages(["A", "B"], images), { top: "[top]", body: "A[one]B[end][late]" });
  assert.deepEqual(placeImages([], images.slice(0, 1)), { top: "", body: "[end]" });
});

test("reading order is section, then place", () => {
  const order = inDocumentOrder([
    { sectionIndex: 2, position: 0 },
    { sectionIndex: 1, position: null },
    { sectionIndex: 1, position: 3 },
  ]);
  assert.deepEqual(order.map((i) => [i.sectionIndex, i.position]), [[1, 3], [1, null], [2, 0]]);
});

test("an image under the heading goes above a table glued to it", () => {
  assert.equal(insertAfterHeading("<w:p>H</w:p><w:tbl><w:tr><w:tc>", "[img]"), "<w:p>H</w:p>[img]<w:tbl><w:tr><w:tc>");
});
