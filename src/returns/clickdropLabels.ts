// Rules for return labels made through Click & Drop (migration 0038, task riq-clickdrop-key), on top of PR #25.
// Approval is unchanged (Sagar, 8 Dec 2026): a label is only made for a return in "Label needed" (Amazon "Pending label"),
// or from Return label on a case (warranty returns arranged by message). Always a person's click; nothing on a timer.
//
// One label:
//   1. checks: key set, address complete, approved (above), no live label for the order (replace on purpose)
//   2. shared pause after a 429 / Royal Mail down (app_settings.clickdrop_backoff) → refuse without calling Royal Mail
//   3. lock: INSERT status 'creating' (one per order, unique index) → a double click or second tab gets 409
//   4. ONE call: makeReturnLabel() (labelProvider.ts). The Tracked Returns 48 code is kept from GET /returns/services, so
//      making a label is one call against the 5-a-second limit shared with Pack & Go. No automatic retries.
//   5. ok → only now void the old label (replace), store label + QR, match the return (Return tracking, → Awaiting return),
//      attach to the case's reply (and the QR code if asked), note on the case timeline
//      clear failure (bad key, rejected address, 429) → remove the lock row: nothing was made
//      unclear failure (timeout, 5xx, answer without tracking/label) → status 'failed': staff check Click & Drop for the
//      reference before "try again" (retry_failed), so a label is never made twice blind.
// The customer's address goes to Royal Mail only; ReplyIQ does not store it (it is printed on the label).
import type { Sql } from '../db'
import { cdConfigured, cdReturnServices, cleanCustomerAddress, pickTrackedReturns48, ClickDropError, CD_SERVICE_CODE, type CdEnv } from './clickDrop'
import { makeReturnLabel } from './labelProvider'
import { matchLabel, attachLabelToCase, labelFileName } from './labels'
import { addCaseFile } from '../draftFiles'

export const BACKOFF_429_S = 10
export const BACKOFF_DOWN_S = 60
const ORDER = /^\d{3}-\d{7}-\d{7}$/
const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(error), { status, ...extra })

/** RET- + case number (RET-RIQ-1327); the order number if there is no case. Click & Drop allows 50 characters. */
export const referenceFor = (caseRef: string | null, orderId: string) => `RET-${caseRef || orderId}`.slice(0, 50)

// ── settings, shared pause, call log ─────────────────────────────────────────
export async function savedServiceCode(sql: Sql): Promise<string | null> {
  const [r] = await sql`SELECT value FROM app_settings WHERE key = 'clickdrop'`.catch(() => [] as any[])
  return r?.value?.service_code ? String(r.value.service_code) : null
}
async function saveServiceCode(sql: Sql, code: string) {
  await sql`INSERT INTO app_settings (key, value) VALUES ('clickdrop', ${sql.json({ service_code: code, checked_at: new Date().toISOString() })})
            ON CONFLICT (key) DO UPDATE SET value = app_settings.value || EXCLUDED.value, updated_at = now()`.catch(() => {})
}
export async function pausedUntil(sql: Sql, now = new Date()): Promise<Date | null> {
  const [r] = await sql`SELECT value FROM app_settings WHERE key = 'clickdrop_backoff'`.catch(() => [] as any[])
  const until = r?.value?.until ? new Date(r.value.until) : null
  return until && until > now ? until : null
}
async function pause(sql: Sql, seconds: number, reason: string) {
  const until = new Date(Date.now() + seconds * 1000).toISOString()
  await sql`INSERT INTO app_settings (key, value) VALUES ('clickdrop_backoff', ${sql.json({ until, reason: reason.slice(0, 200) })})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`.catch(() => {})
}
async function logCall(sql: Sql, endpoint: string, reference: string | null, outcome: string, httpStatus: number | null, ms: number | null, error: string | null, labelId: number | null, userId: number | null) {
  await sql`INSERT INTO clickdrop_calls (endpoint, reference, http_status, outcome, ms, error, label_id, user_id)
            VALUES (${endpoint}, ${reference}, ${httpStatus}, ${outcome}, ${ms}, ${error ? error.slice(0, 300) : null}, ${labelId}, ${userId})`.catch(() => {})
}
const hhmm = (d: Date) => d.toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** Read-only GET /returns/services: key works, account can make returns, Tracked Returns 48 code (kept for label calls). */
export async function checkService(env: CdEnv, sql: Sql, userId: number | null) {
  if (!cdConfigured(env)) return { configured: false as const }
  const p = await pausedUntil(sql)
  if (p) return { configured: true, ok: false, error: `Royal Mail asked us to wait: try again after ${hhmm(p)}.` }
  const t0 = Date.now()
  try {
    const services = await cdReturnServices(env)
    await logCall(sql, 'GET /returns/services', null, 'ok', 200, Date.now() - t0, null, null, userId)
    const hit = pickTrackedReturns48(services)
    if (hit) await saveServiceCode(sql, hit.serviceCode)
    return { configured: true, ok: true, services, tracked_returns_48: !!hit, service_code: hit?.serviceCode ?? null }
  } catch (e: any) {
    if (!(e instanceof ClickDropError)) throw e
    await logCall(sql, 'GET /returns/services', null, e.outcome, e.httpStatus, Date.now() - t0, e.message, null, userId)
    if (e.outcome === 'rate_limited') await pause(sql, e.retryAfterSec ?? BACKOFF_429_S, e.message)
    return { configured: true, ok: false, error: e.message }
  }
}

