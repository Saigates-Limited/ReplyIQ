-- 0031: Return labels — Royal Mail Tracked Returns labels for Amazon "Pending label" returns.
-- One process, run end to end for each Amazon "Pending label" return: request the label in ReplyIQ (status 'requested'),
-- make it on the Saisales.co.uk Royal Mail returns portal (later: Click & Drop API), then "Check mail now" collects the label
-- email Royal Mail sends to a connected mailbox. ReplyIQ stores it, the Returns → Return labels screen reads the order number from the PDF and makes the
-- PNG Amazon needs (Amazon's upload takes images only), and the match fills returns.return_tracking.
-- A request with no label email yet stays on the To do list, so no label is made and then forgotten.
-- The PNG is then served at /label/<token> (random token, 7 days) so it can be dropped into Seller Central's upload box.
-- Additive only. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.return_labels (
  id               SERIAL PRIMARY KEY,
  return_id        INTEGER REFERENCES public.returns(id) ON DELETE SET NULL,
  order_id         TEXT,
  tracking_number  TEXT,                -- NULL only while 'requested' (label not yet received)
  carrier          TEXT NOT NULL DEFAULT 'Royal Mail',
  cost             NUMERIC(10,2) NOT NULL DEFAULT 4.00,
  source           TEXT NOT NULL CHECK (source IN ('request','email','upload')),
  gmail_message_id TEXT UNIQUE,
  mailbox_id       INTEGER,
  pdf_bytes        BYTEA,
  png_bytes        BYTEA,
  status           TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('requested','new','ready','unmatched','uploaded','void')),
  problem          TEXT,
  public_token     TEXT UNIQUE,
  token_expires_at TIMESTAMPTZ,
  created_by       INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  requested_at     TIMESTAMPTZ,
  requested_by     INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  matched_at       TIMESTAMPTZ,
  uploaded_at      TIMESTAMPTZ,
  uploaded_by      INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  uploaded_via     TEXT CHECK (uploaded_via IN ('staff','claude_browser')),
  voided_at        TIMESTAMPTZ,
  voided_by        INTEGER REFERENCES public.users(id) ON DELETE SET NULL
);
-- One live label per tracking number (a forwarded copy of the same email is ignored).
CREATE UNIQUE INDEX IF NOT EXISTS uq_return_labels_tracking ON public.return_labels (tracking_number) WHERE status <> 'void';
-- One open request per order.
CREATE UNIQUE INDEX IF NOT EXISTS uq_return_labels_request ON public.return_labels (order_id) WHERE status = 'requested';
CREATE INDEX IF NOT EXISTS idx_return_labels_status ON public.return_labels (status);
CREATE INDEX IF NOT EXISTS idx_return_labels_order ON public.return_labels (order_id);
-- Labels hold customer names and addresses: no access through Supabase's public API (ReplyIQ connects as the owner).
ALTER TABLE public.return_labels ENABLE ROW LEVEL SECURITY;

-- Check: expect 1 row
SELECT 'return_labels' AS table_name WHERE to_regclass('public.return_labels') IS NOT NULL;
