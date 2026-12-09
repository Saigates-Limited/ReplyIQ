# ReplyIQ

AI-assisted reply drafting for **Saigates Ltd** Amazon UK customer service.

- **Goal**: answer Amazon UK customer messages inside the 24-hour window with AI drafts that a human always reviews, edits and approves. **Nothing is ever sent to customers automatically.**
- **Stack**: Hono (TypeScript) on Cloudflare Pages/Workers · PostgreSQL (Supabase via Cloudflare Hyperdrive in production) via postgres.js · OpenAI `gpt-5.5` server-side · Tailwind + vanilla JS
- **Production**: https://replyiq.saigateslimited.workers.dev (Cloudflare **Worker** `replyiq` with 15-min cron, Saigates' own account)
- **Old URL**: https://replyiq.pages.dev now 301-redirects every path to the Worker (redirect-only deployment; no app code runs there)
- **Sandbox preview**: https://3000-id2nlba4e4s5y3pr1acd5-02b9cc79.sandbox.novita.ai
  - No demo accounts. On a fresh database the app shows **`/setup`** once, to create the first manager; after that it is permanently disabled.

## Features

| Area | Status |
|---|---|
| **Staff login** — email + password (PBKDF2-SHA256, 100k iterations), HttpOnly session cookie (7 days), login throttling. Every page and every `/api/*` route is blocked without a session. | ✅ |
| **Roles** — `agent` and `manager`. Managers get a Staff page to add/deactivate users, change roles and reset passwords. | ✅ |
| **First-run setup** — `/setup` creates the first manager while the `users` table is empty, then self-disables (atomic `INSERT … WHERE NOT EXISTS`). No seeded demo accounts. | ✅ |
| **Case queue** sorted by reply deadline (last customer message + 24h, round the clock, no pausing) with overdue / due-soon highlighting and filters | ✅ |
| **Case screen** — email thread, customer panel, auto-saving agent fields (order ID, device model, delivery date, refund issued, A-to-Z open, in stock, approved repair price, **repair quote accepted**, tracking number, carrier), case status | ✅ |
| **Generate draft** — server-side call to OpenAI `gpt-5.5` using `reply_instructions.md` as the system prompt; returns the reply, lane used, staff notes, `urgency` and `needs_manager`; the server computes PASS/FAIL | ✅ |
| **Guardrail checks** — model self-check **plus** deterministic server checks (PII leakage incl. street address, unsupported refund/replacement promises, unapproved prices, ID / customer card-detail requests, accusations, "waterproof", unsafe charging advice, off-platform dealings, greeting/sign-off). Any server *fail* forces FAIL and blocks approval. | ✅ |
| **Bank details rule** — our bank/payment details are allowed in a reply **only** when `approved_repair_price` is set **and** `repair_quote_accepted` = yes; blocked (FAIL) in every other case. | ✅ |
| **Battery returns rule** — the Royal Mail return label and the UN3481 lithium-battery label are allowed in every battery case (incl. swollen/overheating) alongside "stop using and charging the phone"; a battery case that asks for a return *without* mentioning UN3481 gets a warning. | ✅ |
| **Edit → Approve → Mark as sent** — edits are re-checked and un-approve the draft; `needs_manager` drafts can only be approved by a manager; FAIL drafts cannot be approved; "Mark as sent" logs the outbound message on the thread after the agent sends it manually in Amazon | ✅ |
| Transparency — the API returns the exact payload sent to the model (`sent_to_model`) | ✅ |
| **Gmail connection** — manager clicks *Connect Gmail*; OAuth (`gmail.readonly` + `gmail.send`); refresh token stored AES-256-GCM encrypted (`TOKEN_ENC_KEY`) | ✅ |
| **Poller** — Worker cron `*/15 * * * *` reads Amazon buyer-seller threads (1-hour lookback), creates/updates cases, stores Gmail `internalDate` as the received time so the 24-hour deadline is exact. Read-only. Also *Sync now* button. | ✅ |
| **Send to customer** — Gmail-sourced cases only. Two routes through the gate: **(A)** a manager approved this exact text, or **(B)** Settings → *Staff can send routine replies* is ON and the server re-verifies at send time that the draft is routine (any active agent may send any eligible draft, including a colleague's or a system-made one; the sender is recorded) (Phase 17). Either way: on-screen text must equal the saved text, server checks must pass, atomic one-send claim, logged with who/when. Confirmation modal shows recipient + text. The only code path that sends email. | ✅ |

## Privacy: what reaches OpenAI

Built from an explicit allow-list in `src/ai.ts → buildPayload()`:

- `customer_first_name` **only** — never surname, email, phone or address (these live in separate columns that are never read by the AI code path)
- Thread text, after redaction of: the known surname/email/phone/address values (and each comma-separated part of the address), any email address, any UK phone number (mobile or landline, +44 or 0), **street-address lines** (e.g. "Flat 3, 22 Castle Street", "9 Abbey Close"), UK postcodes, and "First Last" signatures
- IMEI numbers are **not** redacted: staff may quote a (replacement) IMEI to the customer and the AI may see and repeat it. 15-digit runs are shielded from the UK-phone regex in both `redactPii` and `serverChecks` (that regex has no leading `\b` and used to match inside ~40% of valid IMEIs, redacting them and failing the draft as "Repeats a phone number"). They go to OpenAI without names or addresses and with `store: false`; the public `/privacy` page says so. Internal SPC return references are still redacted.
- Every OpenAI request is sent with **`store: false`** (OpenAI does not retain the prompt or completion)
- Agent-filled case fields (order ID, device, dates, yes/no flags, approved price, tracking, carrier)

`OPENAI_API_KEY` is a Cloudflare secret read only inside the Worker. The browser never sees it; the browser only calls `POST /api/cases/:id/drafts`.

## `reply_instructions.md`

The official Saigates instructions (supplied 2026-10-11). Where it disagrees with the earlier flowcharts, **the file wins**. It defines Step 0 (refund issued / A-to-Z → acknowledge only + manager), the "Never" list, the £15 refund limit, fault lanes by `days_since_delivery`, battery handling (stop using/charging + Royal Mail label + UN3481), INR, locked phones, eSIM, compatibility, change of mind, paid repair, the return checklist, and the JSON output (`reply`, `lane`, `needs_manager`, `urgency`, `staff_notes`). It is bundled at build time (`import ... '?raw'`), so run `npm run build` (and redeploy) after editing.

The server checker (`src/ai.ts → serverChecks`) mirrors the file one-for-one: every "Never" item is a **fail**; bank details pass only for an approved + accepted paid repair; battery cases must say stop using/charging (fail) and are expected to mention Royal Mail + UN3481 (warn); refunds over £15 and missing return checklists are **warnings** for the agent. `needs_manager` is also enforced server-side from the case data (refund issued, A-to-Z open, legal/Trading Standards/chargeback mentions, swollen/hot/burning battery, refund > £15).

## API

All routes except `/login`, `/setup`, `/privacy`, `POST /api/auth/login|logout|setup`, `/api/health`, `/static/*` and `/auth/google/callback` require a session.

| Method | Path | Who | Description |
|---|---|---|---|
| GET | `/api/auth/setup-status` | public | `{needs_setup}` — true only when no users exist |
| POST | `/api/auth/setup` `{name,email,password}` | public, first run only | Creates the first manager; 409 once any user exists |
| POST | `/api/auth/login` `{email,password}` | public | Sets session cookie |
| POST | `/api/auth/logout` | public | Clears session |
| GET | `/api/auth/me` | staff | Current user |
| POST | `/api/auth/password` `{current,next}` | staff | Change own password |
| GET/POST | `/api/auth/users` | manager | List / create staff |
| PATCH | `/api/auth/users/:id` `{role,is_active,name,password}` | manager | Update staff |
| GET | `/api/gmail/status` | staff | Connection + last 10 sync runs |
| POST | `/api/gmail/connect` | manager | Returns Google consent URL (state stored, 15-min expiry) |
| GET | `/auth/google/callback` | public (state-bound) | Stores encrypted refresh token |
| POST | `/api/gmail/disconnect` | manager | Revokes + deletes token |
| POST | `/api/gmail/sync` | staff | Run the poller now |
| POST | `/api/drafts/:id/send` `{confirm_text}` | staff | **Send approved draft via Gmail** (see gates above) |
| GET | `/api/cases?status=active\|open\|awaiting_customer\|resolved\|all` | staff | Queue ordered by deadline |
| GET | `/api/cases/:id` | staff | Case + messages + drafts |
| PATCH | `/api/cases/:id` | staff | Update agent fields / status (422 on bad input) |
| POST | `/api/cases/:id/drafts` | staff | **Generate draft** (OpenAI, server-side) |
| PATCH | `/api/drafts/:id` `{draft_text,staff_notes}` | staff | Edit; re-runs server checks; un-approves |
| POST | `/api/drafts/:id/approve` | staff / **manager if needs_manager** | Approve (blocked if FAIL) |
| POST | `/api/drafts/:id/unapprove` | approver or manager | Withdraw approval |
| POST | `/api/drafts/:id/record-sent` | staff | Log that the approved text was sent manually via Amazon |
| POST | `/api/drafts/:id/discard` | staff | Discard |

## Data model (PostgreSQL) — `db/schema.sql`

- **users** — email, name, role (`agent|manager`), `password_hash`, `is_active`, `last_login_at`
- **sessions** — SHA-256 of cookie token → user, `expires_at`
- **cases** — case metadata, first name separated from PII columns, agent fields incl. `repair_quote_accepted`, `last_customer_message_at` (deadline derived as +24h), `source` (manual|gmail), `gmail_thread_id`, `customer_reply_to` (anonymised Amazon address, server-only)
- **messages** — thread entries (`inbound|outbound`, sender, body, subject, `gmail_message_id`, `rfc_message_id` for threading, `sent_at` = Gmail `internalDate`)
- **gmail_connection** (single row: mailbox, encrypted refresh token, scopes, last sync) · **oauth_states** · **sync_runs** (audit of every poll) · **gmail_threads_seen** · sequence `case_ref_seq`
- **drafts** — `tree` (= lane), `urgency`, `sent_via`, `sent_gmail_message_id`, `draft_text`, `original_text`, `staff_notes`, `check_result`, `server_findings` (`check_findings` kept for compatibility, unused), `needs_manager(+reason)`, `model`, `status` (`draft|approved|sent|discarded`), created/edited/approved/sent audit columns (`ON DELETE SET NULL`, so removing a staff account never loses draft history)

## Production setup (Supabase + Cloudflare Pages)

### 1. Database — Supabase via Cloudflare Hyperdrive

**Why Hyperdrive:** a direct TLS connection from a Cloudflare Worker to Supabase's Supavisor pooler does not complete the handshake (verified from the edge: plain TCP connects, TLS loops until the subrequest limit). Hyperdrive terminates the Postgres TLS session inside Cloudflare and exposes a local binding to the Worker, which postgres.js uses with `prepare: false`, `max: 1`, one connection per request.

Production configuration (already created, bound in `wrangler.jsonc` as `HYPERDRIVE`):

| Setting | Value |
|---|---|
| Hyperdrive name / ID | `replyiq-db` / `619303c46e164a8eab43ef1101c16470` |
| Origin host | `aws-0-eu-west-2.pooler.supabase.com` (**Session pooler**) |
| Port | **5432** (session mode — Hyperdrive needs this, not the 6543 transaction pooler) |
| User | `postgres.<project-ref>` |
| Caching | Max Age 1 s, Stale-While-Revalidate 0 |

If the Supabase password is ever rotated, update it in **Cloudflare → Workers & Pages → Hyperdrive → replyiq-db → Settings**; no redeploy needed.

**Create the tables (Supabase SQL Editor — no psql needed):**

1. Supabase Dashboard → **SQL Editor** → **New query**.
2. Paste the full contents of [`db/schema.sql`](db/schema.sql) and click **Run**. (Idempotent — safe to re-run.)
3. If you are upgrading an existing database, also run each file in `db/migrations/` in order.
4. Do **not** run `db/seed.sql` in production — it is demo cases only.

Data API can stay off — the app speaks plain Postgres.

**First login:** open `https://replyiq.pages.dev/setup` and create your own manager account. The page is disabled permanently as soon as one account exists; add further staff from the **Staff** page.

### 2. Secrets (Worker)

Secrets live on the **Worker** `replyiq` (not the old Pages project). Dashboard: **Workers & Pages → replyiq (Worker) → Settings → Variables and Secrets → Add → type Secret**. Or from a terminal with `CLOUDFLARE_API_TOKEN` set: `echo "<value>" | npx wrangler secret put NAME`.

| Name | Value | Who sets it |
|---|---|---|
| `OPENAI_API_KEY` | OpenAI key (model `gpt-5.5`) | Saigates |
| `GOOGLE_CLIENT_ID` | from the Google Cloud OAuth client (`….apps.googleusercontent.com`) | Saigates |
| `GOOGLE_CLIENT_SECRET` | from the same client (`GOCSPX-…`) | Saigates |
| `TOKEN_ENC_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`) — encrypts the Gmail refresh token at rest. **If this is lost or rotated, reconnect Gmail.** | set at first deploy |

