// Return labels (migration 0031). Mounted at /api/return-labels (staff session) plus the public /label/:token image.
// Nothing here is sent to OpenAI.
import { Hono } from 'hono'
import { getDb, type Bindings } from '../db'
import { requireManager, type Vars } from '../auth'
import { listConnections, GmailQuotaError } from '../gmail'
import { cdConfigured, cdReturnServices, cdCreateReturn, cleanCustomerAddress, ClickDropError, CD_SERVICE_NAME, type CdEnv } from '../returns/clickDrop'
import { settleSentLabels, syncLabelMail, requestLabel, REQUEST_OVERDUE_MIN, COUNTDOWN_DAYS, COUNTDOWN_WHERE, countdown, recordTrackingCheck, markClosedOnAmazon, backfillUploaded, matchLabel, attachLabelToCase, markUploaded, trackingFromFilename, normaliseTracking, b64ToBytes, isPdf, isPng, DEFAULT_COST } from '../returns/labels'

export const returnLabelsApi = new Hono<{ Bindings: Bindings; Variables: Vars }>()
const SELLER_CENTRAL = 'https://sellercentral.amazon.co.uk'
const MAX_BYTES = 5 * 1024 * 1024
const ORDER = /^\d{3}-\d{7}-\d{7}$/
const missing = (e: any) => /relation "return_labels"/.test(String(e?.message))
const needMigration = (c: any) => c.json({ error: 'Run db/migrations/0031_return_labels.sql in Supabase first.' }, 503)

const COLS = `l.requested_at, (l.status = 'requested' AND l.requested_at < now() - make_interval(mins => ${REQUEST_OVERDUE_MIN})) AS overdue, l.id, l.return_id, l.order_id, l.tracking_number, l.carrier, l.cost, l.source, l.status, l.problem, l.created_at, l.matched_at,
  l.uploaded_at, l.uploaded_via, (l.pdf_bytes IS NOT NULL) AS has_pdf, (l.png_bytes IS NOT NULL) AS has_png, (l.qr_bytes IS NOT NULL) AS has_qr,
  CASE WHEN l.png_bytes IS NOT NULL AND l.token_expires_at > now() THEN l.public_token END AS public_token,
  r.status AS return_status, r.sku, k.case_ref, u.name AS uploaded_by_name,
  l.tracking_checked_at, l.tracking_note, l.first_scan_at, l.amazon_closed_at, l.amazon_closed_via`
const FROM = `FROM return_labels l LEFT JOIN returns r ON r.id = l.return_id LEFT JOIN cases k ON k.id = COALESCE(r.case_id, l.attach_case_id) LEFT JOIN users u ON u.id = l.uploaded_by`

// GET /api/return-labels?view=todo|uploaded|all
returnLabelsApi.get('/', async (c) => {
  const view = c.req.query('view') || 'todo'
  const where = view === 'countdown' ? COUNTDOWN_WHERE : view === 'uploaded' ? `l.status = 'uploaded' AND l.uploaded_at > now() - interval '30 days'`
    : view === 'all' ? `l.status <> 'void'` : `l.status IN ('requested','new','ready','unmatched')`
  const sql = getDb(c.env)
  try {
    await settleSentLabels(sql)
    const rows: any[] = await sql.unsafe(`SELECT ${COLS} ${FROM} WHERE ${where} ORDER BY ${view === 'countdown' ? 'l.uploaded_at' : 'l.created_at'} ASC LIMIT 300`)
    for (const r of rows) if (r.uploaded_at) Object.assign(r, { countdown: countdown(new Date(r.uploaded_at)) })
    return c.json({ rows, origin: new URL(c.req.url).origin, countdown_days: COUNTDOWN_DAYS })
  } catch (e) { if (missing(e)) return needMigration(c); throw e } finally { await sql.end() }
})

