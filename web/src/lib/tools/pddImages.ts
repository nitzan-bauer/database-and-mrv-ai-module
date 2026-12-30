import "server-only";
import { audit, fail, ok, requireDbMode, type ToolContext, type ToolResult } from "./context";
import { MAX_IMAGE_BYTES, readImageInfo } from "../pdd/imageXml";

/**
 * Add, move and remove the images in a project's PDD. People only: what illustrates a submission to Verra is a
 * person's choice, like the section texts they approve.
 */

export interface PddImagePlacement {
  statusId: string;
  position: number | null;
  widthPct: number;
  caption: string;
}

const MAX_CAPTION = 500;

function guard(tool: string, ctx: ToolContext): ToolResult<never> | null {
  if (ctx.actorKind !== "human") return fail(`${tool}: only a person can change the PDD's images.`);
  return requireDbMode(tool);
}

function placementError(p: PddImagePlacement): string | null {
  if (p.position !== null && (!Number.isInteger(p.position) || p.position < 0)) return "That place in the section is not valid.";
  if (!Number.isInteger(p.widthPct) || p.widthPct < 20 || p.widthPct > 100) return "The width must be 20 to 100 percent.";
  if (p.caption.length > MAX_CAPTION) return `The caption is longer than ${MAX_CAPTION} characters.`;
  return null;
}

export async function addPddImage(
  ctx: ToolContext,
  input: PddImagePlacement & { projectId: string; fileName: string; data: Buffer },
): Promise<ToolResult<{ imageId: string }>> {
  const refused = guard("addPddImage", ctx);
  if (refused) return refused;
  const invalid = placementError(input);
  if (invalid) return fail(invalid);
  if (input.data.length > MAX_IMAGE_BYTES) return fail("The image is too large.");
  const info = readImageInfo(input.data);
  if (!info) return fail("The file is not a PNG or JPEG image.");

  const { query } = await import("../db");
  const rows = await query<{ image_id: string }>(
    `INSERT INTO mrv.pdd_images
       (status_id, position, width_pct, caption, file_name, mime_type, width_px, height_px, data, created_by, updated_by)
     SELECT s.status_id, $3::integer, $4::integer, $5::text, $6::text, $7::text, $8::integer, $9::integer, $10::bytea, $11::text, $11::text
       FROM mrv.pdd_section_status s
      WHERE s.status_id = $1 AND s.project_id = $2
     RETURNING image_id`,
    [
      input.statusId,
      input.projectId,
      input.position,
      input.widthPct,
      input.caption.trim(),
      input.fileName.slice(0, 200) || "image",
      info.mimeType,
      info.widthPx,
      info.heightPx,
      input.data,
      ctx.actor,
    ],
  );
  if (!rows.length) return fail("No such section in this project.");
  await audit(ctx, "add_pdd_image", { type: "pdd_image", id: rows[0].image_id }, {
    projectId: input.projectId,
    statusId: input.statusId,
    position: input.position,
    fileName: input.fileName,
    bytes: input.data.length,
  });
  return ok({ imageId: rows[0].image_id });
}

export async function updatePddImage(
  ctx: ToolContext,
  input: PddImagePlacement & { projectId: string; imageId: string },
): Promise<ToolResult<{ imageId: string }>> {
  const refused = guard("updatePddImage", ctx);
  if (refused) return refused;
  const invalid = placementError(input);
  if (invalid) return fail(invalid);

  const { query } = await import("../db");
  // Both the section it leaves and the one it goes to must be this project's.
  const rows = await query<{ image_id: string }>(
    `UPDATE mrv.pdd_images
        SET status_id = $3, position = $4, width_pct = $5, caption = $6, updated_by = $7, updated_at = clock_timestamp()
      WHERE image_id = $1
        AND status_id IN (SELECT status_id FROM mrv.pdd_section_status WHERE project_id = $2)
        AND EXISTS (SELECT 1 FROM mrv.pdd_section_status WHERE project_id = $2 AND status_id = $3)
      RETURNING image_id`,
    [input.imageId, input.projectId, input.statusId, input.position, input.widthPct, input.caption.trim(), ctx.actor],
  );
  if (!rows.length) return fail("The image or the section no longer exists. Reload the page.");
  await audit(ctx, "update_pdd_image", { type: "pdd_image", id: input.imageId }, {
    projectId: input.projectId,
    statusId: input.statusId,
    position: input.position,
    widthPct: input.widthPct,
  });
  return ok({ imageId: input.imageId });
}

export async function deletePddImage(
  ctx: ToolContext,
  input: { projectId: string; imageId: string },
): Promise<ToolResult<{ imageId: string }>> {
  const refused = guard("deletePddImage", ctx);
  if (refused) return refused;
  const { query } = await import("../db");
  const rows = await query<{ file_name: string }>(
    `DELETE FROM mrv.pdd_images
      WHERE image_id = $1
        AND status_id IN (SELECT status_id FROM mrv.pdd_section_status WHERE project_id = $2)
      RETURNING file_name`,
    [input.imageId, input.projectId],
  );
  if (!rows.length) return fail("The image no longer exists. Reload the page.");
  await audit(ctx, "delete_pdd_image", { type: "pdd_image", id: input.imageId }, {
    projectId: input.projectId,
    fileName: rows[0].file_name,
  });
  return ok({ imageId: input.imageId });
}