Secrets on Workers apply immediately — no redeploy needed.

### 3. Deploy

```bash
npm run build && npx wrangler deploy      # or: npm run deploy
```

`wrangler.jsonc` carries the cron (`*/15 * * * *`), the Hyperdrive binding and the assets binding. Check the cron fired: **Workers & Pages → replyiq → Logs** (observability is on) or **Gmail page → Recent sync runs** (`trigger = cron`).

## Gmail

**Mailbox**: the Amazon Seller Central inbox `bijalshah.cc@gmail.com` — whichever Google account completes *Connect Gmail* becomes the sending mailbox; it is shown on the Gmail page and in the Send confirmation.

**Google Cloud setup** (done by Saigates): OAuth client type *Web application*; redirect URI `https://replyiq.saigateslimited.workers.dev/auth/google/callback` (plus any custom domain later); scopes `gmail.readonly` and `gmail.send`; consent screen in *Testing* with the Saigates mailbox as a test user until Google verification passes. Branding: home page `/login`, privacy policy `/privacy`.

**Connecting**: a manager opens **Gmail** in the header → *Connect Gmail* → Google consent → back to ReplyIQ. The poller starts on the next 15-minute tick; *Sync now* runs it immediately. **Import history…** (manager) pulls the last 7/30/90 days in batches of 12 threads (Cloudflare subrequest limit) and loops until done; processed threads are recorded in `gmail_threads_seen` so re-runs are cheap.

**Amazon email format**: notifications come from `<name> <token@marketplace.amazon.co.uk>`; the body is `# <order>:` / `1 / <product> [ASIN: …]` / `--- Message: ---` … `--- End message ---`. The parser (`src/sync.ts → parseAmazonBody`) extracts the customer text, order ID and product (→ `device_model`). **Amazon opens a new Gmail thread for every message, so cases are keyed by order ID**, and the case keeps the *latest* thread id for replies. Amazon Customer Service relays ("Dear Amazon Seller…") are labelled as such on the thread.

**How the deadline works**: each ingested message's `sent_at` is Gmail's `internalDate` (arrival time at the mailbox). The case's 24-hour clock runs from the latest customer `internalDate`, so polling delay never shifts a deadline.

**Sending**: *Send to customer* appears only on approved drafts of Gmail-sourced cases. The reply goes to the customer's anonymised `@marketplace.amazon.co.uk` address with `In-Reply-To`/`References` headers and the Gmail `threadId`, so Amazon and Gmail both thread it correctly. Manual (non-Gmail) cases keep the *Mark as sent in Amazon* button.

## Local development

```bash
sudo service postgresql start                       # sandbox has PostgreSQL 17
export DATABASE_URL=postgres://replyiq:replyiq_dev@localhost:5432/replyiq
npm run db:reset                                    # schema + demo cases (no users)
cp .dev.vars.example .dev.vars                      # OPENAI_API_KEY, GOOGLE_*, TOKEN_ENC_KEY (local DB comes from wrangler.jsonc localConnectionString)
npm run build && pm2 start ecosystem.config.cjs     # wrangler dev --test-scheduled
curl "http://localhost:3000/__scheduled?cron=*/15+*+*+*+*"   # fire the cron locally
# then open /setup to create the first manager
```

## Not yet implemented

- Custom domain (e.g. `replyiq.saigates.co.uk`) — one `wrangler.jsonc` route + DNS
- Password-reset-by-email, 2FA
- Analytics / reporting on outcomes
- Attachments (photos) on cases

- **Platform**: Cloudflare Worker (cron */15) on Saigates' account + Hyperdrive → Supabase · **Status**: ✅ live at https://replyiq.saigateslimited.workers.dev; awaiting Worker secrets (`OPENAI_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) and Gmail connection · **Last updated**: 2026-10-11


## Phase 8 — Amazon notices, trackers, tone, tickets, draft modes, UI v2 (LIVE 2026-10-12)

**Production:** https://replyiq.saigateslimited.workers.dev · Worker version `900608db-2e7f-4397-a976-b5d457d37260` (deployed 2026-11-11 with `npm run deploy` = `wrangler deploy`; Hyperdrive + 15-min cron; never `wrangler pages deploy`, replyiq.pages.dev is a retired redirect) · DB migrations applied through **0008 + 0008b** (verified: 4 triggers + status CHECK + archive columns).

### Features
- Gmail sync reads customer messages **and** Amazon notices: `atoz-guarantee-no-reply@`, `cb-seller-notification@`, `donotreply@amazon.com` (Return authorisation notifications + "Your email to <Name>" Seller Central reply copies).
- `amazon_events`: A-to-Z (3-day deadline when info requested), returns, chargebacks (7-day deadline). Statuses: A-to-Z/chargeback `open → info_requested → response_sent → won/lost/closed`; returns `requested → received → inspected → refunded/closed` (DB CHECK).
- Return reason/comment mentioning heat/overheating/swelling → `battery_flag` → battery rule forced, needs_manager, urgency high.
- Tone per customer message (`gpt-6-luna`), staff override; queue sort: overdue → angry/dispute → deadline.
- Tickets: assignee, internal notes (never sent / never to OpenAI). Archive (manager only; DB refuses DELETE on cases).
- Draft modes: customer | seller_central_atoz | seller_central_return | chargeback_evidence. Non-customer modes can never be emailed.
- UI v2: dark sidebar, Dashboard, 3-pane Inbox with search, A-to-Z/Returns/Chargebacks trackers, Reply policy (renders `reply_instructions.md`), Settings (status only). Responsive (phone list/detail toggle).
- PII: order IDs protected from redaction; "Shipping address:" blocks redacted; chargeback name/address never reach OpenAI.

### Routes
Pages: `/` dashboard · `/inbox` · `/cases/:id` · `/atoz` · `/returns` · `/chargebacks` · `/policy` · `/settings` · `/gmail` · `/staff` (manager).
API additions: `GET /api/events?kind=&status=` · `GET /api/events/counts` · `PATCH /api/events/:id` · `PATCH /api/messages/:id/tone` · `POST /api/gmail/tone-backfill` · `POST /api/cases/:id/archive|unarchive` (manager) · `GET /api/policy` · `GET /api/settings` · `POST /api/cases/:id/drafts {mode}`.

### Migrations (run in order in Supabase SQL Editor)
`0006_events_tickets_tone.sql` → `0007_draft_mode.sql` → `0008_hardening.sql` → `0008b_archive_columns.sql`. All additive; `db/schema.sql` is the from-scratch equivalent (validated).

### Next — Step C
R2 bucket (token needs "Workers R2 Storage: Edit"), Gmail attachments shown in chat, agent uploads limited to Amazon's rules (PDF/JPG/JPEG/PNG/XML, ≤5 files, ≤10 MB per message), attachments never sent to OpenAI, chargeback email only after Reply-To verified on a real notice.

