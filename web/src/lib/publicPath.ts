/**
 * The addresses that open without a signed-in person. Everything else is closed by src/proxy.ts, so a new page or route
 * is private until it is listed here.
 *
 * Each API prefix below checks its own caller (Auth.js, a signed grant, a shared secret). The sampler page is reached
 * by outside contractors, who have no account.
 */
const PUBLIC_PREFIXES = [
  "/login",
  "/sampler/wo/",
  "/api/auth/",
  "/api/oidc/",
  "/api/cron/",
  "/api/webhooks/",
  "/api/agents/",
  "/brand/",
];

/** Agent portraits share their folder name with the agents' own pages, so only image files are open there. */
const PUBLIC_FILE = /^\/(favicon\.ico|agents\/[^/]+\.(png|jpe?g|webp|svg))$/i;

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_FILE.test(pathname) || PUBLIC_PREFIXES.some((p) => (p.endsWith("/") ? pathname.startsWith(p) : pathname === p));
}
