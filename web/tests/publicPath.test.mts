import test from "node:test";
import assert from "node:assert/strict";
import { isPublicPath } from "../src/lib/publicPath.ts";

test("internal pages and routes are closed", () => {
  for (const p of [
    "/", "/projects", "/pdd-development", "/agents", "/agents/rebeka", "/agents/approvals", "/admin", "/work-orders/WO-1",
    "/api/pdd/CARBO-3988/export", "/api/work-orders/WO-1/pdf", "/api/lab-imports/parse", "/a-page-added-later",
    "/loginx", "/login/x", "/agents/rebeka/x.png", "/pdd-development.png",
  ]) assert.equal(isPublicPath(p), false, p);
});

test("sign-in, contractors, machine callers and static images stay open", () => {
  for (const p of [
    "/login", "/sampler/wo/WO-1", "/api/auth/callback/google", "/api/oidc/authorize", "/api/cron/run-scheduled-tasks",
    "/api/webhooks/saas-account-opened", "/api/agents/one-off/run", "/favicon.ico", "/brand/logo.svg", "/agents/rebeka.png",
  ]) assert.equal(isPublicPath(p), true, p);
});