// GET /api/return-labels/summary → badge counts
returnLabelsApi.get('/summary', async (c) => {
  const sql = getDb(c.env)
  try {
    await settleSentLabels(sql)
    const [r] = await sql`SELECT COUNT(*) FILTER (WHERE status = 'requested')::int AS requested, COUNT(*) FILTER (WHERE status = 'new')::int AS new, COUNT(*) FILTER (WHERE status = 'ready')::int AS ready,
                                 COUNT(*) FILTER (WHERE status = 'unmatched')::int AS unmatched FROM return_labels`
    const open = await sql.unsafe(`SELECT l.uploaded_at FROM return_labels l LEFT JOIN returns r ON r.id = l.return_id WHERE ${COUNTDOWN_WHERE}`).catch(() => [] as any[])
    r.waiting_scan = open.length
    r.close_due = open.filter((x: any) => countdown(new Date(x.uploaded_at)).due).length
    return c.json(r)
  } catch (e) { if (missing(e)) return c.json({ requested: 0, new: 0, ready: 0, unmatched: 0, migration_needed: true }); throw e } finally { await sql.end() }
})

// POST /api/return-labels/request {order_id, replace?} — step 1 of the label run, before the label is made on the Royal Mail portal.
returnLabelsApi.post('/request', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any
  const order = String(b.order_id ?? '').trim()
  if (!ORDER.test(order)) return c.json({ error: 'Order number must look like 123-1234567-1234567' }, 422)
  const caseId = Number.isInteger(b.case_id) ? Number(b.case_id) : null
  const sql = getDb(c.env)
  try {
    if (caseId) {
      const [k] = await sql`SELECT order_id FROM cases WHERE id = ${caseId}`
      if (!k) return c.json({ error: 'Case not found' }, 404)
      if (k.order_id !== order) return c.json({ error: `This case is for order ${k.order_id ?? '(none)'}, not ${order}` }, 422)
    }
    return c.json(await requestLabel(sql, order, c.get('user').id, { replace: b.replace === true, caseId }), 201)
  }
  catch (e: any) { if (missing(e)) return needMigration(c); if (e?.status === 409) return c.json({ error: e.message, id: e.id, existing: e.existing, can_replace: true }, 409); throw e }
  finally { await sql.end() }
})

// GET /api/return-labels/clickdrop/status — is the Click & Drop key set, and does Royal Mail accept it? (lists services: free, makes nothing)
returnLabelsApi.get('/clickdrop/status', async (c) => {
  const env = c.env as CdEnv
  if (!cdConfigured(env)) return c.json({ configured: false })
  try {
    const services = await cdReturnServices(env)
    return c.json({ configured: true, ok: true, services, tracked_returns_48: services.some((s) => s.serviceName.toLowerCase() === CD_SERVICE_NAME.toLowerCase()) })
  } catch (e: any) { return c.json({ configured: true, ok: false, error: e?.message ?? 'Click & Drop did not answer' }) }
})

