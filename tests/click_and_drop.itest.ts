// Integration (scratch DB with db/schema.sql + migrations to 0036): Click & Drop return labels, with Royal Mail's API faked.
import { Hono } from 'hono'
const postgres = (await import('postgres')).default
const { returnLabelsApi } = await import('../src/routes/returnLabels')
const { cleanCustomerAddress, decodeDoc, cdErrorText } = await import('../src/returns/clickDrop')
const DB = process.env.DATABASE_URL || 'postgres://postgres@localhost:5499/rl?host=/var/tmp/pgtest'
const sql = postgres({ host: '/var/tmp/pgtest', port: 5499, user: 'postgres', database: 'rl', prepare: false, fetch_types: false })
let fails = 0
const eq = (n: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}: ${JSON.stringify(got)}${ok ? '' : ` want ${JSON.stringify(want)}`}`) }

const [u] = await sql`INSERT INTO users (email, name, role, password_hash) VALUES (${'cd' + Date.now() + '@x.co'}, 'Kuldeep', 'agent', 'x') RETURNING id`
const app = new Hono<any>()
app.use('*', async (c, next) => { c.set('user', { id: u.id, role: 'agent' }); await next() })
app.route('/api/return-labels', returnLabelsApi)
const env = (key: string | null) => ({ DATABASE_URL: 'postgres://postgres@127.0.0.1:5499/rl', ...(key ? { CLICK_AND_DROP_API_KEY: key } : {}) })

// Fake Royal Mail
const pdfB64 = btoa('%PDF-1.4 fake label')
const pngB64 = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3))
let calls: { url: string; auth: string | null; body: any }[] = []
let nextTracking = 1, mode: 'pdf' | 'png' | 'error' | 'noservice' = 'pdf'
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = String(input)
  if (!url.startsWith('https://api.parcel.royalmail.com/')) return realFetch(input, init)
  calls.push({ url, auth: init.headers?.Authorization ?? null, body: init.body ? JSON.parse(init.body) : null })
  if (init.headers?.Authorization !== 'Bearer good-key') return new Response('{"message":"Unauthorized"}', { status: 401 })
  if (url.endsWith('/returns/services')) return Response.json({ services: mode === 'noservice' ? [{ serviceName: 'Tracked Returns 24', serviceCode: 'TSN' }] : [{ serviceName: 'Tracked Returns 24', serviceCode: 'TSN' }, { serviceName: 'Tracked Returns 48', serviceCode: 'TSS' }] })
  if (url.endsWith('/returns')) {
    if (mode === 'error') return Response.json({ errors: [{ message: 'Postcode is invalid' }] }, { status: 400 })
    const t = `HZ62377${String(2900 + nextTracking++).padStart(4, '0')}GB`
    return Response.json({ shipment: { trackingNumber: t, uniqueItemId: 'U1' }, label: mode === 'png' ? pngB64 : pdfB64, qrCode: 'data:image/png;base64,' + pngB64 })
  }
  return new Response('not found', { status: 404 })
}) as any

const post = (body: any, key: string | null = 'good-key') => app.request('/api/return-labels/clickdrop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env(key) as any)
const addr = { first_name: 'Angela', last_name: 'Hetherington', address_line1: 'Woolthorpe', address_line2: 'Faversham Road, Charing', city: 'Ashford', postcode: 'tn27 0nn' }

// unit bits
eq('one name split', (cleanCustomerAddress({ first_name: 'Bhaskar Chiratanagalla', address_line1: '7 Broadhurst Close', city: 'London', postcode: 'NW6 3QS' }) as any).address.lastName, 'Chiratanagalla')
eq('single name gets "-"', (cleanCustomerAddress({ first_name: 'Grace', address_line1: '61 Norfolk Terrace', city: 'Cambridge', postcode: 'CB1 2NG' }) as any).address.lastName, '-')
eq('house name needs street', (cleanCustomerAddress({ first_name: 'A B', address_line1: 'Woolthorpe', city: 'Ashford', postcode: 'TN27 0NN' }) as any).error?.slice(0, 26), 'Address line 1 has no hous')
eq('bad postcode', (cleanCustomerAddress({ ...addr, postcode: '12345' }) as any).error, 'That does not look like a UK postcode')
eq('decode pdf', (await decodeDoc(pdfB64))?.mime, 'application/pdf')
eq('decode data: png', (await decodeDoc('data:image/png;base64,' + pngB64))?.mime, 'image/png')
eq('error text', cdErrorText({ errors: [{ message: 'Postcode is invalid' }] }), 'Postcode is invalid')

// 1. no key → 503, nothing made
let r = await post({ order_id: '026-2023865-2133952', ...addr }, null)
eq('no key → 503', [r.status, calls.length], [503, 0])
// 2. status with a bad key
r = await app.request('/api/return-labels/clickdrop/status', {}, env('bad') as any)
const st = await r.json() as any
eq('bad key status', [st.configured, st.ok, /401/.test(st.error)], [true, false, true])
// 3. good key, PDF label: row stored as 'new' with order, QR kept, request waits for the screen's match
const ret1 = (await sql`INSERT INTO returns (order_id, status) VALUES ('026-2023865-2133952', 'label_needed') RETURNING id`)[0].id
calls = []
r = await post({ order_id: '026-2023865-2133952', ...addr })
const j1 = await r.json() as any
eq('pdf label made', [r.status, j1.status, j1.label, j1.qr, j1.service], [201, 'new', 'application/pdf', true, 'TSS'])
const sent = calls.find((c) => c.url.endsWith('/returns'))!.body
eq('request body', [sent.service.serviceCode, sent.shipment.shippingAddress.postcode, sent.shipment.shippingAddress.countryIsoCode, sent.shipment.returnAddress.postcode, sent.shipment.customerReference.reference], ['TSS', 'TN27 0NN', 'GBR', 'WV11 1SZ', '026-2023865-2133952'])
const [row1] = await sql`SELECT source, status, order_id, pdf_bytes IS NOT NULL AS pdf, qr_mime, rm_item_id FROM return_labels WHERE id = ${j1.id}`
eq('stored', row1, { source: 'clickdrop', status: 'new', order_id: '026-2023865-2133952', pdf: true, qr_mime: 'image/png', rm_item_id: 'U1' })
eq('request row kept until match', (await sql`SELECT count(*)::int AS n FROM return_labels WHERE order_id = '026-2023865-2133952' AND status = 'requested'`)[0].n, 1)
// QR download
r = await app.request(`/api/return-labels/${j1.id}/qr`, {}, env('good-key') as any)
eq('qr served', [r.status, r.headers.get('content-type'), /Royal_Mail_return_QR_HZ/.test(r.headers.get('content-disposition') || '')], [200, 'image/png', true])
// 4. second label for the same order refused before calling Royal Mail
calls = []
r = await post({ order_id: '026-2023865-2133952', ...addr })
eq('duplicate refused, no API call', [r.status, (await r.json() as any).can_replace, calls.filter((c) => c.url.endsWith('/returns')).length], [409, true, 0])
// 5. PNG label: matched at once, Return tracking filled, request cleared
mode = 'png'
const ret5 = (await sql`INSERT INTO returns (order_id, status) VALUES ('204-0299729-1958715', 'label_needed') RETURNING id`)[0].id
r = await post({ order_id: '204-0299729-1958715', first_name: 'Bhaskar Chiratanagalla', address_line1: '7 Broadhurst Close', city: 'London', postcode: 'NW6 3QS' })
const j5 = await r.json() as any
const [rt5] = await sql`SELECT return_tracking, status FROM returns WHERE id = ${ret5}`
eq('png label matched', [r.status, j5.status, rt5.return_tracking === j5.tracking, rt5.status], [201, 'ready', true, 'expected'])
eq('no request left', (await sql`SELECT count(*)::int AS n FROM return_labels WHERE order_id = '204-0299729-1958715' AND status = 'requested'`)[0].n, 0)
// 6. Royal Mail rejects: nothing stored, error passed on
mode = 'error'
r = await post({ order_id: '203-1776418-8075563', first_name: 'Grace', address_line1: '61 Norfolk Terrace', city: 'Cambridge', postcode: 'CB1 2NG' })
const j6 = await r.json() as any
eq('RM error', [r.status, /Postcode is invalid/.test(j6.error)], [422, true])
eq('nothing stored', (await sql`SELECT count(*)::int AS n FROM return_labels WHERE order_id = '203-1776418-8075563'`)[0].n, 0)
// 7. account without Tracked Returns 48
mode = 'noservice'
r = await post({ order_id: '203-1776418-8075563', first_name: 'Grace', address_line1: '61 Norfolk Terrace', city: 'Cambridge', postcode: 'CB1 2NG' })
eq('no TR48 → refused', [r.status, /not on this Click & Drop account/.test((await r.json() as any).error)], [422, true])
// 8. replace: old label voided only after the new one is made
mode = 'pdf'
r = await post({ order_id: '204-0299729-1958715', first_name: 'Bhaskar Chiratanagalla', address_line1: '7 Broadhurst Close', city: 'London', postcode: 'NW6 3QS', replace: true })
const j8 = await r.json() as any
eq('replacement', [r.status, j8.replaced.length, (await sql`SELECT return_tracking FROM returns WHERE id = ${ret5}`)[0].return_tracking], [201, 1, null])
void ret1

await sql`DELETE FROM return_labels WHERE order_id IN ('026-2023865-2133952','204-0299729-1958715','203-1776418-8075563')`
await sql`UPDATE returns SET archived_at = now(), order_id = order_id || '-t' WHERE order_id IN ('026-2023865-2133952','204-0299729-1958715','203-1776418-8075563')`
// (test user kept: returns reference it)
await sql.end()
console.log(fails ? `${fails} FAILED` : 'all passed')
process.exit(fails ? 1 : 0)
