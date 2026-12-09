-- 0035 Claim wait (2 Dec 2026): the carrier asked us to wait before claiming (e.g. Royal Mail "delivered to an incorrect
-- address… asked the delivery office to retrieve and redeliver… if not delivered correctly within 72 hours, submit a claim").
-- ReplyIQ keeps the parcel in "Waiting for carrier" until claim_from, then moves it to "Claim to submit". Additive; safe to re-run.
ALTER TABLE public.carrier_cases ADD COLUMN IF NOT EXISTS claim_from TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_carrier_cases_claim_from ON public.carrier_cases (claim_from) WHERE claim_from IS NOT NULL;
