-- 0038: Rules for Click & Drop return labels (task riq-clickdrop-key, 8 Dec 2026), on top of 0036 (PR #25).
-- 0037 is taken by PR #26 (claim if not redelivered); this file does not depend on it and can run before or after it.
-- - status 'creating': taken BEFORE Royal Mail is called (one per order), so a double click or second tab makes one label.
-- - status 'failed': Royal Mail gave no clear answer (timeout / 5xx / answer without tracking): the label MAY exist, so staff
--   check Click & Drop for the reference before trying again. Never retried automatically.
-- - cd_reference: "RET-" + case number (e.g. RET-RIQ-1327), sent as the Click & Drop customer reference so Pack & Go and staff
--   can tell returns from dispatch orders.
-- - qr_attached_at: when the label's QR code was put on the customer's reply.
-- - clickdrop_calls: one line per call to Royal Mail (no key, no customer address), for the audit trail and rate checks.
-- Settings in app_settings: 'clickdrop' (Tracked Returns 48 service code, kept from GET /returns/services) and
-- 'clickdrop_backoff' (shared pause after a 429 or Royal Mail being down).
-- Additive only. Safe to re-run.

ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS cd_reference   TEXT;
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS qr_attached_at TIMESTAMPTZ;

ALTER TABLE public.return_labels DROP CONSTRAINT IF EXISTS return_labels_status_check;
ALTER TABLE public.return_labels ADD CONSTRAINT return_labels_status_check
  CHECK (status IN ('requested','creating','failed','new','ready','unmatched','uploaded','void','attached'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_return_labels_creating ON public.return_labels (order_id) WHERE status = 'creating';

CREATE TABLE IF NOT EXISTS public.clickdrop_calls (
  id          BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  endpoint    TEXT NOT NULL,          -- 'POST /returns', 'GET /returns/services'
  reference   TEXT,                   -- RET-RIQ-1327 (no customer data)
  http_status INTEGER,                -- NULL = no answer (timeout / network)
  outcome     TEXT NOT NULL,          -- ok | rejected | auth | rate_limited | unavailable | bad_response | skipped_pause
  ms          INTEGER,
  error       TEXT,                   -- Royal Mail's message, cut to 300 characters
  label_id    INTEGER REFERENCES public.return_labels(id) ON DELETE SET NULL,
  user_id     INTEGER REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_clickdrop_calls_at ON public.clickdrop_calls (at DESC);
ALTER TABLE public.clickdrop_calls ENABLE ROW LEVEL SECURITY;

-- Check: expect 1 row
SELECT 'ok' AS migration_0038 WHERE to_regclass('public.clickdrop_calls') IS NOT NULL
  AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'return_labels' AND column_name = 'cd_reference');
