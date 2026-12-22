-- migrate:up
-- =====================================================================
-- 0132 — Nitzan (chat, 2026-12-22): his comments on a PDD section are the
-- highest authority, and what Rebeka's scans find afterwards changes the
-- PDD only once he approves it.
--
-- founder_instructions: every comment she has applied to a section, kept
-- and re-applied on each later redraft (review_comment stays the note that
-- is still waiting).
--
-- pdd_update_proposals: what a scheduled task would change and why. Nothing
-- in the PDD moves while a row is 'pending'.
-- =====================================================================

ALTER TABLE mrv.pdd_section_status ADD COLUMN IF NOT EXISTS founder_instructions text;

COMMENT ON COLUMN mrv.pdd_section_status.founder_instructions IS
  'The founder''s applied comments for this section. Binding on every redraft, above all other sources. Human-edited only.';

CREATE TABLE IF NOT EXISTS mrv.pdd_update_proposals (
  proposal_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     text NOT NULL REFERENCES mrv.projects(project_id) ON DELETE CASCADE,
  template_id    uuid NOT NULL REFERENCES mrv.pdd_templates(template_id) ON DELETE CASCADE,
  section_index  int  NOT NULL,
  section_label  text NOT NULL,
  change_summary text NOT NULL,
  evidence       text,
  source_task    text NOT NULL,
  payload        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- e.g. {"saasFarmIds": [...]} imported on approval
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  decided_by     text
);
CREATE INDEX IF NOT EXISTS idx_pdd_update_proposals_open
  ON mrv.pdd_update_proposals (project_id, status, created_at DESC);
COMMENT ON TABLE mrv.pdd_update_proposals IS
  'Changes Rebeka''s scans propose to the PDD, waiting for the founder''s approval (0132).';

-- migrate:down
DROP TABLE IF EXISTS mrv.pdd_update_proposals;
ALTER TABLE mrv.pdd_section_status DROP COLUMN IF EXISTS founder_instructions;