export const qrFileName = (tracking: string, mime: string) => `Royal_Mail_return_QR_code_${tracking}.${mime === 'image/jpeg' ? 'jpg' : mime === 'image/gif' ? 'gif' : 'png'}`

/** Put a label's QR code on the case's reply: the customer shows it at a Post Office instead of printing the label. */
export async function attachQrToCase(sql: Sql, labelId: number, caseId: number, userId: number | null): Promise<{ ok: true } | { ok: false; error: string }> {
  const [l] = await sql`SELECT tracking_number, qr_bytes, qr_mime FROM return_labels WHERE id = ${labelId} AND status NOT IN ('void','requested','creating','failed')`
  if (!l) return { ok: false, error: 'Label not found' }
  if (!l.qr_bytes) return { ok: false, error: 'Royal Mail sent no QR code image with this label' }
  const r = await addCaseFile(sql, caseId, userId, { filename: qrFileName(l.tracking_number, l.qr_mime), mime_type: l.qr_mime, base64: Buffer.from(l.qr_bytes).toString('base64') })
  if (!r.ok && r.status !== 409) return { ok: false, error: r.error }
  await sql`UPDATE return_labels SET qr_attached_at = now() WHERE id = ${labelId}`
  return { ok: true }
}

// ── making a label ───────────────────────────────────────────────────────────
export type MakeInput = { orderId: string; caseId?: number | null; body: unknown; replace?: boolean; retryFailed?: boolean; attachQr?: boolean; userId: number }

