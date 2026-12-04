import { inboxScopeSql, parseScope } from '../inbox/scope'
import { Hono } from 'hono'
import { getDb, type Bindings } from '../db'
import { requireManager, type Vars } from '../auth'
import { TONES, TONE_META } from '../tone'
import { hasStaffSendCols } from '../approval'
import { mergeCases } from '../caseOps'
import { getOverview } from '../overview'
import { addCaseFile, listCaseFiles, hasDraftFiles, MIGRATION_0024 } from '../draftFiles'
import { nextCaseRef } from '../sync'
import { serverChecks, MODEL } from '../ai'

export const casesApi = new Hono<{ Bindings: Bindings; Variables: Vars }>()

// Until migration 0008 (archived_at) is applied in production, fall back to non-archive SQL.
let archiveColsKnown: boolean | null = null
async function hasArchiveCols(sql: ReturnType<typeof getDb>) {
  if (archiveColsKnown !== null) return archiveColsKnown
  const [r] = await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'cases' AND column_name = 'archived_at'`
  archiveColsKnown = !!r
  return archiveColsKnown
}
let mailboxColKnown: boolean | null = null
// Shopify columns (migration 0029). Checked alongside the mailbox column (every case query already awaits that check);
// only a positive answer is cached so applying 0029 takes effect without a redeploy.
let shopifyColsKnown = false
async function hasMailboxCol(sql: ReturnType<typeof getDb>) {
  if (!shopifyColsKnown) {
    const [s] = await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'cases' AND column_name = 'shopify_order'`
    shopifyColsKnown = !!s
  }
  if (mailboxColKnown !== null) return mailboxColKnown
  const [r] = await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'cases' AND column_name = 'mailbox_id'`
  mailboxColKnown = !!r
  return mailboxColKnown
}
// Mailbox label/email per case (migration 0013). Without the column, both are NULL.
const MAILBOX_EXPR = `cases.mailbox_id, (SELECT g.label FROM gmail_connection g WHERE g.id = cases.mailbox_id) AS mailbox_label, (SELECT g.email_address FROM gmail_connection g WHERE g.id = cases.mailbox_id) AS mailbox_email,`
const MAILBOX_NULL = `NULL::int AS mailbox_id, NULL::text AS mailbox_label, NULL::text AS mailbox_email,`
const SHOPIFY_EXPR = `cases.channel, cases.shopify_order_gid, cases.shopify_order, cases.shopify_synced_at, to_jsonb(cases)->>'ebay_conversation_id' AS ebay_conversation_id, to_jsonb(cases)->>'ebay_buyer' AS ebay_buyer,`
const SHOPIFY_NULL = `'amazon'::text AS channel, NULL::text AS shopify_order_gid, NULL::jsonb AS shopify_order, NULL::timestamptz AS shopify_synced_at, NULL::text AS ebay_conversation_id, NULL::text AS ebay_buyer,`
const mailboxExpr = (has: boolean, expr: string) => expr.replace(/__MAILBOX__/g, has ? MAILBOX_EXPR : MAILBOX_NULL).replace(/__SHOPIFY__/g, shopifyColsKnown ? SHOPIFY_EXPR : SHOPIFY_NULL)
let spapiColsKnown: boolean | null = null
async function hasSpapiCols(sql: ReturnType<typeof getDb>) {
  if (spapiColsKnown !== null) return spapiColsKnown
  const [r] = await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'cases' AND column_name = 'spapi_synced_at'`
  spapiColsKnown = !!r
  return spapiColsKnown
}
const spapiExpr = (has: boolean, expr: string) => (has ? expr : expr.replace(/cases\.delivery_date_source, cases\.spapi_synced_at,/g, 'NULL::text AS delivery_date_source, NULL::timestamptz AS spapi_synced_at,').replace(/(?<!cases\.)\bdelivery_date_source, spapi_synced_at,/g, 'NULL::text AS delivery_date_source, NULL::timestamptz AS spapi_synced_at,'))
// Carrier desk (migration 0015): the parcel's status for the inbox chip. Before the migration both are NULL.
let carrierColsKnown: boolean | null = null
async function hasCarrierCols(sql: ReturnType<typeof getDb>) {
  if (carrierColsKnown !== null) return carrierColsKnown
  const [r] = await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'carrier_cases' AND column_name = 'customer_update_due'`
  carrierColsKnown = !!r
  return carrierColsKnown
}
const CARRIER_EXPR = `cases.carrier_issue,
  (SELECT CASE WHEN cc.status IN ('awaiting_carrier','claim_submitted','escalated') AND cc.sla_due_at < now() THEN 'sla_breach' ELSE cc.status END
     FROM carrier_cases cc WHERE cc.case_id = cases.id ORDER BY (cc.status IN ('paid','partially_paid','rejected','closed')), cc.updated_at DESC LIMIT 1) AS carrier_status,
  EXISTS (SELECT 1 FROM carrier_cases cc WHERE cc.case_id = cases.id AND cc.customer_update_due) AS carrier_update_due,`
const CARRIER_NULL = `NULL::text AS carrier_issue, NULL::text AS carrier_status, FALSE AS carrier_update_due,`
const archExpr = (has: boolean, expr: string) => (has ? expr : expr.replace(/cases\.archived_at IS NULL/g, 'TRUE').replace(/cases\.archived_at IS NOT NULL/g, 'FALSE').replace(/cases\.archived_at,/g, 'NULL::timestamptz AS archived_at,'))

// Columns returned to the agent UI. PII columns (last name, email, phone,
// address) are returned here because agents need them, but they are NEVER
// included in anything sent to OpenAI (see the draft generation step).
// 24h customer-reply clock. It stops once we have replied (any outbound message, incl. Seller Central copies, at or after
// the latest customer message) and restarts when the customer writes again. Without this, answered cases stayed "overdue".
const REPLY_DEADLINE = `(CASE WHEN NOT EXISTS (SELECT 1 FROM messages rm WHERE rm.case_id = cases.id AND rm.direction = 'outbound'
    AND rm.kind IS DISTINCT FROM 'event' AND rm.sent_at >= cases.last_customer_message_at)
  THEN cases.last_customer_message_at + INTERVAL '24 hours' END)`
const CASE_COLUMNS = `
  id, case_ref, subject, status,
  customer_first_name, customer_last_name, customer_email, customer_phone, customer_address,
  order_id, device_model, delivery_date, refund_issued, a_to_z_open, in_stock,
  approved_repair_price, repair_quote_accepted, tracking_number, carrier,
  chargeback_open, battery_flag, tone, assigned_to, internal_notes, source, archived_at, delivery_date_source, spapi_synced_at,
  gmail_thread_id, customer_reply_to,
  __MAILBOX__
  __SHOPIFY__
  last_customer_message_at,
  ${REPLY_DEADLINE} AS reply_deadline,
  created_at, updated_at
`
// Same columns, qualified for joins
const CASE_COLUMNS_Q = `
  cases.id, cases.case_ref, cases.subject, cases.status,
  cases.customer_first_name, cases.customer_last_name, cases.customer_email, cases.customer_phone, cases.customer_address,
  cases.order_id, cases.device_model, cases.delivery_date, cases.refund_issued, cases.a_to_z_open, cases.in_stock,
  cases.approved_repair_price, cases.repair_quote_accepted, cases.tracking_number, cases.carrier,
  cases.chargeback_open, cases.battery_flag, cases.tone, cases.assigned_to, cases.internal_notes, cases.source, cases.archived_at, cases.delivery_date_source, cases.spapi_synced_at,
  cases.gmail_thread_id, cases.customer_reply_to,
  __MAILBOX__
  __SHOPIFY__
  cases.last_customer_message_at,
  ${REPLY_DEADLINE} AS reply_deadline,
  cases.created_at, cases.updated_at
`
// Effective deadline: the 24h customer-reply deadline (only when a real customer message exists on the case)
// or the earliest open Amazon event deadline, whichever is sooner.
// "Update customer" has its own clock: 24 h after the status was set (status_changed_at, migration 0018).
let statusChangedKnown: boolean | null = null
async function hasStatusChangedCol(sql: ReturnType<typeof getDb>) {
  if (statusChangedKnown !== null) return statusChangedKnown
  const [r] = await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'cases' AND column_name = 'status_changed_at'`
  statusChangedKnown = !!r
  return statusChangedKnown
}
const deadlineExpr = (hasSc: boolean) => `LEAST(
  CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.case_id = cases.id AND m.direction = 'inbound' AND m.kind IS DISTINCT FROM 'event')
       THEN ${REPLY_DEADLINE} END,
  ${hasSc ? `CASE WHEN cases.status = 'update_customer' THEN COALESCE(cases.status_changed_at, cases.updated_at) + INTERVAL '24 hours' END,` : ''}
  (SELECT MIN(e.deadline_at) FROM amazon_events e WHERE e.case_id = cases.id AND e.status IN ('open','info_requested')))`
