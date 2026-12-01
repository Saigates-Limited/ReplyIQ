-- 0034: Amazon RMA return statuses (1 Dec 2026). New first step 'label_needed' (Amazon "Pending label": phones are Hazmat
-- returns, so Amazon waits for our label). 'expected' is now shown as "Awaiting return", 'outcome_agreed' as
-- "Refund/outcome due". New returns from an Amazon return notice start at label_needed and move to expected when a
-- label/return tracking number is recorded. Backfill: only returns from a notice in the last 14 days with no tracking.
-- Additive only. Safe to re-run.
ALTER TABLE public.returns DROP CONSTRAINT IF EXISTS returns_status_check;
ALTER TABLE public.returns ADD CONSTRAINT returns_status_check
  CHECK (status IN ('label_needed','expected','received','inspected','outcome_agreed','closed'));
UPDATE public.returns SET status = 'label_needed'
 WHERE status = 'expected' AND (return_tracking IS NULL OR return_tracking = '') AND event_id IS NOT NULL
   AND created_at > now() - interval '14 days';
-- Check: counts by status
SELECT status, count(*) AS n FROM public.returns GROUP BY status ORDER BY status;
