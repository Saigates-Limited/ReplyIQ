// Integration (scratch DB, eBay API mocked): eBay conversations → cases, dedup on re-sync, our replies recognised, order
// linked without PII, buyer writing again reopens the case, reply sent into the conversation, and the daily clean-up
// blanks the buyer's username. Run: DATABASE_URL=… npx tsx tests/ebay_sync.itest.ts
import postgres from 'postgres'
import { register } from 'node:module'
register('data:text/javascript,' + encodeURIComponent(`
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export async function resolve(spec, ctx, next) { if (spec.endsWith('?raw')) return { url: new URL(spec, ctx.parentURL).href + '?raw', shortCircuit: true }; return next(spec, ctx) }
export async function load(url, ctx, next) { if (url.endsWith('?raw')) return { format: 'module', source: 'export default ' + JSON.stringify(readFileSync(fileURLToPath(url.slice(0, -4)), 'utf8')), shortCircuit: true }; return next(url, ctx) }`))
const { runEbaySync } = await import('../src/ebaySync')
const { sendEbayMessage, forgetEbayToken } = await import('../src/ebay')
const { encryptToken } = await import('../src/gmail')
const { purgeBuyerData } = await import('../src/security')
const { forgetEbayUser } = await import('../src/ebayDeletion')

const sql = postgres(process.env.DATABASE_URL!, { prepare: false, fetch_types: false, onnotice: () => {} })
let fails = 0
const eq = (n: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}: ${JSON.stringify(got)}${ok ? '' : ` want ${JSON.stringify(want)}`}`) }
const env: any = { EBAY_CLIENT_ID: 'id', EBAY_CLIENT_SECRET: 'secret', EBAY_RUNAME: 'runame', TOKEN_ENC_KEY: Buffer.from(new Uint8Array(32).fill(7)).toString('base64') }

const conv = 'C' + Math.floor(Math.random() * 1e9)
const order: any = { orderId: '12-34567-89012', creationDate: '2026-11-20T10:00:00.000Z', orderPaymentStatus: 'PAID', orderFulfillmentStatus: 'FULFILLED',
  buyer: { username: 'sam_buyer99', buyerRegistrationAddress: { fullName: 'Sam Taylor' } }, pricingSummary: { total: { value: '289.00', currency: 'GBP' } },
  lineItems: [{ legacyItemId: '111', title: 'Apple iPhone 13 128GB', quantity: 1 }], paymentSummary: { refunds: [] } }
let messages: any[] = [
  { messageId: conv + '-1', messageBody: 'Hi, my phone gets very hot when charging.<br>Order 12-34567-89012', createdDate: '2026-12-01T10:00:00.000Z', senderUsername: 'sam_buyer99', recipientUsername: 'saigates' },
  { messageId: conv + '-2', messageBody: 'Sorry to hear that, please stop using it.', createdDate: '2026-12-01T11:00:00.000Z', senderUsername: 'saigates', recipientUsername: 'sam_buyer99' },
]
const sent: any[] = []
globalThis.fetch = (async (url: any, init: any = {}) => {
  const u = String(url)
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  if (u.endsWith('/identity/v1/oauth2/token')) return json({ access_token: 'AT', expires_in: 7200 })
  if (u.includes('/commerce/message/v1/conversation?')) return json({ conversations: [{ conversationId: conv, conversationTitle: 'Re: Apple iPhone 13', referenceId: '111', referenceType: 'LISTING' }], total: 1 })
  if (u.includes(`/commerce/message/v1/conversation/${conv}?`)) return json({ conversationTitle: 'Re: Apple iPhone 13', messages, total: messages.length })
  if (u.endsWith('/commerce/message/v1/conversation/send_message')) { const b = JSON.parse(init.body); sent.push(b); return json({ messageId: conv + '-S' + sent.length, createdDate: new Date().toISOString() }, 201) }
  if (u.includes('/sell/fulfillment/v1/order/12-34567-89012/shipping_fulfillment')) return json({ fulfillments: [{ shippingCarrierCode: 'Royal Mail', shipmentTrackingNumber: 'XM1GB', shippedDate: '2026-11-21T09:00:00Z' }] })
  if (u.includes('/sell/fulfillment/v1/order/12-34567-89012')) return json(order)
  if (u.includes('/sell/fulfillment/v1/order?')) return json({ orders: [order] })
  return json({ errors: [{ message: 'unexpected ' + u }] }, 500)
}) as any

await sql`DELETE FROM app_settings WHERE key = 'ebay_token'`; forgetEbayToken()
await sql`INSERT INTO ebay_connection (id, username, refresh_token_enc) VALUES (1, 'saigates', ${await encryptToken(env, 'RT')})
          ON CONFLICT (id) DO UPDATE SET username = 'saigates', refresh_token_enc = EXCLUDED.refresh_token_enc, sync_cursor = NULL`

const r1 = await runEbaySync(env, sql)
eq('first sync', { c: r1!.casesNew, m: r1!.messagesNew, err: r1!.error ?? null, skipped: r1!.skipped }, { c: 1, m: 2, err: null, skipped: [] })
const [k] = await sql`SELECT * FROM cases WHERE ebay_conversation_id = ${conv}`
eq('case fields', { ch: k.channel, first: k.customer_first_name, order: k.order_id, buyer: k.ebay_buyer, item: k.ebay_item_id, battery: k.battery_flag, track: k.tracking_number, src: k.source }, { ch: 'ebay', first: 'Sam', order: '12-34567-89012', buyer: 'sam_buyer99', item: '111', battery: true, track: 'XM1GB', src: 'ebay' })
eq('order facts hold no PII', /sam_buyer99|Taylor/.test(JSON.stringify(k.ebay_order)), false)
eq('directions', (await sql`SELECT direction, sender FROM messages WHERE case_id = ${k.id} ORDER BY sent_at`).map((m: any) => m.direction + ':' + m.sender), ['inbound:Customer (eBay)', 'outbound:Saigates (eBay)'])
eq('HTML stripped', (await sql`SELECT body FROM messages WHERE ebay_message_id = ${conv + '-1'}`)[0].body, 'Hi, my phone gets very hot when charging.\nOrder 12-34567-89012')

const r2 = await runEbaySync(env, sql)
eq('re-sync adds nothing', { c: r2!.casesNew, m: r2!.messagesNew }, { c: 0, m: 0 })

// Case resolved, then the buyer writes again → reopened
await sql`UPDATE cases SET status = 'resolved' WHERE id = ${k.id}`
messages = [...messages, { messageId: conv + '-3', messageBody: 'It is still hot.', createdDate: '2026-12-02T09:00:00.000Z', senderUsername: 'sam_buyer99', recipientUsername: 'saigates' }]
const r3 = await runEbaySync(env, sql)
eq('new buyer message', r3!.messagesNew, 1)
eq('case reopened', (await sql`SELECT status FROM cases WHERE id = ${k.id}`)[0].status, 'open')

// Reply goes into the same conversation; when eBay lists it on the next sync, it is not imported twice
const s = await sendEbayMessage(env, sql, conv, 'Dear Sam,\n\nPlease stop using and charging the phone.\n\nKind regards,\nCustomer Support Team')
eq('sent into conversation', sent[0]?.conversationId, conv)
await sql`INSERT INTO messages (case_id, direction, sender, body, ebay_message_id, sent_at) VALUES (${k.id}, 'outbound', 'Saigates (eBay) (Test)', 'x', ${s.messageId}, now())`
messages = [...messages, { messageId: s.messageId, messageBody: 'Dear Sam…', createdDate: new Date().toISOString(), senderUsername: 'saigates', recipientUsername: 'sam_buyer99' }]
eq('our reply not imported twice', (await runEbaySync(env, sql))!.messagesNew, 0)

// eBay account deletion: a second buyer's case loses the username everywhere
const [k2] = await sql`INSERT INTO cases (case_ref, subject, status, channel, customer_first_name, source, last_customer_message_at, ebay_conversation_id, ebay_buyer)
  VALUES (${'RIQ-E' + Math.floor(Math.random() * 1e6)}, 'Q', 'open', 'ebay', 'Tom', 'ebay', now(), ${conv + 'b'}, 'tom_seller_x') RETURNING id`
await sql`INSERT INTO messages (case_id, direction, sender, body, sent_at) VALUES (${k2.id}, 'inbound', 'Customer (eBay)', 'Hi, tom_seller_x here. Thanks, Tom', now())`
eq('deletion: cases cleared', await forgetEbayUser(sql, 'TOM_SELLER_X'), 1)
eq('deletion: case blanked', (await sql`SELECT ebay_buyer, customer_first_name FROM cases WHERE id = ${k2.id}`)[0], { ebay_buyer: null, customer_first_name: 'Customer' })
eq('deletion: text scrubbed', (await sql`SELECT body FROM messages WHERE case_id = ${k2.id}`)[0].body.includes('tom_seller_x'), false)
eq('deletion: unknown user', await forgetEbayUser(sql, 'nobody_here'), 0)
await sql`UPDATE cases SET archived_at = now() WHERE id = ${k2.id}`

// Daily clean-up after 90 days: the username goes, and is scrubbed from the text
await sql`UPDATE cases SET created_at = now() - interval '200 days', last_customer_message_at = now() - interval '200 days' WHERE id = ${k.id}`
await sql`INSERT INTO messages (case_id, direction, sender, body, sent_at) VALUES (${k.id}, 'inbound', 'Customer (eBay)', 'This is sam_buyer99 again', now() - interval '200 days')`
await sql`UPDATE messages SET sent_at = now() - interval '200 days' WHERE case_id = ${k.id}`
const pr = await purgeBuyerData(sql, (t) => t)
eq('purged', pr.ids.includes(k.id), true)
eq('username blanked', (await sql`SELECT ebay_buyer FROM cases WHERE id = ${k.id}`)[0].ebay_buyer, null)
eq('username scrubbed from text', (await sql`SELECT count(*)::int AS n FROM messages WHERE case_id = ${k.id} AND body ILIKE '%sam_buyer99%'`)[0].n, 0)

await sql`UPDATE cases SET archived_at = now() WHERE id = ${k.id}`
await sql`DELETE FROM ebay_connection`
await sql.end()
if (fails) { console.log(`${fails} failed`); process.exit(1) }
