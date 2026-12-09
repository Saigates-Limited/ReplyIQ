// Return labels (migration 0031). Royal Mail Tracked Returns label emails → stored label → matched to the Amazon return.
// Read-only towards Gmail. Nothing here is ever sent to OpenAI.
//
// Flow:
//   1. syncLabelMail(): every enabled mailbox is searched for Royal Mail label emails (incl. forwarded copies). The PDF is
//      stored with the tracking number from its file name ("Tracked_Returns_label_XF744948407GB.pdf"). status = 'new'.
//   2. The Returns → Return labels screen (browser, pdf.js) reads the order number printed on the label and renders the
//      PNG Amazon needs, then calls matchLabel(): the return for that order gets return_tracking, status = 'ready'.
//   3. The PNG is served at /label/<token> for Seller Central's upload box; markUploaded() records the Amazon step.
import type { Bindings, Sql } from '../db'
import { addCaseFile } from '../draftFiles'
import { accessToken, gmailBackoffUntil, listThreadIds, getThread, listAttachments, getAttachment, GmailQuotaError, type GmailConnection } from '../gmail'

export const LABEL_FILE_RE = /Tracked_Returns_label_([A-Z]{2}\d{9}GB)\.pdf$/i
export const TRACKING_RE = /^[A-Z]{2}\d{9}GB$/
export const ORDER_RE = /\b(\d{3}-\d{7}-\d{7})\b/
export const TOKEN_DAYS = 7
export const DEFAULT_COST = 4

/** Tracking number from a Royal Mail label file name, or null. */
export function trackingFromFilename(name: string): string | null {
  const m = String(name ?? '').trim().match(LABEL_FILE_RE)
  return m ? m[1].toUpperCase() : null
}