## Phase 9 (LIVE 2026-10-13) — tone filter, bulk actions, SP-API orders, review requests
- **Tone filter**: multi-select chips above the Inbox list (persisted), combines with status filter + search.
- **Bulk actions**: `POST /api/cases/bulk {ids, action, value}` → `{done, skipped[{case_ref, reason}]}`.
  Actions: resolve · status · assign · tone · archive (manager). Resolve skips open A-to-Z / chargeback, `battery_flag`,
  drafts awaiting manager. No bulk send exists.
- **SP-API** (`src/spapi.ts`, Orders **v2026-01-01**, Solicitations v1; EU endpoint; UK marketplace `A1F83G8C2ARO7P`):
  - Secrets: `SPAPI_LWA_CLIENT_ID`, `SPAPI_LWA_CLIENT_SECRET`, `SPAPI_REFRESH_TOKEN`. Roles: Inventory & Order Tracking, Buyer Solicitation.
    `includedData=FULFILLMENT,PACKAGES,PROCEEDS` only — never BUYER/RECIPIENT.
  - `POST /api/cases/:id/fetch-order` (auto on first open; 6 h cache in `amazon_orders`): fills EMPTY fields only —
    delivery_date (actual from `packages[].packageStatus=DELIVERED` → `amazon_actual`; else promised `deliverByWindow.latest` → `amazon_estimated`),
    tracking_number, carrier, device_model. Staff-typed dates set `delivery_date_source='staff'` and are never overwritten.
    The AI payload carries `delivery_date_basis` so estimated dates are treated as unconfirmed.
  - `GET|POST /api/cases/:id/review-request`: rule = delivery+7d ≤ today ≤ delivery+30d (identical for all orders) →
    once per order (`review_requests.order_id UNIQUE`) → Amazon `getSolicitationActionsForOrder` → `createProductReviewAndSellerFeedbackSolicitation`.
    Result logged as an event message on the case. Manual button only; automation is a separate approval.
  - `GET /api/spapi/status`, `POST /api/spapi/test` (manager; LWA exchange only). Settings page shows state + Test connection.
- Migration **0010_spapi.sql** (`amazon_orders`, `review_requests`, `cases.delivery_date_source`, `cases.spapi_synced_at`). App tolerates its absence.

## Phase 10 (LIVE 2026-10-13) — collapsible sidebar, dark mode, Knowledge base, Decision Trees
- **Collapsible sidebar** (desktop): `«` button in the sidebar header → icon-only rail (badges stay visible, titles on hover).
  Remembered per browser (`localStorage riq.sidebar`), applied before first paint via `html.sb-collapsed`.
- **Dark / light toggle**: moon/sun button in the top bar. `html.dark` + Tailwind `darkMode:'class'`; theme overrides live in
  `public/static/style.css` (`html.dark …`). Remembered per browser (`riq.theme`). Default is light.
- **Knowledge base** (`/knowledge`, `src/kb.ts`, `src/routes/kb.ts`): staff-added **rules / facts / phrasing examples** for the drafting model.
  - Prompt = `reply_instructions.md` (unchanged, still the file) **+ active rules appended after it** under a heading that says they can
    never relax the "Never" list or Step 0. The deterministic `serverChecks` guardrails still run on every draft.
  - Workflow: agents **propose** (status `draft`), managers **approve & activate / reject / retire**; managers can also save straight to active.
    Max 60 active rules, 1 500 chars each; `modes` = all | customer | amazon (Seller Central statements).
  - `validateRuleText` rejects text that asks for PIN/password/phone/email/ID, says "waterproof", mentions reviews/feedback, refuses a return,
    says "no rights", contains bank details, contains links, or tries to override instructions ("ignore previous…", "act as…").
  - Audit: every draft stores `drafts.kb_rule_ids` (the rules in force when it was generated); the card shows "used in N drafts".
    No DELETE — DB trigger refuses it; retire instead.
  - API: `GET /api/kb?status=live|active|draft|all` · `POST /api/kb` · `PATCH /api/kb/:id` · `POST /api/kb/:id/activate|reject|retire|reorder` (manager) ·
    `POST /api/kb/check` (live validation) · `GET /api/kb/preview` (manager; exact prompt block). `GET /api/events/counts` adds `kb_pending` (manager badge).
  - Migration **0011_knowledge_base.sql** (`kb_rules`, `drafts.kb_rule_ids`, triggers). App tolerates its absence (page shows a banner; drafts still work).
- **Decision Trees** (`/decision-trees`): flowchart cards built from the lanes in `reply_instructions.md` — Step 0, Faults by days since delivery
  (0–30 / 31–90 / 91–180 / 181–365 / 365+), Battery, Item not received, Locked phone, Change of mind, Partial refund, Paid repair, eSIM/charger —
  with the "Never" list pinned at the top. Category filter; cards remember open/closed state. Static content (`TREES` in `app.js`) — update it when the policy changes.

## Phase 10b (LIVE 2026-10-13) — Custom system prompt (managers only)
- **Where**: Settings → "Custom system prompt" card → `/settings/prompt`. Agents get 403 on every `/api/prompt/*` route, including reads.
- **Assembled system message** (`assembleSystemPrompt` in `src/ai.ts`), fixed order: `reply_instructions.md` → custom prompt
  (`## Additional instructions from Saigates Ltd management`, wrapper says it can never relax Never/Step 0) → knowledge-base rules.
- **Versioned, append-only** (`system_prompt_versions`): every save is a new row; roll back = new version with the old text
  (`restored_from`). DB triggers refuse UPDATE and DELETE. Saving identical text is rejected. Empty body = no custom prompt.
- **Checks**: same forbidden-content rules as the knowledge base (`validateSystemPrompt` → `validateRuleText`) + 4 000-char cap; live as you type.
- **Test before saving**: `POST /api/prompt/test {body, case_id, mode}` generates a throwaway draft with the unsaved text through the
  normal `generateDraft` + `serverChecks` + manager-decision path; nothing is written to `drafts` and the case is untouched.
- **Audit**: `drafts.system_prompt_version` records the version in force for every real draft; history shows "N drafts" per version.
- API: `GET /api/prompt` · `POST /api/prompt/check` · `POST /api/prompt` · `POST /api/prompt/rollback/:v` · `GET /api/prompt/preview?body=&mode=` · `POST /api/prompt/test`.
- Migration **0012_system_prompt.sql**. App tolerates its absence (editor shows a banner; drafts run without a custom prompt).

## Phase 11 (LIVE 2026-10-13) — Multiple Gmail mailboxes
- **Mailboxes**: `gmail_connection` is now a list (migration **0013**): `label` (Manager / Agent / Returns / …), `enabled` (polled or paused),
  `is_default` (used for cases with no mailbox). One row per Gmail address (unique, case-insensitive); reconnecting the same address
  refreshes its token and keeps its history. Planned set-up: **Manager = saigateslimited@gmail.com**, **Agent = bijalshah.cc@gmail.com**.
- **Routing**: every case, message, Amazon event and sync run records `mailbox_id`. **Send to customer** replies from the case's own mailbox
  (`accessToken(env, sql, case.mailbox_id)`); the send dialog shows the From address. Attachment proxy and MIME diagnostics use the message's mailbox.
  Disconnecting a mailbox keeps its cases (`ON DELETE SET NULL` → replies fall back to the default mailbox).
- **Sync**: `runSync` loops over enabled mailboxes (cron and manual); one failing mailbox does not stop the others; `sync_runs` has one row per mailbox.
  "Seen thread" keys are prefixed with the mailbox id because Gmail thread ids are per account. `isOurs()` treats mail from *any* connected address as ours.
- **UI** (`/gmail`): a card per mailbox — Sync this mailbox, Import history (7/30/90 d), Rename, Make default, Pause/Resume, Reconnect, Disconnect —
  plus "Add another mailbox" with a label picker (sign in to Google *as that mailbox*). Case view shows "Via mailbox" and which address will reply.
- API: `GET /api/gmail/status` → `mailboxes[]`, `multi_mailbox` · `POST /api/gmail/connect {label}` · `POST /api/gmail/disconnect {mailbox_id}` ·
  `PATCH /api/gmail/mailboxes/:id {label, enabled, is_default}` · `POST /api/gmail/sync {days?, mailbox_id?}`.
- App tolerates the migration not being applied yet (single-mailbox behaviour; the page shows a banner).
- **Cross-mailbox de-duplication**: the same Amazon email reaches every connected mailbox with a different Gmail id. Sync now skips a
  message whose RFC `Message-ID` header (or identical text within 2 min on the same case) is already stored; Amazon notices are
  deduped the same way. One-off clean-up for copies imported before this: Gmail page → **Remove duplicates**
  (`POST /api/gmail/dedupe {apply}`; preview first; keeps the earliest copy, re-points attachments, merges duplicate event rows).

## Phase 12 (LIVE 2026-10-13) — New reply policy, templates, KB seed, system prompt
- **`reply_instructions.md` rewritten** from the "UK Renewed Smartphone Customer Support Agent" brief: Step 0 (refund/A-to-z/chargeback
  open; legal mentions; safety), expanded Never list (no liability admission, no accusations, no "fake" parts, no refurbed on Amazon, no
  rejection without inspection), product positioning, 15 case types, physical damage / safety / battery / Unknown Part / overheating /
  refund / return instructions (Royal Mail portal) / iCloud / cosmetic / repeat fault / replacement-first / INR & delivery disputes /
  accessories / SIM / reviews / troubleshooting / out of warranty / paid repair, default reply structure. Sign-off: **Kind regards, Customer Support Team**.
- **Guardrails updated to match** (`serverChecks`): `never_accuse` (fraud / you damaged it / this proves), `never_fake_parts`,
  `no_liability_admission`, `no_unconditional_promise` (warn), `never_refurbed`, `never_refuse_return` now allows refusal only when
  the 12-month warranty has clearly expired (staff/actual delivery date > 365 d), `safety_stop_using` only for swelling / lifting
  screen / excessive heat (not battery-health enquiries), `battery_overexplain` (warn on UN3481 / dangerous-goods wording), style warnings
  (sign-off, em dash, "I", >4,000 chars). Tested on 13 scenarios.