// Stamp the status clock whenever status changes (single edit, bulk, resolve). No-op before 0018.
const stampStatus = (hasSc: boolean) => (hasSc ? `, status_changed_at = now()` : '')
// Open Amazon events per case (for tabs + queue badges)
const EVENT_FLAGS = `
  (SELECT COUNT(*) FROM amazon_events e WHERE e.case_id = cases.id AND e.kind LIKE 'atoz%' AND e.status NOT IN ('won','lost','closed'))::int AS open_atoz,
  (SELECT COUNT(*) FROM amazon_events e WHERE e.case_id = cases.id AND e.kind = 'return_request' AND e.status NOT IN ('refunded','closed'))::int AS open_returns,
  (SELECT COUNT(*) FROM amazon_events e WHERE e.case_id = cases.id AND e.kind = 'chargeback' AND e.status NOT IN ('won','lost','closed'))::int AS open_chargebacks,
  (SELECT MIN(e.deadline_at) FROM amazon_events e WHERE e.case_id = cases.id AND e.deadline_at IS NOT NULL AND e.status IN ('open','info_requested'))::timestamptz AS event_deadline
`

// GET /api/cases?status=open|awaiting_customer|update_customer|resolved|all|archived|staff_sent (manager)  (default "active" = open, i.e. everything not resolved)
// Folders: Open (= every unresolved case, incl. awaiting/update) · Awaiting customer · Update customer · Resolved · Archive
casesApi.get('/', async (c) => {
  const sql = getDb(c.env)
  const status = c.req.query('status') ?? 'active'
  // scope=inbox (default): only conversations with a customer message and no open A-to-z/chargeback. scope=everything: all cases (search).
  const SCOPE = parseScope(c.req.query('scope')) === 'inbox' && status !== 'archived' ? `AND ${inboxScopeSql('cases')}` : ''
  if (status === 'staff_sent' && c.get('user').role !== 'manager') return c.json({ error: 'Managers only' }, 403)
  try {
    // Queue order (agreed with Saigates): overdue first, then Red (angry) / Purple (dispute), then everyone else by deadline.
    // "Deadline" is the earlier of the 24h customer-reply deadline and any open Amazon event deadline.
    const has = await hasArchiveCols(sql)
    const carrierCols = await hasCarrierCols(sql)
    const DEADLINE_EXPR = deadlineExpr(await hasStatusChangedCol(sql))
    // "Sent by staff without manager approval" (migration 0020). Before the migration nothing can be in it, so the folder is simply empty.
    const hasStaff = await hasStaffSendCols(sql)
    const STAFF_AT = hasStaff ? `(SELECT MAX(d.sent_recorded_at) FROM drafts d WHERE d.case_id = cases.id AND d.sent_without_manager_approval)` : `NULL::timestamptz`
    const STAFF_BY = hasStaff ? `(SELECT su.name FROM drafts d JOIN users su ON su.id = d.sent_recorded_by WHERE d.case_id = cases.id AND d.sent_without_manager_approval ORDER BY d.sent_recorded_at DESC LIMIT 1)` : `NULL::text`
    const rows = await sql.unsafe(
      mailboxExpr(await hasMailboxCol(sql), spapiExpr(await hasSpapiCols(sql), archExpr(has, `SELECT ${CASE_COLUMNS_Q}, u.name AS assigned_to_name, ${EVENT_FLAGS},
              (SELECT COUNT(*) FROM messages m WHERE m.case_id = cases.id AND m.kind <> 'event')::int AS message_count,
              (SELECT LEFT(regexp_replace(m.body, '\\s+', ' ', 'g'), 160) FROM messages m WHERE m.case_id = cases.id AND m.kind <> 'event' ORDER BY m.sent_at DESC LIMIT 1) AS last_preview,
              (SELECT m.direction FROM messages m WHERE m.case_id = cases.id AND m.kind <> 'event' ORDER BY m.sent_at DESC LIMIT 1) AS last_direction,
              (SELECT status FROM drafts d WHERE d.case_id = cases.id AND d.status <> 'discarded' ORDER BY created_at DESC LIMIT 1) AS latest_draft_status,
              (SELECT needs_manager FROM drafts d WHERE d.case_id = cases.id AND d.status <> 'discarded' ORDER BY created_at DESC LIMIT 1) AS latest_draft_needs_manager,
              ${carrierCols ? CARRIER_EXPR : CARRIER_NULL}
              ${STAFF_AT} AS staff_sent_at, ${STAFF_BY} AS staff_sent_by_name,
              ${DEADLINE_EXPR} AS effective_deadline
       FROM cases LEFT JOIN users u ON u.id = cases.assigned_to
       WHERE CASE WHEN $1 = 'archived' THEN cases.archived_at IS NOT NULL
                  WHEN $1 = 'staff_sent' THEN ${STAFF_AT} IS NOT NULL
                  WHEN $1 = 'all' THEN cases.archived_at IS NULL
                  WHEN $1 = 'active' THEN cases.status <> 'resolved' AND cases.archived_at IS NULL
                  WHEN $1 = 'open' THEN cases.status IN ('open','update_customer') AND cases.archived_at IS NULL  -- Needs reply
                  ELSE cases.status = $1 AND cases.archived_at IS NULL END
         ${SCOPE}
       ORDER BY
         CASE WHEN $1 = 'staff_sent' THEN ${STAFF_AT} END DESC NULLS LAST,  -- review folder: newest staff send first
         CASE WHEN cases.status = 'resolved' THEN 1 ELSE 0 END,  -- in "All", resolved cases sink to the bottom
         CASE WHEN cases.status <> 'resolved' AND ${DEADLINE_EXPR} < now() THEN 0 ELSE 1 END,
         CASE WHEN cases.tone IN ('angry','dispute') THEN 0 ELSE 1 END,
         ${DEADLINE_EXPR} ASC NULLS LAST`))),
      [status]
    )
    return c.json({ cases: rows, now: new Date().toISOString() })
  } finally {
    await sql.end()
  }
})


