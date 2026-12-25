-- migrate:up
-- =====================================================================
-- 0134 — section 4.5 of the PDD has two GHG tables: net reductions and
-- removals before the buffer pool allocation, then after it. 0133 stored
-- only the after-buffer figure, so the first table showed it too.
--
-- 1,785 ha x 5 tCO2e/ha/year = 8,925 gross; less 26.43% uncertainty =
-- 6,566; the 21% buffer allocation is 1,379, which leaves 5,187.
-- =====================================================================

ALTER TABLE mrv.ghg_reduction_estimates ADD COLUMN IF NOT EXISTS buffer_allocation_tco2e numeric;

COMMENT ON COLUMN mrv.ghg_reduction_estimates.total_net_reductions_tco2e IS
  'Estimate for the full calendar year, after the buffer pool allocation. A partial first or last vintage is pro-rated by days when read (0133).';
COMMENT ON COLUMN mrv.ghg_reduction_estimates.buffer_allocation_tco2e IS
  'Buffer pool allocation for the full calendar year. Added to total_net_reductions_tco2e it gives the figure before the buffer. NULL = not estimated.';

UPDATE mrv.ghg_reduction_estimates
   SET buffer_allocation_tco2e = 1379,
       basis = 'the four initial project activity instances (1,785 ha) at 5 tCO2e/ha/year gross, less a 26.43% uncertainty deduction',
       updated_at = clock_timestamp()
 WHERE project_id = 'CARBO-3988';

-- migrate:down
UPDATE mrv.ghg_reduction_estimates
   SET basis = 'the four initial project activity instances (1,785 ha) at 5 tCO2e/ha/year gross, less a 26.43% uncertainty deduction and a 21% buffer pool contribution',
       updated_at = clock_timestamp()
 WHERE project_id = 'CARBO-3988';
ALTER TABLE mrv.ghg_reduction_estimates DROP COLUMN IF EXISTS buffer_allocation_tco2e;
