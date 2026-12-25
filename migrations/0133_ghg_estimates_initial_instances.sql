-- migrate:up
-- =====================================================================
-- 0133 — Nitzan (chat, 2026-12-25): the GHG table shows the four initial
-- instances (1,785 ha), not the expansion scenario.
--
-- total_net_reductions_tco2e now always holds a FULL year. The first and
-- last vintages of a crediting period are partial, and the app takes their
-- share by days from mrv.projects.crediting_start/_end, so the table
-- follows those dates if they change.
--
-- basis: how the figure was reached, printed in the note under the table.
-- =====================================================================

ALTER TABLE mrv.ghg_reduction_estimates ADD COLUMN IF NOT EXISTS basis text;

COMMENT ON COLUMN mrv.ghg_reduction_estimates.total_net_reductions_tco2e IS
  'Estimate for the full calendar year. A partial first or last vintage is pro-rated by days when read (0133).';
COMMENT ON COLUMN mrv.ghg_reduction_estimates.basis IS
  'How the figure was reached, as printed in the note under the PDD''s GHG table.';

UPDATE mrv.ghg_reduction_estimates
   SET total_net_reductions_tco2e = 5187,
       basis = 'the four initial project activity instances (1,785 ha) at 5 tCO2e/ha/year gross, less a 26.43% uncertainty deduction and a 21% buffer pool contribution',
       updated_at = clock_timestamp()
 WHERE project_id = 'CARBO-3988';

-- migrate:down
-- The expansion-scenario figures that stood here before (2026 and 2046 were already partial years).
UPDATE mrv.ghg_reduction_estimates e
   SET total_net_reductions_tco2e = v.t, updated_at = clock_timestamp()
  FROM (VALUES (2026, 6498), (2027, 23832), (2028, 46210), (2029, 72292), (2030, 101352), (2031, 130412),
               (2032, 145301), (2033, 145301), (2034, 145301), (2035, 145301), (2036, 145301), (2037, 145301),
               (2038, 145301), (2039, 145301), (2040, 145301), (2041, 145301), (2042, 145301), (2043, 145301),
               (2044, 145301), (2045, 145301), (2046, 74442)) AS v(y, t)
 WHERE e.project_id = 'CARBO-3988' AND e.vintage_year = v.y;
ALTER TABLE mrv.ghg_reduction_estimates DROP COLUMN IF EXISTS basis;