// POST /api/cases/bulk  { ids:number[], action:'resolve'|'status'|'assign'|'tone'|'archive', value? }
// → { done:number[], skipped:[{id, case_ref, reason}] }
// Bulk RESOLVE skips: open A-to-Z, open chargeback, battery_flag, or a draft awaiting manager approval.
// There is deliberately NO bulk send: email leaves only via POST /api/drafts/:id/send and its gates.
const BULK_ACTIONS = ['resolve', 'status', 'assign', 'tone', 'archive'] as const
casesApi.post('/bulk', async (c) => {
  const user = c.get('user')
  const body = (await c.req.json().catch(() => ({}))) as { ids?: unknown; action?: string; value?: unknown }
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : []
  const action = body.action as (typeof BULK_ACTIONS)[number]
  if (!ids.length) return c.json({ error: 'No cases selected' }, 400)
  if (ids.length > 200) return c.json({ error: 'Select at most 200 cases at a time' }, 400)
  if (!BULK_ACTIONS.includes(action)) return c.json({ error: 'Unknown action' }, 400)
  if (action === 'archive' && user.role !== 'manager') return c.json({ error: 'Only a manager can archive cases' }, 403)

  let value: unknown = null
  if (action === 'status') {
    const r = coerce('status', body.value)
    if (!r.ok || r.value === 'resolved') return c.json({ error: 'Status must be open, awaiting_customer or update_customer (use Mark resolved for resolved)' }, 422)
    value = r.value
  } else if (action === 'assign') {
    if (body.value !== null && body.value !== '' && body.value !== undefined) {
      const r = coerce('user', body.value)
      if (!r.ok) return c.json({ error: r.error }, 422)
      value = r.value
    }
  } else if (action === 'tone') {
    const r = coerce('tone', body.value)
    if (!r.ok) return c.json({ error: r.error }, 422)
    value = r.value
  }

  const sql = getDb(c.env)
  try {
    const list = ids.join(',')
    const rows = await sql<any[]>`
      SELECT c.id, c.case_ref, c.battery_flag, c.archived_at,
        EXISTS (SELECT 1 FROM amazon_events e WHERE e.case_id = c.id AND e.kind LIKE 'atoz%' AND e.status NOT IN ('won','lost','closed')) AS open_atoz,
        EXISTS (SELECT 1 FROM amazon_events e WHERE e.case_id = c.id AND e.kind = 'chargeback' AND e.status NOT IN ('won','lost','closed')) AS open_chargeback,
        EXISTS (SELECT 1 FROM drafts d WHERE d.case_id = c.id AND ((d.status = 'draft' AND d.needs_manager = TRUE) OR d.status = 'pending_approval')) AS manager_draft
      FROM cases c WHERE c.id = ANY(string_to_array(${list}, ',')::int[])`
    const found = new Map(rows.map((r) => [r.id, r]))
    const done: number[] = []
    const skipped: { id: number; case_ref: string | null; reason: string }[] = []
    const todo: number[] = []
    for (const id of ids) {
      const r = found.get(id)
      if (!r) { skipped.push({ id, case_ref: null, reason: 'not found' }); continue }
      if (action === 'resolve') {
        const why: string[] = []
        if (r.open_atoz) why.push('open A-to-Z claim')
        if (r.open_chargeback) why.push('open chargeback')
        if (r.battery_flag) why.push('battery/heat flag')
        if (r.manager_draft) why.push('draft awaiting manager')
        if (why.length) { skipped.push({ id, case_ref: r.case_ref, reason: why.join(', ') }); continue }
      }
      if (action === 'archive' && r.archived_at) { skipped.push({ id, case_ref: r.case_ref, reason: 'already archived' }); continue }
      todo.push(id)
    }
    if (todo.length) {
      const tl = todo.join(',')
      const hasSc = await hasStatusChangedCol(sql)
      await sql.begin(async (tx) => {
        if (action === 'resolve') await tx.unsafe(`UPDATE cases SET status = 'resolved', updated_at = now()${stampStatus(hasSc)} WHERE id = ANY(string_to_array($1, ',')::int[])`, [tl])
        else if (action === 'status') await tx.unsafe(`UPDATE cases SET status = $2, updated_at = now()${stampStatus(hasSc)} WHERE id = ANY(string_to_array($1, ',')::int[])`, [tl, value as string])
        else if (action === 'assign') await tx`UPDATE cases SET assigned_to = ${value as number | null} WHERE id = ANY(string_to_array(${tl}, ',')::int[])`
        else if (action === 'tone') {
          await tx`UPDATE cases SET tone = ${value as string} WHERE id = ANY(string_to_array(${tl}, ',')::int[])`
          await tx`UPDATE messages SET tone = ${value as string}, tone_source = 'staff'
                   WHERE id IN (SELECT DISTINCT ON (case_id) id FROM messages WHERE case_id = ANY(string_to_array(${tl}, ',')::int[]) AND direction = 'inbound' AND kind <> 'event' ORDER BY case_id, sent_at DESC)`
        } else if (action === 'archive') await tx`UPDATE cases SET archived_at = now(), archived_by = ${user.id} WHERE id = ANY(string_to_array(${tl}, ',')::int[])`
      })
      done.push(...todo)
    }
    return c.json({ done, skipped, action, value })
  } finally {
    await sql.end()
  }
})

