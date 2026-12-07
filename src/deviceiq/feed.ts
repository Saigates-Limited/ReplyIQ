// DeviceIQ returns feed (Part 1 of the brief "ReplyIQ ↔ DeviceIQ returns link", 7 Dec 2026).
// Source: ReplyIQ's returns register (Sagar, 7 Dec 2026). One row per returned phone (returns × return_items; a return
// with no item rows yet counts as item 1). Read-only. Never carries the customer's name, address, email or phone.
import type { Sql } from '../db'

export const PAGE_SIZE = 200

/** Stable id per returned phone: return 123, phone 1 → "R123-1". Never reused (returns are archived, not deleted). */
export const feedReturnId = (returnId: number, itemNo: number | null | undefined) => `R${returnId}-${itemNo ?? 1}`

export type Cursor = { t: string; id: number; no: number }
export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url')
export function decodeCursor(s: string | null | undefined): Cursor | null {
  if (!s) return null
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'))
    if (typeof c?.t === 'string' && !isNaN(Date.parse(c.t)) && Number.isInteger(c.id) && Number.isInteger(c.no)) return c
  } catch {}
  return null
}

const MARKETPLACE: [RegExp, string][] = [
  [/amazon/i, 'Amazon UK'], [/back ?market/i, 'Back Market'], [/refurbed/i, 'Refurbed'], [/ebay/i, 'eBay'], [/temu/i, 'Temu'], [/shopify|saisales/i, 'Shopify'],
]
export function marketplaceName(raw: string | null | undefined, channel?: string | null): string | null {
  if (channel === 'shopify') return 'Shopify'
  if (channel === 'ebay') return 'eBay'
  for (const [re, name] of MARKETPLACE) if (re.test(raw ?? '')) return name
  return raw?.trim() || null
}

/** Carrier from an explicit value, else from the tracking number's shape (Royal Mail: XF123456789GB; DPD: 14 digits). */
export function carrierOf(explicit: string | null | undefined, tracking: string | null | undefined): string | null {
  if (explicit?.trim()) return explicit.trim()
  const t = (tracking ?? '').replace(/\s+/g, '').toUpperCase()
  if (/^[A-Z]{2}\d{9}GB$/.test(t)) return 'Royal Mail'
  if (/^\d{14}$/.test(t)) return 'DPD'
  return null
}

const SOLUTION: Record<string, string> = { refund: 'Refund', partial_refund: 'Partial refund', replacement: 'Replacement', repair: 'Repair', resend: 'Resend' }
const isoDay = (d: any) => (d ? new Date(d).toISOString().slice(0, 10) : null)
const iso = (d: any) => (d ? new Date(d).toISOString() : null)

/** One DB row (return + item + case fields) → the feed row. `scrub` removes personal details from free text. */
export function toFeedRow(r: any, scrub: (text: string | null, r: any) => string | null) {
  const notes = [r.item_notes, r.return_notes].filter((x) => x && String(x).trim()).join(' | ') || null
  return {
    return_id: feedReturnId(r.return_id, r.item_no),
    tab: null as string | null, // a Google Sheet concept; ReplyIQ's register has no tabs
    marketplace: marketplaceName(r.marketplace, r.channel),
    order_id: r.order_id,
    order_date: isoDay(r.order_date),
    return_date: isoDay(r.received_at),
    imei: r.imei ?? null,
    item: r.sku ?? null,
    reason: scrub(r.customer_comment || r.amazon_reason || r.reason_category || null, r),
    solution: r.outcome ? SOLUTION[r.outcome] ?? r.outcome : null,
    refund_amount: r.refund_amount == null ? null : Number(r.refund_amount),
    frp: r.frp_lock ?? null,
    cable_returned: r.cable == null ? null : r.cable === 'returned',
    supplier_code: r.supplier_code ?? null,
    resolved: r.status === 'closed',
    notes: scrub(notes, r),
    return_carrier: carrierOf(r.return_carrier, r.return_tracking),
    return_tracking_number: r.return_tracking || null,
    tracking_status: r.tracking_status ?? null,
    tracking_event_at: iso(r.tracking_event_at),
    delivered_at: iso(r.delivered_at),
    replyiq_status: r.status, // label_needed | expected | received | inspected | outcome_agreed | closed
    withdrawn: !!r.archived_at,
    updated_at: iso(r.row_updated),
  }
}

/** Any ISO time → the feed's fixed-width UTC form (YYYY-MM-DDTHH:MM:SS.ffffffZ), keeping microseconds already present. */
export function toCursorTime(t: string): string {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{1,6})Z$/.exec(t)
  if (m) return `${m[1]}.${m[2].padEnd(6, '0')}Z`
  return new Date(t).toISOString().replace(/\.(\d{3})Z$/, '.$1000Z')
}

/** Rows changed after `since` (or after the cursor), oldest first, up to PAGE_SIZE. */
export async function readFeed(sql: Sql, opts: { since?: Date | null; cursor?: Cursor | null; limit?: number }, scrub: (text: string | null, r: any) => string | null) {
  const limit = Math.min(Math.max(opts.limit ?? PAGE_SIZE, 1), PAGE_SIZE)
  const c = opts.cursor ?? { t: (opts.since ?? new Date(0)).toISOString(), id: 0, no: 0 }
  const rows = await sql`
    SELECT * FROM (
    SELECT x.*, to_char(x.row_updated AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS row_updated_txt FROM (
      SELECT r.id AS return_id, COALESCE(i.item_no, 1) AS item_no, r.order_id, r.order_date, r.marketplace, r.sku, r.amazon_reason, r.customer_comment,
             r.status, r.received_at, r.notes AS return_notes, r.return_tracking, r.return_carrier, r.tracking_status, r.tracking_event_at, r.delivered_at,
             r.archived_at, i.imei, i.reason_category, i.outcome, i.refund_amount, i.frp_lock, i.cable, i.supplier_code, i.notes AS item_notes,
             k.channel, k.customer_first_name, k.customer_last_name, k.customer_email, k.customer_phone, k.customer_address, r.legacy_customer_name,
             GREATEST(r.updated_at, COALESCE(i.updated_at, r.updated_at)) AS row_updated
        FROM returns r
        LEFT JOIN return_items i ON i.return_id = r.id
        LEFT JOIN cases k ON k.id = r.case_id
    ) x
    ) y
    -- Fixed-width UTC text with microseconds, compared byte-wise: exact, and immune to parameter type conversion.
    WHERE (y.row_updated_txt COLLATE "C", y.return_id, y.item_no) > (${toCursorTime(c.t)} COLLATE "C", ${c.id}, ${c.no})
    ORDER BY y.row_updated_txt COLLATE "C", y.return_id, y.item_no
    LIMIT ${limit + 1}`
  const page = rows.slice(0, limit)
  const last = page[page.length - 1]
  const next = rows.length > limit && last ? encodeCursor({ t: last.row_updated_txt, id: last.return_id, no: last.item_no }) : null // microseconds kept, so no row repeats
  return { rows: page.map((r) => toFeedRow(r, scrub)), next_cursor: next }
}