// POST /api/return-labels/clickdrop {order_id, first_name, last_name, address_line1, address_line2?, address_line3?, city, county?, postcode, case_id?, replace?}
// Makes the Tracked Returns 48 label with Click & Drop (no Royal Mail portal, no email wait), stores label + QR code, and fills
// Return tracking. Royal Mail charges only when the label is scanned. A second label for the same order needs replace: true.
returnLabelsApi.post('/clickdrop', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any
  const order = String(b.order_id ?? '').trim()
  if (!ORDER.test(order)) return c.json({ error: 'Order number must look like 123-1234567-1234567' }, 422)
  const cleaned = cleanCustomerAddress(b)
  if ('error' in cleaned) return c.json({ error: cleaned.error }, 422)
  const env = c.env as CdEnv
  if (!cdConfigured(env)) return c.json({ error: 'Click & Drop is not set up yet: add the CLICK_AND_DROP_API_KEY secret to the replyiq Worker in Cloudflare' }, 503)
  const caseId = Number.isInteger(b.case_id) ? Number(b.case_id) : null
  const userId = c.get('user').id
  const sql = getDb(c.env)
  try {
    if (caseId) {
      const [k] = await sql`SELECT order_id FROM cases WHERE id = ${caseId}`
      if (!k) return c.json({ error: 'Case not found' }, 404)
      if (k.order_id !== order) return c.json({ error: `This case is for order ${k.order_id ?? '(none)'}, not ${order}` }, 422)
    }
    // Refuse a second label before anything is made at Royal Mail; old labels are only voided once the new one exists.
    const live = await sql`SELECT status, tracking_number FROM return_labels WHERE order_id = ${order} AND status <> 'void' ORDER BY id DESC`
    if (live.length && b.replace !== true) {
      const l = live[0]
      return c.json({ error: l.status === 'requested' ? `A label for ${order} is already requested` : `Order ${order} already has label ${l.tracking_number} (${l.status === 'uploaded' ? 'saved on Amazon' : l.status})`, can_replace: true }, 409)
    }
    let made
    try { made = await cdCreateReturn(env, cleaned.address, order) }
    catch (e: any) { if (e instanceof ClickDropError) return c.json({ error: e.message }, e.status as any); throw e }
    const req = await requestLabel(sql, order, userId, { replace: b.replace === true, caseId })
    const pdf = made.label?.mime === 'application/pdf' ? Buffer.from(made.label.bytes) : null
    const png = made.label?.mime === 'image/png' ? Buffer.from(made.label.bytes) : null
    const [row] = await sql`INSERT INTO return_labels (order_id, tracking_number, source, status, pdf_bytes, png_bytes, qr_bytes, qr_mime, rm_item_id, created_by)
                            VALUES (${order}, ${made.tracking}, 'clickdrop', 'new', ${pdf}, ${png}, ${made.qr ? Buffer.from(made.qr.bytes) : null}, ${made.qr?.mime ?? null}, ${made.uniqueItemId}, ${userId})
                            RETURNING id`
    // A PNG label is matched now; a PDF label is matched by the Return labels screen once it has made the PNG Amazon needs.
    const match = png ? await matchLabel(sql, row.id, order, null) : null
    // (With a PDF label the request row stays until the match, which moves its time and any reply attachment onto the label.)
    return c.json({
      id: row.id, tracking: made.tracking, service: made.serviceCode, label: made.label?.mime ?? null, qr: Boolean(made.qr),
      status: match?.status ?? 'new', problem: match?.problem ?? null, warning: req.warning, replaced: req.replaced,
    }, 201)
  } catch (e) { if (missing(e)) return needMigration(c); throw e } finally { await sql.end() }
})

// GET /api/return-labels/:id/qr — the QR code a customer shows at a Post Office to have the label printed (staff only)
returnLabelsApi.get('/:id{[0-9]+}/qr', async (c) => {
  const sql = getDb(c.env)
  try {
    const [r] = await sql`SELECT tracking_number, order_id, qr_bytes, qr_mime FROM return_labels WHERE id = ${Number(c.req.param('id'))}`.catch(() => [] as any[])
    if (!r?.qr_bytes) return c.json({ error: 'No QR code stored for this label' }, 404)
    const ext = r.qr_mime === 'image/jpeg' ? 'jpg' : r.qr_mime === 'image/gif' ? 'gif' : 'png'
    return new Response(r.qr_bytes, { headers: { 'Content-Type': r.qr_mime || 'image/png', 'Content-Disposition': `inline; filename="Royal_Mail_return_QR_${r.tracking_number}.${ext}"`, 'Cache-Control': 'no-store' } })
  } finally { await sql.end() }
})

// GET /api/return-labels/for-case/:caseId — the label state for the case's order (the "Return label" button on a reply).
returnLabelsApi.get('/for-case/:caseId{[0-9]+}', async (c) => {
  const sql = getDb(c.env)
  try {
    const [k] = await sql`SELECT id, order_id FROM cases WHERE id = ${Number(c.req.param('caseId'))}`
    if (!k) return c.json({ error: 'Case not found' }, 404)
    if (!k.order_id || !ORDER.test(k.order_id)) return c.json({ order_id: k.order_id, labels: [], no_order: true })
    const labels = await sql.unsafe(`SELECT ${COLS}, l.attach_case_id, l.attached_at ${FROM} WHERE l.order_id = $1 AND l.status <> 'void' ORDER BY l.id DESC`, [k.order_id])
    return c.json({ order_id: k.order_id, labels })
  } catch (e) { if (missing(e)) return needMigration(c); throw e } finally { await sql.end() }
})

