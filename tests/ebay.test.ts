// eBay: message parsing, who wrote what, order references, the non-PII order summary the AI sees, the eBay overlay, and the
// eBay-specific reply checks (no contact details, no links, 2,000 characters). No network: pure helpers only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('data:text/javascript,' + encodeURIComponent(`
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export async function resolve(spec, ctx, next) {
  if (spec.endsWith('?raw')) return { url: new URL(spec, ctx.parentURL).href + '?raw', shortCircuit: true }
  return next(spec, ctx)
}
export async function load(url, ctx, next) {
  if (url.endsWith('?raw')) return { format: 'module', source: 'export default ' + JSON.stringify(readFileSync(fileURLToPath(url.slice(0, -4)), 'utf8')), shortCircuit: true }
  return next(url, ctx)
}`))
const eb = await import('../src/ebay')
const sync = await import('../src/ebaySync')
const ai = await import('../src/ai')
const { channelOf, CONNECTED_CHANNELS } = await import('../src/autoReply')

// A made-up order in the Fulfillment API shape.
const order: any = {
  orderId: '12-34567-89012', creationDate: '2026-11-20T10:00:00.000Z', orderPaymentStatus: 'PAID', orderFulfillmentStatus: 'FULFILLED',
  cancelStatus: { cancelState: 'NONE_REQUESTED' },
  buyer: { username: 'sam_buyer99', buyerRegistrationAddress: { fullName: 'SAM TAYLOR', email: 'sam@example.com', primaryPhone: { phoneNumber: '07700900123' }, contactAddress: { addressLine1: '4 Oak Road', postalCode: 'B1 1AA' } } },
  pricingSummary: { total: { value: '289.00', currency: 'GBP' } },
  lineItems: [{ legacyItemId: '1234567890', title: 'Apple iPhone 13 128GB Unlocked - Excellent', quantity: 1, total: { value: '289.00', currency: 'GBP' }, lineItemFulfillmentStatus: 'FULFILLED' }],
  fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: 'Sam Taylor', contactAddress: { addressLine1: '4 Oak Road' } } } }],
  paymentSummary: { refunds: [] },
}
const ships = [{ shippingCarrierCode: 'Royal Mail', shipmentTrackingNumber: 'XM123456789GB', shippedDate: '2026-11-21T09:00:00.000Z' }]

test('ebayText: plain text from simple HTML message bodies', () => {
  assert.equal(eb.ebayText('Hi,<br>Is it unlocked?<br/>Thanks &amp; regards'), 'Hi,\nIs it unlocked?\nThanks & regards')
  assert.equal(eb.ebayText('<p>One</p><p>Two</p>'), 'One\n\nTwo')
  assert.equal(eb.ebayText(null), '')
})

test('order numbers buyers quote', () => {
  assert.deepEqual(eb.ebayOrderRefsInText('My order 12-34567-89012 has not arrived (also 12-34567-89012)'), ['12-34567-89012'])
  assert.deepEqual(eb.ebayOrderRefsInText('Amazon 204-1234567-1234567'), [])
})

test('direction and buyer from the message senders', () => {
  const msgs = [{ senderUsername: 'Sam_Buyer99', recipientUsername: 'saigates' }, { senderUsername: 'saigates', recipientUsername: 'sam_buyer99' }]
  assert.equal(sync.ebayDirection(msgs[0], 'Saigates'), 'inbound')
  assert.equal(sync.ebayDirection(msgs[1], 'SAIGATES'), 'outbound')
  assert.equal(sync.otherParty(msgs, 'saigates'), 'Sam_Buyer99')
  assert.equal(sync.otherParty([{ senderUsername: 'saigates', recipientUsername: 'eBay' }], 'saigates'), null)
})

test('ebayOrderFacts: no name, username, email, phone or address', () => {
  const f = eb.ebayOrderFacts(order, ships)
  assert.equal(f.order, '12-34567-89012')
  assert.equal(f.total, 'GBP 289.00')
  assert.equal(f.items[0].item_id, '1234567890')
  assert.equal(f.shipments[0].tracking, 'XM123456789GB')
  const json = JSON.stringify(f)
  for (const pii of ['sam_buyer99', 'SAM TAYLOR', 'Sam Taylor', 'sam@example.com', '07700900123', 'Oak Road', 'B1 1AA']) assert.ok(!json.includes(pii), pii)
  assert.equal(eb.ebayFirstName(order), 'Sam')
  assert.equal(eb.ebayFirstName({ buyer: {} }), null)
})

const kase: any = { id: 1, case_ref: 'RIQ-2', subject: 'Is it unlocked?', customer_first_name: 'Sam', customer_last_name: null, customer_email: null,
  customer_phone: null, customer_address: null, order_id: '12-34567-89012', device_model: 'Apple iPhone 13 128GB Unlocked', delivery_date: null,
  refund_issued: null, a_to_z_open: null, in_stock: null, approved_repair_price: null, repair_quote_accepted: null, tracking_number: 'XM123456789GB', carrier: 'Royal Mail',
  channel: 'ebay', ebay_buyer: 'sam_buyer99', ebay_order: eb.ebayOrderFacts(order, ships) }

test('buildPayload: eBay cases carry the order summary; the buyer username is redacted', () => {
  const p: any = ai.buildPayload(kase, [{ direction: 'inbound', body: 'Hi, this is sam_buyer99. Order 12-34567-89012 is late.', sent_at: '2026-11-23T10:00:00Z' }])
  assert.match(p.caseInput.sales_channel, /^eBay UK/)
  assert.equal(p.ebayOrder.order, '12-34567-89012')
  assert.ok(!JSON.stringify(p).includes('sam_buyer99'))
  assert.ok(JSON.stringify(p.thread).includes('12-34567-89012'), 'eBay order number survives redaction')
  assert.equal((ai.buildPayload({ ...kase, ebay_order: null }, []) as any).ebayOrder, 'none matched')
  assert.equal('ebayOrder' in (ai.buildPayload({ ...kase, channel: 'amazon' }, []) as any), false)
})

test('system prompt: the eBay overlay only for eBay cases', () => {
  assert.match(ai.assembleSystemPrompt(null, [], 'ebay'), /CHANNEL: eBay/)
  assert.doesNotMatch(ai.assembleSystemPrompt(null, [], 'amazon'), /CHANNEL: eBay/)
  assert.doesNotMatch(ai.assembleSystemPrompt(null, [], 'shopify'), /CHANNEL: eBay/)
  assert.equal(ai.promptChannel(kase), 'ebay')
})

test('serverChecks: eBay replies stay on eBay', () => {
  const reply = (s: string) => `Dear Sam,\n\n${s}\n\nKind regards,\nCustomer Support Team`
  const rules = (t: string, k = kase) => ai.serverChecks(reply(t), k).map((f) => f.rule)
  assert.deepEqual(rules('Yes, it is unlocked and works on every UK network. Your order 12-34567-89012 was sent with Royal Mail, tracking XM123456789GB.'), [])
  assert.ok(rules('Please email us at help@saigates.co.uk.').includes('ebay_contact_details'))
  assert.ok(rules('Call us on 0121 823 1456.').some((r) => r === 'ebay_contact_details' || r === 'pii'))
  assert.ok(rules('See https://saisales.co.uk for more.').includes('ebay_links'))
  assert.ok(rules('Have a look at saisales.co.uk for more.').includes('ebay_links'))
  assert.ok(rules('Send us a message on WhatsApp.').includes('ebay_off_platform'))
  assert.ok(rules('You can also buy it on Amazon.').includes('ebay_other_channel'))
  assert.ok(rules('x'.repeat(2100)).includes('ebay_length'))
  // Amazon cases are unaffected by the eBay rules
  assert.ok(!rules('Have a look at icloud.com/find.', { ...kase, channel: 'amazon' }).includes('ebay_links'))
})

test('closed-day replies recognise eBay cases', () => {
  assert.equal(channelOf({ channel: 'ebay' }), 'ebay')
  assert.ok(CONNECTED_CHANNELS.includes('ebay'))
})

test('sendEbayMessage refuses empty and over-long text before calling eBay', async () => {
  await assert.rejects(eb.sendEbayMessage({} as any, {} as any, 'c1', '   '), /empty/)
  await assert.rejects(eb.sendEbayMessage({} as any, {} as any, 'c1', 'x'.repeat(2001)), /at most 2000/)
})

test('consent URL carries the RuName, scopes and state', () => {
  const env: any = { EBAY_CLIENT_ID: 'Saigates-ReplyIQ-PRD-abc', EBAY_CLIENT_SECRET: 'PRD-secret', EBAY_RUNAME: 'Saigates_Limit-Saigates-ReplyI-xyz' }
  const u = new URL(eb.ebayConsentUrl(env, 'st123'))
  assert.equal(u.origin + u.pathname, 'https://auth.ebay.com/oauth2/authorize')
  assert.equal(u.searchParams.get('redirect_uri'), 'Saigates_Limit-Saigates-ReplyI-xyz')
  assert.equal(u.searchParams.get('state'), 'st123')
  assert.match(u.searchParams.get('scope')!, /commerce\.message/)
  assert.throws(() => eb.ebayConsentUrl({} as any, 's'), /not set up/)
})

test('account deletion: challenge response is SHA-256(code + token + endpoint) as hex', async () => {
  const del = await import('../src/ebayDeletion')
  const { createHash } = await import('node:crypto')
  const endpoint = del.endpointUrl('https://replyiq.saigateslimited.workers.dev/ebay/account-deletion?challenge_code=abc')
  assert.equal(endpoint, 'https://replyiq.saigateslimited.workers.dev/ebay/account-deletion')
  const want = createHash('sha256').update('abc').update('tok_0123456789abcdef0123456789abcdef').update(endpoint).digest('hex')
  assert.equal(await del.challengeResponse('abc', 'tok_0123456789abcdef0123456789abcdef', endpoint), want)
})

test('account deletion: ECDSA signature (DER, as eBay sends it) verifies; a changed body does not', async () => {
  const del = await import('../src/ebayDeletion')
  const { generateKeyPairSync, sign } = await import('node:crypto')
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const body = JSON.stringify({ metadata: { topic: 'MARKETPLACE_ACCOUNT_DELETION' }, notification: { data: { username: 'sam_buyer99' } } })
  for (const [alg, digest] of [['sha1', 'SHA1'], ['sha256', 'SHA256']]) {
    const sig = sign(alg, Buffer.from(body), privateKey).toString('base64') // DER
    assert.equal(await del.verifyWithKey(pem, digest, sig, body), true, digest)
    assert.equal(await del.verifyWithKey(pem, digest, sig, body.replace('sam', 'tom')), false, digest + ' tampered')
  }
})