/** Normalise a typed or parsed tracking number ("xf 7449 4840 7gb" → "XF744948407GB"); null if it isn't one. */
export function normaliseTracking(v: unknown): string | null {
  const t = String(v ?? '').replace(/[\s#-]/g, '').toUpperCase()
  return TRACKING_RE.test(t) ? t : null
}

/** First Amazon order number in a block of text (the label prints "Order Number 205-…"). */
export function orderFromText(text: string): string | null {
  const m = String(text ?? '').match(ORDER_RE)
  return m ? m[1] : null
}

export function newToken(): string {
  const b = new Uint8Array(24)
  crypto.getRandomValues(b)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

export const isPng = (b: Uint8Array) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
export const isPdf = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46

export function b64ToBytes(s: string): Uint8Array {
  const clean = String(s ?? '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '')
  const bin = atob(clean)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export const LABEL_QUERY = (lookback: string) => `subject:"Tracked Returns label" has:attachment ${lookback}`

/** Store Royal Mail label emails from one mailbox. Returns how many new labels were stored. */
export async function syncLabelMail(env: Bindings, sql: Sql, conn: GmailConnection, opts: { lookbackDays?: number; max?: number } = {}) {
  const out = { seen: 0, stored: 0, skipped: [] as string[] }
  if (await gmailBackoffUntil(sql)) return out // Gmail asked us to slow down: the next run picks these up
  const { token } = await accessToken(env, sql, conn.id)
  const lookback = opts.lookbackDays ? `newer_than:${opts.lookbackDays}d` : 'newer_than:3d'
  const ids = await listThreadIds(token, LABEL_QUERY(lookback), opts.max ?? 20)
  for (const tid of ids) {
    const thread = await getThread(token, tid)
    for (const m of thread.messages ?? []) {
      out.seen++
      const [dup] = await sql`SELECT 1 FROM return_labels WHERE gmail_message_id = ${m.id}`
      if (dup) continue
      const att = listAttachments(m).find((a) => LABEL_FILE_RE.test(a.filename))
      if (!att) continue
      const tracking = trackingFromFilename(att.filename)!
      // The same label forwarded to another mailbox: one row per tracking number.
      const [seen] = await sql`SELECT id FROM return_labels WHERE tracking_number = ${tracking} AND status <> 'void'`
      if (seen) continue
      let bytes: Uint8Array
      try { bytes = await getAttachment(token, m.id, att.attachmentId) } catch (e) { if (e instanceof GmailQuotaError) throw e; out.skipped.push(`${tracking}: ${String((e as Error).message).slice(0, 120)}`); continue }
      if (!isPdf(bytes)) { out.skipped.push(`${tracking}: attachment is not a PDF`); continue }
      const at = new Date(Number(m.internalDate) || Date.now())
      await sql`INSERT INTO return_labels (tracking_number, source, gmail_message_id, mailbox_id, pdf_bytes, created_at)
                VALUES (${tracking}, 'email', ${m.id}, ${conn.id}, ${Buffer.from(bytes)}, ${at})
                ON CONFLICT DO NOTHING`
      out.stored++
    }
  }
  return out
}

export type RequestResult = { id: number; return_id: number | null; warning: string | null; replaced: string[] }

/**
 * Step 1 of the label run: record that a label is being made for this order.
 * Royal Mail only charges for labels that get scanned, so an extra label costs nothing; but two live labels for one order
 * confuse the Amazon upload and the tracking. So a second request is refused unless `replace` is set: then the earlier
 * request/labels for the order are voided (not cancelled at Royal Mail) and Return tracking is cleared if it was theirs.
 */
export async function requestLabel(sql: Sql, orderId: string, userId: number, opts: { replace?: boolean; caseId?: number | null } = {}): Promise<RequestResult> {
  const live = await sql`SELECT id, status, tracking_number FROM return_labels WHERE order_id = ${orderId} AND status <> 'void' ORDER BY id DESC`
  if (live.length && !opts.replace) {
    const l = live[0]
    throw Object.assign(new Error(l.status === 'requested'
      ? `A label for ${orderId} is already requested and waiting for its email`
      : `Order ${orderId} already has label ${l.tracking_number} (${l.status === 'uploaded' ? 'saved on Amazon' : l.status})`), { status: 409, id: l.id, existing: l })
  }
  let replaced: string[] = []
  if (live.length) {
    await sql`DELETE FROM return_labels WHERE order_id = ${orderId} AND status = 'requested'`
    const v = await sql`UPDATE return_labels SET status = 'void', voided_at = now(), voided_by = ${userId}, public_token = NULL,
                          problem = 'Replaced by a new label' WHERE order_id = ${orderId} AND status NOT IN ('void','requested') RETURNING tracking_number`
    replaced = v.map((x: any) => x.tracking_number)
    if (replaced.length) await sql`UPDATE returns SET return_tracking = NULL, updated_at = now() WHERE order_id = ${orderId} AND upper(return_tracking) IN ${sql(replaced)}`
  }
  const [ret] = await sql`SELECT id, return_tracking FROM returns WHERE order_id = ${orderId} AND archived_at IS NULL AND status <> 'closed'
                          ORDER BY created_at DESC LIMIT 1`
  const warnings = [
    !ret && !opts.caseId ? `No open return in ReplyIQ for ${orderId}: the label will need matching by hand` : null,
    ret?.return_tracking ? `Return #${ret.id} already has tracking ${ret.return_tracking}` : null,
    live.some((x: any) => x.status === 'uploaded') ? 'The old label was already saved on Amazon: upload the new one there too, so Amazon shows the new tracking' : null,
  ].filter(Boolean)
  const [row] = opts.caseId
    ? await sql`INSERT INTO return_labels (order_id, return_id, source, status, requested_at, requested_by, created_by, attach_case_id)
                VALUES (${orderId}, ${ret?.id ?? null}, 'request', 'requested', now(), ${userId}, ${userId}, ${opts.caseId}) RETURNING id`
    : await sql`INSERT INTO return_labels (order_id, return_id, source, status, requested_at, requested_by, created_by)
                VALUES (${orderId}, ${ret?.id ?? null}, 'request', 'requested', now(), ${userId}, ${userId}) RETURNING id`
  return { id: row.id, return_id: ret?.id ?? null, warning: warnings.join('. ') || null, replaced }
}

/** Requests with no label email after this many minutes are shown in red. */
export const REQUEST_OVERDUE_MIN = 15

export type MatchResult = { status: 'ready' | 'unmatched' | 'attached'; return_id: number | null; problem: string | null; attached_case_id?: number | null; attach_error?: string | null }

/**
 * Attach a label to the open return for its order and fill Return tracking.
 * - no return for the order → 'unmatched' (staff create/locate the return, then press Match again)
 * - the return already has a different tracking number → 'unmatched' with the reason; nothing is overwritten
 */
export async function matchLabel(sql: Sql, labelId: number, orderId: string, png: Uint8Array | null): Promise<MatchResult> {
  const [lab] = await sql`SELECT id, tracking_number, public_token, status, order_id, return_id FROM return_labels WHERE id = ${labelId} AND status NOT IN ('void','requested')`
  if (!lab) throw new Error('Label not found')
  // A label already saved on Amazon (14-day countdown running) is never reset to 'ready' by a later match.
  if (lab.status === 'uploaded') {
    if (lab.order_id && lab.order_id !== orderId) return { status: 'unmatched', return_id: lab.return_id ?? null, problem: `Label ${lab.tracking_number} is already saved on Amazon for order ${lab.order_id}` }
    if (png) await sql`UPDATE return_labels SET png_bytes = COALESCE(png_bytes, ${Buffer.from(png)}) WHERE id = ${labelId}`
    return { status: 'ready', return_id: lab.return_id ?? null, problem: null }
  }
  // Was this label requested from a case's reply? Then it goes on that reply (see attachLabelToCase).
  const [want] = await sql`SELECT attach_case_id, requested_by FROM return_labels WHERE order_id = ${orderId} AND status = 'requested' AND attach_case_id IS NOT NULL AND id <> ${labelId} LIMIT 1`.catch(() => [] as any[])
  const caseId: number | null = want?.attach_case_id ?? null
  const [ret] = await sql`SELECT id, return_tracking FROM returns WHERE order_id = ${orderId} AND archived_at IS NULL AND status <> 'closed'
                          ORDER BY created_at DESC LIMIT 1`
  let status: MatchResult['status'] = 'ready'
  let problem: string | null = null
  if (!ret && caseId) status = 'attached' // warranty return arranged by message: no Amazon return to upload to
  else if (!ret) { status = 'unmatched'; problem = `No open return in ReplyIQ for order ${orderId}` }
  else if (ret.return_tracking && ret.return_tracking.toUpperCase() !== lab.tracking_number) {
    status = 'unmatched'; problem = `Return #${ret.id} already has tracking ${ret.return_tracking}`
  }
  const token = lab.public_token ?? newToken()
  await sql`UPDATE return_labels SET order_id = ${orderId}, return_id = ${ret?.id ?? null}, status = ${status}, problem = ${problem},
              png_bytes = COALESCE(${png ? Buffer.from(png) : null}, png_bytes), matched_at = now(),
              public_token = ${token}, token_expires_at = now() + make_interval(days => ${TOKEN_DAYS})
            WHERE id = ${labelId}`
  // The label email for a requested order arrived: the request is fulfilled (keep who asked and when on the label).
  const [req] = await sql`DELETE FROM return_labels WHERE order_id = ${orderId} AND status = 'requested' AND id <> ${labelId}
                          RETURNING requested_at, requested_by`
  if (req) await sql`UPDATE return_labels SET requested_at = ${req.requested_at}, requested_by = ${req.requested_by} WHERE id = ${labelId}`
  if (status === 'ready' && ret) {
    await sql`UPDATE returns SET return_tracking = ${lab.tracking_number}, updated_at = now() WHERE id = ${ret.id} AND (return_tracking IS NULL OR return_tracking = '')`
    await sql`UPDATE returns SET status = 'expected' WHERE id = ${ret.id} AND status = 'label_needed'`.catch(() => {}) // label made → Awaiting return
  }
  let attach_error: string | null = null
  if (caseId) {
    const a = await attachLabelToCase(sql, labelId, caseId, want?.requested_by ?? null)
    if (!a.ok) attach_error = a.error
  }
  return { status, return_id: ret?.id ?? null, problem, attached_case_id: caseId, attach_error }
}

export const labelFileName = (tracking: string) => `Royal_Mail_return_label_${tracking}.pdf`

/** Put the label PDF on the case's reply (its current unsent draft, or the case until a draft exists). */
export async function attachLabelToCase(sql: Sql, labelId: number, caseId: number, userId: number | null): Promise<{ ok: true } | { ok: false; error: string }> {
  const [l] = await sql`SELECT tracking_number, pdf_bytes, png_bytes FROM return_labels WHERE id = ${labelId} AND status <> 'void'`
  // PDF as before; a Click & Drop label that came back as an image is attached as a PNG instead.
  const file = l?.pdf_bytes ? { bytes: l.pdf_bytes, mime: 'application/pdf', name: labelFileName(l.tracking_number) }
    : l?.png_bytes ? { bytes: l.png_bytes, mime: 'image/png', name: labelFileName(l.tracking_number).replace(/\.pdf$/, '.png') } : null
  if (!file) return { ok: false, error: 'This label has no PDF stored, so it cannot be attached' }
  const base64 = Buffer.from(file.bytes).toString('base64')
  const r = await addCaseFile(sql, caseId, userId, { filename: file.name, mime_type: file.mime, base64 })
  if (!r.ok && r.status !== 409) return { ok: false, error: r.error } // 409 = already attached: fine
  await sql`UPDATE return_labels SET attach_case_id = ${caseId}, attached_at = now() WHERE id = ${labelId}`
  return { ok: true }
}

/** Record that the label was saved on the Amazon return (by staff, or by Claude in the browser). */
export async function markUploaded(sql: Sql, labelId: number, userId: number, via: 'staff' | 'claude_browser') {
  const [r] = await sql`UPDATE return_labels SET status = 'uploaded', uploaded_at = now(), uploaded_by = ${userId}, uploaded_via = ${via}
                        WHERE id = ${labelId} AND status IN ('ready','attached','uploaded') RETURNING id`
  return !!r
}

/**
 * 14-day rule (Sagar, 1 Dec 2026): the countdown starts when the label is saved on Amazon (that day is day 1).
 * From day 15, a label whose Royal Mail tracking shows no update is closed on Amazon.
 */
export const COUNTDOWN_DAYS = 14
const londonDay = (d: Date) => {
  const [y, m, dd] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d).split('-').map(Number)
  return Date.UTC(y, m - 1, dd) / 86_400_000
}
export function countdown(uploadedAt: Date, now = new Date()) {
  const day = londonDay(now) - londonDay(uploadedAt) + 1
  const closeOn = new Date((londonDay(uploadedAt) + COUNTDOWN_DAYS) * 86_400_000).toISOString().slice(0, 10)
  return { day, closeOn, due: day > COUNTDOWN_DAYS }
}

/** SQL for the countdown list: saved on Amazon, no scan seen, not closed, phone not received. */
export const COUNTDOWN_WHERE = `l.status = 'uploaded' AND l.first_scan_at IS NULL AND l.amazon_closed_at IS NULL
  AND (r.id IS NULL OR r.status IN ('label_needed','expected'))`

export async function recordTrackingCheck(sql: Sql, labelId: number, userId: number, result: 'moving' | 'no_update', note: string | null) {
  const [r] = await sql`UPDATE return_labels SET tracking_checked_at = now(), tracking_checked_by = ${userId}, tracking_note = ${note},
                          first_scan_at = CASE WHEN ${result} = 'moving' THEN COALESCE(first_scan_at, now()) ELSE first_scan_at END
                        WHERE id = ${labelId} AND status = 'uploaded' AND amazon_closed_at IS NULL RETURNING id`
  return !!r
}

/** Record that the return request was closed on Amazon. Only from day 15 and only with no scan seen. */
export async function markClosedOnAmazon(sql: Sql, labelId: number, userId: number, via: 'staff' | 'claude_browser', now = new Date()) {
  const [l] = await sql`SELECT uploaded_at, first_scan_at, amazon_closed_at, status FROM return_labels WHERE id = ${labelId}`
  if (!l || l.status !== 'uploaded') return { ok: false, error: 'Only a label saved on Amazon can be closed' }
  if (l.amazon_closed_at) return { ok: true }
  if (l.first_scan_at) return { ok: false, error: 'The tracking showed the parcel moving: do not close this return' }
  const c = countdown(new Date(l.uploaded_at), now)
  if (!c.due) return { ok: false, error: `Day ${c.day} of ${COUNTDOWN_DAYS}: close only from ${c.closeOn}` }
  await sql`UPDATE return_labels SET amazon_closed_at = now(), amazon_closed_by = ${userId}, amazon_closed_via = ${via} WHERE id = ${labelId}`
  return { ok: true }
}

/** Labels saved on Amazon before ReplyIQ kept them (manager): records the upload date so the 14-day rule applies. */
export async function backfillUploaded(sql: Sql, orderId: string, tracking: string, uploadedOn: string, userId: number) {
  const [dup] = await sql`SELECT id FROM return_labels WHERE tracking_number = ${tracking} AND status <> 'void'`
  if (dup) return { id: dup.id, existing: true }
  const [ret] = await sql`SELECT id, return_tracking FROM returns WHERE order_id = ${orderId} AND archived_at IS NULL ORDER BY created_at DESC LIMIT 1`
  const at = `${uploadedOn}T12:00:00Z`
  const [row] = await sql`INSERT INTO return_labels (order_id, return_id, tracking_number, source, status, created_by, created_at, matched_at, uploaded_at, uploaded_by, uploaded_via)
                          VALUES (${orderId}, ${ret?.id ?? null}, ${tracking}, 'upload', 'uploaded', ${userId}, ${at}, ${at}, ${at}, ${userId}, 'staff') RETURNING id`
  if (ret && !ret.return_tracking) await sql`UPDATE returns SET return_tracking = ${tracking}, updated_at = now() WHERE id = ${ret.id}`
  return { id: row.id, existing: false }
}

/**
 * A label attached to a case's reply has gone to the customer once that reply is sent (sending removes the PDF from the
 * waiting files). If it was still 'ready' (the order also has an Amazon return), it becomes 'attached' and leaves To do:
 * some Amazon returns (e.g. "Pending refund" with an unpaid label) cannot take an upload. A label still needed on an Amazon
 * "Pending label" return is picked up from Amazon's list in the morning run and can still be marked Saved on Amazon.
 */
export async function settleSentLabels(sql: Sql) {
  return sql`UPDATE return_labels l SET status = 'attached'
    WHERE l.status = 'ready' AND l.attach_case_id IS NOT NULL AND l.attached_at IS NOT NULL AND l.tracking_number IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM draft_files f WHERE f.case_id = l.attach_case_id AND f.filename LIKE '%' || l.tracking_number || '%')
      AND EXISTS (SELECT 1 FROM messages m WHERE m.case_id = l.attach_case_id AND m.direction = 'outbound'
                  AND m.kind IS DISTINCT FROM 'event' AND m.sent_at > l.attached_at)
    RETURNING l.id`.catch(() => [] as any[])
}
