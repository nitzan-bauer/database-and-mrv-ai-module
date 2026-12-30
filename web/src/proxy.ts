import { NextResponse, type NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import { ALLOWED_DOMAIN, ssoConfigured } from "@/auth";
import { isPublicPath } from "@/lib/publicPath";

/**
 * The gate in front of every page, route and server action.
 *
 * The (module) layout also redirects a signed-out visitor, but Next.js renders a page alongside its layout: the
 * redirect went out with the page's data already in the response body. Here the request stops before anything renders.
 */
async function isSignedIn(req: NextRequest): Promise<boolean> {
  if (!ssoConfigured) return req.cookies.has("mrv_dev_session");
  const secureCookie = req.cookies.getAll().some((c) => c.name.startsWith("__Secure-authjs.session-token"));
  const token = await getToken({ req, secret: process.env.AUTH_SECRET, secureCookie }).catch(() => null);
  return typeof token?.email === "string" && token.email.toLowerCase().endsWith(`@${ALLOWED_DOMAIN}`);
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (isPublicPath(pathname) || (await isSignedIn(req))) return NextResponse.next();

  if (pathname.startsWith("/api/") || req.headers.has("next-action")) {
    return new NextResponse("Sign in first.", { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const res = NextResponse.redirect(new URL("/login", req.url));
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export const config = { matcher: ["/((?!_next/static/|_next/image).*)"] };
