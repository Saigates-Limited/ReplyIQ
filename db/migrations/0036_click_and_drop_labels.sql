-- 0036: Return labels made straight from ReplyIQ with the Royal Mail Click & Drop API (POST /returns).
-- New label source 'clickdrop'; the QR code Royal Mail returns with the label is kept so it can be sent to customers
-- who have no printer (they show it at a Post Office or Customer Service Point). Additive only. Safe to re-run.
ALTER TABLE public.return_labels DROP CONSTRAINT IF EXISTS return_labels_source_check;
ALTER TABLE public.return_labels ADD CONSTRAINT return_labels_source_check CHECK (source IN ('request','email','upload','clickdrop'));
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS qr_bytes BYTEA;
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS qr_mime TEXT;
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS rm_item_id TEXT;   -- Click & Drop uniqueItemId
-- Check: expect 3 rows
SELECT column_name FROM information_schema.columns WHERE table_name = 'return_labels' AND column_name IN ('qr_bytes','qr_mime','rm_item_id');
