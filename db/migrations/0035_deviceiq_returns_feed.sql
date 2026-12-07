-- 0035: DeviceIQ returns feed + Royal Mail tracking for returns (brief "ReplyIQ ↔ DeviceIQ returns link", 7 Dec 2026).
-- Source of truth = ReplyIQ's returns register (Sagar, 7 Dec 2026); the Google Sheet RETURN_REGISTER_2026 is history only.
-- 1. Tracking columns on returns: latest Royal Mail status, event time, delivered time; checked/stale markers.
-- 2. returns.updated_at (DeviceIQ's "changed since") ignores a tracking check that found nothing new: 0017's
--    trg_returns_updated (always now()) is replaced by returns_touch. return_items keeps 0017's trigger.
-- Additive only. Safe to re-run.
ALTER TABLE public.returns ADD COLUMN IF NOT EXISTS return_carrier      TEXT;          -- 'Royal Mail' | 'DPD' | other; NULL = work out from the tracking number
ALTER TABLE public.returns ADD COLUMN IF NOT EXISTS tracking_status     TEXT;          -- latest carrier status, or 'tracking not found'
ALTER TABLE public.returns ADD COLUMN IF NOT EXISTS tracking_event_at   TIMESTAMPTZ;   -- time of that latest event
ALTER TABLE public.returns ADD COLUMN IF NOT EXISTS delivered_at        TIMESTAMPTZ;   -- carrier shows it delivered to us
ALTER TABLE public.returns ADD COLUMN IF NOT EXISTS tracking_checked_at TIMESTAMPTZ;   -- last time ReplyIQ asked the carrier
ALTER TABLE public.returns ADD COLUMN IF NOT EXISTS tracking_stale_at   TIMESTAMPTZ;   -- 30 days with no new event: stop checking, flag for a carrier claim
-- returns: a tracking check that finds nothing new (only tracking_checked_at moves) is not a change for DeviceIQ.
CREATE OR REPLACE FUNCTION public.touch_returns_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n public.returns%ROWTYPE;
BEGIN
  n := NEW; n.tracking_checked_at := OLD.tracking_checked_at; n.updated_at := OLD.updated_at;
  IF n IS DISTINCT FROM OLD THEN NEW.updated_at := now(); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_returns_updated ON public.returns;
DROP TRIGGER IF EXISTS returns_touch ON public.returns;
CREATE TRIGGER returns_touch BEFORE UPDATE ON public.returns FOR EACH ROW EXECUTE FUNCTION public.touch_returns_updated_at();

CREATE INDEX IF NOT EXISTS idx_returns_updated ON public.returns (updated_at, id);
CREATE INDEX IF NOT EXISTS idx_return_items_updated ON public.return_items (updated_at);

-- Check: expect 1 row
SELECT 'ok' AS migration_0035 WHERE EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'returns' AND column_name = 'delivered_at');
