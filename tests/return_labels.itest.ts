// Integration (scratch DB with db/schema.sql + migrations): matching a Royal Mail label to its Amazon return.
const postgres = (await import('postgres')).default
const { matchLabel, markUploaded, requestLabel, recordTrackingCheck, markClosedOnAmazon, backfillUploaded } = await import('../src/returns/labels')
const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { prepare: false, fetch_types: false }) : postgres({ host: '/var/tmp/pgtest', port: 5499, user: 'postgres', database: 'rl', prepare: false, fetch_types: false })
let fails = 0
const eq = (n: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}: ${JSON.stringify(got)}${ok ? '' : ` want ${JSON.stringify(want)}`}`) }
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const [u] = await sql`INSERT INTO users (email, name, role, password_hash) VALUES (${'t' + Date.now() + '@x.co'}, 'Kuldeep', 'agent', 'x') RETURNING id`
const ret = async (order: string, tracking: string | null = null) => (await sql`INSERT INTO returns (order_id, status, return_tracking) VALUES (${order}, 'expected', ${tracking}) RETURNING id`)[0].id
const lab = async (tracking: string) => (await sql`INSERT INTO return_labels (tracking_number, source, pdf_bytes) VALUES (${tracking}, 'email', ${Buffer.from('%PDF-1.4')}) RETURNING id`)[0].id

// 1. normal: return exists, no tracking yet → ready, tracking filled, token issued
const r1 = await ret('204-4119044-0651506'); const l1 = await lab('XF744948755GB')
const m1 = await matchLabel(sql, l1, '204-4119044-0651506', png)
eq('match ready', [m1.status, m1.return_id === r1], ['ready', true])
eq('return tracking filled', (await sql`SELECT return_tracking FROM returns WHERE id = ${r1}`)[0].return_tracking, 'XF744948755GB')
const [t1] = await sql`SELECT public_token, token_expires_at > now() + interval '6 days' AS long, png_bytes IS NOT NULL AS p FROM return_labels WHERE id = ${l1}`
eq('token + png stored', [/^[0-9a-f]{48}$/.test(t1.public_token), t1.long, t1.p], [true, true, true])
// 2. no return for the order → unmatched, nothing changed
const l2 = await lab('XF744948764GB')
const m2 = await matchLabel(sql, l2, '206-0000000-0000000', png)
eq('no return → unmatched', [m2.status, m2.return_id, /No open return/.test(m2.problem!)], ['unmatched', null, true])
// 3. return already has a different tracking → unmatched, not overwritten
const r3 = await ret('205-2483142-3848342', 'XF000000000GB'); const l3 = await lab('XF744948747GB')
const m3 = await matchLabel(sql, l3, '205-2483142-3848342', png)
eq('different tracking kept', [m3.status, (await sql`SELECT return_tracking FROM returns WHERE id = ${r3}`)[0].return_tracking], ['unmatched', 'XF000000000GB'])
// 4. same tracking already typed by staff → ready
const r4 = await ret('203-3865058-6625955', 'XF744948720GB'); const l4 = await lab('XF744948720GB')
eq('same tracking already there → ready', (await matchLabel(sql, l4, '203-3865058-6625955', png)).status, 'ready')
void r4
// 5. uploaded: only a matched label
eq('unmatched cannot be marked uploaded', await markUploaded(sql, l2, u.id, 'staff'), false)
eq('ready → uploaded', await markUploaded(sql, l1, u.id, 'claude_browser'), true)
eq('uploaded via', (await sql`SELECT status, uploaded_via FROM return_labels WHERE id = ${l1}`)[0], { status: 'uploaded', uploaded_via: 'claude_browser' })
// 6. one live label per tracking number
let dup = 'none'; try { await lab('XF744948755GB') } catch (e: any) { dup = /uq_return_labels_tracking/.test(e.message) ? 'blocked' : e.message }
eq('duplicate tracking blocked', dup, 'blocked')
// 7. one process: request → label email → match removes the request; a second label for the order is refused
const r7 = await ret('206-7777777-7777777')
const q7 = await requestLabel(sql, '206-7777777-7777777', u.id)
eq('request linked to return', [q7.return_id === r7, q7.warning], [true, null])
let again = ''; try { await requestLabel(sql, '206-7777777-7777777', u.id) } catch (e: any) { again = String(e.status) }
eq('second request refused', again, '409')
const l7 = await lab('XF744949001GB')
eq('label email matched', (await matchLabel(sql, l7, '206-7777777-7777777', png)).status, 'ready')
const left = await sql`SELECT status, requested_by FROM return_labels WHERE order_id = '206-7777777-7777777' ORDER BY id`
eq('request replaced by the label', left.map((x: any) => [x.status, x.requested_by === u.id]), [['ready', true]])
let third = ''; try { await requestLabel(sql, '206-7777777-7777777', u.id) } catch (e: any) { third = /already has label XF744949001GB/.test(e.message) ? 'refused' : e.message }
eq('no new request once a label exists', third, 'refused')
// 7b. replacement: voids the old label, clears its tracking from the return, and the new label takes over
const q7b = await requestLabel(sql, '206-7777777-7777777', u.id, { replace: true })
eq('replacement voids old label', [q7b.replaced, (await sql`SELECT return_tracking FROM returns WHERE id = ${r7}`)[0].return_tracking], [['XF744949001GB'], null])
const l7b = await lab('XF744949010GB')
eq('new label fills tracking', [(await matchLabel(sql, l7b, '206-7777777-7777777', png)).status, (await sql`SELECT return_tracking FROM returns WHERE id = ${r7}`)[0].return_tracking], ['ready', 'XF744949010GB'])
// 8. request for an order not in ReplyIQ: allowed, with a warning
const q8 = await requestLabel(sql, '206-8888888-8888888', u.id)
eq('no return → warning', [q8.return_id, /No open return/.test(q8.warning!)], [null, true])
// 9. 14-day rule: backfilled upload on 16 Nov; closing refused before day 15, refused once the parcel moves
const b9 = await backfillUploaded(sql, '206-9999999-9999999', 'XF744949100GB', '2026-11-16', u.id)
eq('backfill stored', b9.existing, false)
eq('close refused on day 10', (await markClosedOnAmazon(sql, b9.id, u.id, 'staff', new Date('2026-11-25T12:00:00Z'))).ok, false)
eq('no-update check recorded', await recordTrackingCheck(sql, b9.id, u.id, 'no_update', null), true)
eq('close allowed on day 15', (await markClosedOnAmazon(sql, b9.id, u.id, 'claude_browser', new Date('2026-11-30T09:00:00Z'))).ok, true)
const b10 = await backfillUploaded(sql, '206-1010101-1010101', 'XF744949111GB', '2026-11-16', u.id)
await recordTrackingCheck(sql, b10.id, u.id, 'moving', 'Item received at Wolverhampton DO')
eq('moving parcel cannot be closed', (await markClosedOnAmazon(sql, b10.id, u.id, 'staff', new Date('2026-12-05T09:00:00Z'))).ok, false)
// 11. a label already saved on Amazon keeps its status when matched again (e.g. looked up from a reply)
eq('re-match keeps uploaded', (await matchLabel(sql, l1, '204-4119044-0651506', png)).status, 'ready')
eq('status still uploaded', (await sql`SELECT status FROM return_labels WHERE id = ${l1}`)[0].status, 'uploaded')
eq('re-match to another order refused', (await matchLabel(sql, l1, '206-0000000-0000001', png)).status, 'unmatched')
await sql.end()
if (fails) { console.log(`${fails} failed`); process.exit(1) } else console.log('all passed')