export async function makeClickDropLabel(env: CdEnv, sql: Sql, input: MakeInput) {
  const orderId = String(input.orderId ?? '').trim()
  if (!ORDER.test(orderId)) throw fail(422, 'Order number must look like 123-1234567-1234567')
  const cleaned = cleanCustomerAddress(input.body ?? {})
  if ('error' in cleaned) throw fail(422, cleaned.error)
  if (!cdConfigured(env)) throw fail(503, 'Click & Drop is not set up yet: add the CLICK_AND_DROP_API_KEY secret to the replyiq Worker in Cloudflare')

  // Approval: same trigger as before Click & Drop.
  const caseId = input.caseId ?? null
  const [ret] = await sql`SELECT r.id, r.status, r.case_id, c.case_ref FROM returns r LEFT JOIN cases c ON c.id = r.case_id
                          WHERE r.order_id = ${orderId} AND r.archived_at IS NULL AND r.status <> 'closed' ORDER BY r.created_at DESC LIMIT 1`
  let caseRef: string | null = null
  if (caseId) {
    const [k] = await sql`SELECT case_ref, order_id FROM cases WHERE id = ${caseId}`
    if (!k) throw fail(404, 'Case not found')
    if (k.order_id !== orderId) throw fail(422, `This case is for order ${k.order_id ?? '(none)'}, not ${orderId}`)
    caseRef = k.case_ref
  } else {
    if (!ret) throw fail(409, `No open return in ReplyIQ for ${orderId}. Log the return first: labels are only made for returns in "Label needed" (Amazon Pending label), or from Return label on the case.`, { code: 'not_approved' })
    if (ret.status !== 'label_needed') throw fail(409, `This return is not in "Label needed" (it is "${ret.status}"), so no label is made.`, { code: 'not_approved' })
    caseRef = ret.case_ref ?? null
  }
  const reference = referenceFor(caseRef, orderId)

  // One live label per order; an unclear earlier attempt must be checked by a person first.
  const live = await sql`SELECT id, status, tracking_number, cd_reference FROM return_labels WHERE order_id = ${orderId} AND status <> 'void' ORDER BY id DESC`
  const failed = live.filter((l: any) => l.status === 'failed')
  if (failed.length && !input.retryFailed)
    throw fail(409, `The last Click & Drop attempt for ${orderId} got no clear answer, so the label may exist. Look in Click & Drop for reference ${failed[0].cd_reference}: if a label is there, use Upload label file; if not, try again.`, { code: 'check_failed', id: failed[0].id })
  if (live.some((l: any) => l.status === 'creating')) throw fail(409, `A label for ${orderId} is being made right now`, { code: 'in_progress' })
  const others = live.filter((l: any) => !['failed', 'creating'].includes(l.status))
  if (others.length && !input.replace) {
    const l = others[0]
    throw fail(409, l.status === 'requested' ? `A label for ${orderId} is already requested` : `Order ${orderId} already has label ${l.tracking_number} (${l.status === 'uploaded' ? 'saved on Amazon' : l.status})`, { code: 'exists', can_replace: true })
  }

  // Shared pause: Royal Mail said "slow down" or was down. Refuse without calling (no retry storms with Pack & Go).
  const p = await pausedUntil(sql)
  if (p) {
    await logCall(sql, 'POST /returns', reference, 'skipped_pause', null, null, null, null, input.userId)
    throw fail(429, `Royal Mail asked us to wait. Try again after ${hhmm(p)}.`, { code: 'rate_limited', retry_at: p.toISOString() })
  }

  // Service code: kept from GET /returns/services; looked up once if missing (e.g. first label after deploy).
  let serviceCode = await savedServiceCode(sql)
  if (!serviceCode) {
    const s: any = await checkService(env, sql, input.userId)
    if (!s.ok) throw fail(s.error && /401|403/.test(s.error) ? 502 : 503, s.error ?? 'Click & Drop did not answer')
    if (!s.tracked_returns_48) throw fail(422, `Tracked Returns 48 is not on this Click & Drop account (it offers: ${(s.services ?? []).map((x: any) => x.serviceName).join(', ') || 'no return services'})`)
    serviceCode = s.service_code ?? CD_SERVICE_CODE
  }

  // Lock before anything leaves ReplyIQ. A failed row being retried is voided in the same transaction.
  let id: number
  try {
    id = await sql.begin(async (tx: any) => {
      if (failed.length) await tx`UPDATE return_labels SET status = 'void', voided_at = now(), voided_by = ${input.userId}, problem = 'Retried after checking Click & Drop' WHERE order_id = ${orderId} AND status = 'failed'`
      const [row] = await tx`INSERT INTO return_labels (order_id, return_id, source, status, cd_reference, attach_case_id, requested_at, requested_by, created_by)
                             VALUES (${orderId}, ${ret?.id ?? null}, 'clickdrop', 'creating', ${reference}, ${caseId}, now(), ${input.userId}, ${input.userId}) RETURNING id`
      return row.id
    })
  } catch (e: any) {
    if (e?.code === '23505') throw fail(409, `A label for ${orderId} is being made right now`, { code: 'in_progress' })
    throw e
  }

  // The one call to Royal Mail.
  const t0 = Date.now()
  let made
  try {
    made = await makeReturnLabel(env, { reference, serviceCode: serviceCode ?? CD_SERVICE_CODE, customer: cleaned.address })
  } catch (e: any) {
    const ms = Date.now() - t0
    if (!(e instanceof ClickDropError)) { await sql`DELETE FROM return_labels WHERE id = ${id} AND status = 'creating'`; throw e }
    await logCall(sql, 'POST /returns', reference, e.outcome, e.httpStatus, ms, e.message, e.ambiguous ? id : null, input.userId)
    if (e.outcome === 'rate_limited') await pause(sql, e.retryAfterSec ?? BACKOFF_429_S, e.message)
    if (e.outcome === 'unavailable') await pause(sql, BACKOFF_DOWN_S, e.message)
    if (e.ambiguous) {
      const msg = `${e.message} The label may still have been made: check Click & Drop for ${reference} before trying again.`
      await sql`UPDATE return_labels SET status = 'failed', problem = ${msg} WHERE id = ${id}`
      throw fail(502, msg, { code: 'check_failed', id })
    }
    await sql`DELETE FROM return_labels WHERE id = ${id} AND status = 'creating'` // nothing was made
    throw fail(e.status, e.message, { code: e.outcome })
  }
  await logCall(sql, 'POST /returns', reference, 'ok', 200, Date.now() - t0, null, id, input.userId)

  // Made. Only now void the old label (replace), then store the new one and reuse the existing match/attach steps.
  let warning: string | null = null
  const replaced: string[] = []
  try {
    await sql.begin(async (tx: any) => {
      if (others.length) {
        await tx`DELETE FROM return_labels WHERE order_id = ${orderId} AND status = 'requested'`
        const v = await tx`UPDATE return_labels SET status = 'void', voided_at = now(), voided_by = ${input.userId}, public_token = NULL, problem = 'Replaced by a new label'
                           WHERE order_id = ${orderId} AND id <> ${id} AND status NOT IN ('void','requested','creating','failed') RETURNING tracking_number, status`
        for (const x of v) if (x.tracking_number) replaced.push(x.tracking_number)
        if (replaced.length) await tx`UPDATE returns SET return_tracking = NULL, updated_at = now() WHERE order_id = ${orderId} AND upper(return_tracking) IN ${tx(replaced)}`
        if (v.some((x: any) => x.status === 'uploaded')) warning = 'The old label was already saved on Amazon: upload the new one there too'
      }
      const pdf = made.label!.mime === 'application/pdf' ? Buffer.from(made.label!.bytes) : null
      const png = made.label!.mime === 'image/png' ? Buffer.from(made.label!.bytes) : null
      await tx`UPDATE return_labels SET tracking_number = ${made.trackingNumber}, rm_item_id = ${made.providerItemId}, pdf_bytes = ${pdf}, png_bytes = ${png},
                 qr_bytes = ${made.qr ? Buffer.from(made.qr.bytes) : null}, qr_mime = ${made.qr?.mime ?? null}, status = 'new' WHERE id = ${id}`
    })
  } catch (e: any) {
    // Royal Mail made the label but it could not be saved (e.g. that tracking number is already in ReplyIQ).
    // Never leave the row stuck in 'creating': mark it for a person, with the tracking number so nothing is lost.
    const why = e?.code === '23505' ? `tracking ${made.trackingNumber} is already in ReplyIQ` : String(e?.message ?? e).slice(0, 150)
    const msg = `Royal Mail made label ${made.trackingNumber} (${reference}) but ReplyIQ could not save it: ${why}.`
    await sql`UPDATE return_labels SET status = 'failed', problem = ${msg} WHERE id = ${id}`.catch(() => {})
    throw fail(500, msg, { code: 'check_failed', id })
  }

  // Match now (a PDF label gets its PNG for Amazon from the Return labels screen, using the order on the row).
  const m = await matchLabel(sql, id, orderId, null)
  let status: string = m.status
  let problem = m.problem
  if (caseId) {
    const a = await attachLabelToCase(sql, id, caseId, input.userId)
    if (!a.ok) problem = [problem, a.error].filter(Boolean).join('. ')
    if (m.status === 'unmatched' && !m.return_id) { status = 'attached'; problem = a.ok ? null : problem; await sql`UPDATE return_labels SET status = 'attached', problem = ${problem} WHERE id = ${id}` }
  }
  let qrAttached = false
  if (caseId && input.attachQr) {
    const q = await attachQrToCase(sql, id, caseId, input.userId)
    if (q.ok) qrAttached = true
    else problem = [problem, q.error].filter(Boolean).join('. ')
  }
  const noteCase = caseId ?? ret?.case_id ?? null
  if (noteCase) await sql`INSERT INTO messages (case_id, direction, sender, body, kind, sent_at)
                         VALUES (${noteCase}, 'inbound', 'ReplyIQ', ${`Royal Mail return label ${made.trackingNumber} made through Click & Drop (${reference}).`}, 'event', now())`.catch(() => {})
  return {
    id, tracking: made.trackingNumber, tracking_number: made.trackingNumber, reference, service: made.serviceCode,
    label: made.label!.mime, qr: !!made.qr, has_qr: !!made.qr, qr_attached: qrAttached,
    status, return_id: m.return_id, attached_case_id: caseId, problem, warning, replaced,
  }
}

export { labelFileName }
