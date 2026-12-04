// eBay routes: connection (Settings), the order on a case, and the OAuth callback.
// Nothing here sends a message: replies go through POST /api/drafts/:id/send like every other channel.
import { Hono } from 'hono'
import { getDb, type Bindings, type Sql } from '../db'
import { requireManager, type Vars } from '../auth'
import { encryptToken } from '../gmail'
import {
  ebayConfigured, ebayConsentUrl, exchangeEbayCode, ebayUsername, getEbayConnection, ebayFetch, forgetEbayToken, ebayScopes,
  getEbayOrder, ordersForBuyer, attachEbayOrderToCase, EbayError, EBAY_MAX_MESSAGE,
} from '../ebay'
import { runEbaySync } from '../ebaySync'
import { logSecurity } from '../security'
import { EBAY_DELETION_PATH, endpointUrl, challengeResponse, handleDeletionNotification } from '../ebayDeletion'

export const ebayApi = new Hono<{ Bindings: Bindings; Variables: Vars }>()

const fail = (c: any, e: any) => {
  const status = e instanceof EbayError ? e.status : /relation "ebay_connection"|column "ebay_/.test(String(e?.message)) ? 503 : 500
  return c.json({ error: status === 503 && !(e instanceof EbayError) ? 'Run db/migrations/0036_ebay.sql first' : String(e?.message ?? e) }, status)
}
async function migrated(sql: Sql) {
  const [r] = await sql`SELECT 1 FROM information_schema.tables WHERE table_name = 'ebay_connection'`
  return !!r
}

// GET /api/ebay/status
ebayApi.get('/status', async (c) => {
  const sql = getDb(c.env)
  try {
    const mig = await migrated(sql)
    const conn = mig ? await getEbayConnection(sql) : null
    const [counts] = mig ? await sql`SELECT COUNT(*) FILTER (WHERE channel = 'ebay')::int AS cases, COUNT(*) FILTER (WHERE channel = 'ebay' AND status <> 'resolved' AND archived_at IS NULL)::int AS open FROM cases` : [{ cases: 0, open: 0 }]
    return c.json({
      configured: ebayConfigured(c.env), migration_applied: mig, scopes: ebayScopes(c.env), max_message: EBAY_MAX_MESSAGE,
      callback_url: `${new URL(c.req.url).origin}/auth/ebay/callback`,
      connection: conn ? { username: conn.username, connected_at: conn.connected_at, refresh_expires_at: conn.refresh_expires_at, last_sync_at: conn.last_sync_at, last_sync_status: conn.last_sync_status, last_sync_error: conn.last_sync_error } : null,
      cases: counts,
    })
  } catch (e) { return fail(c, e) } finally { await sql.end() }
})

// POST /api/ebay/connect (manager) → eBay consent page URL
ebayApi.post('/connect', requireManager, async (c) => {
  const sql = getDb(c.env)
  try {
    if (!(await migrated(sql))) return c.json({ error: 'Run db/migrations/0036_ebay.sql first' }, 503)
    const state = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('')
    await sql`DELETE FROM oauth_states WHERE created_at < now() - INTERVAL '15 minutes'`
    await sql`INSERT INTO oauth_states (state, user_id, label) VALUES (${state}, ${c.get('user').id}, 'ebay')`
    return c.json({ url: ebayConsentUrl(c.env, state) })
  } catch (e) { return fail(c, e) } finally { await sql.end() }
})

// POST /api/ebay/disconnect (manager) — forget the token. Cases and messages stay.
ebayApi.post('/disconnect', requireManager, async (c) => {
  const sql = getDb(c.env)
  try {
    await sql`DELETE FROM ebay_connection WHERE id = 1`
    await sql`DELETE FROM app_settings WHERE key = 'ebay_token'`
    forgetEbayToken()
    await logSecurity(sql, { event: 'ebay_disconnected', user_id: c.get('user').id } as any).catch(() => {})
    return c.json({ ok: true })
  } catch (e) { return fail(c, e) } finally { await sql.end() }
})