// POST /api/cases/merge { into:number, ids:number[] } — manual merge of duplicate cases (e.g. the same email that reached
// two mailboxes). Everything moves to `into`; the others are archived with a note. Different orders are refused;
// different customers need a manager. See caseOps.mergeCases.
casesApi.post('/merge', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { into?: unknown; ids?: unknown }
  const into = Number(b.into)
  const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []
  if (!Number.isInteger(into) || into <= 0) return c.json({ error: 'Choose the case to keep' }, 400)
  const sql = getDb(c.env)
  try {
    const r = await mergeCases(sql, into, ids, c.get('user') as any)
    if (!r.ok) return c.json({ error: r.error }, r.status as any)
    return c.json(r)
  } finally {
    await sql.end()
  }
})

// GET /api/cases/:id  -> case + thread + drafts
casesApi.get('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id)) return c.json({ error: 'Invalid id' }, 400)
  const sql = getDb(c.env)
  try {
    const [kase] = await sql.unsafe(
      mailboxExpr(await hasMailboxCol(sql), spapiExpr(await hasSpapiCols(sql), archExpr(await hasArchiveCols(sql), `SELECT ${CASE_COLUMNS_Q}, u.name AS assigned_to_name, ${EVENT_FLAGS} FROM cases LEFT JOIN users u ON u.id = cases.assigned_to WHERE cases.id = $1`))),
      [id]
    )
    if (!kase) return c.json({ error: 'Case not found' }, 404)
    const messages = await sql`SELECT id, direction, sender, body, sent_at, kind, event_id, tone, tone_source FROM messages WHERE case_id = ${id} ORDER BY sent_at ASC`
    const events = await sql`
      SELECT e.*, ru.name AS responded_by_name FROM amazon_events e LEFT JOIN users ru ON ru.id = e.responded_by
      WHERE e.case_id = ${id} ORDER BY e.received_at ASC`
    const staff = await sql`SELECT id, name, role FROM users WHERE is_active = TRUE ORDER BY name`
    const attachments = await sql`SELECT id, message_id, filename, mime_type, size_bytes, inline, source, amazon_allowed, created_at FROM attachments WHERE case_id = ${id} ORDER BY id`.catch(() => [] as any[])
    const drafts = await sql`
      SELECT d.*, cu.name AS created_by_name, eu.name AS edited_by_name, au.name AS approved_by_name, su.name AS sent_recorded_by_name
      FROM drafts d
      LEFT JOIN users cu ON cu.id = d.created_by
      LEFT JOIN users eu ON eu.id = d.edited_by
      LEFT JOIN users au ON au.id = d.approved_by
      LEFT JOIN users su ON su.id = d.sent_recorded_by
      WHERE d.case_id = ${id} ORDER BY d.created_at DESC`
    const pending_files = await listCaseFiles(sql, id).catch(() => [] as any[])
    return c.json({ case: kase, messages, events, drafts, staff, attachments, pending_files, tone_meta: TONE_META, now: new Date().toISOString() })
  } finally {
    await sql.end()
  }
})

