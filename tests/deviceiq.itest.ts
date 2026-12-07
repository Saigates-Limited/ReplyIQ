// Integration (scratch DB with db/schema.sql + migrations): DeviceIQ returns feed + Royal Mail tracking (migration 0035).
import { register } from 'node:module'
register('data:text/javascript,' + encodeURIComponent(`
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export async function resolve(spec, ctx, next) { if (spec.endsWith('?raw')) return { url: new URL(spec, ctx.parentURL).href + '?raw', shortCircuit: true }; return next(spec, ctx) }
export async function load(url, ctx, next) { if (url.endsWith('?raw')) return { format: 'module', source: 'export default ' + JSON.stringify(readFileSync(fileURLToPath(url.slice(0, -4)), 'utf8')), shortCircuit: true }; return next(url, ctx) }`))
const postgres = (await import('postgres')).default
const { readFeed, decodeCursor } = await import('../src/deviceiq/feed')
const { runTrackingChecks } = await import('../src/deviceiq/rmTracking')
const { feedScrub } = await import('../src/routes/deviceiq')
const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { prepare: false, fetch_types: false }) : postgres({ host: '/var/tmp/pgtest', port: 5499, user: 'postgres', database: 'diq', prepare: false, fetch_types: false })
let fails = 0
const eq = (n: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}: ${JSON.stringify(got)}${ok ? '' : ` want ${JSON.stringify(want)}`}`) }
// run on a fresh scratch database (returns cannot be deleted)
const t0 = new Date(Date.now() - 1000)
const [k] = await sql`INSERT INTO cases (last_customer_message_at, case_ref, subject, customer_first_name, customer_last_name, customer_email, customer_phone, customer_address, order_id, status)
  VALUES (now(), 'RIQ-T' || floor(random()*1e6)::int, 't', 'Stuart', 'Wood', 'stu@example.com', '07700900123', '50 Belmont Road, Exeter EX1 2HG', '202-8046519-9750734', 'open') RETURNING id`
const [r1] = await sql`INSERT INTO returns (case_id, order_id, order_date, marketplace, sku, customer_comment, status, return_tracking, notes)
  VALUES (${k.id}, '202-8046519-9750734', '2026-11-01', 'Amazon.co.uk', 'I15-128-PNK-A', 'Camera blurry, call Stuart Wood on 07700900123 or stu@example.com', 'expected', 'XF744948870GB', 'Ring Stuart Wood at 50 Belmont Road') RETURNING id`
await sql`INSERT INTO return_items (return_id, item_no, imei, frp_lock, cable, supplier_code) VALUES (${r1.id}, 1, '354004399771108', false, 'returned', NULL)`
const [r2] = await sql`INSERT INTO returns (order_id, marketplace, status) VALUES ('203-0000000-0000001', 'Back Market', 'label_needed') RETURNING id`
const [r3] = await sql`INSERT INTO returns (order_id, marketplace, status, return_tracking) VALUES ('203-0000000-0000002', 'Amazon.co.uk', 'expected', 'XF000000001GB') RETURNING id`

// 1. all rows since t0, no personal data
const all = await readFeed(sql, { since: t0 }, feedScrub)
eq('3 rows, ids', all.rows.map((r) => r.return_id).sort(), [`R${r1.id}-1`, `R${r2.id}-1`, `R${r3.id}-1`].sort())
const txt = JSON.stringify(all.rows)
eq('no name/phone/email/street', [/Stuart|Wood|07700900123|stu@example|Belmont/i.test(txt)], [false])
eq('imei + carrier + marketplace', (({ imei, return_carrier, marketplace }) => ({ imei, return_carrier, marketplace }))(all.rows.find((r) => r.return_id === `R${r1.id}-1`)!), { imei: '354004399771108', return_carrier: 'Royal Mail', marketplace: 'Amazon UK' })

// 2. paging: limit 2 → cursor → remaining 1, no repeats
const p1 = await readFeed(sql, { since: t0, limit: 2 }, feedScrub)
const p2 = await readFeed(sql, { cursor: decodeCursor(p1.next_cursor), limit: 2 }, feedScrub)
eq('paging', [p1.rows.length, !!p1.next_cursor, p2.rows.length, p2.next_cursor, new Set([...p1.rows, ...p2.rows].map((r) => r.return_id)).size], [2, true, 1, null, 3])

// 3. nothing changed → nothing new; an item edit made by code that forgets updated_at is still picked up (trigger)
const mark = new Date((await sql`SELECT pg_sleep(0.01), clock_timestamp() AS n`)[0].n)
eq('quiet → empty', (await readFeed(sql, { since: mark }, feedScrub)).rows.length, 0)
await sql`UPDATE return_items SET supplier_code = NULL, frp_lock = true WHERE return_id = ${r1.id}`
eq('item edit picked up', (await readFeed(sql, { since: mark }, feedScrub)).rows.map((r) => [r.return_id, r.frp]), [[`R${r1.id}-1`, true]])

// 4. archive → withdrawn
const mark2 = new Date((await sql`SELECT pg_sleep(0.01), clock_timestamp() AS n`)[0].n)
await sql`UPDATE returns SET archived_at = now() WHERE id = ${r2.id}`
eq('archived → withdrawn', (await readFeed(sql, { since: mark2 }, feedScrub)).rows.map((r) => [r.return_id, r.withdrawn]), [[`R${r2.id}-1`, true]])

// 5. tracking: not configured → nothing; configured → delivered stored, not-found marked; a check with no news doesn't bump updated_at
eq('no secrets → skipped', await runTrackingChecks({}, sql), { configured: false })
const env = { RM_TRACKING_CLIENT_ID: 'id', RM_TRACKING_CLIENT_SECRET: 's' }
const fake = (async (url: string) => url.includes('XF744948870GB')
  ? new Response(JSON.stringify({ mailPieces: { summary: { statusDescription: 'Delivered', statusCategory: 'DELIVERED', lastEventDateTime: '2026-12-04T11:02:00Z' } } }), { status: 200 })
  : new Response(JSON.stringify({ errors: [{ errorCode: 'E1142' }] }), { status: 404 })) as any
const out = await runTrackingChecks(env, sql, new Date(), fake)
eq('run counts', [out.configured, (out as any).checked, (out as any).delivered, (out as any).not_found], [true, 2, 1, 1])
const [d1] = await sql`SELECT tracking_status, delivered_at IS NOT NULL AS d FROM returns WHERE id = ${r1.id}`
eq('delivered stored', [d1.tracking_status, d1.d], ['Delivered', true])
eq('not found shown', (await sql`SELECT tracking_status FROM returns WHERE id = ${r3.id}`)[0].tracking_status, 'tracking not found')
const mark3 = new Date((await sql`SELECT pg_sleep(0.01), clock_timestamp() AS n`)[0].n)
await runTrackingChecks(env, sql, new Date(), fake) // r3 again: same "not found"; r1 delivered → no longer checked
const news = (await readFeed(sql, { since: mark3 }, feedScrub)).rows; if (news.length) console.log('NEWS', JSON.stringify(news))
eq('no news → no feed change', news.length, 0)
const row1 = (await readFeed(sql, { since: t0 }, feedScrub)).rows.find((r) => r.return_id === `R${r1.id}-1`)!
eq('feed carries tracking', [row1.tracking_status, row1.delivered_at], ['Delivered', '2026-12-04T11:02:00.000Z'])

await sql.end()
if (fails) { console.log(`${fails} FAILED`); process.exit(1) } else console.log('all ok')
