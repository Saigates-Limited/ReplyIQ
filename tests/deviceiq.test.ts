// DeviceIQ returns feed + Royal Mail tracking (7 Dec 2026). Run: npm run test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toFeedRow, feedReturnId, encodeCursor, decodeCursor, carrierOf, marketplaceName } from '../src/deviceiq/feed'
import { trackingSlot, parseRm, lookupRm, rmConfigured } from '../src/deviceiq/rmTracking'
import { sameHex, sha256 } from '../src/deviceiq/token'

const id = (t: string | null) => t

test('feed row: one per phone, no personal data fields, mapped values', () => {
  const row = toFeedRow({
    return_id: 12, item_no: null, order_id: '202-1234567-1234567', order_date: '2026-11-01', marketplace: 'Amazon.co.uk', sku: 'I15-128-PNK-A',
    customer_comment: 'Screen flickers', status: 'closed', received_at: '2026-11-20T10:00:00Z', return_notes: 'Box dented', item_notes: null,
    return_tracking: 'xf 744948870gb', return_carrier: null, tracking_status: 'Delivered', tracking_event_at: '2026-11-19T09:00:00Z', delivered_at: '2026-11-19T09:00:00Z',
    archived_at: null, imei: '354004399771108', outcome: 'partial_refund', refund_amount: '15.00', frp_lock: false, cable: 'returned', supplier_code: 'SW001',
    channel: 'amazon', row_updated: '2026-11-21T08:00:00.123456Z', customer_first_name: 'Jo', customer_email: 'jo@example.com',
  }, id)
  assert.equal(row.return_id, 'R12-1')
  assert.equal(row.marketplace, 'Amazon UK')
  assert.equal(row.return_date, '2026-11-20')
  assert.equal(row.solution, 'Partial refund')
  assert.equal(row.refund_amount, 15)
  assert.equal(row.cable_returned, true)
  assert.equal(row.frp, false)
  assert.equal(row.resolved, true)
  assert.equal(row.return_carrier, 'Royal Mail')
  assert.equal(row.notes, 'Box dented')
  assert.equal(row.withdrawn, false)
  for (const k of Object.keys(row)) assert.ok(!/name|email|phone|address/i.test(k), `no personal field ${k}`)
  assert.ok(!JSON.stringify(row).includes('jo@example.com'))
})

test('feed row: archived return is withdrawn; ids are stable per phone', () => {
  assert.equal(toFeedRow({ return_id: 5, item_no: 2, archived_at: '2026-12-01', status: 'expected' }, id).withdrawn, true)
  assert.equal(feedReturnId(5, 2), 'R5-2'); assert.equal(feedReturnId(5, null), 'R5-1')
})

test('cursor round-trips and rejects junk', () => {
  const c = { t: '2026-12-07T09:00:00.123456Z', id: 9, no: 1 }
  assert.deepEqual(decodeCursor(encodeCursor(c)), c)
  assert.equal(decodeCursor('not-a-cursor'), null)
  assert.equal(decodeCursor(null), null)
})

test('carrier and marketplace detection', () => {
  assert.equal(carrierOf(null, 'XF744948870GB'), 'Royal Mail')
  assert.equal(carrierOf(null, '15501234567890'), 'DPD')
  assert.equal(carrierOf('Evri', 'XF744948870GB'), 'Evri')
  assert.equal(carrierOf(null, 'ABC'), null)
  assert.equal(marketplaceName('Amazon.co.uk'), 'Amazon UK')
  assert.equal(marketplaceName(null, 'shopify'), 'Shopify')
  assert.equal(marketplaceName('Back Market'), 'Back Market')
})

test('tracking slots: :45 before each DeviceIQ pull, UK time', () => {
  // Mon 7 Dec 2026 (GMT): 08:45 → slot; 08:30 → none; 17:45 → slot; 18:45 → none
  assert.ok(trackingSlot(new Date('2026-12-07T08:45:00Z')))
  assert.equal(trackingSlot(new Date('2026-12-07T08:30:00Z')), null)
  assert.ok(trackingSlot(new Date('2026-12-07T17:50:00Z')))
  assert.equal(trackingSlot(new Date('2026-12-07T18:45:00Z')), null)
  assert.equal(trackingSlot(new Date('2026-12-07T07:45:00Z')), null)
  // Sat 12 Dec: only 16:45
  assert.ok(trackingSlot(new Date('2026-12-12T16:45:00Z')))
  assert.equal(trackingSlot(new Date('2026-12-12T10:45:00Z')), null)
  // BST: Mon 6 Jul 2026 08:45 London = 07:45 UTC
  assert.ok(trackingSlot(new Date('2026-07-06T07:45:00Z')))
})

test('Royal Mail answers: delivered, in transit, not found, rate limited', async () => {
  const delivered = parseRm({ mailPieces: { summary: { statusDescription: 'Delivered', statusCategory: 'DELIVERED', lastEventDateTime: '2026-12-04T11:02:00+00:00' }, events: [] } })
  assert.deepEqual(delivered.kind === 'ok' && [delivered.delivered, delivered.status], [true, 'Delivered'])
  const moving = parseRm({ mailPieces: { summary: { statusDescription: "We've got it", statusCategory: 'IN TRANSIT', lastEventDateTime: '2026-12-03T18:00:00Z' } } })
  assert.equal(moving.kind === 'ok' && moving.delivered, false)
  const env = { RM_TRACKING_CLIENT_ID: 'id', RM_TRACKING_CLIENT_SECRET: 's' }
  assert.equal(rmConfigured({}), false); assert.equal(rmConfigured(env), true)
  const mk = (status: number, body: any) => (async () => new Response(JSON.stringify(body), { status })) as any
  assert.equal((await lookupRm(env, 'XF1', mk(404, { errors: [{ errorCode: 'E1142' }] }))).kind, 'not_found')
  const rl = await lookupRm(env, 'XF1', mk(429, { moreInformation: 'rate' }))
  assert.equal(rl.kind === 'error' && rl.retry, true)
  let sent: any = null
  await lookupRm(env, 'XF744948870GB', (async (url: string, init: any) => { sent = { url, h: init.headers }; return new Response('{}', { status: 200 }) }) as any)
  assert.match(sent.url, /mailpieces\/v2\/XF744948870GB\/events$/)
  assert.equal(sent.h['X-Accept-RMG-Terms'], 'yes')
})

test('token compare is exact', async () => {
  const h = await sha256('diq_abc')
  assert.equal(sameHex(h, await sha256('diq_abc')), true)
  assert.equal(sameHex(h, await sha256('diq_abd')), false)
  assert.equal(sameHex(h, h.slice(1)), false)
})
