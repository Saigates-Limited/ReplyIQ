-- 0033: 14-day rule for return labels saved on Amazon (rule set by Sagar, 1 Dec 2026).
-- Once a label is uploaded on the Amazon return, a 14-day countdown starts (upload day = day 1). On the 15th day, if the
-- Royal Mail tracking page shows no update (the label was never scanned), the return request is closed on Amazon.
-- The tracking page is checked by a person or Claude in the browser (ReplyIQ has no Royal Mail tracking feed): these
-- columns record each check and the closure. A return marked Received on the returns desk drops off the list.
-- Additive only. Safe to re-run.

ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS tracking_checked_at TIMESTAMPTZ;
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS tracking_checked_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS tracking_note       TEXT;   -- what the tracking page said
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS first_scan_at       TIMESTAMPTZ; -- set when the tracking page shows the parcel moving
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS amazon_closed_at    TIMESTAMPTZ;
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS amazon_closed_by    INTEGER REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS amazon_closed_via   TEXT CHECK (amazon_closed_via IN ('staff','claude_browser'));
CREATE INDEX IF NOT EXISTS idx_return_labels_countdown ON public.return_labels (uploaded_at)
  WHERE status = 'uploaded' AND first_scan_at IS NULL AND amazon_closed_at IS NULL;

-- Check: expect 1 row
SELECT 'amazon_closed_at' AS column_name FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'return_labels' AND column_name = 'amazon_closed_at';
