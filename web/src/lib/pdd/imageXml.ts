/**
 * Images a person placed in the PDD: reading the file, and writing it into the document. No imports, so it is
 * testable on its own.
 */

export type PddImageMime = "image/png" | "image/jpeg";

export interface PlacedImage {
  sectionIndex: number;
  /** 0 = right under the heading; n = after the section's n-th paragraph; null = end of the section. */
  position: number | null;
  /** Percentage of the text width. */
  widthPct: number;
  caption: string;
  mimeType: PddImageMime;
  widthPx: number;
  heightPx: number;
  data: Buffer;
}

export const MAX_IMAGE_BYTES = 3_500_000;

/** Type and pixel size from the file's own header, or null when it is not a PNG or JPEG. */
export function readImageInfo(buf: Buffer): { mimeType: PddImageMime; widthPx: number; heightPx: number } | null {
  const size = (mimeType: PddImageMime, widthPx: number, heightPx: number) =>
    widthPx > 0 && heightPx > 0 ? { mimeType, widthPx, heightPx } : null;

  if (buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return size("image/png", buf.readUInt32BE(16), buf.readUInt32BE(20));
  }
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  // JPEG: walk the segments to the frame header, which holds the size.
  let i = 2;
  while (i + 9 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) return size("image/jpeg", buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5));
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

// The template's text area is 6.5 x 9 inches; the height leaves room for the caption.
const TEXT_WIDTH_EMU = 5_943_600;
const MAX_HEIGHT_EMU = 7_315_200;

/** Size in the document: the chosen width, less when the image would not fit on one page. */
export function imageExtent(img: Pick<PlacedImage, "widthPct" | "widthPx" | "heightPx">): { cx: number; cy: number } {
  const cx = Math.round((TEXT_WIDTH_EMU * img.widthPct) / 100);
  const cy = Math.round((cx * img.heightPx) / img.widthPx);
  if (cy <= MAX_HEIGHT_EMU) return { cx, cy };
  return { cx: Math.max(1, Math.round((MAX_HEIGHT_EMU * img.widthPx) / img.heightPx)), cy: MAX_HEIGHT_EMU };
}

/** Reading order: by section, then by place in it. Images in the same place keep the order they came in. */
export function inDocumentOrder<T extends Pick<PlacedImage, "sectionIndex" | "position">>(images: T[]): T[] {
  const place = (img: T) => img.position ?? Number.MAX_SAFE_INTEGER;
  return [...images].sort((a, b) => a.sectionIndex - b.sectionIndex || place(a) - place(b));
}

/** A section's content with its images: `top` goes right under the heading, `body` replaces the section's text. */
export function placeImages(
  paragraphs: string[],
  images: { position: number | null; xml: string }[],
): { top: string; body: string } {
  const at = (match: (position: number | null) => boolean) =>
    images
      .filter((img) => match(img.position))
      .map((img) => img.xml)
      .join("");
  return {
    top: at((p) => p === 0),
    body:
      paragraphs.map((xml, i) => xml + at((p) => p === i + 1)).join("") +
      at((p) => p === null || p > paragraphs.length),
  };
}

/** Puts XML right after the heading paragraph a chunk starts with; anything glued on after it (a table) stays below. */
export function insertAfterHeading(chunk: string, xml: string): string {
  if (!xml) return chunk;
  const end = chunk.indexOf("</w:p>");
  if (end === -1) return chunk;
  const cut = end + "</w:p>".length;
  return chunk.slice(0, cut) + xml + chunk.slice(cut);
}
