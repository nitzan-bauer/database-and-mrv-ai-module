import { NextResponse } from "next/server";
import { buildProjectDraftDocx } from "@/lib/pdd/exportProjectDocx";
import { signedInActor } from "@/lib/signedInActor";

export const runtime = "nodejs";

/**
 * "Download Drafted PDD" — a real file in the user's own Downloads
 * folder, not another Drive link to click through. Same build steps as
 * the live Google Doc sync (src/lib/pdd/exportProjectDocx.ts), just
 * returned as bytes instead of uploaded.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const actor = await signedInActor();
    if (!actor) return new NextResponse("Sign in to download the PDD.", { status: 401, headers: { "Content-Type": "text/plain" } });
    const { projectId } = await params;

    const result = await buildProjectDraftDocx(
      { actor, actorKind: "human" },
      decodeURIComponent(projectId),
    );

    return new NextResponse(new Uint8Array(result.buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${result.fileName.replace(/"/g, "'")}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    const message = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    return new NextResponse(message, { status: 500, headers: { "Content-Type": "text/plain" } });
  }
}
