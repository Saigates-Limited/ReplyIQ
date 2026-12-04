// eBay buyer messages → ReplyIQ cases (read-only towards eBay; nothing is sent from here).
//
// Runs from the 15-minute cron and from Settings → eBay → Sync now. Reads every FROM_MEMBERS conversation with activity since
// the last run (first run: the last 14 days), and for each one:
//   • opens one case per conversation (channel = 'ebay'), or reuses it;
//   • adds every message not seen before (dedup on eBay's message id). Messages from our own account are outbound;
//   • links the eBay order: an order number the buyer quotes ("12-34567-89012"), else their latest order for the listing the
//     conversation is about, else their latest order (last 90 days);
//   • reopens a resolved case when the buyer writes again, and sets the tone and the battery/heat flag like the other channels.
import type { Bindings, Sql } from './db'
import { getEbayConnection, listConversations, conversationMessages, matchEbayOrder, attachEbayOrderToCase, ebayFirstName, ebayText, EBAY_FIRST_SYNC_DAYS, type EbayMessage } from './ebay'
import { nextCaseRef } from './sync'
import { classifyTone } from './tone'
import { redactPii } from './ai'

export type EbaySyncResult = { conversations: number; messagesNew: number; casesNew: number; skipped: { conversation: string; reason: string }[]; error?: string }

const SUBJECT = (t: string | null | undefined) => String(t ?? '').replace(/^(?:\s*(?:re|fwd?)\s*:\s*)+/i, '').trim().slice(0, 300) || 'eBay message'

/** Which side wrote a message, given our account's username. */
export function ebayDirection(m: Pick<EbayMessage, 'senderUsername'>, ours: string): 'inbound' | 'outbound' {
  return String(m.senderUsername ?? '').toLowerCase() === ours.toLowerCase() ? 'outbound' : 'inbound'
}
/** The buyer in a conversation: whoever is not us. */
export function otherParty(msgs: Pick<EbayMessage, 'senderUsername' | 'recipientUsername'>[], ours: string): string | null {
  const me = ours.toLowerCase()
  for (const m of msgs) {
    for (const u of [m.senderUsername, m.recipientUsername]) if (u && u.toLowerCase() !== me && !/^ebay$/i.test(u)) return u
  }
  return null
}

export async function runEbaySync(env: Bindings, sql: Sql, opts: { since?: Date } = {}): Promise<EbaySyncResult | null> {
  const conn = await getEbayConnection(sql)
  if (!conn) return null
  const r: EbaySyncResult = { conversations: 0, messagesNew: 0, casesNew: 0, skipped: [] }
  const startedAt = new Date()
  const since = opts.since ?? (conn.sync_cursor ? new Date(new Date(conn.sync_cursor).getTime() - 10 * 60_000) : new Date(Date.now() - EBAY_FIRST_SYNC_DAYS * 86400_000))
  try {
    const convs = await listConversations(env, sql, since)
    r.conversations = convs.length
    for (const cv of convs) {
      try { await syncConversation(env, sql, conn.username, cv.conversationId, cv.referenceType === 'LISTING' ? cv.referenceId ?? null : null, cv.conversationTitle ?? null, r) }
      catch (e: any) { r.skipped.push({ conversation: cv.conversationId, reason: String(e?.message ?? e).slice(0, 200) }) }
    }
    await sql`UPDATE ebay_connection SET sync_cursor = ${startedAt}, last_sync_at = now(), last_sync_status = 'ok', last_sync_error = ${r.skipped.length ? `${r.skipped.length} conversation(s) skipped: ${r.skipped[0].reason}` : null} WHERE id = 1`
  } catch (e: any) {
    r.error = String(e?.message ?? e).slice(0, 500)
    await sql`UPDATE ebay_connection SET last_sync_at = now(), last_sync_status = 'error', last_sync_error = ${r.error} WHERE id = 1`.catch(() => {})
  }
  return r
}