// Fields an agent may edit, with simple type coercion/validation.
const EDITABLE = {
  status: 'status',
  order_id: 'text',
  device_model: 'text',
  delivery_date: 'date',
  refund_issued: 'bool',
  a_to_z_open: 'bool',
  in_stock: 'bool',
  approved_repair_price: 'money',
  repair_quote_accepted: 'bool',
  tracking_number: 'text',
  carrier: 'text',
  // Ticket fields
  assigned_to: 'user',
  internal_notes: 'notes', // never sent to the customer or to OpenAI
  tone: 'tone', // staff override of the AI label
  chargeback_open: 'bool',
  battery_flag: 'bool',
  // Delivery address for carrier investigations. PII: shown to staff and sent to the CARRIER only, never to OpenAI
  // (ai.ts redacts it from every payload).
  customer_address: 'address',
} as const

function coerce(kind: string, v: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  if (v === '' || v === null || v === undefined) return { ok: true, value: null }
  switch (kind) {
    case 'text':
      return { ok: true, value: String(v).trim().slice(0, 200) }
    case 'status':
      return ['open', 'awaiting_customer', 'update_customer', 'resolved'].includes(String(v))
        ? { ok: true, value: v }
        : { ok: false, error: 'Invalid status' }
    case 'bool':
      if (typeof v === 'boolean') return { ok: true, value: v }
      if (v === 'true' || v === 'yes') return { ok: true, value: true }
      if (v === 'false' || v === 'no') return { ok: true, value: false }
      return { ok: false, error: 'Expected yes/no' }
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? { ok: true, value: v } : { ok: false, error: 'Expected YYYY-MM-DD' }
    case 'money': {
      const n = Number(v)
      return Number.isFinite(n) && n >= 0 ? { ok: true, value: n.toFixed(2) } : { ok: false, error: 'Expected a positive amount' }
    }
    case 'user': {
      const n = Number(v)
      return Number.isInteger(n) && n > 0 ? { ok: true, value: n } : { ok: false, error: 'Expected a staff id' }
    }
    case 'notes':
      return { ok: true, value: String(v).slice(0, 5000) }
    case 'address':
      return { ok: true, value: String(v).replace(/\s*\n\s*/g, ', ').trim().slice(0, 300) }
    case 'tone':
      return (TONES as readonly string[]).includes(String(v)) ? { ok: true, value: v } : { ok: false, error: 'Invalid tone' }
  }
  return { ok: false, error: 'Unknown field' }
}

