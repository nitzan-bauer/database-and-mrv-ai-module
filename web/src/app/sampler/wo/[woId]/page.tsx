import { getWorkOrder } from "@/lib/data";
import { samplerAccess } from "@/lib/mcp/samplerAccess";
import { fieldReminders } from "@/lib/mcp/reminders";
import { SamplerView } from "@/components/sampler/SamplerView";
import { IconMark } from "@/components/brand/Logo";

export const dynamic = "force-dynamic";

/**
 * Screen 6 — MCP Sampler View (spec §6.6). The field view an external
 * contractor opens from the work-order token. No SSO, no navigation, no
 * sight of other projects: the token scopes them to this work order alone.
 */
export default async function SamplerPage({
  params,
  searchParams,
}: {
  params: Promise<{ woId: string }>;
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const woId = decodeURIComponent((await params).woId);
  const { token } = await searchParams;

  // Decided before the order is loaded, so a refused visitor learns nothing about it.
  const access = await samplerAccess(woId, token);
  if (access === "expired")
    return <Gate title="This link has expired" body="Ask CarboNature to send you a new one." />;

  const wo = access === "granted" ? await getWorkOrder(woId) : null;
  if (!wo)
    return (
      <Gate
        title="This link is not valid"
        body="Open the link exactly as it was sent to you. If it still does not open, ask CarboNature for a new one."
      />
    );

  const reminders = fieldReminders(wo, 0);

  return <SamplerView wo={wo} reminders={reminders} />;
}

/** A full-screen message for the cases where the field view must not open. */
function Gate({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-cream px-5">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-white p-7 text-center shadow-[var(--shadow-card)]">
        <IconMark size={44} className="mx-auto" />
        <h1 className="mt-4 text-base font-bold text-pine-700">{title}</h1>
        <p className="mt-2 text-sm text-muted">{body}</p>
        <p className="mt-5 font-mono text-[10.5px] text-faint">
          CarboNature · sampler.carbonature.io
        </p>
      </div>
    </div>
  );
}
