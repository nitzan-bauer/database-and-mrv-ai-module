"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ToolResult } from "@/lib/tools/context";

export interface PddProposalView {
  proposalId: string;
  sectionLabel: string;
  change: string;
  evidence: string | null;
  raisedOn: string;
}

/** What Rebeka's scans would change in the PDD (0132). Nothing moves until you approve it here. */
export function PddProposalsPanel({
  proposals,
  action,
}: {
  proposals: PddProposalView[];
  action: (input: { proposalId: string; decision: "approve" | "reject" }) => Promise<ToolResult<{ applied: boolean; message: string }>>;
}) {
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const router = useRouter();

  if (!proposals.length && !message) return null;

  function decide(proposalId: string, decision: "approve" | "reject") {
    setBusy(proposalId);
    setMessage(null);
    start(async () => {
      const res = await action({ proposalId, decision });
      setMessage(res.ok ? res.data.message : res.error);
      setBusy(null);
      router.refresh();
    });
  }

  return (
    <div className="rounded-xl border-2 border-earth-700/30 bg-white p-3">
      <h2 className="text-[14px] font-bold text-pine-700">Updates waiting for your approval ({proposals.length})</h2>
      <p className="mb-2 text-[11.5px] text-muted">Found by Rebeka&apos;s scans. The PDD is unchanged until you approve.</p>
      <ul className="space-y-2">
        {proposals.map((p) => (
          <li key={p.proposalId} className="rounded-md border border-line bg-cream/40 p-2">
            <p className="text-[12.5px] font-semibold text-pine-700">{p.sectionLabel}</p>
            <p className="text-[12px] text-pine-700">{p.change}</p>
            {p.evidence && <p className="break-words text-[11px] text-muted">{p.evidence}</p>}
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => decide(p.proposalId, "approve")}
                disabled={pending}
                className="rounded-md border border-sage-300 bg-sage-50 px-2 py-1 text-[11px] font-semibold text-sage-700 hover:bg-sage-100 disabled:opacity-40"
              >
                Approve and update
              </button>
              <button
                type="button"
                onClick={() => decide(p.proposalId, "reject")}
                disabled={pending}
                className="rounded-md border border-line px-2 py-1 text-[11px] font-semibold text-muted hover:bg-cream disabled:opacity-40"
              >
                Reject
              </button>
              <span className="text-[10.5px] text-faint">{busy === p.proposalId ? "working…" : `raised ${p.raisedOn}`}</span>
            </div>
          </li>
        ))}
      </ul>
      {message && <p className="mt-2 text-[12px] text-pine-700">{message}</p>}
    </div>
  );
}