// POST /api/ebay/test (manager) → read one page of conversations
ebayApi.post('/test', requireManager, async (c) => {
  const sql = getDb(c.env)
  try {
    const conn = await getEbayConnection(sql)
    if (!conn) return c.json({ ok: false, detail: 'Not connected yet. Press Connect eBay.' })
    const d = await ebayFetch<{ total?: number }>(c.env, sql, `/commerce/message/v1/conversation?conversation_type=FROM_MEMBERS&limit=1`)
    return c.json({ ok: true, detail: `Connected as ${conn.username}. ${d?.total ?? 0} buyer conversation(s) on eBay.` })
  } catch (e: any) { return c.json({ ok: false, detail: String(e?.message ?? e) }) } finally { await sql.end() }
})

// POST /api/ebay/sync (manager) → read new eBay messages now
ebayApi.post('/sync', requireManager, async (c) => {
  const sql = getDb(c.env)
  try {
    const r = await runEbaySync(c.env, sql)
    if (!r) return c.json({ error: 'eBay is not connected' }, 409)
    return c.json(r)
  } catch (e) { return fail(c, e) } finally { await sql.end() }
})

// ───────── The order on a case ─────────
async function loadCase(sql: Sql, id: number) {
  const [k] = await sql`SELECT id, channel, order_id, ebay_buyer, ebay_item_id, ebay_order, ebay_synced_at, ebay_conversation_id FROM cases WHERE id = ${id}`
  return k as any
}

// GET /api/ebay/cases/:id → order facts (refreshed from eBay when older than 30 min) + other recent orders from this buyer
ebayApi.get('/cases/:id', async (c) => {
  const sql = getDb(c.env)
  try {
    const k = await loadCase(sql, Number(c.req.param('id')))
    if (!k) return c.json({ error: 'Case not found' }, 404)
    if (k.channel !== 'ebay') return c.json({ not_ebay: true })
    let facts = k.ebay_order
    const stale = !k.ebay_synced_at || Date.now() - new Date(k.ebay_synced_at).getTime() > 30 * 60_000
    let warning: string | null = null
    if (ebayConfigured(c.env) && k.order_id && stale) {
      try { const o = await getEbayOrder(c.env, sql, k.order_id); if (o) facts = await attachEbayOrderToCase(c.env, sql, k.id, o) }
      catch (e: any) { warning = `Showing saved details; eBay could not be reached (${String(e?.message ?? e).slice(0, 120)})` }
    }
    let others: any[] = []
    if (ebayConfigured(c.env) && k.ebay_buyer) {
      try { others = (await ordersForBuyer(c.env, sql, k.ebay_buyer)).filter((o: any) => o.orderId !== k.order_id).slice(0, 5).map((o: any) => ({ order: o.orderId, placed: o.creationDate, total: o.pricingSummary?.total?.value ?? null, title: o.lineItems?.[0]?.title ?? null })) } catch { /* optional */ }
    }
    return c.json({
      buyer: k.ebay_buyer, item_id: k.ebay_item_id, order: facts ?? null, other_orders: others, warning,
      links: { order: k.order_id ? `https://www.ebay.co.uk/sh/ord/details?orderid=${encodeURIComponent(k.order_id)}` : null, item: k.ebay_item_id ? `https://www.ebay.co.uk/itm/${encodeURIComponent(k.ebay_item_id)}` : null, messages: 'https://mesg.ebay.co.uk/mesgweb/ViewMessages/0' },
    })
  } catch (e) { return fail(c, e) } finally { await sql.end() }
})

// POST /api/ebay/cases/:id/link {order_id} → link an eBay order the buyer quoted (must belong to this buyer)
ebayApi.post('/cases/:id/link', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { order_id?: string }
  const ref = String(body.order_id ?? '').trim()
  if (!/^\d{2}-\d{5}-\d{5}$/.test(ref) && !/^\d{9,15}(-\d{9,15})?$/.test(ref)) return c.json({ error: 'Enter the eBay order number, e.g. 12-34567-89012' }, 400)
  const sql = getDb(c.env)
  try {
    const k = await loadCase(sql, Number(c.req.param('id')))
    if (!k) return c.json({ error: 'Case not found' }, 404)
    if (k.channel !== 'ebay') return c.json({ error: 'Only eBay cases can be linked to an eBay order' }, 400)
    const o = await getEbayOrder(c.env, sql, ref)
    if (!o) return c.json({ error: `eBay has no order ${ref} on this account` }, 404)
    if (k.ebay_buyer && String(o.buyer?.username ?? '').toLowerCase() !== String(k.ebay_buyer).toLowerCase()) return c.json({ error: `Order ${ref} was placed by a different buyer` }, 409)
    const facts = await attachEbayOrderToCase(c.env, sql, k.id, o)
    await sql`INSERT INTO messages (case_id, direction, sender, body, kind, sent_at) VALUES (${k.id}, 'inbound', 'ReplyIQ', ${`eBay order ${facts.order} linked by ${c.get('user').name}.`}, 'event', now())`.catch(() => {})
    return c.json({ ok: true, order: facts })
  } catch (e) { return fail(c, e) } finally { await sql.end() }
})

