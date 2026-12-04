-- 0036 eBay buyer messages (4 Dec 2026).
--   • cases.channel gains 'ebay'. One case per eBay conversation (cases.ebay_conversation_id, unique).
--   • cases.ebay_buyer: the buyer's eBay username (personal data: cleared by the daily clean-up like names and emails).
--   • cases.ebay_item_id: the listing the conversation is about. cases.ebay_order: a NON-PII summary of the matched order
--     (items, payment, shipments, refunds) — the only order data the AI sees.
--   • messages.ebay_message_id: eBay's message id, so each message is imported once and our replies are recognised.
--   • ebay_connection: the seller account (one row): username and the encrypted 18-month refresh token, plus sync state.
-- Additive; safe to re-run.

ALTER TABLE public.cases DROP CONSTRAINT IF EXISTS cases_channel_check;
ALTER TABLE public.cases ADD CONSTRAINT cases_channel_check CHECK (channel IN ('amazon', 'shopify', 'ebay'));
ALTER TABLE public.cases ADD COLUMN IF NOT EXISTS ebay_conversation_id TEXT;
ALTER TABLE public.cases ADD COLUMN IF NOT EXISTS ebay_buyer TEXT;
ALTER TABLE public.cases ADD COLUMN IF NOT EXISTS ebay_item_id TEXT;
ALTER TABLE public.cases ADD COLUMN IF NOT EXISTS ebay_order JSONB;
ALTER TABLE public.cases ADD COLUMN IF NOT EXISTS ebay_synced_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS uq_cases_ebay_conversation ON public.cases (ebay_conversation_id) WHERE ebay_conversation_id IS NOT NULL;

ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS ebay_message_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_ebay_message ON public.messages (ebay_message_id) WHERE ebay_message_id IS NOT NULL;

ALTER TABLE public.drafts ADD COLUMN IF NOT EXISTS sent_ebay_message_id TEXT;

CREATE TABLE IF NOT EXISTS public.ebay_connection (
  id                  INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  username            TEXT NOT NULL,
  refresh_token_enc   TEXT NOT NULL,
  refresh_expires_at  TIMESTAMPTZ,
  scopes              TEXT,
  connected_by        INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  connected_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  sync_cursor         TIMESTAMPTZ,
  last_sync_at        TIMESTAMPTZ,
  last_sync_status    TEXT,
  last_sync_error     TEXT
);
ALTER TABLE public.ebay_connection ENABLE ROW LEVEL SECURITY;

-- Verification
SELECT 'column' AS kind, table_name || '.' || column_name AS name FROM information_schema.columns
 WHERE (table_name = 'cases' AND column_name IN ('ebay_conversation_id', 'ebay_buyer', 'ebay_item_id', 'ebay_order', 'ebay_synced_at'))
    OR (table_name = 'messages' AND column_name = 'ebay_message_id')
    OR (table_name = 'drafts' AND column_name = 'sent_ebay_message_id')
UNION ALL
SELECT 'table', table_name FROM information_schema.tables WHERE table_name = 'ebay_connection'
ORDER BY 1, 2;
