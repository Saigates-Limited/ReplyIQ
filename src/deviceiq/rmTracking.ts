// Royal Mail tracking for customer returns (Part 4 of the brief "ReplyIQ ↔ DeviceIQ returns link", 7 Dec 2026).
// For every open return with a Royal Mail tracking number, ask Royal Mail's Tracking API (v2, mailpieces/{id}/events)
// for the latest event and store it on the return. DeviceIQ reads the result through the returns feed.
// Credentials: Worker secrets RM_TRACKING_CLIENT_ID / RM_TRACKING_CLIENT_SECRET (Royal Mail developer portal); never in
// the repo. Without them nothing runs. Read-only towards Royal Mail.
import type { Sql } from '../db'
import { carrierOf } from './feed'

const API = 'https://api.royalmail.net/mailpieces/v2'
export const STALE_DAYS = 30
export const MAX_PER_RUN = 60 // keep well inside Royal Mail's rate limit; the next slot picks up the rest

export type RmEnv = { RM_TRACKING_CLIENT_ID?: string; RM_TRACKING_CLIENT_SECRET?: string }
export const rmConfigured = (env: RmEnv) => !!(env.RM_TRACKING_CLIENT_ID && env.RM_TRACKING_CLIENT_SECRET)

const londonParts = (d: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]))
  return { wd: p.weekday as string, h: Number(p.hour), m: Number(p.minute) }
}

/**
 * Check slots, UK time, shortly before each DeviceIQ pull (hourly 09:00–18:00 Mon–Fri, 17:00 Sat–Sun):
 * the quarter-hour cron run at :45 of 08–17 on weekdays and 16:45 at weekends. Returns the slot key or null.
 */
export function trackingSlot(now: Date): string | null {
  const { wd, h, m } = londonParts(now)
  if (m < 45) return null
  const weekend = wd === 'Sat' || wd === 'Sun'
  if (weekend ? h !== 16 : h < 8 || h > 17) return null
  return `${now.toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}`
}

export type RmResult =
  | { kind: 'ok'; status: string; eventAt: Date | null; delivered: boolean }
  | { kind: 'not_found' }
  | { kind: 'error'; message: string; retry: boolean }

/** Royal Mail's answer → status. Delivered = statusCategory DELIVERED, or a delivered last event. */
export function parseRm(json: any): RmResult {
  const mp = json?.mailPieces ?? json?.mailPiece ?? json
  const s = mp?.summary ?? {}
  const events: any[] = Array.isArray(mp?.events) ? mp.events : []
  const latest = events.slice().sort((a, b) => Date.parse(b?.eventDateTime ?? 0) - Date.parse(a?.eventDateTime ?? 0))[0]
  const status = String(s.statusDescription || s.lastEventName || latest?.eventName || s.summaryLine || '').trim() || 'Status unknown'
  const when = s.lastEventDateTime || latest?.eventDateTime
  const delivered = /deliver/i.test(String(s.statusCategory ?? '')) || /^delivered\b/i.test(status) || /delivered/i.test(String(s.lastEventName ?? ''))
  return { kind: 'ok', status, eventAt: when && !isNaN(Date.parse(when)) ? new Date(when) : null, delivered }
}

export async function lookupRm(env: RmEnv, tracking: string, f: typeof fetch = fetch): Promise<RmResult> {
  let res: Response
  try {
    res = await f(`${API}/${encodeURIComponent(tracking)}/events`, {
      headers: { 'X-IBM-Client-Id': env.RM_TRACKING_CLIENT_ID!, 'X-IBM-Client-Secret': env.RM_TRACKING_CLIENT_SECRET!, 'X-Accept-RMG-Terms': 'yes', Accept: 'application/json' },
    })
  } catch (e: any) { return { kind: 'error', message: String(e?.message ?? e), retry: true } }
  const txt = await res.text()
  let j: any = null
  try { j = JSON.parse(txt) } catch {}
  if (res.ok) return parseRm(j)
  const codes = JSON.stringify(j?.errors ?? j?.moreInformation ?? '')
  if (res.status === 404 || /E1142|E1143|not recognised|not found/i.test(codes)) return { kind: 'not_found' }
  return { kind: 'error', message: `Royal Mail ${res.status}: ${txt.slice(0, 160)}`, retry: res.status === 429 || res.status >= 500 }
}

/** One pass: open returns with a Royal Mail tracking number, not delivered, not stale. Oldest-checked first. */
export async function runTrackingChecks(env: RmEnv, sql: Sql, now = new Date(), f: typeof fetch = fetch) {
  if (!rmConfigured(env)) return { configured: false as const }
  const due = await sql`
    SELECT id, return_tracking, return_carrier, tracking_event_at, tracking_status, created_at
      FROM returns
     WHERE return_tracking IS NOT NULL AND return_tracking <> '' AND delivered_at IS NULL AND tracking_stale_at IS NULL
       AND status <> 'closed' AND archived_at IS NULL
     ORDER BY tracking_checked_at NULLS FIRST, id
     LIMIT ${MAX_PER_RUN * 2}`
  const out = { configured: true as const, checked: 0, changed: 0, delivered: 0, not_found: 0, stale: 0, errors: 0 }
  for (const r of due) {
    if (out.checked >= MAX_PER_RUN) break
    if (carrierOf(r.return_carrier, r.return_tracking) !== 'Royal Mail') continue
    const tracking = String(r.return_tracking).replace(/\s+/g, '').toUpperCase()
    const res = await lookupRm(env, tracking, f)
    out.checked++
    if (res.kind === 'error') {
      out.errors++
      await sql`UPDATE returns SET tracking_checked_at = now() WHERE id = ${r.id}`.catch(() => {})
      if (!res.retry) continue
      break // rate-limited or Royal Mail down: stop this pass, the next slot carries on
    }
    if (res.kind === 'not_found') {
      out.not_found++
      const stale = now.getTime() - new Date(r.created_at).getTime() > STALE_DAYS * 86400_000
      if (stale) out.stale++
      await sql`UPDATE returns SET tracking_status = 'tracking not found', tracking_checked_at = now(),
                  tracking_stale_at = ${stale ? now : null} WHERE id = ${r.id}`
      continue
    }
    const changed = res.status !== r.tracking_status || (res.eventAt?.getTime() ?? 0) !== (r.tracking_event_at ? new Date(r.tracking_event_at).getTime() : 0)
    const lastEvent = res.eventAt ?? (r.tracking_event_at ? new Date(r.tracking_event_at) : null)
    const stale = !res.delivered && !!lastEvent && now.getTime() - lastEvent.getTime() > STALE_DAYS * 86400_000
    if (changed) out.changed++
    if (res.delivered) out.delivered++
    if (stale) out.stale++
    await sql`UPDATE returns SET return_carrier = COALESCE(return_carrier, 'Royal Mail'), tracking_status = ${res.status}, tracking_event_at = ${res.eventAt},
                delivered_at = ${res.delivered ? res.eventAt ?? now : null}, tracking_checked_at = now(), tracking_stale_at = ${stale ? now : null}
               WHERE id = ${r.id}`
  }
  return out
}