// PATCH /api/cases/:id  -> update agent fields
casesApi.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id)) return c.json({ error: 'Invalid id' }, 400)
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400)

  const updates: Record<string, unknown> = {}
  const errors: Record<string, string> = {}
  for (const [key, kind] of Object.entries(EDITABLE)) {
    if (!(key in body)) continue
    const r = coerce(kind, body[key])
    if (r.ok) updates[key] = r.value
    else errors[key] = r.error
  }
  if (Object.keys(errors).length) return c.json({ error: 'Validation failed', fields: errors }, 422)
  if (!Object.keys(updates).length) return c.json({ error: 'No editable fields supplied' }, 400)

  const sql = getDb(c.env)
  try {
    const hasSp = await hasSpapiCols(sql)
    if ('delivery_date' in updates && hasSp) updates.delivery_date_source = updates.delivery_date ? 'staff' : null
    const cols = Object.keys(updates)
    const has = await hasArchiveCols(sql)
    const stamp = 'status' in updates ? stampStatus(await hasStatusChangedCol(sql)) : ''
    const [row] = await sql.unsafe(
      `UPDATE cases SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now()${stamp}
       WHERE id = $1 RETURNING ${mailboxExpr(await hasMailboxCol(sql), spapiExpr(hasSp, has ? CASE_COLUMNS : CASE_COLUMNS.replace('archived_at,', 'NULL::timestamptz AS archived_at,')))}`,
      [id, ...cols.map((k) => updates[k])] as any[]
    )
    if (!row) return c.json({ error: 'Case not found' }, 404)
    if ('tone' in updates) {
      // Staff override: record it on the latest customer message so the AI label never re-overrides it
      await sql`UPDATE messages SET tone = ${updates.tone as string}, tone_source = 'staff'
                WHERE id = (SELECT id FROM messages WHERE case_id = ${id} AND direction = 'inbound' AND kind <> 'event' ORDER BY sent_at DESC LIMIT 1)`
    }
    const [full] = await sql.unsafe(
      mailboxExpr(await hasMailboxCol(sql), spapiExpr(await hasSpapiCols(sql), archExpr(has, `SELECT ${CASE_COLUMNS_Q}, u.name AS assigned_to_name, ${EVENT_FLAGS} FROM cases LEFT JOIN users u ON u.id = cases.assigned_to WHERE cases.id = $1`))),
      [id]
    )
    return c.json({ case: full ?? row })
  } finally {
    await sql.end()
  }
})