// POST /api/return-labels/:id/attach {case_id} — put an existing label's PDF on the case's reply.
returnLabelsApi.post('/:id{[0-9]+}/attach', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any
  if (!Number.isInteger(b.case_id)) return c.json({ error: 'case_id is required' }, 422)
  const sql = getDb(c.env)
  try {
    const [l] = await sql`SELECT l.order_id, k.order_id AS case_order FROM return_labels l, cases k WHERE l.id = ${Number(c.req.param('id'))} AND k.id = ${b.case_id} AND l.status NOT IN ('void','requested')`
    if (!l) return c.json({ error: 'Label or case not found' }, 404)
    if (l.order_id && l.case_order && l.order_id !== l.case_order) return c.json({ error: `That label is for order ${l.order_id}, this case is ${l.case_order}` }, 422)
    const r = await attachLabelToCase(sql, Number(c.req.param('id')), b.case_id, c.get('user').id)
    return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, 422)
  } finally { await sql.end() }
})

// POST /api/return-labels/:id/cancel — the label was not made after all (only an open request; anyone can cancel).
returnLabelsApi.post('/:id{[0-9]+}/cancel', async (c) => {
  const sql = getDb(c.env)
  try {
    const [r] = await sql`DELETE FROM return_labels WHERE id = ${Number(c.req.param('id'))} AND status = 'requested' RETURNING id`
    return r ? c.json({ ok: true }) : c.json({ error: 'Only a request still waiting for its label can be cancelled' }, 409)
  } finally { await sql.end() }
})

// POST /api/return-labels/check-mail — collect Royal Mail label emails now (part of the label run; there is no timed check).
returnLabelsApi.post('/check-mail', async (c) => {
  const sql = getDb(c.env)
  try {
    const out = { stored: 0, seen: 0, mailboxes: [] as { email: string; stored: number; error?: string }[] }
    for (const conn of (await listConnections(sql)).filter((x) => x.enabled)) {
      try {
        const r = await syncLabelMail(c.env, sql, conn, { lookbackDays: 3, max: 30 })
        out.stored += r.stored; out.seen += r.seen
        out.mailboxes.push({ email: conn.email_address, stored: r.stored, ...(r.skipped.length ? { error: r.skipped.join('; ') } : {}) })
      } catch (e: any) {
        if (e instanceof GmailQuotaError) return c.json({ error: e.message }, 429)
        out.mailboxes.push({ email: conn.email_address, stored: 0, error: String(e?.message ?? e).slice(0, 200) })
      }
    }
    const [w] = await sql`SELECT COUNT(*)::int AS n FROM return_labels WHERE status = 'requested'`
    return c.json({ ...out, waiting: w.n })
  } catch (e) { if (missing(e)) return needMigration(c); throw e } finally { await sql.end() }
})

