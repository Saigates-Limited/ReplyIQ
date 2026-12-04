// eBay (Saigates eBay seller account) — OAuth, Message API, order lookup, and the sync that turns buyer messages into cases.
//
// Auth: an eBay Developers Program app (production keyset). A manager presses "Connect eBay" in Settings, signs in to the
// seller account on eBay's consent page, and eBay sends them back to /auth/ebay/callback (the RuName's "auth accepted URL").
// The refresh token (valid 18 months) is stored encrypted with TOKEN_ENC_KEY in ebay_connection; 2-hour access tokens are
// cached encrypted in app_settings. Secrets: EBAY_CLIENT_ID (App ID), EBAY_CLIENT_SECRET (Cert ID), EBAY_RUNAME.
//
// Messages: Commerce Message API (conversation_type FROM_MEMBERS). Replies go back into the same eBay conversation, so they
// stay on eBay: never an email address, phone number or link that takes the buyer off eBay (serverChecks enforces it).
//
// Privacy: ebayOrderFacts() is the ONLY order data that reaches OpenAI. It holds no name, username, email, phone or address.
import type { Bindings, Sql } from './db'
import { encryptToken, decryptToken } from './gmail'

export const EBAY_API = 'https://api.ebay.com'
export const EBAY_AUTH = 'https://auth.ebay.com/oauth2/authorize'
export const EBAY_IDENTITY = 'https://apiz.ebay.com/commerce/identity/v1/user/'
export const EBAY_SCOPES = [
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/commerce.message',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly',
  'https://api.ebay.com/oauth/api_scope/commerce.identity.readonly',
]
/** eBay's limit for one message. */
export const EBAY_MAX_MESSAGE = 2000
/** How far back the first sync reads. */
export const EBAY_FIRST_SYNC_DAYS = 14

export class EbayError extends Error {
  constructor(msg: string, public status = 502) { super(msg); this.name = 'EbayError' }
}

export const ebayConfigured = (env: Bindings) => Boolean(env.EBAY_CLIENT_ID && env.EBAY_CLIENT_SECRET && env.EBAY_RUNAME)
export const ebayScopes = (env: Bindings) => (env.EBAY_SCOPES ? String(env.EBAY_SCOPES).split(/[\s,]+/).filter(Boolean) : EBAY_SCOPES)
const basic = (env: Bindings) => 'Basic ' + btoa(`${env.EBAY_CLIENT_ID}:${env.EBAY_CLIENT_SECRET}`)

export function ebayConsentUrl(env: Bindings, state: string) {
  if (!ebayConfigured(env)) throw new EbayError('eBay is not set up (EBAY_CLIENT_ID / EBAY_CLIENT_SECRET / EBAY_RUNAME are not set)', 503)
  const q = new URLSearchParams({ client_id: env.EBAY_CLIENT_ID!, redirect_uri: env.EBAY_RUNAME!, response_type: 'code', scope: ebayScopes(env).join(' '), state, prompt: 'login' })
  return `${EBAY_AUTH}?${q}`
}