// POST /api/cases/:id/archive  (manager) -> soft-archive; nothing is ever deleted
casesApi.post('/:id/archive', requireManager, async (c) => {
  const id = Number(c.req.param('id'))
  const sql = getDb(c.env)
  try {
    if (!(await hasArchiveCols(sql))) return c.json({ error: 'Archiving needs migration 0008b (archived_at column) to be run in Supabase first.' }, 503)
    const [row] = await sql`UPDATE cases SET archived_at = now(), archived_by = ${c.get('user').id} WHERE id = ${id} AND archived_at IS NULL RETURNING id`
    if (!row) return c.json({ error: 'Case not found or already archived' }, 404)
    return c.json({ ok: true })
  } finally {
    await sql.end()
  }
})
// POST /api/cases/:id/unarchive  (manager)
casesApi.post('/:id/unarchive', requireManager, async (c) => {
  const id = Number(c.req.param('id'))
  const sql = getDb(c.env)
  try {
    const [row] = await sql`UPDATE cases SET archived_at = NULL, archived_by = NULL WHERE id = ${id} RETURNING id`
    if (!row) return c.json({ error: 'Case not found' }, 404)
    return c.json({ ok: true })
  } finally {
    await sql.end()
  }
})

// ───────── Files attached to the reply (kept on the server until sent; migration 0024) ─────────
casesApi.get('/:id/files', async (c) => {
  const sql = getDb(c.env)
  try { return c.json({ files: await listCaseFiles(sql, Number(c.req.param('id'))).catch(() => []), ready: await hasDraftFiles(sql).catch(() => false) }) }
  finally { await sql.end() }
})

