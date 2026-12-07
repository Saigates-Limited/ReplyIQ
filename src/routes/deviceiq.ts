// DeviceIQ link (brief "ReplyIQ ↔ DeviceIQ returns link", 7 Dec 2026).
//  - deviceiqPublic: GET /api/deviceiq/returns — read-only returns feed for DeviceIQ, bearer token only (no session).
//  - deviceiqAdmin:  manager-only token issue / rotate / revoke, and Royal Mail tracking status + "check now".
import { Hono } from 'hono'
import { getDb, type Bindings } from '../db'
import { requireManager, type Vars } from '../auth'
import { readFeed, decodeCursor, PAGE_SIZE } from '../deviceiq/feed'
import { checkBearer, issueToken, revokeToken, tokenStatus } from '../deviceiq/token'
import { rmConfigured, runTrackingChecks } from '../deviceiq/rmTracking'
import { scrubText, logSecurity } from '../security'
import { redactPii } from '../ai'

const patterns = (t: string) => redactPii(t, { customer_first_name: '' } as any)
/** Free text leaves ReplyIQ without the buyer's known details or anything that looks like an email, phone, postcode or street. */
export const feedScrub = (text: string | null, r: any) => {
  if (!text) return null
  const once = scrubText(text, { first: r.customer_first_name, last: r.customer_last_name, email: r.customer_email, phone: r.customer_phone, address: r.customer_address }, patterns)
  return r.legacy_customer_name ? (once ?? '').replace(new RegExp(String(r.legacy_customer_name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[removed]') : once
}

export const deviceiqPublic = new Hono<{ Bindings: Bindings }>()

deviceiqPublic.get('/returns', async (c) => {
  const sql = getDb(c.env)
  try {
    if (!(await checkBearer(sql, c.req.header('authorization')))) return c.json({ error: 'Unauthorised' }, 401)
    const sinceRaw = c.req.query('since'), cursorRaw = c.req.query('cursor')
    const cursor = decodeCursor(cursorRaw)
    if (cursorRaw && !cursor) return c.json({ error: 'Bad cursor' }, 400)
    if (sinceRaw && isNaN(Date.parse(sinceRaw))) return c.json({ error: 'since must be an ISO date-time' }, 400)
    const limit = Math.min(Number(c.req.query('limit')) || PAGE_SIZE, PAGE_SIZE)
    const page = await readFeed(sql, { since: sinceRaw ? new Date(sinceRaw) : null, cursor, limit }, feedScrub)
    c.header('Cache-Control', 'no-store')
    return c.json({ returns: page.rows, next_cursor: page.next_cursor, count: page.rows.length, generated_at: new Date().toISOString() })
  } catch (e: any) {
    if (/column .*(delivered_at|tracking_|return_carrier)|relation/.test(String(e?.message))) return c.json({ error: 'ReplyIQ database migration 0035 has not been run yet' }, 503)
    throw e
  } finally { await sql.end() }
})

export const deviceiqAdmin = new Hono<{ Bindings: Bindings; Variables: Vars }>()
deviceiqAdmin.use('*', requireManager)

deviceiqAdmin.get('/status', async (c) => {
  const sql = getDb(c.env)
  try {
    const tok = await tokenStatus(sql)
    const [t] = await sql`SELECT COUNT(*) FILTER (WHERE return_tracking IS NOT NULL AND return_tracking <> '' AND delivered_at IS NULL AND tracking_stale_at IS NULL AND status <> 'closed' AND archived_at IS NULL)::int AS watching,
                                 COUNT(*) FILTER (WHERE delivered_at IS NOT NULL AND status IN ('label_needed','expected'))::int AS delivered_not_received,
                                 COUNT(*) FILTER (WHERE tracking_stale_at IS NOT NULL AND status <> 'closed')::int AS stale,
                                 MAX(tracking_checked_at) AS last_check FROM returns`.catch(() => [{ migration_needed: true }] as any[])
    return c.json({ token: tok, tracking: { configured: rmConfigured(c.env as any), ...t } })
  } finally { await sql.end() }
})

deviceiqAdmin.post('/token', async (c) => {
  const sql = getDb(c.env)
  try {
    const u = c.get('user')
    const r = await issueToken(sql, u.id)
    await logSecurity(sql, { event: 'setting_changed', user_id: u.id, email: u.email, detail: { setting: 'deviceiq_token', action: 'issued', last4: r.last4 } })
    return c.json({ token: r.token, last4: r.last4, note: 'Shown once. Give it to DeviceIQ as: Authorization: Bearer <token>' })
  } finally { await sql.end() }
})

deviceiqAdmin.delete('/token', async (c) => {
  const sql = getDb(c.env)
  try {
    const u = c.get('user')
    await revokeToken(sql)
    await logSecurity(sql, { event: 'setting_changed', user_id: u.id, email: u.email, detail: { setting: 'deviceiq_token', action: 'revoked' } })
    return c.json({ ok: true })
  } finally { await sql.end() }
})

deviceiqAdmin.post('/tracking/check', async (c) => {
  const sql = getDb(c.env)
  try { return c.json(await runTrackingChecks(c.env as any, sql)) } finally { await sql.end() }
})