- **Reply templates** (`/templates`, `reply_templates`, migration **0014**): 13 seeded short replies (found accessory, return proof,
  replacement address, photos requested, photos cannot upload, return instructions, iCloud still linked, replacement before return,
  INR check-first, Royal Mail confirmed delivery, out of warranty, SIM left in return, dispatched). Draft editor → **Insert template…**
  fills `[Name]` / `[tracking]` from the case; other `[placeholders]` stay visible. Managers add/edit/retire; same content checks as the KB.
- **Knowledge base seeded** (14 active facts/rules/examples from the brief). KB validator now allows the Royal Mail returns-portal link only.
- **Custom system prompt**: seed text (company, voice, seller position, house style) saved as a new version via the editor.
- **Decision Trees** rebuilt to the new lanes. Gmail From name is now "Customer Support Team".
- OpenAI JSON parsing is more tolerant and logs the finish reason / head of any non-JSON reply.

## Phase 13 (LIVE 2026-10-14) — Carrier desk: customer message → carrier investigation → claim → payout

One loop instead of two tools. A customer writes "it says delivered but I never got it"; ReplyIQ already knows the order,
the tracking number, the carrier, the ship date and the price, so the Royal Mail / DPD email is ready before anyone asks.

```
customer message ──► detect issue (no AI) ──► parcel "Ready to raise" + investigation email prepared
                                                          │  one click: Approve & send (from ecom@ via the carrier mailbox)
                                                          ▼
carrier mail (every 15 min) ──► match by tracking / case ref / thread ──► classify ──► status + next email prepared
   auto-ack: store case ref, clock keeps running          holding reply: clock restarts
   "asked us for X": Needs us                            "lost – claim": claim pack prepared, customer flagged "tell the customer"
   "delivered (GPS/POD)": Rejected → challenge or tell   "claim settled £X": Paid / Partially paid
reply late (3 wd RM, 5 wd DPD/FedEx/Evri, 10 wd claims) ──► chase prepared automatically, threaded into the carrier's own email
```

**What's new**
- **Case screen → Carrier panel**: what the customer reported, the tracking/carrier from Amazon, an optional delivery
  address (sent to the carrier only), and **Open carrier investigation**. Shows each parcel's status, carrier case
  reference, working days waiting, next step, ready emails, and a blue **"New carrier news for the customer"** banner
  with *Draft customer update* (the AI sees carrier events on the timeline as `carrier_update`, facts only).
- **Carrier desk** (`/carriers`): KPI tiles (open by carrier, chase now, needs us, tell the customer, £ at risk,
  £ recovered), views (Chase now · Needs us · Waiting · All open · Closed · Everything) and **Review N ready emails**:
  a queue that opens each prepared email in turn — edit if needed, then *Approve & send* or *Skip*.
- **Parcel page** (`/carriers/:id`): full timeline (our emails, carrier emails with their classification, notes),
  editable details (status, value, claimed, paid, refs, claim ref…), and *Prepare an email*: investigation, chase,
  reply with info, challenge, claim pack, postage refund.
- **Dashboard strip** and **sidebar badge** (chase now + needs us + customer updates). Inbox items show a truck chip
  (`NEWS` when there is carrier news for the customer; `?` when the customer reported a delivery problem but no parcel is open).
- **Import** from the old Carrier Claims Desk dashboard (manager, Settings ⚙ on the carrier desk). Idempotent; never
  overwrites a parcel ReplyIQ already tracks live (it only fills gaps and merges case references).

**Safety (same discipline as customer replies)**
- Carrier emails are written from **server-side templates, not the AI** — they need the recipient's name and address,
  which never go to OpenAI. Zero model cost, instant.
- Sending is only `POST /api/carrier/drafts/:id/send`, one click from the review screen, with gates: the text on screen
  must equal the saved text; the recipient must be a carrier domain (royalmail.com, dpd.co.uk, dpd.uk, dpdgroup.co.uk,
  fedex.com, evri.com, parcelforce.co.uk, plus any a manager adds); no `[MISSING: …]` left; challenges (and claim packs
  over £500) need a manager; claim packs can never be emailed; atomic one-send claim.
- The cron only **reads** Gmail and **prepares** drafts (one live draft per parcel and kind, enforced by a unique index).
- Carrier cases are closed, never deleted (DB trigger), so recovery figures stay right.

**Setup after merging**
1. Supabase SQL editor: run `db/migrations/0015_carrier_desk.sql` (additive, safe to re-run). Deploy.
2. Gmail page → *Connect a mailbox* → sign in as **saigateslimited@gmail.com** (it receives copies of
   ecom@saigates.com) and label it "Carriers".