async function syncConversation(env: Bindings, sql: Sql, ours: string, conversationId: string, itemId: string | null, title: string | null, r: EbaySyncResult) {
  const { title: t2, messages } = await conversationMessages(env, sql, conversationId)
  if (!messages.length) return
  const buyer = otherParty(messages, ours)
  if (!buyer) { r.skipped.push({ conversation: conversationId, reason: 'no buyer in conversation' }); return }
  const inbound = messages.filter((m) => ebayDirection(m, ours) === 'inbound')
  if (!inbound.length) return // a conversation we started with no answer yet: nothing for support
  const latestIn = new Date(inbound[inbound.length - 1].createdDate)

  let [kase] = await sql`SELECT id, status, last_customer_message_at, ebay_order FROM cases WHERE ebay_conversation_id = ${conversationId} LIMIT 1`
  let order: any = null
  if (!kase || !kase.ebay_order) {
    try { order = await matchEbayOrder(env, sql, buyer, itemId, inbound.map((m) => ebayText(m.messageBody))) }
    catch (e: any) { r.skipped.push({ conversation: conversationId, reason: `order lookup failed (${String(e?.message ?? e).slice(0, 120)}); case kept without order` }) }
  }
  if (!kase) {
    const ref = await nextCaseRef(sql)
    ;[kase] = await sql`
      INSERT INTO cases (case_ref, subject, status, channel, customer_first_name, order_id, source, last_customer_message_at,
                         ebay_conversation_id, ebay_buyer, ebay_item_id)
      VALUES (${ref}, ${SUBJECT(title ?? t2)}, 'open', 'ebay', ${ebayFirstName(order) ?? 'Customer'}, ${order?.orderId ?? null}, 'ebay', ${latestIn},
              ${conversationId}, ${buyer}, ${itemId})
      RETURNING id, status, last_customer_message_at, ebay_order`
    r.casesNew++
  } else {
    // The daily clean-up blanked the buyer's details: take them again from this conversation so staff can work the case.
    await sql`UPDATE cases SET ebay_buyer = COALESCE(ebay_buyer, ${buyer}), pii_purged_at = NULL WHERE id = ${kase.id} AND pii_purged_at IS NOT NULL`.catch(() => {})
  }
  if (order) {
    await attachEbayOrderToCase(env, sql, kase.id, order).catch((e) => r.skipped.push({ conversation: conversationId, reason: `order not saved (${String(e?.message ?? e).slice(0, 80)})` }))
    const fn = ebayFirstName(order)
    if (fn) await sql`UPDATE cases SET customer_first_name = ${fn} WHERE id = ${kase.id} AND (customer_first_name IS NULL OR customer_first_name = 'Customer')`
  }

  const pendingTone: { id: number; text: string }[] = []
  for (const m of messages) {
    const [exists] = await sql`SELECT 1 FROM messages WHERE ebay_message_id = ${m.messageId}`
    if (exists) continue
    const dir = ebayDirection(m, ours)
    const media = (m.messageMedia ?? []).map((x) => `[${(x.mediaType || 'file').toLowerCase()} on eBay: ${x.mediaName || 'attachment'}]`).join('\n')
    const body = [ebayText(m.messageBody), media].filter(Boolean).join('\n\n').slice(0, 20000)
    if (!body) continue
    const [ins] = await sql`
      INSERT INTO messages (case_id, direction, sender, body, subject, ebay_message_id, sent_at)
      VALUES (${kase.id}, ${dir}, ${dir === 'outbound' ? 'Saigates (eBay)' : 'Customer (eBay)'}, ${body}, ${m.subject ?? null}, ${m.messageId}, ${new Date(m.createdDate)})
      ON CONFLICT DO NOTHING RETURNING id`
    if (!ins) continue
    r.messagesNew++
    if (dir === 'inbound') {
      pendingTone.push({ id: ins.id, text: body })
      if (/\b(hot|heat|heating|overheat|burn|smok|swell|swollen|bulg)/i.test(body)) await sql`UPDATE cases SET battery_flag = TRUE WHERE id = ${kase.id}`
    }
  }
  if (latestIn > new Date(kase.last_customer_message_at)) {
    const [u] = await sql`UPDATE cases SET last_customer_message_at = ${latestIn},
                status = CASE WHEN status IN ('awaiting_customer', 'resolved') AND archived_at IS NULL THEN 'open' ELSE status END, updated_at = now()
              WHERE id = ${kase.id} RETURNING (status = 'open' AND ${kase.status ?? ''} = 'resolved') AS reopened`
    if (u?.reopened) await sql`INSERT INTO messages (case_id, direction, sender, body, kind, sent_at)
                VALUES (${kase.id}, 'inbound', 'ReplyIQ', 'Reopened: the buyer wrote again on eBay after the case was resolved.', 'event', now())`.catch(() => {})
  }
  for (const p of pendingTone.slice(-3)) {
    try {
      const [k] = await sql`SELECT * FROM cases WHERE id = ${kase.id}`
      const tone = await classifyTone(env, redactPii(p.text, k as any))
      if (tone) {
        await sql`UPDATE messages SET tone = ${tone.label}, tone_source = 'ai', tone_model = ${tone.model} WHERE id = ${p.id} AND tone_source IS DISTINCT FROM 'staff'`
        await sql`UPDATE cases SET tone = ${tone.label} WHERE id = ${kase.id}`
      }
    } catch (e) { console.error('ebay tone failed', e) }
  }
}