// ───────── Public callback (mounted BEFORE requireAuth; the one-time state ties it to a logged-in manager) ─────────
export const ebayCallback = new Hono<{ Bindings: Bindings }>()
ebayCallback.get('/auth/ebay/callback', async (c) => {
  const url = new URL(c.req.url)
  const code = url.searchParams.get('code'), state = url.searchParams.get('state'), err = url.searchParams.get('error')
  const back = (msg: string, ok = false) => c.redirect(`/settings?${ok ? 'ok' : 'error'}=${encodeURIComponent(msg)}#ebay-card`)
  if (err) return back(`eBay returned: ${url.searchParams.get('error_description') || err}`)
  if (!code || !state) return back('eBay did not send a code. Press Connect eBay again.')
  const sql = getDb(c.env)
  try {
    const [st] = await sql`DELETE FROM oauth_states WHERE state = ${state} AND label = 'ebay' AND created_at > now() - INTERVAL '15 minutes' RETURNING user_id`
    if (!st) return back('The connect link expired. Press Connect eBay again.')
    const [u] = await sql`SELECT role FROM users WHERE id = ${st.user_id} AND is_active`
    if (u?.role !== 'manager') return back('Only a manager can connect eBay.')
    const tok = await exchangeEbayCode(c.env, code)
    if (!tok.refresh_token) return back('eBay did not return a refresh token. Try again.')
    const username = await ebayUsername(tok.access_token)
    const enc = await encryptToken(c.env, tok.refresh_token)
    const exp = tok.refresh_token_expires_in ? new Date(Date.now() + tok.refresh_token_expires_in * 1000) : null
    await sql`INSERT INTO ebay_connection (id, username, refresh_token_enc, refresh_expires_at, scopes, connected_by)
              VALUES (1, ${username}, ${enc}, ${exp}, ${ebayScopes(c.env).join(' ')}, ${st.user_id})
              ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, refresh_token_enc = EXCLUDED.refresh_token_enc, refresh_expires_at = EXCLUDED.refresh_expires_at,
                scopes = EXCLUDED.scopes, connected_by = EXCLUDED.connected_by, connected_at = now(), last_sync_status = NULL, last_sync_error = NULL`
    await sql`DELETE FROM app_settings WHERE key = 'ebay_token'`
    forgetEbayToken()
    await logSecurity(sql, { event: 'ebay_connected', user_id: st.user_id, detail: { username } } as any).catch(() => {})
    return back(`Connected eBay account ${username}`, true)
  } catch (e: any) {
    return back(String(e?.message ?? e))
  } finally {
    await sql.end()
  }
})

// ───────── Marketplace Account Deletion (public; eBay requires it for production keys) ─────────
ebayCallback.get(EBAY_DELETION_PATH, async (c) => {
  const code = c.req.query('challenge_code')
  const token = c.env.EBAY_VERIFICATION_TOKEN
  if (!code) return c.json({ error: 'challenge_code missing' }, 400)
  if (!token) return c.json({ error: 'EBAY_VERIFICATION_TOKEN is not set' }, 503)
  return c.json({ challengeResponse: await challengeResponse(code, token, endpointUrl(c.req.url)) })
})
ebayCallback.post(EBAY_DELETION_PATH, async (c) => {
  const body = await c.req.text()
  const sig = c.req.header('x-ebay-signature') ?? null
  const work = (async () => {
    const sql = getDb(c.env)
    try { await handleDeletionNotification(c.env, sql, body, sig) } catch (e) { console.error('ebay deletion failed', e) } finally { await sql.end() }
  })()
  try { c.executionCtx.waitUntil(work) } catch { await work }
  return c.body(null, 204)
})