3. Carrier desk → ⚙ Settings: tick that mailbox under *Mailboxes that receive carrier mail*; set *From address* to
   `ecom@saigates.com` **only if** it is a verified "Send mail as" alias in that Gmail account (otherwise Gmail sends
   from the account's own address); Cc `sagar.patel@saigates.com` if wanted; check the signature and DPD/FedEx/Evri addresses.
4. Optional: import `carrier-claims-export.json` (Settings ⚙ → Import). Press *Check carrier mail* once.

**API** (all staff unless noted): `GET /api/carrier/cases?view=` · `GET /api/carrier/summary` · `GET /api/carrier/cases/:id` ·
`GET /api/carrier/for-case/:caseId` · `POST /api/carrier/open {case_id, issue?, force?}` · `POST /api/carrier/cases` ·
`PATCH /api/carrier/cases/:id` · `POST /api/carrier/cases/:id/drafts {kind}` · `PATCH /api/carrier/drafts/:id` ·
`POST /api/carrier/drafts/:id/send` · `POST /api/carrier/drafts/:id/discard` · `POST /api/carrier/cases/:id/claim-submitted` ·
`POST /api/carrier/cases/:id/note` · `POST /api/carrier/sync {days?}` · `GET|PUT /api/carrier/settings` (PUT manager) ·
`POST /api/carrier/import` (manager). `PATCH /api/gmail/mailboxes/:id {carrier_mail}` (manager).

**Code**: `src/carrier/` — `detect.ts` (customer wording → issue), `carriers.ts` (registry, tracking formats),
`classify.ts` (carrier email → auto-ack / holding / info request / lost / delivered / rejected / settled / escalation),
`engine.ts` (status rules, SLA, next email), `templates.ts` (emails + claim pack), `workdays.ts` (England & Wales
working days, bank holidays to end-2027 — extend the list yearly), `service.ts` (DB + Gmail). Route: `src/routes/carrier.ts`.
UI: `public/static/carrier.js`.

**Tests**: `npm run test:unit` (detection, classification on real carrier wording, working days, status rules, templates) ·
`npm run test:e2e` (drives the real app against a throwaway local Postgres with a fake Gmail: customer message →
auto-prepared investigation → send gates → auto-ack/holding reply → lost → claim pack → claim submitted → part payment →
overdue chase threaded into Royal Mail's thread → customer-update flag → manager/placeholder gates → import).

**Also fixed**: `src/sync.ts` used `markSeen()` before declaring it, so any Amazon thread with no parseable customer text
threw a ReferenceError and stopped that mailbox's sync run.

## Phase 14 (LIVE 2026-10-18) — Free-plan CPU fixes, photo attachments, "Request changes", Inbox folders

**Why the Carrier desk 503'd.** Cloudflare's Workers *Free* plan gives each request ~10 ms CPU. Two things blew it: the
carrier summary decorated every case in JS (building an `Intl.DateTimeFormat` per row), and the legacy import did ~1.7 s
of CPU in one request. Once an isolate overruns, Cloudflare fails *every* later request on it (`exceededCpu` → 503) until
it is recycled, which is why the whole app went down for minutes after an import. Fixes:
- `/api/carrier/summary` is one aggregate SQL query; Intl formatters are cached per isolate (`src/carrier/workdays.ts`).
- Import is chunked by the browser (15 parcels / request) with batched lookups and one `INSERT … unnest` per parcel.
- Attachment proxy decodes with the native `Uint8Array.fromBase64` (24 ms for 9 MB vs 2.5 s with `atob` + loop) and
  skips `JSON.parse` on the multi-MB Gmail response. **This is why photos were not showing**: the old decode exceeded the
  CPU limit on anything bigger than ~100 KB, so the `<img>` silently failed.
- Recommendation parked by Sagar: Workers Paid (US$5/mo) lifts the limit to 30 s/request. Remind once everything is functional.

**Photos in chat.** Thumbnails now show a spinner until the proxy answers and a visible "Could not load — click to open"
if it fails. `image/jpg` and extension-based types are accepted. Responses are `Cache-Control: private, max-age=3600`.

**"Not right? Tell the AI what to change."** Under every editable draft: the agent writes the change they want
(e.g. "offer the repair first, drop the 30-day line"), presses *Rewrite with these changes*, and the model rewrites the
reply with the previous draft + the instruction appended to the normal prompt. The policy still overrides the note; if a
requested change would break it, the model refuses it under staff notes. The old draft is marked `discarded`; the new one
records `revision_of` and `agent_guidance` (migration **0016**, optional — works without it, just no audit trail).
`POST /api/drafts/:id/revise {guidance, draft_text?}`.

**Inbox folders** (sidebar, under Inbox): **Open** (every unresolved case — the old *Active* + *Open* merged) ·
**Awaiting customer** · **Update customer** (new status: we owe the customer news, e.g. a carrier decision) ·
**Resolved** · **Archive** (managers). URLs `/inbox/<folder>`; counts come from `/api/events/counts`
(`messages`, `awaiting_customer`, `update_customer`, `resolved`, `archived`). `update_customer` is a new `cases.status`
value (no DB change — the column has no CHECK). Bulk "Set status…" and the case-status dropdown include it.

### Migrations
1. `db/migrations/0016_draft_revisions.sql` — optional audit columns for revisions (safe to re-run).

### Phase 14b (LIVE 2026-10-18) — one-step send, inbox empty-state, revise CPU fix
- **Send to customer is one step.** On a Gmail customer reply the only primary button is *Send to customer*: it saves
  whatever is in the editor, re-runs the guardrail checks, approves (same gates as before: no FAIL, needs-manager → manager
  only) and sends, in one request (`POST /api/drafts/:id/send {final_text, confirm_text, staff_notes?}`). The confirm
  dialog shows the exact text going out. *Save & re-check* stays as an optional button. Approve/Mark-as-sent remain for
  Seller Central modes and non-Gmail cases.
- **Inbox "Open 28 but nothing listed"**: the tone-chip filter (persisted in localStorage) was hiding every row. The empty
  state now says "28 conversations in this folder, hidden by your tone filter" with a *Show all* button.
- **503 on "Rewrite with these changes"**: `/api/drafts/:id/revise` tripped the Free-plan CPU limit (an isolate already
  hot from a 40 s sync). The optional-column probe is now cached per isolate; the Workers Paid recommendation stands.
- **Inbox paging**: 50 or 100 conversations per page (remembered per browser, `riq.pageSize`), pager in the list footer
  ("1–50 of 81 · Page 1 / 2"). "All visible" selects the current page. Page resets to 1 when the folder, tone filter or
  search changes. Paging is client-side over the folder's rows.
- **Inbox layout tidy-up (wide screens)**: list pane widens with the screen (340 → 400 → 460 px) and the whole inbox is
  capped at 2000 px and centred on TVs / ultrawides; case view capped at 1700 px. Each row is now one-line subject
  (ellipsis, full text on hover), name · order · message count, a one-line preview of the latest message ("You:" when
  ours), then badges + deadline. Tone chips live behind a **Tone** toggle (badge shows how many are active); bulk actions
  are a single compact row that appears only when something is selected. `GET /api/cases` now returns `last_preview` and
  `last_direction`.

## Phase 15 — Physical returns desk + "Refunds without return" (Nov 2026)
**Migration:** `db/migrations/0017_returns_and_refunds.sql` (run in Supabase before deploying).

**Part 1 — Physical returns** (`/returns`, module `public/static/returns.js`, API `/api/returns`)
- Flow Expected → Received → Inspected → Outcome agreed → Closed; one row per return, one `return_items` row per phone (IMEI as TEXT, Luhn-checked).
- Expected rows created automatically from Amazon return-authorisation notices; manual "New return" too. Receive by order ID / IMEI records date + user.
- Rules: cable field (not returned + change of mind → manager flag; damaged/burnt → battery flag), FRP lock → 2-day activation-lock deadline + case `update_customer`, partial refund > £15 → manager approval, battery keywords → battery flag, received with no outcome after 2 UK working days → red/overdue, repeat return by order ID or IMEI → warning + link.
- SKU / supplier drop-downs (`return_skus`, `return_supplier_codes` seeded SW001…RT001; managers add). Days since order/delivery computed.
- Import (`/returns/import`, manager): CSV dry run → review list (bad IMEI, unmatched SKU, wrong-column values) + SKU mapping → commit. Export CSV (`/api/returns/export.csv?from=&to=`), Reports tab (supplier, model, reasons, outcomes, missing cable, repeats).
- Case screen shows a "Physical returns" panel; dashboard shows a "Returns need attention" banner. Nothing from returns is sent to OpenAI (hard guard in `src/ai.ts`).

**Part 2 — Refunds without return** (`/returns/refunds`, API `/api/refunds`)
- `refund_initiated` events ingested from bijalshah.cc@gmail.com only (subject "Refund Initiated for Order"); buyer name stripped; deduped by Gmail id; linked to case + return by order ID.
- Daily check 07:00 UK (crons 06:00 + 07:00 UTC, London-hour gate): Buyer Cancelled + shipped → alert; Customer Return + not Received → alert; other reason → manager review; alerts clear when the phone is marked Received. 90-day resumable back-check in 15-day windows. Runs logged in `sync_runs` (trigger `refund_check`).
- Alert statuses open/chasing/claim filed/recovered/written off (claim filed / written off manager-only), notes, who updated. Sidebar badge "Refunds, no return" + dashboard banner line.
- Tests: `tests/returns.test.ts` (IMEI, rules, importer, both sample refund emails, partial case), `tests/refunds.e2e.ts` (local DB ingest + reconcile).

## Phase 15b — follow-ups (Nov 2026)
**Migration:** `db/migrations/0018_returns_archive_guard.sql` — returns archive columns, BEFORE DELETE triggers on `returns`/`return_items`/`return_photos`, `cases.status_changed_at`.
- Returns are archived, never deleted (manager-only `POST /api/returns/:id/archive|unarchive`; `DELETE` returns 405; the database refuses DELETE). "Archived" view on the Returns desk.
- CSV export leaves out `legacy_customer_name` unless a manager uses `?include_names=1` ("Export with legacy names" on Reports).
- Import: a bad IMEI is stored as empty with a review flag; the row still imports.
- "Update customer" now has a deadline: 24 h after the status was set (`status_changed_at`, stamped on single edits, bulk actions and resolve).
- Amazon reply lock: customer replies are sent only from the Seller Central-registered mailbox (bijalshah.cc@gmail.com); sending is refused if it is not connected.
- Throttled all-mailbox import: the 12-thread round budget is shared across mailboxes (min 4 each).
- Rewrite guardrails: change requests that ask to ignore policy, offer > £15, promise full refunds, hide warranty/return info, address Amazon, or include internal notes are refused before the model runs; the rewrite is re-checked and the agent is told if it now fails or needs a manager.
- Bulk actions show a persistent result banner above the inbox list (count, destination folder, skipped cases with reasons).
- Settings → "Database migrations" card (manager) shows which migration files have run against the live database.

## Phase 15c — Workers Paid + refund diagnostics (Nov 2026)
- `wrangler.jsonc` → `"limits": { "cpu_ms": 30000 }` (Workers Paid). Gmail sync rounds 12 → 30 threads; refund poll 40 → 80 threads.
- Refund emails are read **only** from bijalshah.cc@gmail.com — the old fallback to the default mailbox is removed; if it is not connected the run says so.
- Marking a return **Received** clears any refund-without-return alert on that order immediately (`ok_return_received`), not at the next 07:00 check.
- Refunds tab → **source** on each row (`GET /api/refunds/:id/source`): fetches the Gmail message the event came from (subject, from/to, date, labels, link to open in Gmail), shows stored vs re-parsed fields and flags a mismatch; if the message is gone from Gmail it says so and shows the excerpt stored at ingest.

## Phase 15d — refund parser for the real Amazon layout (Nov 2026)
- `refundParser.ts` rewritten as a line walker: handles `Label: value`, alternating label/value lines and the real **labels-block then values-block** layout. Reason is never the product name; SKU is never "Return". Fixtures in `tests/fixtures/refund_*.txt` (redacted real emails: 205 Buyer Cancelled, 026 Customer Return, 203 £0.01 partial).
- Partial refunds: `judgePartial()` — order price (SP-API) → highest refund seen for the same ASIN/SKU (< 60 % ⇒ partial) → absolute floor (< £100 ⇒ partial). Partial refunds reconcile to **OK — partial / goodwill refund** and never raise "phone not received".
- `POST /api/refunds/reparse` (manager, "Re-parse all" button): re-fetches every refund email by its stored Gmail id and rewrites the same rows — no duplicates; human-moved alerts keep their status; then re-reconciles.
- Reconcile clears an alert when **any** return on the order is received (archived or not); the Refunds tab links to that return even if it was not linked at ingest.
- `POST /api/returns/backfill` (manager, "Backfill from notices", dry run → commit): Expected returns for return-authorisation notices with no return yet.
- Sheet import matches **any** existing return by order ID (notice/manual/import), enriching it instead of creating a second row.
- Sheet import, IMEI column (`parseImeiCell` in `src/returns/imei.ts`): blank → imports with the note "no IMEI (legacy)", not on the review list · letters+digits, 8-14 chars → kept as `Serial: … (no IMEI)` in Notes, not on the review list · 30 digits that are two valid Luhn IMEIs (separators allowed) → two phones (two `return_items`) on the same return · same IMEI twice → one phone, flagged · anything else (digits-only, wrong length, bad check digit) → review list with the original value.
- Sheet import, order ID: Amazon format, `PO-nnn-nnnnnnnn…`, or any reference when the Marketplace column names a non-Amazon marketplace. The Marketplace value is kept (blank + PO- number → `Non-Amazon`). Manual "New return" still requires Amazon format.
- Gmail quota back-off: a 403/429 "quota" sets a 5-minute pause honoured by the cron, manual syncs and the refund poll; shown on the Gmail page.
- Rewrite guardrail: "full refund" only refused when the instruction is to offer/promise one; refund-email timeline rows are excluded from the model payload (drafts + prompt preview).

## Phase 15e — parser hardening against label shift (Nov 2026)
- Real email #114 (204-3717148-0301107) used an **"Order Item"** label the dictionary did not know, so every value after it shifted one slot left. Fixed two ways: the label is now known, and value assignment is **type-aware** (`typeOk`): an ASIN slot only accepts `B0XXXXXXXX`, money needs a currency/pence, quantity is 1–100, reason is text — so an unknown label can no longer shift anything (test: fixture with the label renamed to a nonsense word still parses perfectly).
- `validateParsed()` sanity checks (ASIN shape, quantity 1–10, reason is text, item+delivery = total, …). The **source** tool shows them as an amber warning instead of the green banner; **Re-parse all** refuses to overwrite a row whose new parse fails them and lists those orders.
- Reconcile: a **Customer Return** partial refund with no phone back → `partial_check_return` ("Partial — check return", amber, stays in the alerts view). Only a Buyer-Cancelled partial clears as a price adjustment.
- Fixture `tests/fixtures/refund_204_order_item_label.txt`; tests fail on any field shift.

## Phase 15f — refund reconcile rules v2 (Nov 2026)
- **Different item** is treated like Customer Return (a phone is expected back).
- **Order not received** → a lost-parcel case is created/linked on the Carrier desk against the outbound tracking (`alert_lost_parcel_claim`; `…_no_tracking` when none on file). Idempotent on (carrier, tracking).
- **Goodwill/Return Delivery Costs Refund** → `ok_goodwill_small` when postage-sized; `alert_goodwill_full_value` ("Full-value goodwill", manager) when the amount is close to the phone price.
- **Multiple refunds on one order** → `alert_multiple_refunds` on every email for that order, note "Multiple refunds on this order: N emails, £X total", manager review; pill on the row.
- **Grace period**: Customer Return / Different item refunds under 7 days old → `transit_return_pending` ("Return in transit"), own view, not counted as an alert.
- `delivery_refund` is 0 (not null) when the item has an item refund.
- Counts: the Refunds tab buttons now carry live counts from the same query as the sidebar badge (`alerts` = status alert/chasing/claim filed). The list limit was 1000 → 5000.

## Phase 16 — explicit approval flow (Nov 2026)
**Migration:** `db/migrations/0019_draft_approval_requests.sql` (audit columns; the flow works without it).
- The one-step "Send to customer" (save + self-approve + send) is gone. Flow: **draft → Request approval → pending_approval → (manager) Approve / Reject → approved → Send**. Managers (including the owner) must also press Approve explicitly; Send only appears on an approved draft.
- Server gates on `/api/drafts/:id/send`: refuses draft/pending; requires `approved_by` to be a **manager**; the text sent must equal the approved text exactly (edits drop the draft back to `draft` and clear the approval).
- `POST /api/drafts/:id/request-approval {note}` (anyone), `/withdraw-request`, `/approve` (manager), `/reject {reason}` (manager; reason shown on the draft), `GET /api/drafts/pending` (managers: all; agents: own).
- Dashboard: "N replies waiting for your approval" panel with inline Approve / Reject and the full text; agents see their own requests and the outcome. Sidebar badge on Dashboard; "Awaiting approval" KPI. Bulk resolve skips cases with a pending request.

## Phase 17 — "Staff can send routine replies" (Nov 2026)
**Migration:** `db/migrations/0020_staff_routine_send.sql` — **run it in the Supabase SQL editor.** Until it is run, staff sending stays **paused** (fail closed: a send that could not be recorded is not allowed) and every reply needs a manager exactly as in Phase 16. Settings → *Database migrations* shows whether it has been applied.
- **Setting** (Settings → *Who can send a reply*, managers change it, everyone can see it; stored in `app_settings` key `approval`; **default ON**; if the settings table cannot be read the app treats it as OFF). `GET/PUT /api/approval-settings` (PUT manager-only).
- **ON:** any **active agent** can send **any** eligible draft without a manager (their own, a colleague's, or one created by the system; the sender is recorded as `sent_recorded_by`) only if the server confirms **all** of these at the moment of sending (`src/approval.ts`, recomputed from the live case, thread and open Amazon notices, never trusted from a stored flag alone):
  1. guardrail result is **PASS with no warnings** (fresh `serverChecks` run *and* the saved result);
  2. `needs_manager` is false (stored flag *and* a fresh `decideManager` recompute: refund issued, legal wording, battery wording, refund > £15, Seller Central modes);
  3. no open A-to-Z, no open chargeback, no `battery_flag` (case flags *and* open `amazon_events` notices).
  Anything else: the agent must use **Request approval** and a manager approves, exactly as before. Seller Central / Amazon statements never qualify.
- **OFF:** current behaviour, every draft needs a manager.
- **Unchanged gates:** the approver's role is read from the `users` table at send time (a demoted or inactive approver is refused); the text on screen must equal the saved text; an edit after approval clears the approval; `/approve` stays manager-only; one send per draft (the claim also matches the exact text).
- **Audit:** `drafts.sent_recorded_by/at` = who sent (every reply, both routes); `sent_without_manager_approval` = TRUE and `routine_check` (JSON snapshot of what the server verified) on staff-only sends. The draft footer shows *Sent by staff without manager approval*.
- **Review filter (managers):** inbox folder / sidebar link **"Sent by staff without manager approval"** → `GET /api/cases?status=staff_sent` (403 for agents; empty before the migration). Rows show who sent and when.
- **Rewrite box** ("Rewrite with these changes"): the rewrite goes through the same generation, `serverChecks` and `decideManager` as a new draft, always starts as a plain `draft` (never inherits an approval or a pending request), and the response/toast reports FAIL, warnings, needs-manager and "approval does not carry over". A rewrite that becomes `needs_manager` cannot be staff-sent.
- `GET /api/drafts/:id/routine-check` tells the case screen whether to show **Send to customer** to the agent (UI hint only; `/send` re-checks). `POST /api/drafts/:id/record-sent` (Seller Central / manual) follows the same two routes.
- **Tests:** `npm run test:unit` (42 incl. `tests/approval.test.ts`); `DATABASE_URL=<throwaway *_test db> npm run test:e2e -- tests/approval.e2e.ts` drives the real Hono app against Postgres with fake Gmail/OpenAI (10 sections: setting, send + audit, review filter, 10 blockers, other gates, manager route, OFF, rewrite, case changing between draft and send, migration missing).

## Phase 18 — Templates page fix + "no statutory rights wording" (Nov 2026)
**Migration:** `db/migrations/0021_template_columns_and_kb_cleanup.sql` — run it in the Supabase SQL editor (safe to re-run, deletes nothing, edits no template text).
- **/templates 500 (`column t.updated_by does not exist`):** on production `reply_templates` pre-dated 0014, so 0014's `CREATE TABLE IF NOT EXISTS` skipped it and `created_by` / `updated_by` were never added. 0021 adds them (plus defensive `ADD COLUMN IF NOT EXISTS` for `category`, `status`, `sort_order`, `created_at`, `updated_at`). The route no longer depends on them: it detects the columns, so the page loads (and add/edit work) even before 0021, shows a "run 0021" banner, and records who edited once the columns exist. Settings → Database migrations lists 0021.
- **No "statutory / consumer / legal rights" wording, anywhere new:**
  - `reply_instructions.md`: the "statutory wording" bullet is now marketplace wording only ("through Amazon", "in line with Amazon's policies"); new **Never** rule: never mention statutory, consumer or legal rights (or name the Consumer Rights Act), even when the customer raises them, reply on the facts and next steps. Step 0 / Out of warranty still set `needs_manager` when a customer cites the Act, but the reply must not mention rights or the Act. Shown on `/policy` and sent to the model.
  - Guardrail `never_statutory_rights` (FAIL, customer replies **and** Amazon statements): any draft containing "statutory", "consumer right(s)" or "legal right(s)" fails, so it cannot be approved or sent, in new drafts, edits and the rewrite box. The send route re-runs the checks, so an older unsent draft that has the wording is also blocked at send time.
  - Knowledge base and templates: `validateRuleText` refuses the wording, so it cannot be saved back in. The `/templates` page flags any saved template that still contains it ("uses banned wording").
  - 0014 seed rule renamed "Marketplace wording only when needed" (no rights wording). 0021 **retires** the old live rule "Statutory wording only when needed" (kept for audit, not deleted) and ends with a read-only list of any templates / KB rules that still contain the wording.
  - `public/static/app.js` decision tree: "no policy wording"; new line in the Never list.
- **Not changed:** sent replies (e.g. RIQ-1289) stay as sent.
- **Tests:** `npm run test:unit` (47); `node tests/run-e2e.mjs tests/templates.e2e.ts` against a throwaway `*test*` DB shaped like production (drops the two columns, checks `/templates` before and after 0021, the retired rule, the refusals, FAIL on a generated / edited / rewritten draft, and the prompt text).

## Phase 19 — Shopify (Saisales.co.uk) customers in ReplyIQ (Nov 2026)
**Migration:** `db/migrations/0029_shopify.sql` (additive, safe to re-run). Everything below stays switched off until it is applied and the secrets are set.

**What it does**
- **Saisales cases.** Gmail page → mailbox card → **Saisales mail: on**. That mailbox is then also read for mail to the Saisales addresses (Settings → Shopify; default `info@` and `support@saisales.co.uk`) and for Shopify contact-form notifications (`mailer@shopify.com`, customer in `Reply-To`). Newsletters, bounces and no-reply senders are skipped. Each conversation becomes a case with `cases.channel = 'shopify'` (green **SAISALES** chip in the inbox, **Saisales.co.uk** chip on the case). The Amazon sync is unchanged.
- **Order matching.** An order number the customer quotes (`#1094`, `order 1094`, the contact form's order field), checked on Shopify; otherwise the customer's latest order with the same email. A second email about the same order joins the same case. Staff can link another order from the case (**Wrong order? → Link order**).
- **Case page.** For Saisales cases the Amazon order panel is replaced by **Saisales order**: payment / fulfilment / return status, items and grade, total and refunds, courier and tracking with delivered date, delivery address (staff only), returns with their labels, and the actions done from ReplyIQ. Delivery date, tracking, carrier, device and refund-issued fill in automatically (staff values are never overwritten).
- **AI drafts.** `saisales_instructions.md` is added after `reply_instructions.md` for Saisales cases only (our website, no Amazon wording; 30-day free returns with a prepaid label, refunds to the original payment 5–7 working days after inspection, 48-hour missing-parcel window, no warranty length stated). The model gets a `SHOPIFY ORDER` block built by `orderFacts()` — no name, email, phone or address, and redacted again before sending. New FAIL check `saisales_amazon` (mentions Amazon to a Saisales customer); `off_platform` and the 4,000-character warning do not apply to Saisales replies.
- **Sending.** Same gates as Amazon replies (approval or routine-send rules, text match, checks, one send). Saisales replies go from the mailbox the email arrived in, **as** the Saisales "send from" address (must be a verified Gmail *Send mail as* alias of that mailbox), sender name "Saisales Customer Support". Closed-day replies: tick **Shopify (Saisales)** under Settings → Closed-day replies (off by default).
- **Invoices.** **Invoice** on the Saisales order panel pre-fills the invoice generator from Shopify, including the full billing address (logged as `buyer_address_lookup`), sales channel `Saisales.co.uk`.
- **Refunds** (`refundCreate`, idempotency key per confirmation): amount + reason, then an on-page confirmation. Agents up to **£15**, managers any amount up to what Shopify says is refundable; split over the order's payments; optional Shopify refund email (off by default). Orders paid through another channel are flagged: the refund is recorded but moves no money. Each refund sets *Refund issued*, adds a timeline note ("Record the sales credit note") and a `shopify_actions` row.
- **Returns** (`returnCreate` → `stagedUploadsCreate` + `reverseDeliveryCreateWithShipping` → `returnProcess`): **Open a return** (choose items), **Add return label** (upload the Royal Mail Tracked Returns PDF + tracking; Shopify emails it to the customer only if ticked and confirmed), **Phone received** (closes the return; the refund stays a separate step), **Cancel return** (before a label). Every step is audited in `shopify_actions`.

**Setup (once)**
1. Run `db/migrations/0029_shopify.sql` in Supabase.
2. Shopify Dev Dashboard (same organisation as the Saisales store): create an app, give its version the Admin API scopes `read_orders, read_all_orders, write_orders, read_customers, read_returns, write_returns`, release it and install it on the store.
3. Worker secrets: `SHOPIFY_SHOP` (the myshopify name, e.g. `a6fdb4`), `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`. The Worker swaps them for a 24-hour token (client credentials grant) and caches it encrypted with `TOKEN_ENC_KEY`.
4. Settings → Shopify → **Test connection**; check the Saisales addresses and the send-from address.
5. Gmail page → the mailbox that receives Saisales mail → **Saisales mail: on**. In that Gmail account, verify the Saisales address under *Send mail as*.

**Files:** `src/shopify.ts` (client, order facts, refund/return calls), `src/saisales.ts` (mail → cases), `src/routes/shopify.ts` (`/api/shopify/*`), `public/static/shopify.js` (case panel, settings card), `saisales_instructions.md`.
**Tests:** `npm run test:unit` includes `tests/shopify.test.ts` (order references, non-PII facts, refund split and £15 rule, returnable lines, contact-form parsing, automated mail, payload/prompt/check behaviour, closed-day channel).
**Not in this phase:** Pack & Go IMEI for Saisales orders; the sales credit note record (to-do item 4); carrier-desk detection on Saisales messages.
## Carrier KPIs + order-ID task (Nov 2026)
**Migration:** `db/migrations/0030_carrier_kpis.sql` — run it in the Supabase SQL editor (additive, safe to re-run). Until it runs, the carrier desk works as before; the KPI page shows a "run 0030" banner and the order-ID tab is empty.
- **Order ID on every carrier case.** Carrier desk → **Missing order ID** tab (and tile): one row per parcel without an order ID, each with its own deadline; type the order ID and press Save, or **No order** for parcels with no customer order (postage refunds, deliveries to us). Saving records who and when, and links the parcel to the customer case with that order ID. Parcels already on the desk when 0030 runs get **2 working days** (the one-off backlog); new parcels **1**. Overdue ones add to the Carrier desk badge.
- **Owner per case.** Settings (gear) → *Owner of new carrier cases*; managers can change a parcel's owner on its page. KPIs are reported per owner.
- **KPI report** (`/carriers/kpis`, `GET /api/carrier/kpis?from&to`): six clocks, each must finish within the target (default **1 working day**, England & Wales working days, Europe/London; Settings → *KPI target* / *KPIs count from*):
  1. customer reported a delivery problem → investigation sent (`carrier_cases.reported_at` → first outbound email);
  2. carrier said "submit a claim" (`decision_lost` email, or status set to *Claim to submit*) → claim lodged (*Mark claim submitted*);
  2b. claim lodged but no decision by the carrier's decision date (claim lodged + `claimDecisionDays`, 10 working days) → chase sent, or a decision / outcome recorded (*Chase claim*, 9 Dec 2026);
  3. carrier asked for information → our next email;
  4. parcel on the desk without an order ID → order ID added / *No order*;
  5. carrier news for the customer → customer told (`customer_update_due` cleared).
  Shows on-time % (on time ÷ finished + overdue), average working days, a per-person table, every missed/overdue item (slowest first) and what is due next. A claim the carrier asked for that was never lodged counts as missed even if the case was later closed.
- Status changes on the parcel page are now logged as `carrier_messages.kind = 'status_change'` (with `extracted.to`) so the report can time them.
- **Fix:** "Add parcel" sent `royal_mail`, which `normaliseCarrier` read as *Other carrier* (no Royal Mail address on the investigation email). Now Royal Mail.
- **Tests:** `npm run test:unit` (incl. `tests/carrier_kpis.test.ts`); `node tests/run-e2e.mjs tests/carrier_kpis.e2e.ts` against a throwaway DB with schema + all migrations.

## Return labels for Amazon "Pending label" returns (LIVE 2026-11-30)
**Migration:** `db/migrations/0031_return_labels.sql` — run in Supabase 30 Nov 2026 (additive, safe to re-run; row-level security on, so the table is not readable through Supabase's public API — ReplyIQ connects as the owner). PR #6.

Phones are Hazmat returns on Amazon UK, so Amazon gives no label: each return waits in Seller Central as **Pending label** until we upload our own Royal Mail **Tracked 48 Returns** label (500 g, Return label cost always **£4.00**). Royal Mail only charges for labels that are scanned.

**One process per return, run end to end, one return at a time** (no timed email checks — nothing runs on the cron):
1. **Request label** (Returns → Return labels) with the Amazon order number → row with status `requested`.
2. Make the label on the Saisales.co.uk Royal Mail returns portal (`royalmail.com/track-my-return#/details/7129`), email **saigateslimited@gmail.com**. Or use **Make label (Click & Drop)** instead of steps 1–3 (below).
3. **Check mail now** — collects "Your Royal Mail Tracked Returns label" emails from the enabled mailboxes (3-day lookback). While a request is still waiting it retries every 30 s for up to 5 minutes. A request with no email after **15 minutes** shows in red on To do until it is sorted.
4. The screen reads the order number from the PDF (pdf.js in the browser; the PDF text is CID-encoded), crops the label to a PNG, matches the open return and fills **Return tracking** if it is empty. The request row is replaced by the label (who requested it and when are kept). No open return, or a return that already has a different tracking number → `unmatched` with the reason; nothing is overwritten.
5. Upload on the Amazon return: "I will provide a prepaid postage label" → the PNG → Carrier **Royal Mail** → Tracking ID → cost **4.00** → Save. The PNG is served at `GET /label/<token>` (48-hex token, 7 days, CORS only for `sellercentral.amazon.co.uk`) so Claude can attach it in Seller Central; staff can download the PNG instead.
6. **Saved on Amazon** (`uploaded`, with who and whether staff or Claude did it).

- **14-day rule (Sagar, 1 Dec 2026; migration `0033_return_label_countdown.sql`).** The countdown starts the day the label is saved on Amazon (day 1). **From day 15**, if the Royal Mail tracking page shows no update (the label was never scanned), the return request is **closed on Amazon**. ReplyIQ has no Royal Mail tracking feed, so the page is checked in the browser (Claude in the morning run, or staff): view **14-day tracking** lists every label saved on Amazon with no scan, not closed and the phone not received, with "Day N of 14 · close on <date>". Buttons: **Tracking** (Royal Mail page), **Moving** (scan seen → off the list), **No update** (check recorded), **Closed on Amazon** (only from day 15, refused once a scan was recorded). A red banner on Return labels counts labels on day 15+; they also count in the tab badge. A phone marked Received on the returns desk drops off the list. Labels saved on Amazon before ReplyIQ kept them are added with `POST /backfill {order_id, tracking, uploaded_on}` (manager). API: `GET /?view=countdown`, `POST /:id/tracking {result: moving|no_update, note?}`, `POST /:id/closed-on-amazon {via}`; `/summary` adds `waiting_scan` and `close_due`.
- **Make label (Click & Drop)** (8 Dec 2026, migration `0036_click_and_drop_labels.sql`): Royal Mail Click & Drop API `POST /returns` (Tracked Returns 48, code looked up from `GET /returns/services`, falls back to `TSS`) from the customer's address to Saisales.co.uk, 98 High Street, Wednesfield, Wolverhampton WV11 1SZ; customer reference = Amazon order number. One call gives the tracking number, the label and the **QR code** (stored in `return_labels.qr_bytes`; **QR** button / `GET /:id/qr` for customers with no printer). A PNG label is matched at once; a PDF label is matched by the Return labels screen (pdf.js, uses the order on the row). A second label for the order is refused before Royal Mail is called (replace → old label voided only after the new one exists). Royal Mail errors are passed on; nothing is stored on failure. Key: Worker secret **`CLICK_AND_DROP_API_KEY`** (the existing "Saigates Limited - API" integration — one per account, shared with other systems: never regenerate it). `GET /clickdrop/status` checks the key by listing return services (free). API: `POST /clickdrop {order_id, first_name, last_name, address_line1, address_line2?, address_line3?, city, county?, postcode, case_id?, replace?}`. Code: `src/returns/clickDrop.ts`; test `tests/click_and_drop.itest.ts` (Royal Mail faked).
- **Click & Drop rules** (migration `0038_click_and_drop_rules.sql`, task riq-clickdrop-key): on top of the above.
  - **Approval unchanged:** a label is made only for a return in **Label needed** (Amazon Pending label) or from **Return label** on a case. Log the return first. A desk replacement for a return that has moved on is refused; replace from the case.
  - **Reference** sent to Click & Drop: `RET-` + case number (e.g. `RET-RIQ-1327`; `RET-<order>` if there is no case), so Pack & Go and staff can tell returns from dispatch.
  - **One call per label:** the Tracked Returns 48 code is kept (`app_settings.clickdrop`) from `GET /returns/services`; `GET /clickdrop/config` tells the forms whether Click & Drop is set up without calling Royal Mail.
  - **No duplicates:** a `creating` row (unique per order) is taken before Royal Mail is called, so a double click or second tab makes one label.
  - **No retry storms (5 calls a second, shared with Pack & Go):** ReplyIQ never retries by itself. 429 → shared pause (`app_settings.clickdrop_backoff`, Retry-After or 10 s); requests during it are refused without calling Royal Mail. Royal Mail down / timeout / answer without tracking → status `failed` (60 s pause): the label may exist, so staff check Click & Drop for the reference, then confirm before trying again (`retry_failed`). Every call is logged in `clickdrop_calls` (no key, no address).
  - **Made:** matched at once (Return tracking filled, return → Awaiting return; the screen adds the PNG from the PDF); a replacement voids the old label only after the new one exists; note on the case timeline.
  - **From a case:** the Return label panel has **Make label (Click & Drop)**; the label is attached to the reply. Tick **Also attach the QR code** (or **Attach QR code** later, `POST /:id/attach-qr {case_id}`) for a customer with no printer.
  - **Pack & Go later:** `makeReturnLabel()` in `src/returns/labelProvider.ts` is the only place a label is fetched; to ask Pack & Go instead, change that function.
  - Tests: `tests/click_and_drop_rules.itest.ts` (Royal Mail faked: approval, RET- reference, double click, bad key, rate-limited, Royal Mail down, QR attach, unsavable label) and the updated `tests/click_and_drop.itest.ts`.
- **One live label per order.** A second request asks "Make a replacement label?"; yes voids the earlier request/label in ReplyIQ (nothing is cancelled at Royal Mail), clears its tracking from the return, and warns if the old label was already saved on Amazon (upload the new one there too).
- Other actions: **Upload label file** (PDF or PNG; the manual route), PNG/PDF download, **Match** (type the order), **Cancel request** (label not made after all), **Void** (managers; not for labels saved on Amazon).
- Views: To do (requested, new, ready, unmatched) · Saved on Amazon (30 days) · All. The Returns "Return labels" tab badge counts To do.
- **Return label on a reply** (migration 0032, 1 Dec 2026): the **Return label** button under a reply (cases with an Amazon order number) requests a label for that case (`return_labels.attach_case_id`), opens the Royal Mail portal, and checks the mailbox every 30 s for 5 minutes. When the label email arrives it is read and matched as above and its PDF (`Royal_Mail_return_label_<tracking>.pdf`) is attached to that case's reply automatically. No open Amazon return (warranty return arranged by message) → status `attached` instead of `unmatched`. An existing label for the order can be attached instead. API: `GET /for-case/:caseId`, `POST /request {order_id, case_id}`, `POST /:id/attach {case_id}`. When the Click & Drop key arrives, the portal step is replaced by an API call; the rest stays.
- Labels customers make themselves from a returns link go to the customer's own email, so ReplyIQ only sees them if Royal Mail also emails a copy to a connected mailbox.
- **API** (`/api/return-labels`, staff session): `GET /?view=todo|uploaded|all`, `GET /summary`, `POST /request {order_id, replace?}`, `POST /check-mail`, `POST /upload {filename, data, tracking?, order_id?}`, `GET /:id/pdf|png`, `POST /:id/match {order_id, png?}`, `POST /:id/uploaded {via}`, `POST /:id/cancel`, `POST /:id/void` (manager). Public: `GET /label/:token`.
- Code: `src/returns/labels.ts`, `src/routes/returnLabels.ts`, `public/static/returns.js` (`renderLabels`). CSP adds `worker-src 'self' blob: https://cdn.jsdelivr.net` for pdf.js.
- **Tests:** `npm run test:unit` (incl. `tests/return_labels.test.ts`); `tests/return_labels.itest.ts` against a throwaway DB with schema + migrations (`DATABASE_URL=… npx tsx tests/return_labels.itest.ts`).
- Staff guide: Claude Doc "SOP – Recording return tracking numbers in ReplyIQ" (Kuldeep); Claude skill `amazon-return-labels`.

## Inbox scope and Amazon RMA return statuses (LIVE 2026-12-01)
- **Inbox = customer messages only**, like Amazon's Buyer Messages. `GET /api/cases` defaults to `scope=inbox`: a case shows only if a customer (or Amazon Customer Service for them) wrote an inbound `kind='message'`, and it has no open A-to-z claim or chargeback (`src/inbox/scope.ts`). Return-authorisation and refund notices with no customer message live under Returns; open claims under the A-to-Z claims and Chargebacks tabs. `scope=everything` returns all cases (the inbox's **Search all cases** button). Badge counts use the same scope.
- Folders: **Needs reply** (`open` = status open or update_customer) · Awaiting customer · Update customer · Resolved · **All messages**. `status=active` still means every unresolved case.
- **Return statuses** (migration 0034): Label needed (`label_needed`, Amazon "Pending label") → Awaiting return (`expected`) → Received → Inspected → Refund/outcome due (`outcome_agreed`) → Closed. Returns created from an Amazon notice with no tracking start at Label needed; recording a return tracking number (label matched, or typed on the return) moves them to Awaiting return. A phone can be marked Received from either of the first two. Backfill set 14 days of untracked notice returns to Label needed.

## DeviceIQ returns feed and Royal Mail tracking for returns (2026-12-07, migration 0035)
Brief: "ReplyIQ ↔ DeviceIQ returns link" (7 Dec 2026), Parts 1 and 4. **Source of truth is ReplyIQ's returns register** (Sagar, 7 Dec 2026); the Google Sheet RETURN_REGISTER_2026 is history only.
- **Feed:** `GET /api/deviceiq/returns?since=<ISO date-time>&cursor=<cursor>&limit=<≤200>` with `Authorization: Bearer <token>` (no session). Path differs from the brief's `/api/returns`, which is ReplyIQ's own signed-in Returns screen API. Oldest change first; `next_cursor` until null. One row per returned phone: `return_id` = `R<return id>-<phone no>` (stable; returns are archived, never deleted → `withdrawn: true`). Fields as in the brief plus `replyiq_status`; `tab` is null (a sheet concept). Free text (`reason`, `notes`) is scrubbed of the buyer's known details and anything that looks like an email, phone, postcode or street line; no name/address/email/phone fields at all. Re-pulling the same row is safe (DeviceIQ upserts by `return_id`).
- **Token:** Settings → *DeviceIQ returns feed and Royal Mail tracking* (managers): Issue / Rotate / Revoke. Only the SHA-256 hash is stored (`app_settings.deviceiq_token`); the token is shown once; last use is recorded. Issue/rotate/revoke go to the security log.
- **Royal Mail tracking** (`src/deviceiq/rmTracking.ts`): Tracking API v2 `GET https://api.royalmail.net/mailpieces/v2/{tracking}/events` with Worker secrets `RM_TRACKING_CLIENT_ID` / `RM_TRACKING_CLIENT_SECRET` (nothing runs without them). Runs in the quarter-hour cron at :45 before each DeviceIQ pull: 08:45–17:45 Mon–Fri and 16:45 Sat–Sun (UK time), once per slot, up to 60 lookups a run, stops early on 429/5xx. Checks open returns with a Royal Mail number (`return_carrier`, or the XF…GB shape) that are not delivered or stale. Stores `tracking_status`, `tracking_event_at`, `delivered_at`; unknown numbers show `tracking not found`; 30 days with no new event sets `tracking_stale_at` (stop, raise a carrier claim). A check that finds nothing new does not change `updated_at`, so DeviceIQ isn't sent unchanged rows. "Check now" in Settings. The return's detail panel shows the status.
- Tests: `tests/deviceiq.test.ts` (unit), `tests/deviceiq.itest.ts` (scratch DB).

## Claim wait: "claim if not redelivered within N hours" (2 Dec 2026)
**Migration:** `db/migrations/0037_claim_wait.sql` (adds `carrier_cases.claim_from`; additive, safe to re-run). Run it before deploying this change.
- A carrier reply like Royal Mail's "delivered to an incorrect address… asked the delivery office to retrieve and redeliver… if this hasn't been delivered correctly within 72 hours, submit a claim" is read as **claim_if_not_delivered**, not "submit a claim now". The parcel stays *Waiting for carrier* until `claim_from` (72 hours → 3 working days, end of day), with next step "if not delivered by <date>, submit the loss claim". The customer case gets a matching update.
- The 15-minute cron (`claimWaitsOver`) moves it to *Claim to submit* once that date passes; this is logged as a status change, so the "Lodge claim" KPI clock starts then. If the parcel turns up first, close the case (or any later carrier decision clears the wait).

## Carrier claims from wait to outcome (2026-12-09, no migration)
- **Countdown:** a parcel waiting for redelivery (`claim_from` set by a *claim if not redelivered* reply) shows *Claim in 2d 5h* on the carrier desk and the parcel page, red when due. The 15-minute job then moves it to *Claim to submit* (the *Lodge claim* KPI starts).
- **Claim box** on the parcel page, by status: waiting for redelivery (countdown; *No claim needed* if it turns up) → *Claim to submit* (lodge on the portal, type the claim reference and amount, **Claim lodged**) → *Claim submitted* (reference, amount, decision due; **Chase the claim** once overdue) → **Record outcome**: Paid in full / Part paid / Rejected / No claim needed. `POST /api/carrier/cases/:id/outcome {outcome, amount?, note?}` closes the parcel and logs `carrier_messages.kind = 'claim_outcome'`. Decisions in carrier emails are still read automatically.
- Code: `onOutcome` in `src/carrier/engine.ts`, chase clock in `src/carrier/kpis.ts`, `claimBox` in `public/static/carrier.js`.