casesApi.post('/:id/files', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id)) return c.json({ error: 'Invalid id' }, 400)
  const sql = getDb(c.env)
  try {
    const [k] = await sql`SELECT id FROM cases WHERE id = ${id}`
    if (!k) return c.json({ error: 'Case not found' }, 404)
    const r = await addCaseFile(sql, id, c.get('user').id, await c.req.json().catch(() => ({})))
    if (!r.ok) return c.json({ error: r.error, migration: r.status === 503 ? MIGRATION_0024 : undefined }, r.status as any)
    return c.json({ ok: true, id: r.id, draft_id: r.draft_id, files: await listCaseFiles(sql, id) }, 201)
  } finally { await sql.end() }
})

casesApi.delete('/:id/files/:fid', async (c) => {
  const id = Number(c.req.param('id')), fid = Number(c.req.param('fid'))
  const sql = getDb(c.env)
  try {
    if (!(await hasDraftFiles(sql))) return c.json({ error: 'Not found' }, 404)
    await sql`DELETE FROM draft_files WHERE id = ${fid} AND case_id = ${id}`
    return c.json({ ok: true, files: await listCaseFiles(sql, id) })
  } finally { await sql.end() }
})

// ───────── New ticket: a manager starts an email to any address (not from Amazon) ─────────
// The first send starts a new Gmail thread from the Amazon reply mailbox; replies to it are not synced (sync is Amazon-only).
casesApi.post('/new', requireManager, async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { to?: string; first_name?: string; subject?: string; body?: string }
  const to = String(b.to ?? '').trim().toLowerCase()
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/.test(to)) return c.json({ error: 'Enter a valid email address' }, 400)
  const first = String(b.first_name ?? '').trim().slice(0, 80) || 'Customer'
  const subject = String(b.subject ?? '').trim().slice(0, 200) || 'Message from Customer Support'
  const text = String(b.body ?? '').trim().slice(0, 20000) || `Dear ${first},\n\n\n\nKind regards,\nCustomer Support Team`
  const user = c.get('user')
  const sql = getDb(c.env)
  try {
    const ref = await nextCaseRef(sql)
    const [k] = await sql`INSERT INTO cases (case_ref, subject, status, customer_first_name, customer_email, customer_reply_to, source, last_customer_message_at)
                          VALUES (${ref}, ${subject}, 'open', ${first}, ${to}, ${to}, 'manual', now()) RETURNING *`
    const findings = serverChecks(text, k as any)
    const fail = findings.some((f) => f.severity === 'fail')
    const [d] = await sql`INSERT INTO drafts (case_id, tree, draft_text, original_text, staff_notes, check_result, check_findings, server_findings, needs_manager, needs_manager_reason, urgency, model, created_by, mode)
                          VALUES (${k.id}, 'manual', ${text}, ${text}, '', ${fail ? 'FAIL' : 'PASS'}, ${sql.json([])}, ${sql.json(findings as any)}, FALSE, '', 'normal', 'manual', ${user.id}, 'customer') RETURNING id`
    await sql`INSERT INTO messages (case_id, direction, sender, body, kind, sent_at) VALUES (${k.id}, 'inbound', 'ReplyIQ', ${`New ticket to ${to} opened by ${user.name}.`}, 'event', now())`
    return c.json({ case: { id: k.id, case_ref: k.case_ref }, draft_id: d.id }, 201)
  } finally { await sql.end() }
})

// ───────── AI Overview (case page, generated only when staff open it; cached until a new message arrives) ─────────
casesApi.post('/:id/overview', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id)) return c.json({ error: 'Invalid id' }, 400)
  const refresh = !!((await c.req.json().catch(() => ({}))) as { refresh?: boolean }).refresh
  const sql = getDb(c.env)
  try {
    const o = await getOverview(c.env, sql, id, c.get('user').id, refresh)
    return o ? c.json({ overview: o }) : c.json({ error: 'Case not found' }, 404)
  } catch (e: any) { return c.json({ error: e.message }, 500) } finally { await sql.end() }
})