// POST /api/return-labels/upload {filename, data (base64 PDF or PNG), tracking?, order_id?} — manual route (label not emailed).
returnLabelsApi.post('/upload', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any
  let bytes: Uint8Array
  try { bytes = b64ToBytes(b.data) } catch { return c.json({ error: 'The file could not be read' }, 422) }
  if (!bytes.length || bytes.length > MAX_BYTES) return c.json({ error: 'File must be under 5 MB' }, 422)
  const pdf = isPdf(bytes), png = isPng(bytes)
  if (!pdf && !png) return c.json({ error: 'Upload the Royal Mail label as a PDF or PNG' }, 422)
  const tracking = normaliseTracking(b.tracking) ?? trackingFromFilename(String(b.filename ?? '')) ?? normaliseTracking(String(b.filename ?? '').match(/[A-Z]{2}\d{9}GB/i)?.[0])
  if (!tracking) return c.json({ error: 'Type the tracking number (e.g. XF744948407GB): it is not in the file name' }, 422)
  const sql = getDb(c.env)
  try {
    const [dup] = await sql`SELECT id FROM return_labels WHERE tracking_number = ${tracking} AND status <> 'void'`
    if (dup) return c.json({ error: `Label ${tracking} is already in ReplyIQ`, id: dup.id }, 409)
    const [row] = await sql`INSERT INTO return_labels (tracking_number, source, pdf_bytes, png_bytes, created_by)
                            VALUES (${tracking}, 'upload', ${pdf ? Buffer.from(bytes) : null}, ${png ? Buffer.from(bytes) : null}, ${c.get('user').id}) RETURNING id`
    const order = String(b.order_id ?? '').trim()
    if (png && ORDER.test(order)) return c.json({ id: row.id, ...(await matchLabel(sql, row.id, order, null)) }, 201)
    return c.json({ id: row.id, status: 'new' }, 201)
  } catch (e) { if (missing(e)) return needMigration(c); throw e } finally { await sql.end() }
})

// GET /api/return-labels/:id/pdf | /png — the stored files (staff only)
for (const kind of ['pdf', 'png'] as const) {
  returnLabelsApi.get(`/:id{[0-9]+}/${kind}`, async (c) => {
    const sql = getDb(c.env)
    try {
      const [r] = await sql.unsafe(`SELECT tracking_number, order_id, ${kind}_bytes AS b FROM return_labels WHERE id = $1`, [Number(c.req.param('id'))])
      if (!r?.b) return c.json({ error: `No ${kind.toUpperCase()} stored for this label` }, 404)
      const name = `${r.order_id ? r.order_id + '_' : ''}${r.tracking_number}.${kind}`
      return new Response(r.b, { headers: { 'Content-Type': kind === 'pdf' ? 'application/pdf' : 'image/png', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'no-store' } })
    } finally { await sql.end() }
  })
}

// POST /api/return-labels/:id/match {order_id, png (base64, optional)} — the browser read the order number off the label.
returnLabelsApi.post('/:id{[0-9]+}/match', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any
  const order = String(b.order_id ?? '').trim()
  if (!ORDER.test(order)) return c.json({ error: 'Order number must look like 123-1234567-1234567' }, 422)
  let png: Uint8Array | null = null
  if (b.png) {
    try { png = b64ToBytes(b.png) } catch { return c.json({ error: 'Image could not be read' }, 422) }
    if (!isPng(png) || png.length > MAX_BYTES) return c.json({ error: 'Image must be a PNG under 5 MB' }, 422)
  }
  const sql = getDb(c.env)
  try {
    const [has] = await sql`SELECT (png_bytes IS NOT NULL) AS p FROM return_labels WHERE id = ${Number(c.req.param('id'))}`
    if (!has) return c.json({ error: 'Label not found' }, 404)
    if (!png && !has.p) return c.json({ error: 'Make the label image first (open Return labels so ReplyIQ can render it)' }, 422)
    return c.json(await matchLabel(sql, Number(c.req.param('id')), order, png))
  } catch (e) { if (missing(e)) return needMigration(c); throw e } finally { await sql.end() }
})

// POST /api/return-labels/:id/uploaded {via} — the label is saved on the Amazon return.
returnLabelsApi.post('/:id{[0-9]+}/uploaded', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any
  const sql = getDb(c.env)
  try {
    const ok = await markUploaded(sql, Number(c.req.param('id')), c.get('user').id, b.via === 'claude_browser' ? 'claude_browser' : 'staff')
    return ok ? c.json({ ok: true }) : c.json({ error: 'Only a matched label can be marked as uploaded' }, 409)
  } finally { await sql.end() }
})

