import { NextResponse } from "next/server";
import { signedInActor } from "@/lib/signedInActor";

export const runtime = "nodejs";

/** One PDD image, for its preview in PDD Development. */
export async function GET(_req: Request, { params }: { params: Promise<{ projectId: string; imageId: string }> }) {
  if (!(await signedInActor())) return new NextResponse("Sign in first.", { status: 401 });
  const { projectId, imageId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(imageId)) return new NextResponse("Not found.", { status: 404 });

  const { query } = await import("@/lib/db");
  const [image] = await query<{ mime_type: string; data: Buffer }>(
    `SELECT i.mime_type, i.data
       FROM mrv.pdd_images i
       JOIN mrv.pdd_section_status s ON s.status_id = i.status_id
      WHERE i.image_id = $1 AND s.project_id = $2`,
    [imageId, decodeURIComponent(projectId)],
  );
  if (!image) return new NextResponse("Not found.", { status: 404 });
  return new NextResponse(new Uint8Array(image.data), {
    headers: {
      "Content-Type": image.mime_type,
      "X-Content-Type-Options": "nosniff",
      // An image's bytes never change under its id.
      "Cache-Control": "private, max-age=86400, immutable",
    },
  });
}
