import "server-only";
import { cookies } from "next/headers";
import { auth, ssoConfigured } from "@/auth";

/**
 * Who is signed in, or null. The (module) layout gates pages only: a route handler or a server action can be called
 * without it, so each one that needs a person checks for itself, by the same rule.
 */
export async function signedInActor(): Promise<string | null> {
  if (ssoConfigured) {
    const session = await auth().catch(() => null);
    return session?.user?.email ?? null;
  }
  return (await cookies()).get("mrv_dev_session") ? "dev" : null;
}
