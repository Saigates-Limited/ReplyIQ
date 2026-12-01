-- 0032: Return label on the customer reply (1 Dec 2026). A label can be requested from a case's draft ("Return label"):
-- when its Royal Mail email arrives and is read, the PDF is attached to that case's reply automatically.
-- attach_case_id = the case whose reply gets the label. Status 'attached' = label went to the customer with a reply and
-- there is no open Amazon return to upload it to (warranty returns arranged by message).
-- Later the Click & Drop API replaces the manual portal step; this table and flow stay the same.
-- Additive only. Safe to re-run.
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS attach_case_id INTEGER REFERENCES public.cases(id) ON DELETE SET NULL;
ALTER TABLE public.return_labels ADD COLUMN IF NOT EXISTS attached_at TIMESTAMPTZ;
ALTER TABLE public.return_labels DROP CONSTRAINT IF EXISTS return_labels_status_check;
ALTER TABLE public.return_labels ADD CONSTRAINT return_labels_status_check
  CHECK (status IN ('requested','new','ready','unmatched','uploaded','void','attached'));
CREATE INDEX IF NOT EXISTS idx_return_labels_case ON public.return_labels (attach_case_id);

-- Check: expect 1 row
SELECT 'ok' AS migration_0032 WHERE EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'return_labels' AND column_name = 'attach_case_id');