// POST /api/return-labels/:id/tracking {result: 'moving'|'no_update', note?} — what the Royal Mail tracking page showed.
returnLabelsApi.post('/:id{[0-9]+}/tracking', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any
  if (!['moving', 'no_update'].includes(b.result)) return c.json({ error: "result must be 'moving' or 'no_update'" }, 422)
  const sql = getDb(c.env)
  try {
    const ok = await recordTrackingCheck(sql, Number(c.req.param('id')), c.get('user').id, b.result, b.note ? String(b.note).slice(0, 300) : null)
    return ok ? c.json({ ok: true }) : c.json({ error: 'Only a label saved on Amazon and not closed can be checked' }, 409)
  } finally { await sql.end() }
})

// POST /api/return-labels/:id/closed-on-amazon {via} — the return request was closed on Amazon (day 15+, no tracking update).
returnLabelsApi.post('/:id{[0-9]+}/closed-on-amazon', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any
  const sql = getDb(c.env)
  try {
    const r = await markClosedOnAmazon(sql, Number(c.req.param('id')), c.get('user').id, b.via === 'claude_browser' ? 'claude_browser' : 'staff')
    return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, 409)
  } finally { await sql.end() }
})

// POST /api/return-labels/backfill {order_id, tracking, uploaded_on: YYYY-MM-DD} (manager) — labels saved on Amazon before ReplyIQ kept them.
returnLabelsApi.post('/backfill', requireManager, async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any
  const order = String(b.order_id ?? '').trim(), tracking = normaliseTracking(b.tracking), on = String(b.uploaded_on ?? '')
  if (!ORDER.test(order) || !tracking || !/^\d{4}-\d{2}-\d{2}$/.test(on)) return c.json({ error: 'Need order_id, tracking and uploaded_on (YYYY-MM-DD)' }, 422)
  const sql = getDb(c.env)
  try { return c.json(await backfillUploaded(sql, order, tracking, on, c.get('user').id)) }
  catch (e) { if (missing(e)) return needMigration(c); throw e } finally { await sql.end() }
})

// POST /api/return-labels/:id/void (manager) — wrong or duplicate label. Does not cancel anything at Royal Mail.
returnLabelsApi.post('/:id{[0-9]+}/void', requireManager, async (c) => {
  const sql = getDb(c.env)
  try {
    const [r] = await sql`UPDATE return_labels SET status = 'void', voided_at = now(), voided_by = ${c.get('user').id}, public_token = NULL
                          WHERE id = ${Number(c.req.param('id'))} AND status NOT IN ('uploaded','requested') RETURNING id`
    return r ? c.json({ ok: true }) : c.json({ error: 'A label already uploaded to Amazon cannot be voided here' }, 409)
  } finally { await sql.end() }
})

export { DEFAULT_COST }

/**
 * Public label image for Seller Central's "Upload label" box: GET /label/<token>.png
 * The token is 48 random hex characters, issued when the label is matched and valid for 7 days. Only the label image is
 * served (what the customer receives from Amazon anyway). CORS is open to Seller Central only.
 */
export async function publicLabel(c: any) {
  const token = String(c.req.param('token') ?? '').replace(/\.png$/i, '')
  const cors = { 'Access-Control-Allow-Origin': SELLER_CENTRAL, 'Vary': 'Origin', 'Cross-Origin-Resource-Policy': 'cross-origin' }
  if (!/^[0-9a-f]{48}$/.test(token)) return new Response('Not found', { status: 404, headers: cors })
  const sql = getDb(c.env)
  try {
    const [r] = await sql`SELECT png_bytes, order_id, tracking_number FROM return_labels
                          WHERE public_token = ${token} AND token_expires_at > now() AND status IN ('ready','uploaded') AND png_bytes IS NOT NULL`
    if (!r) return new Response('Not found', { status: 404, headers: cors })
    return new Response(r.png_bytes, { headers: { ...cors, 'Content-Type': 'image/png', 'Content-Disposition': `inline; filename="${r.order_id}_${r.tracking_number}.png"`, 'Cache-Control': 'private, no-store' } })
  } catch { return new Response('Not found', { status: 404, headers: cors }) } finally { await sql.end() }
}
