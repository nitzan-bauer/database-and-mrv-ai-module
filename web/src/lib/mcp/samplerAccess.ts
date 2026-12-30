import "server-only";
import { DATA_MODE } from "../env";
import { hashToken, tokenState } from "./token";

export type SamplerAccess = "granted" | "expired" | "invalid";

/**
 * Whether this raw token opens this work order. The hash must belong to the work order in the address.
 *
 * "invalid" covers an unknown token, another order's token and a revoked one alike: telling them apart would confirm
 * to a stranger that an order or a token exists (same rule as submitPoint).
 */
export async function samplerAccess(woId: string, rawToken: unknown): Promise<SamplerAccess> {
  if (typeof rawToken !== "string" || !rawToken) return "invalid";
  if (DATA_MODE === "fixtures") return "granted"; // demo orders only

  const { query } = await import("../db");
  const rows = await query<{ expires_at: string | Date; revoked_at: string | Date | null }>(
    `SELECT t.expires_at, t.revoked_at
       FROM mrv.mcp_tokens t
      WHERE t.token_hash = $1 AND t.work_order_id = $2`,
    [hashToken(rawToken), woId],
  );
  if (!rows.length) return "invalid";
  const state = tokenState({ expiresAt: rows[0].expires_at, revokedAt: rows[0].revoked_at });
  return state === "active" ? "granted" : state === "expired" ? "expired" : "invalid";
}