async function tokenCall(env: Bindings, body: Record<string, string>) {
  const res = await fetch(`${EBAY_API}/identity/v1/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basic(env) },
    body: new URLSearchParams(body),
  })
  const j: any = await res.json().catch(() => ({}))
  if (!res.ok || !j.access_token) throw new EbayError(`eBay token request failed (${res.status}): ${j.error_description || j.error || 'no access token'}`, res.status === 400 || res.status === 401 ? 503 : 502)
  return j as { access_token: string; expires_in: number; refresh_token?: string; refresh_token_expires_in?: number }
}

/** Authorization code → tokens (the consent page callback). */
export const exchangeEbayCode = (env: Bindings, code: string) =>
  tokenCall(env, { grant_type: 'authorization_code', code, redirect_uri: env.EBAY_RUNAME! })

/** The seller account's eBay username (Identity API). */
export async function ebayUsername(accessToken: string): Promise<string> {
  const res = await fetch(EBAY_IDENTITY, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } })
  const j: any = await res.json().catch(() => ({}))
  if (!res.ok || !j.username) throw new EbayError(`eBay did not return the account's username (${res.status})`)
  return String(j.username)
}

export type EbayConnection = { username: string; refresh_token_enc: string; refresh_expires_at: string | null; sync_cursor: string | null; last_sync_at: string | null; last_sync_status: string | null; last_sync_error: string | null; connected_at: string }
export async function getEbayConnection(sql: Sql): Promise<EbayConnection | null> {
  try { const [r] = await sql`SELECT * FROM ebay_connection WHERE id = 1`; return (r as any) ?? null } catch { return null }
}

// ───────── Access token (2 hours, refreshed from the stored refresh token) ─────────
let memToken: { token: string; exp: number } | null = null
const TOKEN_KEY = 'ebay_token'

export async function ebayToken(env: Bindings, sql: Sql, force = false): Promise<string> {
  if (!ebayConfigured(env)) throw new EbayError('eBay is not set up (EBAY_CLIENT_ID / EBAY_CLIENT_SECRET / EBAY_RUNAME are not set)', 503)
  const fresh = (t: { exp: number } | null | undefined) => !!t && t.exp - Date.now() > 5 * 60_000
  if (!force && fresh(memToken)) return memToken!.token
  if (!force && env.TOKEN_ENC_KEY) {
    try {
      const [r] = await sql`SELECT value FROM app_settings WHERE key = ${TOKEN_KEY}`
      const v = (typeof r?.value === 'string' ? JSON.parse(r.value) : r?.value) as { enc: string; exp: number } | undefined
      if (v && fresh(v)) { memToken = { token: await decryptToken(env, v.enc), exp: v.exp }; return memToken.token }
    } catch { /* fall through */ }
  }
  const conn = await getEbayConnection(sql)
  if (!conn) throw new EbayError('eBay is not connected yet. A manager presses Connect eBay in Settings.', 503)
  const t = await tokenCall(env, { grant_type: 'refresh_token', refresh_token: await decryptToken(env, conn.refresh_token_enc), scope: ebayScopes(env).join(' ') })
  memToken = { token: t.access_token, exp: Date.now() + (Number(t.expires_in) || 7200) * 1000 }
  if (env.TOKEN_ENC_KEY) {
    const value = { enc: await encryptToken(env, memToken.token), exp: memToken.exp }
    await sql`INSERT INTO app_settings (key, value, updated_at) VALUES (${TOKEN_KEY}, ${sql.json(value as any)}, now())
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`.catch(() => {})
  }
  return memToken.token
}
export function forgetEbayToken() { memToken = null }

/** One REST call. Retries once with a new token on 401, and once after a 429. */
export async function ebayFetch<T = any>(env: Bindings, sql: Sql, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const call = async (token: string) => fetch(`${EBAY_API}${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Language': 'en-GB', 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_GB', ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  let res = await call(await ebayToken(env, sql))
  if (res.status === 401) res = await call(await ebayToken(env, sql, true))
  if (res.status === 429) { await new Promise((r) => setTimeout(r, 1500)); res = await call(await ebayToken(env, sql)) }
  if (res.status === 204) return undefined as T
  const j: any = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = (j?.errors ?? []).map((e: any) => e.longMessage || e.message).filter(Boolean).join('; ') || res.statusText
    throw new EbayError(res.status === 403 ? `eBay refused (403): ${msg}. Check the app has the scopes ${ebayScopes(env).map((s) => s.split('/').pop()).join(', ')} and reconnect.` : `eBay API error ${res.status}: ${msg}`, res.status === 403 ? 403 : res.status === 404 ? 404 : 502)
  }
  return j as T
}

// ───────── Message API ─────────
export type EbayMessage = { messageId: string; messageBody?: string; subject?: string; createdDate: string; senderUsername?: string; recipientUsername?: string; messageMedia?: { mediaName?: string; mediaType?: string; mediaUrl?: string }[] }
export type EbayConversation = { conversationId: string; conversationStatus?: string; conversationTitle?: string; conversationType?: string; createdDate?: string; latestMessage?: EbayMessage; referenceId?: string; referenceType?: string; unreadCount?: number }

export async function listConversations(env: Bindings, sql: Sql, since: Date, max = 200): Promise<EbayConversation[]> {
  const out: EbayConversation[] = []
  for (let offset = 0; offset < max; offset += 50) {
    const q = new URLSearchParams({ conversation_type: 'FROM_MEMBERS', start_time: since.toISOString(), limit: '50', offset: String(offset) })
    const d = await ebayFetch<{ conversations?: EbayConversation[]; next?: string }>(env, sql, `/commerce/message/v1/conversation?${q}`)
    out.push(...(d.conversations ?? []))
    if (!d.next || !(d.conversations ?? []).length) break
  }
  return out
}

export async function conversationMessages(env: Bindings, sql: Sql, conversationId: string, max = 200): Promise<{ title: string | null; messages: EbayMessage[] }> {
  const msgs: EbayMessage[] = []
  let title: string | null = null
  for (let offset = 0; offset < max; offset += 50) {
    const q = new URLSearchParams({ conversation_type: 'FROM_MEMBERS', limit: '50', offset: String(offset) })
    const d = await ebayFetch<{ messages?: EbayMessage[]; conversationTitle?: string; next?: string }>(env, sql, `/commerce/message/v1/conversation/${encodeURIComponent(conversationId)}?${q}`)
    title = title ?? d.conversationTitle ?? null
    msgs.push(...(d.messages ?? []))
    if (!d.next || !(d.messages ?? []).length) break
  }
  return { title, messages: msgs.sort((a, b) => Date.parse(a.createdDate) - Date.parse(b.createdDate)) }
}

/** Reply inside an existing conversation. Returns eBay's message id. */
export async function sendEbayMessage(env: Bindings, sql: Sql, conversationId: string, text: string): Promise<{ messageId: string; createdDate: string | null }> {
  const body = text.trim()
  if (!body) throw new EbayError('The reply is empty', 400)
  if (body.length > EBAY_MAX_MESSAGE) throw new EbayError(`eBay messages can be at most ${EBAY_MAX_MESSAGE} characters (this one is ${body.length}). Shorten it.`, 400)
  const r = await ebayFetch<{ messageId?: string; createdDate?: string }>(env, sql, '/commerce/message/v1/conversation/send_message', { method: 'POST', body: { conversationId, messageText: body } })
  if (!r?.messageId) throw new EbayError('eBay accepted the message but returned no message id')
  return { messageId: String(r.messageId), createdDate: r.createdDate ?? null }
}

/** Plain text from an eBay message body (it can carry simple HTML). */
export function ebayText(body: string | null | undefined): string {
  return String(body ?? '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p[^>]*>/gi, '\n\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

// ───────── Orders (Fulfillment API) ─────────
/** eBay order numbers: "12-34567-89012" (current format). */
export const EBAY_ORDER_RE = /\b\d{2}-\d{5}-\d{5}\b/g
export const ebayOrderRefsInText = (t: string) => [...new Set(String(t ?? '').match(EBAY_ORDER_RE) ?? [])]

export type EbayOrder = any // raw Fulfillment API order (staff-facing; contains PII)

export async function getEbayOrder(env: Bindings, sql: Sql, orderId: string): Promise<EbayOrder | null> {
  try { return await ebayFetch(env, sql, `/sell/fulfillment/v1/order/${encodeURIComponent(orderId)}`) } catch (e) { if (e instanceof EbayError && e.status === 404) return null; throw e }
}

export async function shippingFulfillments(env: Bindings, sql: Sql, orderId: string): Promise<any[]> {
  try { return (await ebayFetch<{ fulfillments?: any[] }>(env, sql, `/sell/fulfillment/v1/order/${encodeURIComponent(orderId)}/shipping_fulfillment`)).fulfillments ?? [] } catch { return [] }
}

/** This buyer's orders in the last `days` days, newest first (optionally only those containing the listing). */
export async function ordersForBuyer(env: Bindings, sql: Sql, buyer: string, opts: { itemId?: string | null; days?: number } = {}): Promise<EbayOrder[]> {
  const from = new Date(Date.now() - (opts.days ?? 90) * 86400_000).toISOString()
  const found: EbayOrder[] = []
  for (let offset = 0; offset < 600; offset += 200) {
    const q = new URLSearchParams({ filter: `creationdate:[${from}..]`, limit: '200', offset: String(offset) })
    const d = await ebayFetch<{ orders?: EbayOrder[]; next?: string }>(env, sql, `/sell/fulfillment/v1/order?${q}`)
    found.push(...(d.orders ?? []).filter((o: any) => String(o?.buyer?.username ?? '').toLowerCase() === buyer.toLowerCase()))
    if (!d.next || !(d.orders ?? []).length) break
  }
  const withItem = opts.itemId ? found.filter((o: any) => (o.lineItems ?? []).some((l: any) => String(l.legacyItemId) === String(opts.itemId))) : []
  return (withItem.length ? withItem : found).sort((a: any, b: any) => Date.parse(b.creationDate) - Date.parse(a.creationDate))
}

/** The order a conversation is about: an order number the buyer quotes, else their latest order for this listing, else their latest order. */
export async function matchEbayOrder(env: Bindings, sql: Sql, buyer: string, itemId: string | null, texts: string[]): Promise<EbayOrder | null> {
  for (const ref of texts.flatMap(ebayOrderRefsInText)) {
    const o = await getEbayOrder(env, sql, ref)
    if (o && String(o?.buyer?.username ?? '').toLowerCase() === buyer.toLowerCase()) return o
  }
  return (await ordersForBuyer(env, sql, buyer, { itemId }))[0] ?? null
}

/** NON-PII summary of an order: what staff see on the case and what the AI is given. Never names, usernames or addresses. */
export function ebayOrderFacts(o: EbayOrder, fulfillments: any[] = []) {
  const money = (m: any) => (m?.value != null ? `${m.currency ?? 'GBP'} ${Number(m.value).toFixed(2)}` : null)
  return {
    order: String(o.orderId ?? o.legacyOrderId ?? ''),
    placed: o.creationDate ?? null,
    payment_status: o.orderPaymentStatus ?? null,
    fulfilment_status: o.orderFulfillmentStatus ?? null,
    total: money(o.pricingSummary?.total),
    cancel_status: o.cancelStatus?.cancelState ?? null,
    items: (o.lineItems ?? []).slice(0, 20).map((l: any) => ({ title: String(l.title ?? '').slice(0, 200), quantity: l.quantity ?? 1, item_id: l.legacyItemId ?? null, price: money(l.total ?? l.lineItemCost), status: l.lineItemFulfillmentStatus ?? null })),
    shipments: fulfillments.slice(0, 10).map((f: any) => ({ carrier: f.shippingCarrierCode ?? null, tracking: f.shipmentTrackingNumber ?? null, sent: f.shippedDate ?? null })),
    refunds: (o.paymentSummary?.refunds ?? []).slice(0, 10).map((r: any) => ({ amount: money(r.amount), date: r.refundDate ?? null, status: r.refundStatus ?? null })),
  }
}

/** Buyer's first name from the order (for "Dear …"), or null. */
export function ebayFirstName(o: EbayOrder | null): string | null {
  const full = String(o?.buyer?.buyerRegistrationAddress?.fullName ?? o?.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo?.fullName ?? '').trim()
  const first = full.split(/\s+/)[0] ?? ''
  return /^[A-Za-z][A-Za-z'-]{1,30}$/.test(first) ? first[0].toUpperCase() + first.slice(1).toLowerCase() : null
}

export async function attachEbayOrderToCase(env: Bindings, sql: Sql, caseId: number, o: EbayOrder) {
  const facts = ebayOrderFacts(o, await shippingFulfillments(env, sql, o.orderId))
  const firstShip = facts.shipments.find((s) => s.tracking)
  await sql`UPDATE cases SET ebay_order = ${sql.json(facts as any)}, order_id = ${facts.order}, ebay_synced_at = now(),
              tracking_number = COALESCE(tracking_number, ${firstShip?.tracking ?? null}),
              device_model = COALESCE(device_model, ${facts.items[0]?.title?.slice(0, 120) ?? null}),
              refund_issued = CASE WHEN ${facts.refunds.some((r: { status: string | null }) => /REFUNDED|SUCCESS/i.test(String(r.status)))} THEN TRUE ELSE refund_issued END
            WHERE id = ${caseId}`
  return facts
}
