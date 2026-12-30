import "server-only";
import type { PddImageMime, PlacedImage } from "./imageXml";
import type { QueryFn } from "./structuredFields";

/** Storage of the PDD's images (mrv.pdd_images, 0135). */

export interface PddImageRow {
  imageId: string;
  statusId: string;
  position: number | null;
  widthPct: number;
  caption: string;
  fileName: string;
  widthPx: number;
  heightPx: number;
}

/** One project's images without their bytes, for the screen. */
export async function listPddImages(query: QueryFn, projectId: string, templateId: string): Promise<PddImageRow[]> {
  const rows = await query<{
    image_id: string;
    status_id: string;
    position: number | null;
    width_pct: number;
    caption: string;
    file_name: string;
    width_px: number;
    height_px: number;
  }>(
    `SELECT i.image_id, i.status_id, i.position, i.width_pct, i.caption, i.file_name, i.width_px, i.height_px
       FROM mrv.pdd_images i
       JOIN mrv.pdd_section_status s ON s.status_id = i.status_id
      WHERE s.project_id = $1 AND s.template_id = $2
      ORDER BY s.section_index, i.position NULLS LAST, i.created_at`,
    [projectId, templateId],
  );
  return rows.map((r) => ({
    imageId: r.image_id,
    statusId: r.status_id,
    position: r.position,
    widthPct: r.width_pct,
    caption: r.caption,
    fileName: r.file_name,
    widthPx: r.width_px,
    heightPx: r.height_px,
  }));
}

/** The same images with their bytes, for the document. */
export async function loadPlacedImages(query: QueryFn, projectId: string, templateId: string): Promise<PlacedImage[]> {
  const rows = await query<{
    section_index: number;
    position: number | null;
    width_pct: number;
    caption: string;
    mime_type: PddImageMime;
    width_px: number;
    height_px: number;
    data: Buffer;
  }>(
    `SELECT s.section_index, i.position, i.width_pct, i.caption, i.mime_type, i.width_px, i.height_px, i.data
       FROM mrv.pdd_images i
       JOIN mrv.pdd_section_status s ON s.status_id = i.status_id
      WHERE s.project_id = $1 AND s.template_id = $2
      ORDER BY i.created_at`,
    [projectId, templateId],
  );
  return rows.map((r) => ({
    sectionIndex: r.section_index,
    position: r.position,
    widthPct: r.width_pct,
    caption: r.caption,
    mimeType: r.mime_type,
    widthPx: r.width_px,
    heightPx: r.height_px,
    data: r.data,
  }));
}
