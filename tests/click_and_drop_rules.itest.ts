// Integration (scratch DB with db/schema.sql + migrations to 0038): the Click & Drop label rules from migration 0038, with
// Royal Mail's API FAKED (nothing is sent to Royal Mail). Covers: approval, RET- reference, double click, bad key,
// rate-limited, Royal Mail down, unsavable label, case attach + QR code.
// Run: npx tsx tests/click_and_drop_rules.itest.ts  (local scratch Postgres on port 5499, database rl)
import { Hono } from 'hono'
import { readFileSync } from 'node:fs'
const postgres = (await import('postgres')).default
const { returnLabelsApi } = await import('../src/routes/returnLabels')
const sql = postgres({ host: '/var/tmp/pgtest', port: 5499, user: 'postgres', database: 'rl', prepare: false, fetch_types: false })
let fails = 0
const eq = (n: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}: ${JSON.stringify(got)}${ok ? '' : ` want ${JSON.stringify(want)}`}`) }

const [u] = await sql`INSERT INTO users (email, name, role, password_hash) VALUES (${'cdr' + Date.now() + '@x.co'}, 'Kuldeep', 'agent', 'x') RETURNING id`
const app = new Hono<any>()
app.use('*', async (c, next) => { c.set('user', { id: u.id, role: 'agent' }); await next() })
app.route('/api/return-labels', returnLabelsApi)
const env = (key: string | null = 'good-key') => ({ DATABASE_URL: 'postgres://postgres@127.0.0.1:5499/rl', ...(key ? { CLICK_AND_DROP_API_KEY: key } : {}) })
await sql`DELETE FROM app_settings WHERE key IN ('clickdrop', 'clickdrop_backoff')`

// Fake Royal Mail
const LABEL = readFileSync(new URL('./fixtures/clickdrop_test_label.pdf', import.meta.url)).toString('base64')
const QR = readFileSync(new URL('./fixtures/clickdrop_test_qr.png', import.meta.url)).toString('base64')
const RUN = String(Math.floor(Math.random() * 9e4) + 1e4)
let n = 0, posts = 0, mode: 'ok' | '429' | '503' | 'slow' | 'same' | 'noqr' = 'ok', sameTracking = ''
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = String(input)
  if (!url.startsWith('https://api.parcel.royalmail.com/')) return realFetch(input, init)
  if (init.headers?.Authorization !== 'Bearer good-key') return new Response('{"message":"Unauthorized"}', { status: 401 })
  if (url.endsWith('/returns/services')) return Response.json({ services: [{ serviceName: 'Tracked Returns 48', serviceCode: 'TSS' }] })
  posts++
  if (mode === '429') return new Response('', { status: 429, headers: { 'Retry-After': '5' } })
  if (mode === '503') return new Response('Service Unavailable', { status: 503 })
  if (mode === 'slow') await new Promise((r) => setTimeout(r, 300))
  const t = mode === 'same' ? sameTracking : `TT${RUN}${String(++n).padStart(4, '0')}GB`
  return Response.json({ shipment: { trackingNumber: t, uniqueItemId: `UID${n}` }, label: LABEL, qrCode: mode === 'noqr' ? '' : QR })
}) as any

const rnd = () => String(Math.floor(Math.random() * 9e6) + 1e6)
const order = () => `204-${rnd()}-${rnd()}`
const addr = { first_name: 'Test', last_name: 'Customer', address_line1: '1 Test Street', city: 'Birmingham', postcode: 'B1 1AA' }
const post = async (body: any, key: string | null = 'good-key') => { const r = await app.request('/api/return-labels/clickdrop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...addr, ...body }) }, env(key) as any); return { status: r.status, j: await r.json() as any } }
const newCase = async (o: string) => (await sql`INSERT INTO cases (last_customer_message_at, case_ref, subject, customer_first_name, order_id, status) VALUES (now(), ${'RIQ-' + rnd()}, 't', 'Test', ${o}, 'open') RETURNING id, case_ref`)[0]
const newReturn = async (o: string, status = 'label_needed', caseId: number | null = null) => (await sql`INSERT INTO returns (case_id, order_id, marketplace, status) VALUES (${caseId}, ${o}, 'Amazon.co.uk', ${status}) RETURNING id`)[0].id
const clearPause = () => sql`DELETE FROM app_settings WHERE key = 'clickdrop_backoff'`
const rows = async (o: string) => (await sql`SELECT string_agg(status, ',' ORDER BY id) AS s FROM return_labels WHERE order_id = ${o}`)[0].s

// 1. Approval: no return / return not in Label needed → refused, Royal Mail not called
posts = 0
eq('no return, no case → 409 not_approved', [(await post({ order_id: order() })).j.code, posts], ['not_approved', 0])
const oR = order(); await newReturn(oR, 'received')
eq('return Received → 409 not_approved', [(await post({ order_id: oR })).j.code, posts], ['not_approved', 0])

// 2. Success from the desk: RET-<case>, matched, Return tracking, case note, call logged without address
const k1 = await newCase(order()); const o1 = (await sql`SELECT order_id FROM cases WHERE id = ${k1.id}`)[0].order_id
const r1 = await newReturn(o1, 'label_needed', k1.id)
const s1 = await post({ order_id: o1 })
eq('desk label → ready, RET-<case>', [s1.status, s1.j.status, s1.j.reference], [201, 'ready', `RET-${k1.case_ref}`])
eq('return → Awaiting return with tracking', Object.values((await sql`SELECT return_tracking, status FROM returns WHERE id = ${r1}`)[0]), [s1.j.tracking, 'expected'])
eq('case timeline note', (await sql`SELECT count(*)::int AS n FROM messages WHERE case_id = ${k1.id} AND kind = 'event' AND body LIKE ${'%' + s1.j.tracking + '%'}`)[0].n, 1)
eq('call log: reference only', (await sql`SELECT outcome, reference, error FROM clickdrop_calls WHERE label_id = ${s1.j.id}`)[0], { outcome: 'ok', reference: `RET-${k1.case_ref}`, error: null })

// 3. Double click: two requests at once → one label, one Royal Mail label call
const o3 = order(); await newReturn(o3)
mode = 'slow'; posts = 0
const both = await Promise.all([post({ order_id: o3 }), post({ order_id: o3 })])
mode = 'ok'
eq('double click → one 201, one 409, one call', [both.map((b) => b.status).sort().join(','), posts], ['201,409', 1])
eq('one live label', await rows(o3), 'ready')
eq('second click later → 409 (not approved any more), no call', [(await post({ order_id: o3 })).status, posts], [409, 1])

// 4. Bad key: nothing kept, no pause
const o4 = order(); await newReturn(o4)
const s4 = await post({ order_id: o4 }, 'bad-key')
eq('bad key → 502, nothing kept, no pause', [s4.status, s4.j.code, await rows(o4), (await sql`SELECT count(*)::int AS n FROM app_settings WHERE key = 'clickdrop_backoff'`)[0].n], [502, 'auth', null, 0])

// 5. Rate-limited: nothing kept, shared pause; next request refused WITHOUT calling Royal Mail
mode = '429'; posts = 0
const s5 = await post({ order_id: o4 })
eq('429 → 429, nothing kept', [s5.status, s5.j.code, await rows(o4), posts], [429, 'rate_limited', null, 1])
mode = 'ok'; posts = 0
const s5b = await post({ order_id: o4 })
eq('during pause → refused, no call (no retry storm)', [s5b.status, posts, !!s5b.j.retry_at], [429, 0, true])
eq('skipped call logged', (await sql`SELECT outcome FROM clickdrop_calls ORDER BY id DESC LIMIT 1`)[0].outcome, 'skipped_pause')
const cfg = await (await app.request('/api/return-labels/clickdrop/config', {}, env() as any)).json() as any
eq('config shows the pause and kept code, no Royal Mail call', [cfg.configured, cfg.service_code, !!cfg.paused_until, posts], [true, 'TSS', true, 0])
await clearPause()
eq('after the pause → works', (await post({ order_id: o4 })).j.status, 'ready')

// 6. Royal Mail down: label may exist → 'failed' + pause; retry only after a person has checked
const o6 = order(); await newReturn(o6)
mode = '503'
const s6 = await post({ order_id: o6 })
eq('503 → 502 check_failed, row failed', [s6.status, s6.j.code, await rows(o6)], [502, 'check_failed', 'failed'])
eq('pause about 60 s', (await sql`SELECT (value->>'until')::timestamptz > now() + interval '50 seconds' AS p FROM app_settings WHERE key = 'clickdrop_backoff'`)[0].p, true)
await clearPause(); mode = 'ok'; posts = 0
eq('try again without checking → refused, no call', [(await post({ order_id: o6 })).j.code, posts], ['check_failed', 0])
const s6c = await post({ order_id: o6, retry_failed: true })
eq('after checking → one new label, failed row voided', [s6c.j.status, await rows(o6), posts], ['ready', 'void,ready', 1])

// 7. From a case (no Amazon return): label on the reply; QR on request, now or later; no QR when Royal Mail sends none
const k7 = await newCase(order()); const o7 = (await sql`SELECT order_id FROM cases WHERE id = ${k7.id}`)[0].order_id
const s7 = await post({ order_id: o7, case_id: k7.id })
eq('case label → attached, QR stored, not attached', [s7.j.status, s7.j.has_qr, s7.j.qr_attached], ['attached', true, false])
const q7 = await app.request(`/api/return-labels/${s7.j.id}/attach-qr`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: k7.id }) }, env() as any)
eq('attach QR later', q7.status, 200)
eq('reply has label + QR', (await sql`SELECT filename FROM draft_files WHERE case_id = ${k7.id} ORDER BY id`).map((x: any) => x.filename),
  [`Royal_Mail_return_label_${s7.j.tracking}.pdf`, `Royal_Mail_return_QR_code_${s7.j.tracking}.png`])
const k7b = await newCase(order()); const o7b = (await sql`SELECT order_id FROM cases WHERE id = ${k7b.id}`)[0].order_id
const s7b = await post({ order_id: o7b, case_id: k7b.id, attach_qr: true })
eq('attach_qr → both on the reply at once', [s7b.j.qr_attached, (await sql`SELECT count(*)::int AS n FROM draft_files WHERE case_id = ${k7b.id}`)[0].n], [true, 2])
mode = 'noqr'
const k7c = await newCase(order()); const o7c = (await sql`SELECT order_id FROM cases WHERE id = ${k7c.id}`)[0].order_id
const s7c = await post({ order_id: o7c, case_id: k7c.id, attach_qr: true })
eq('no QR from Royal Mail → label still made, reason given', [s7c.j.status, s7c.j.has_qr, /no QR code/.test(s7c.j.problem ?? '')], ['attached', false, true])
mode = 'ok'

// 8. Royal Mail made a label we cannot save (tracking already in ReplyIQ): never stuck in 'creating'
const o8 = order(); await newReturn(o8)
mode = 'same'; sameTracking = s7.j.tracking
const s8 = await post({ order_id: o8 })
mode = 'ok'
eq('unsavable → check_failed, row failed with the tracking', [s8.j.code, await rows(o8), (await sql`SELECT problem LIKE ${'%' + sameTracking + '%'} AS has FROM return_labels WHERE order_id = ${o8}`)[0].has], ['check_failed', 'failed', true])

await sql.end()
console.log(fails ? `${fails} FAILED` : 'all passed')
process.exit(fails ? 1 : 0)
