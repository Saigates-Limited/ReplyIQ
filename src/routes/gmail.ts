import { Hono } from 'hono'
import { getDb, type Bindings } from '../db'
import { requireManager, type Vars } from '../auth'
import { gmailBackoffUntil, authUrl, exchangeCode, encryptToken, decryptToken, revokeToken, getProfile, getConnection, listConnections, hasMultiMailbox, accessToken, sendReply, requireGoogleConfig, GMAIL_SCOPES } from '../gmail'
import { runSync, backfillAttachments } from '../sync'
import { REFUND_MAILBOX } from '../returns/refunds'

/** Amazon only accepts buyer-messaging replies from the address registered on Seller Central. Every reply goes from that mailbox, whichever mailbox the copy arrived in. */
const AMAZON_REPLY_MAILBOX = REFUND_MAILBOX
import { serverChecks, redactPii, type CaseRow } from '../ai'
import { staffRoutineVerdict } from '../approval'
import { statusAfterSend } from '../caseOps'
import { applyCleared } from '../contextCheck'
import { classifyTone } from '../tone'
import { getAttachment, getMessage, listAttachments } from '../gmail'
import { AMAZON_ATTACHMENT_RULES, checkAttachments, parseOutgoingAttachments } from '../attachments'
import { filesForSend, hasDraftFiles, saysFileAttached } from '../draftFiles'
import { findAlreadySent, customerWroteSince } from '../sendGuards'
import { getSaisalesSettings } from '../saisales'
import { sendEbayMessage } from '../ebay'

// Protected (mounted behind requireAuth)
export const gmailApi = new Hono<{ Bindings: Bindings; Variables: Vars }>()

const origin = (url: string) => new URL(url).origin

// GET /api/gmail/status
gmailApi.get('/status', async (c) => {
  const sql = getDb(c.env)
  try {
    const all = await listConnections(sql)
    const backoff_until = await gmailBackoffUntil(sql)
    const conn = all.find((c) => c.is_default) ?? all[0] ?? null
    const multi = await hasMultiMailbox(sql)
    const runs = await sql.unsafe(`SELECT r.id, r.started_at, r.finished_at, r.trigger, r.threads_seen, r.messages_new, r.cases_new, r.status, r.error
      ${multi ? ', r.mailbox_id, g.label AS mailbox_label, g.email_address AS mailbox_email' : ', NULL::int AS mailbox_id, NULL::text AS mailbox_label, NULL::text AS mailbox_email'}
      FROM sync_runs r ${multi ? 'LEFT JOIN gmail_connection g ON g.id = r.mailbox_id' : ''} ORDER BY r.started_at DESC LIMIT 12`)
    // Cases per mailbox (so the UI can show what each mailbox feeds)
    const caseCounts = multi ? await sql`SELECT mailbox_id, COUNT(*)::int AS n FROM cases WHERE mailbox_id IS NOT NULL GROUP BY mailbox_id` : []
    const countOf = (id: number) => (caseCounts as any[]).find((x) => x.mailbox_id === id)?.n ?? 0
    let configured = true, configError: string | null = null
    try { requireGoogleConfig(c.env) } catch (e: any) { configured = false; configError = e.message }
    // Google client health probe (managers): shape of the client ID + Google's verdict. Values are never returned.
    let client_probe: any = null
    if (c.get('user').role === 'manager' && c.req.query('probe') === '1') {
      const id = c.env.GOOGLE_CLIENT_ID || ''
      const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: id, client_secret: c.env.GOOGLE_CLIENT_SECRET || '', refresh_token: 'probe', grant_type: 'refresh_token' }) })
      const j: any = await r.json().catch(() => ({}))
      // invalid_grant  => client exists (only the token is bad)  |  invalid_client => client deleted / wrong project / typo
      client_probe = {
        client_id_suffix: id.slice(-30), client_id_length: id.length, looks_like_google_id: /\.apps\.googleusercontent\.com$/.test(id),
        secret_length: (c.env.GOOGLE_CLIENT_SECRET || '').length,
        google_error: j.error ?? null, google_description: j.error_description ?? null,
        verdict: j.error === 'invalid_grant' ? 'client OK' : j.error === 'invalid_client' ? 'client NOT recognised by Google' : `unexpected (${r.status})`,
      }
    }
    return c.json({
      configured, configError, backoff_until,
      connected: Boolean(conn),
      connection: conn ? { ...conn, refresh_token_enc: undefined } : null,
      mailboxes: all.map((m) => ({ ...m, refresh_token_enc: undefined, cases: countOf(m.id) })),
      multi_mailbox: multi,
      poll_interval_minutes: 15,
      scopes: GMAIL_SCOPES,
      recent_runs: runs,
      client_probe,
    })
  } finally {
    await sql.end()
  }
})

// POST /api/gmail/connect  (manager) → returns Google consent URL
gmailApi.post('/connect', requireManager, async (c) => {
  requireGoogleConfig(c.env)
  const body = (await c.req.json().catch(() => ({}))) as { label?: string }
  const label = String(body.label || '').trim().replace(/[^\w\s\-&()]/g, '').slice(0, 40) || 'Mailbox'
  const state = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('')
  const sql = getDb(c.env)
  try {
    await sql`DELETE FROM oauth_states WHERE created_at < now() - INTERVAL '15 minutes'`
    if (await hasMultiMailbox(sql)) await sql`INSERT INTO oauth_states (state, user_id, label) VALUES (${state}, ${c.get('user').id}, ${label})`
    else await sql`INSERT INTO oauth_states (state, user_id) VALUES (${state}, ${c.get('user').id})`
  } finally {
    await sql.end()
  }
  return c.json({ url: authUrl(c.env, origin(c.req.url), state) })
})

// POST /api/gmail/disconnect (manager)
gmailApi.post('/disconnect', requireManager, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { mailbox_id?: number }
  const sql = getDb(c.env)
  try {
    const conn = body.mailbox_id != null ? await getConnection(sql, Number(body.mailbox_id)) : await getConnection(sql)
    if (conn) {
      try { await revokeToken(await decryptToken(c.env, conn.refresh_token_enc)) } catch {}
      await sql`DELETE FROM gmail_connection WHERE id = ${conn.id}`
      // Cases keep their history; mailbox_id becomes NULL (ON DELETE SET NULL) so replies fall back to the default mailbox.
    }
    return c.json({ ok: true })
  } finally {
    await sql.end()
  }
})

// PATCH /api/gmail/mailboxes/:id {label?, enabled?, is_default?} (manager)
gmailApi.patch('/mailboxes/:id', requireManager, async (c) => {
  const id = Number(c.req.param('id'))
  const body = (await c.req.json().catch(() => ({}))) as { label?: string; enabled?: boolean; is_default?: boolean; carrier_mail?: boolean; saisales_mail?: boolean }
  const sql = getDb(c.env)
  try {
    if (!(await hasMultiMailbox(sql))) return c.json({ error: 'Run db/migrations/0013_multi_mailbox.sql first' }, 503)
    const conn = await getConnection(sql, id)
    if (!conn) return c.json({ error: 'Mailbox not found' }, 404)
    if (body.label !== undefined) await sql`UPDATE gmail_connection SET label = ${String(body.label).trim().slice(0, 40) || 'Mailbox'} WHERE id = ${id}`
    if (body.enabled !== undefined) await sql`UPDATE gmail_connection SET enabled = ${Boolean(body.enabled)} WHERE id = ${id}`
    if (body.is_default === true) { await sql`UPDATE gmail_connection SET is_default = FALSE`; await sql`UPDATE gmail_connection SET is_default = TRUE WHERE id = ${id}` }
    // Carrier desk (migration 0015): also poll this mailbox for Royal Mail / DPD / FedEx / Evri mail
    if (body.carrier_mail !== undefined) await sql`UPDATE gmail_connection SET carrier_mail = ${Boolean(body.carrier_mail)} WHERE id = ${id}`
    // Saisales.co.uk customer mail (migration 0029): also read Saisales mail in this mailbox and reply to those customers from it
    if (body.saisales_mail !== undefined) {
      try { await sql`UPDATE gmail_connection SET saisales_mail = ${Boolean(body.saisales_mail)} WHERE id = ${id}` }
      catch { return c.json({ error: 'Run db/migrations/0029_shopify.sql first' }, 503) }
    }
    return c.json({ ok: true, mailbox: { ...(await getConnection(sql, id))!, refresh_token_enc: undefined } })
  } finally {
    await sql.end()
  }
})

// POST /api/gmail/sync  (any staff) → run the poller now (1-hour window)
// POST /api/gmail/sync {days: 7|30|90}  (manager) → one-off history import
gmailApi.post('/sync', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { days?: number; mailbox_id?: number }
  const days = [7, 30, 90].includes(Number(body.days)) ? Number(body.days) : 0
  if (days && c.get('user').role !== 'manager') return c.json({ error: 'Only a manager can import history' }, 403)
  const mailboxId = body.mailbox_id != null && Number.isInteger(Number(body.mailbox_id)) ? Number(body.mailbox_id) : undefined
  const sql = getDb(c.env)
  try {
    const result = await runSync(c.env, sql, days ? 'import' : 'manual', { ...(days ? { lookbackDays: days } : {}), ...(mailboxId !== undefined ? { mailboxId } : {}) })
    return c.json({ ok: true, ...result })
  } catch (e: any) {
    return c.json({ error: e.message }, 502)
  } finally {
    await sql.end()
  }
})

// POST /api/gmail/tone-backfill {limit?} (manager) → label existing customer messages that have no tone yet.
// Runs in batches of up to 20 per call (OpenAI subrequests); call repeatedly until remaining = 0.
gmailApi.post('/tone-backfill', requireManager, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { limit?: number }
  const limit = Math.min(Math.max(Number(body.limit) || 20, 1), 20)
  const sql = getDb(c.env)
  try {
    const rows = await sql<any[]>`
      SELECT c.*, m.id AS message_id, m.case_id, m.body AS message_body, m.sent_at AS message_sent_at
      FROM messages m JOIN cases c ON c.id = m.case_id
      WHERE m.direction = 'inbound' AND m.kind <> 'event' AND m.tone IS NULL
      ORDER BY m.sent_at DESC LIMIT ${limit}`
    let labelled = 0
    for (const r of rows) {
      const kase = { ...r, id: r.case_id } as CaseRow
      const res = await classifyTone(c.env, redactPii(String(r.message_body), kase)).catch(() => null)
      if (!res) continue
      await sql`UPDATE messages SET tone = ${res.label}, tone_source = 'ai', tone_model = ${res.model} WHERE id = ${r.message_id} AND tone IS NULL`
      await sql`UPDATE cases SET tone = ${res.label}, updated_at = now() WHERE id = ${r.case_id}
                AND ${r.message_id} = (SELECT id FROM messages WHERE case_id = ${r.case_id} AND direction = 'inbound' AND kind <> 'event' ORDER BY sent_at DESC LIMIT 1)`
      labelled++
    }
    const [{ remaining }] = await sql`SELECT COUNT(*)::int AS remaining FROM messages WHERE direction = 'inbound' AND kind <> 'event' AND tone IS NULL`
    return c.json({ ok: true, labelled, remaining })
  } finally {
    await sql.end()
  }
})

// POST /api/gmail/attachment-backfill (manager) — one-off after migration 0009; call until remaining = 0
// POST /api/gmail/dedupe {apply?: boolean} (manager)
// One-off clean-up after connecting a second mailbox: the same Amazon email imported once per mailbox.
// Duplicate = same case, same direction, same kind, identical Message-ID header (or identical body within 2 min).
// Keeps the EARLIEST row (lowest id); re-points attachments; removes the later copies. Preview with apply=false.
gmailApi.post('/dedupe', requireManager, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { apply?: boolean }
  const sql = getDb(c.env)
  try {
    const dups = await sql<{ keep_id: number; drop_id: number; case_id: number; case_ref: string; reason: string; sent_at: string; preview: string }[]>`
      WITH d AS (
        SELECT b.id AS drop_id, a.id AS keep_id, a.case_id,
               CASE WHEN a.rfc_message_id IS NOT NULL AND a.rfc_message_id = b.rfc_message_id THEN 'same Message-ID' ELSE 'same text within 2 min' END AS reason,
               b.sent_at, left(b.body, 80) AS preview,
               ROW_NUMBER() OVER (PARTITION BY b.id ORDER BY a.id) AS rn
        FROM messages a JOIN messages b
          ON b.case_id = a.case_id AND b.id > a.id AND b.direction = a.direction AND b.kind = a.kind
         AND ( (a.rfc_message_id IS NOT NULL AND a.rfc_message_id = b.rfc_message_id)
            OR (a.body = b.body AND abs(extract(epoch from (a.sent_at - b.sent_at))) < 120) )
      )
      SELECT d.drop_id, d.keep_id, d.case_id, c.case_ref, d.reason, d.sent_at, d.preview
      FROM d JOIN cases c ON c.id = d.case_id WHERE d.rn = 1 ORDER BY d.case_id, d.drop_id`
    if (!body.apply) return c.json({ apply: false, duplicates: dups.length, sample: dups.slice(0, 50) })
    let removed = 0
    for (const r of dups) {
      await sql.begin(async (tx) => {
        await tx`UPDATE attachments SET message_id = ${r.keep_id} WHERE message_id = ${r.drop_id}`.catch(() => {})
        // If the kept row lacks tone/Message-ID that the duplicate has, carry them over before dropping.
        await tx`UPDATE messages k SET rfc_message_id = COALESCE(k.rfc_message_id, d.rfc_message_id), tone = COALESCE(k.tone, d.tone), tone_source = COALESCE(k.tone_source, d.tone_source), tone_model = COALESCE(k.tone_model, d.tone_model)
                 FROM messages d WHERE k.id = ${r.keep_id} AND d.id = ${r.drop_id}`.catch(() => {})
        // Duplicate Amazon notice → duplicate event row too. Keep the event behind the kept message; if staff had
        // already progressed the duplicate's status/response, carry that over first, then drop it.
        await tx`UPDATE amazon_events k SET status = CASE WHEN k.status IN ('open','requested') AND d.status NOT IN ('open','requested') THEN d.status ELSE k.status END,
                   response_text = COALESCE(k.response_text, d.response_text), responded_at = COALESCE(k.responded_at, d.responded_at), responded_by = COALESCE(k.responded_by, d.responded_by)
                 FROM amazon_events d, messages mk, messages md
                 WHERE mk.id = ${r.keep_id} AND md.id = ${r.drop_id} AND k.id = mk.event_id AND d.id = md.event_id AND k.id <> d.id`.catch(() => {})
        await tx`DELETE FROM amazon_events WHERE id = (SELECT event_id FROM messages WHERE id = ${r.drop_id})
                 AND EXISTS (SELECT 1 FROM messages mk WHERE mk.id = ${r.keep_id} AND mk.event_id IS NOT NULL AND mk.event_id <> amazon_events.id)`.catch(() => {})
        const del = await tx`DELETE FROM messages WHERE id = ${r.drop_id} RETURNING id`
        removed += del.length
      })
    }
    return c.json({ apply: true, duplicates: dups.length, removed })
  } finally {
    await sql.end()
  }
})

gmailApi.post('/attachment-backfill', requireManager, async (c) => {
  const sql = getDb(c.env)
  try { return c.json({ ok: true, ...(await backfillAttachments(c.env, sql)) }) }
  catch (e: any) { return c.json({ error: e.message }, 502) }
  finally { await sql.end() }
})

// GET /api/gmail/messages/:id/structure (manager) — MIME structure of one stored message: part types, filenames,
// sizes and link hosts only. No body text or file content. Used to diagnose how a client sent its photos.
gmailApi.get('/messages/:id/structure', requireManager, async (c) => {
  const id = Number(c.req.param('id'))
  const sql = getDb(c.env)
  try {
    const [m] = await sql`SELECT gmail_message_id, ${(await hasMultiMailbox(sql)) ? sql`mailbox_id` : sql`NULL::int AS mailbox_id`} FROM messages WHERE id = ${id}`
    if (!m?.gmail_message_id) return c.json({ error: 'No Gmail message for this id' }, 404)
    const { token } = await accessToken(c.env, sql, m.mailbox_id)
    const gm = await getMessage(token, m.gmail_message_id)
    const parts: any[] = []
    const walk = (p: any, depth: number) => {
      parts.push({ depth, mimeType: p.mimeType, filename: p.filename || null, size: p.body?.size ?? null, hasAttachmentId: !!p.body?.attachmentId,
        disposition: p.headers?.find((h: any) => h.name.toLowerCase() === 'content-disposition')?.value ?? null,
        contentId: p.headers?.find((h: any) => h.name.toLowerCase() === 'content-id')?.value ?? null })
      ;(p.parts ?? []).forEach((x: any) => walk(x, depth + 1))
    }
    walk(gm.payload, 0)
    let html = ''
    const find = (p: any) => { if (p.mimeType === 'text/html' && p.body?.data && !html) html = atob(p.body.data.replace(/-/g, '+').replace(/_/g, '/')); (p.parts ?? []).forEach(find) }
    find(gm.payload)
    const linkHosts = [...new Set([...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((x) => { try { const U = new URL(x[1]); return U.host + U.pathname.slice(0, 48) } catch { return x[1].slice(0, 48) } }))].slice(0, 20)
    return c.json({ parts, linkHosts, sizeEstimate: (gm as any).sizeEstimate ?? null })
  } catch (e: any) { return c.json({ error: e.message }, 502) } finally { await sql.end() }
})

// GET /api/gmail/attachments/:id — stream a customer attachment from Gmail to a logged-in member of staff.
// Bytes go Gmail → Worker → browser only. Nothing is cached, stored, or sent to OpenAI.
gmailApi.get('/attachments/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const sql = getDb(c.env)
  try {
    const [a] = await sql`SELECT * FROM attachments WHERE id = ${id}`
    if (!a) return c.json({ error: 'Attachment not found' }, 404)
    if (a.source !== 'gmail' || !a.gmail_message_id || !a.gmail_attachment_id) return c.json({ error: 'Not available yet (R2 storage not enabled)' }, 501)
    const [mrow] = (await hasMultiMailbox(sql)) ? await sql`SELECT mailbox_id FROM messages WHERE id = ${a.message_id}` : [{ mailbox_id: null }]
    const { token } = await accessToken(c.env, sql, mrow?.mailbox_id ?? null)
    const bytes = await getAttachment(token, a.gmail_message_id, a.gmail_attachment_id)
    // Normalise what senders put in Content-Type ("image/jpg", "IMAGE/JPEG", octet-stream with a .png name)
    const ext = String(a.filename).toLowerCase().match(/\.(jpe?g|png|gif|webp|pdf)$/)?.[1]
    const byExt: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' }
    const mt = String(a.mime_type).toLowerCase().replace('image/jpg', 'image/jpeg')
    const safeType = /^(image\/(jpeg|png|gif|webp)|application\/pdf)$/.test(mt) ? mt : (ext && byExt[ext]) || 'application/octet-stream'
    const disposition = safeType === 'application/octet-stream' ? 'attachment' : 'inline'
    return new Response(bytes, {
      headers: {
        'Content-Type': safeType,
        'Content-Disposition': `${disposition}; filename="${String(a.filename).replace(/[^\w.\- ]/g, '_')}"`,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      },
    })
  } catch (e: any) {
    return c.json({ error: e.message }, 502)
  } finally {
    await sql.end()
  }
})

// GET /api/gmail/attachment-rules — the limits the UI enforces (same constants the server uses)
gmailApi.get('/attachment-rules', (c) => c.json(AMAZON_ATTACHMENT_RULES))

// POST /api/gmail/attachment-check {files:[{filename,mime_type,size_bytes}], body?} — pre-flight validation for uploads
gmailApi.post('/attachment-check', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { files?: any[]; body?: string }
  const files = (b.files ?? []).map((f) => ({ filename: String(f.filename ?? ''), mime_type: String(f.mime_type ?? ''), size_bytes: Number(f.size_bytes) || 0 }))
  return c.json(checkAttachments(files, b.body ?? ''))
})

export const sendApi = new Hono<{ Bindings: Bindings; Variables: Vars }>()
// POST /api/drafts/:id/send — the ONLY place in the system that sends email.
// Gates: approved status, manager approval honoured, text unchanged since approval, server checks clean,
// one send per draft, Gmail-sourced case with a reply-to address.
// Two ways through the gate (see approval.ts):
//   A. a MANAGER approved this exact text (Request approval → manager Approve), or
//   B. Settings → "Staff can send routine replies" is ON and the server re-verifies at this moment that the draft is
//      routine: guardrail PASS with no warnings, needs_manager false, no open A-to-Z / chargeback, no battery_flag. B is audited
//      (sent_without_manager_approval) and shows up in the "Sent by staff without manager approval" folder.
// In both cases the text on screen must equal the saved text, and any edit after approval has already cleared the approval.
sendApi.post('/drafts/:id/send', async (c) => {
  const id = Number(c.req.param('id'))
  const user = c.get('user')
  const body = (await c.req.json().catch(() => ({}))) as { confirm_text?: string; final_text?: string; staff_notes?: string; resolve?: boolean; attachments?: unknown; resend_confirmed?: boolean; seen_new_messages?: boolean }
  // Files to send with the reply (base64 from the browser). Same Amazon rules as the upload check: PDF/JPG/PNG/XML, ≤5 files, ≤10 MB.
  const files = parseOutgoingAttachments(body.attachments)
  if ('error' in files) return c.json({ error: files.error }, 400)
  const sql = getDb(c.env)
  try {
    let [d] = await sql`SELECT * FROM drafts WHERE id = ${id}`
    if (!d) return c.json({ error: 'Draft not found' }, 404)
    if (d.status === 'sent') return c.json({ error: 'This draft has already been sent' }, 409)
    if (d.status === 'sending') return c.json({ error: 'Draft is already being sent' }, 409)
    if (d.status === 'discarded') return c.json({ error: 'This draft was discarded' }, 409)
    // Who may send? Either (A) a manager approved this exact text, or (B) the "Staff can send routine replies" setting is ON and the SERVER
    // re-verifies, right now, that this is a routine reply the sender wrote themselves (see approval.ts). Everything else needs a manager.
    if (d.status === 'pending_approval') return c.json({ error: 'This reply is waiting for a manager to approve it. It cannot be sent until then.' }, 403)
    let routine: Record<string, unknown> | null = null // set when route B is used: what the server verified
    if (d.status === 'draft') {
      const v = await staffRoutineVerdict(sql, user, d)
      if (!v.ok) return c.json({ error: v.error, reasons: v.reasons }, 403)
      routine = v.check ?? {}
    } else {
      if (d.status !== 'approved') return c.json({ error: 'Only approved drafts can be sent' }, 403)
      if (!d.approved_by) return c.json({ error: 'Manager approval missing' }, 403)
      const [approver] = await sql`SELECT role, is_active FROM users WHERE id = ${d.approved_by}`
      if (approver?.role !== 'manager' || approver.is_active === false) return c.json({ error: 'This reply was approved by a non-manager account. A manager must approve it before it can be sent.' }, 403)
    }
    const onScreen = String(body.confirm_text ?? body.final_text ?? '').trim()
    if (onScreen && onScreen !== String(d.draft_text).trim()) return c.json({ error: 'The text on screen differs from the approved reply. Save your edits (which withdraws the approval) and get it approved again.' }, 409)
    // Seller Central / chargeback statements are never emailed to the customer.
    // Chargeback evidence MAY be emailed to Amazon's chargeback mailbox, but only when:
    //   (a) CHARGEBACK_EMAIL_ENABLED=true is set as a Worker secret (manual switch after verifying a real notice), and
    //   (b) the notice's Reply-To was classified as a real Amazon mailbox (not a no-reply address).
    if (d.mode && d.mode !== 'customer') {
      if (d.mode !== 'chargeback_evidence')
        return c.json({ error: 'This draft is for Seller Central, not an email. Use Copy and paste it into Seller Central, then Mark as sent.' }, 400)
      if (String((c.env as any).CHARGEBACK_EMAIL_ENABLED ?? '').toLowerCase() !== 'true')
        return c.json({ error: 'Emailing chargeback evidence is switched off until the Amazon Reply-To address has been verified on a real notice. Copy the text into Seller Central instead.' }, 400)
      const [ev] = await sql`SELECT reply_to, reply_to_status FROM amazon_events WHERE case_id = ${d.case_id} AND kind = 'chargeback' ORDER BY received_at DESC LIMIT 1`
      if (!ev || ev.reply_to_status !== 'mailbox')
        return c.json({ error: `Amazon's Reply-To on this chargeback notice is ${ev?.reply_to_status === 'noreply' ? 'a no-reply address' : 'unverified'} (${ev?.reply_to || 'unknown'}). It cannot be emailed — paste the evidence into Seller Central.` }, 400)
      return c.json({ error: 'Chargeback email delivery is not wired yet (Step C part 2). Paste into Seller Central.' }, 501)
    }
    if ((body.confirm_text ?? '').trim() !== String(d.draft_text).trim())
      return c.json({ error: 'The text on screen differs from the approved draft. Reload and try again.' }, 409)

    const [kase] = await sql<CaseRow[]>`SELECT * FROM cases WHERE id = ${d.case_id}`
    // A manager's New ticket has no thread until its first send; everything else must have come from Gmail.
    const newThread = !kase.gmail_thread_id && (kase as any).source === 'manual' && !!kase.customer_reply_to
    // eBay cases (migration 0035) are answered inside the buyer's eBay conversation, not by email.
    const ebayConv: string | null = (kase as any).channel === 'ebay' ? (kase as any).ebay_conversation_id ?? null : null
    if ((kase as any).channel === 'ebay' && !ebayConv) return c.json({ error: 'This eBay case has no eBay conversation to reply in. Reply on eBay, then use "Mark as sent".' }, 400)
    if (!ebayConv && ((!kase.gmail_thread_id && !newThread) || !kase.customer_reply_to)) return c.json({ error: 'This case did not come from Gmail, so it cannot be sent from here. Use "Mark as sent" after sending in Amazon.' }, 400)
    // Already sent: the same text went out before (from ReplyIQ or pasted into Seller Central). Real resends are confirmed by staff.
    if (!body.resend_confirmed) {
      const prev = await findAlreadySent(sql, kase.id, d.draft_text)
      if (prev) return c.json({ code: 'already_sent', error: `This reply was already sent on ${new Date(prev.sent_at).toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'medium', timeStyle: 'short' })}${prev.kind === 'seller_central_copy' ? ' (from Seller Central)' : ''}. Sending it again looks automatic to the customer.`, sent_at: prev.sent_at }, 409)
    }
    // Customer wrote again after this draft was written or last edited: show them what is new before it goes.
    if (!body.seen_new_messages) {
      const since = [d.created_at, d.edited_at].filter(Boolean).map((x: any) => new Date(x).getTime()).reduce((a, b) => Math.max(a, b), 0)
      const fresh = await customerWroteSince(sql, kase.id, new Date(since))
      if (fresh.length) return c.json({ code: 'customer_wrote_since', error: `${kase.customer_first_name || 'The customer'} wrote ${fresh.length === 1 ? 'again' : fresh.length + ' more messages'} after this draft was written. Check it still answers them.`,
        messages: (fresh as any[]).map((m) => ({ at: m.sent_at, text: String(m.body).slice(0, 400) })) }, 409)
    }
    // Files: the ones saved on the server for this draft (migration 0024), plus any sent the old way in the request body.
    const stored = await filesForSend(sql, kase.id, id)
    const combined = [...stored, ...files.list.filter((f) => !stored.some((x) => x.filename === f.filename))]
    const allFiles = parseOutgoingAttachments(combined.map((f) => ({ filename: f.filename, mime_type: f.mimeType, base64: f.base64 })))
    if ('error' in allFiles) return c.json({ error: allFiles.error }, 400)
    // The reply tells the customer a file is attached: refuse to send it without one (RIQ-1343 went out without its invoice).
    if (!allFiles.list.length && saysFileAttached(d.draft_text))
      return c.json({ error: 'The reply says a file is attached, but nothing is attached. Attach the file (Attach file, or Attach to the reply from the invoice screen), or remove that sentence, then send again.' }, 422)
    if (ebayConv && allFiles.list.length)
      return c.json({ error: 'Files cannot be sent with eBay replies from ReplyIQ yet. Remove the file and send the text, then add the file on eBay (Messages) if it is needed.' }, 422)
    const fails = applyCleared(serverChecks(d.draft_text, kase), d.server_findings, d.draft_text).filter((f) => f.severity === 'fail')
    if (fails.length) return c.json({ error: 'Draft fails checks: ' + fails.map((f) => f.detail).join('; ') }, 422)

    const [lastInbound] = await sql`SELECT subject, rfc_message_id FROM messages WHERE case_id = ${kase.id} AND direction = 'inbound' ORDER BY sent_at DESC LIMIT 1`
    const refs = await sql`SELECT rfc_message_id FROM messages WHERE case_id = ${kase.id} AND rfc_message_id IS NOT NULL ORDER BY sent_at ASC`
    const subject = lastInbound?.subject ? (/^re:/i.test(lastInbound.subject) ? lastInbound.subject : `Re: ${lastInbound.subject}`) : newThread ? kase.subject : `Re: ${kase.subject}`

    // Atomically claim the send so two clicks cannot both go out
    const fromStatus = d.status as 'draft' | 'approved'
    const claimed = await sql`UPDATE drafts SET status = 'sending', updated_at = now() WHERE id = ${id} AND status = ${fromStatus} AND draft_text = ${d.draft_text} RETURNING id`
    if (!claimed.length) return c.json({ error: 'Draft is already being sent' }, 409)

    if (ebayConv) {
      try {
        const sent = await sendEbayMessage(c.env, sql, ebayConv, d.draft_text)
        let after: Awaited<ReturnType<typeof statusAfterSend>> | null = null
        await sql.begin(async (tx) => {
          await tx`UPDATE drafts SET status = 'sent', sent_via = 'ebay', sent_ebay_message_id = ${sent.messageId}, sent_recorded_by = ${user.id}, sent_recorded_at = now(), updated_at = now() WHERE id = ${id}`
          if (routine) await tx`UPDATE drafts SET sent_without_manager_approval = TRUE, routine_check = ${tx.json(routine as any)} WHERE id = ${id}`
          await tx`INSERT INTO messages (case_id, direction, sender, body, ebay_message_id, sent_at)
                   VALUES (${kase.id}, 'outbound', ${'Saigates (eBay) (' + user.name + ')'}, ${d.draft_text}, ${sent.messageId}, now())`
          if (await hasDraftFiles(tx as any)) await tx`DELETE FROM draft_files WHERE draft_id = ${id}`
          after = await statusAfterSend(tx as any, kase.id, !!body.resolve, id)
        })
        await sql`UPDATE carrier_cases SET customer_update_due = FALSE WHERE case_id = ${kase.id} AND customer_update_due`.catch(() => {})
        return c.json({ ok: true, ebay_message_id: sent.messageId, files_sent: [], case_status: (after as any)?.status, resolve_blocked: (after as any)?.blocked ?? [] })
      } catch (e: any) {
        await sql`UPDATE drafts SET status = ${fromStatus}, updated_at = now() WHERE id = ${id} AND status = 'sending'`
        return c.json({ error: `Send to eBay failed: ${e.message}` }, 502)
      }
    }

    try {
      // Amazon reply lock: buyer replies are ONLY sent from the Seller Central-registered address, never from a staff mailbox
      // (Amazon rejects/blocks replies from any other sender). If that mailbox is not connected, sending is refused.
      const conns = await listConnections(sql)
      // Saisales.co.uk (Shopify) customers: the reply goes from the mailbox the email arrived in, as the Saisales address
      // (a verified Gmail "Send mail as" alias of that mailbox), never from the Amazon address.
      const saisales = (kase as any).channel === 'shopify'
      const ss = saisales ? await getSaisalesSettings(sql) : null
      const replyConn = saisales
        ? conns.find((x) => x.id === (kase as any).mailbox_id && x.enabled) ?? conns.find((x) => x.saisales_mail && x.enabled)
        : conns.find((x) => x.email_address.toLowerCase() === AMAZON_REPLY_MAILBOX && x.enabled)
      if (!replyConn) {
        await sql`UPDATE drafts SET status = ${fromStatus}, updated_at = now() WHERE id = ${id} AND status = 'sending'`
        return c.json({ error: saisales
          ? 'No connected mailbox reads Saisales mail. On the Gmail page, switch on "Saisales mail" for the mailbox that receives info@saisales.co.uk, then send again.'
          : `Replies to Amazon customers must go from ${AMAZON_REPLY_MAILBOX} (the address registered on Seller Central). That mailbox is not connected or is paused — connect it under Gmail, or copy the text into Seller Central and Mark as sent.` }, 409)
      }
      const { token, conn } = await accessToken(c.env, sql, replyConn.id)
      const sent = await sendReply(token, {
        from: ss ? ss.from_address : conn.email_address,
        fromName: ss ? ss.from_name : undefined,
        to: kase.customer_reply_to,
        subject,
        body: d.draft_text,
        inReplyTo: lastInbound?.rfc_message_id || undefined,
        references: refs.map((r) => r.rfc_message_id).join(' ') || undefined,
        // A Gmail thread id belongs to one account: only reuse it when sending from the mailbox the thread is in.
        threadId: (saisales && replyConn.id !== (kase as any).mailbox_id) ? undefined : kase.gmail_thread_id || undefined,
        attachments: allFiles.list,
      })
      // Where Gmail stored the files we just sent, so they show on the thread and open like customer attachments.
      const sentFiles = allFiles.list.length ? await getMessage(token, sent.id).then(listAttachments).catch(() => []) : []
      let after: Awaited<ReturnType<typeof statusAfterSend>> | null = null
      await sql.begin(async (tx) => {
        await tx`UPDATE drafts SET status = 'sent', sent_via = 'gmail', sent_gmail_message_id = ${sent.id}, sent_recorded_by = ${user.id}, sent_recorded_at = now(), updated_at = now() WHERE id = ${id}`
        // Route B only: record that no manager approved this reply, who sent it, and what the server verified (migration 0020 columns; checked before we got here).
        if (routine) await tx`UPDATE drafts SET sent_without_manager_approval = TRUE, routine_check = ${tx.json(routine as any)} WHERE id = ${id}`
        const [om] = await tx`INSERT INTO messages (case_id, direction, sender, body, subject, gmail_message_id, sent_at)
                 VALUES (${kase.id}, 'outbound', ${(saisales ? 'Saisales Support (' : 'Saigates Support (') + user.name + ')'}, ${d.draft_text}, ${subject}, ${sent.id}, now()) RETURNING id`
        if (newThread) await tx`UPDATE cases SET gmail_thread_id = ${sent.threadId} WHERE id = ${kase.id} AND gmail_thread_id IS NULL`
        if (await hasDraftFiles(tx as any)) await tx`DELETE FROM draft_files WHERE draft_id = ${id}`
        for (const f of allFiles.list) {
          const g = sentFiles.find((x) => x.filename === f.filename)
          await tx`INSERT INTO attachments (message_id, case_id, filename, mime_type, size_bytes, source, gmail_message_id, gmail_attachment_id, uploaded_by)
                   VALUES (${om.id}, ${kase.id}, ${f.filename}, ${f.mimeType}, ${f.size}, 'gmail', ${sent.id}, ${g?.attachmentId ?? null}, ${user.id})`
        }
        after = await statusAfterSend(tx as any, kase.id, !!body.resolve, id)
      })
      // Carrier desk: the customer has now heard the latest carrier news
      await sql`UPDATE carrier_cases SET customer_update_due = FALSE WHERE case_id = ${kase.id} AND customer_update_due`.catch(() => {})
      return c.json({ ok: true, gmail_message_id: sent.id, files_sent: allFiles.list.map((f) => f.filename), case_status: (after as any)?.status, resolve_blocked: (after as any)?.blocked ?? [] })
    } catch (e: any) {
      await sql`UPDATE drafts SET status = ${fromStatus}, updated_at = now() WHERE id = ${id} AND status = 'sending'`
      return c.json({ error: `Send failed: ${e.message}` }, 502)
    }
  } finally {
    await sql.end()
  }
})

// ───────── Public callback (mounted BEFORE requireAuth; state ties it to a logged-in manager) ─────────
export const gmailCallback = new Hono<{ Bindings: Bindings }>()
gmailCallback.get('/auth/google/callback', async (c) => {
  const url = new URL(c.req.url)
  const code = url.searchParams.get('code'), state = url.searchParams.get('state'), err = url.searchParams.get('error')
  const back = (msg: string, ok = false) => c.redirect(`/gmail?${ok ? 'ok' : 'error'}=${encodeURIComponent(msg)}`)
  if (err) return back(`Google returned: ${err}`)
  if (!code || !state) return back('Missing code or state')
  const sql = getDb(c.env)
  try {
    const multi = await hasMultiMailbox(sql)
    const [st] = multi
      ? await sql`DELETE FROM oauth_states WHERE state = ${state} AND created_at > now() - INTERVAL '15 minutes' RETURNING user_id, label`
      : await sql`DELETE FROM oauth_states WHERE state = ${state} AND created_at > now() - INTERVAL '15 minutes' RETURNING user_id, NULL::text AS label`
    if (!st) return back('Login link expired or invalid. Please try Connect again.')
    const [u] = await sql`SELECT role FROM users WHERE id = ${st.user_id} AND is_active`
    if (u?.role !== 'manager') return back('Only a manager can connect Gmail.')

    const tok = await exchangeCode(c.env, url.origin, code)
    if (!tok.refresh_token) return back('Google did not return a refresh token. Remove ReplyIQ at myaccount.google.com/permissions and try again.')
    const granted = tok.scope.split(' ')
    const missing = GMAIL_SCOPES.filter((s) => !granted.includes(s))
    if (missing.length) return back(`Missing permission: ${missing.map((s) => s.split('/').pop()).join(', ')}. Please tick all boxes on the Google screen.`)
    const profile = await getProfile(tok.access_token)
    const enc = await encryptToken(c.env, tok.refresh_token)
    if (multi) {
      // One row per Gmail address: re-connecting the same address refreshes its token and keeps its id/label/history.
      const [existing] = await sql`SELECT id FROM gmail_connection WHERE lower(email_address) = lower(${profile.emailAddress})`
      if (existing) {
        await sql`UPDATE gmail_connection SET refresh_token_enc = ${enc}, scopes = ${tok.scope}, connected_by = ${st.user_id}, connected_at = now(),
                  last_sync_status = NULL, last_sync_error = NULL, enabled = TRUE WHERE id = ${existing.id}`
      } else {
        const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM gmail_connection`
        await sql`INSERT INTO gmail_connection (email_address, refresh_token_enc, scopes, connected_by, label, is_default)
                  VALUES (${profile.emailAddress}, ${enc}, ${tok.scope}, ${st.user_id}, ${st.label || 'Mailbox'}, ${n === 0})`
      }
    } else {
      await sql`
        INSERT INTO gmail_connection (id, email_address, refresh_token_enc, scopes, connected_by)
        VALUES (1, ${profile.emailAddress}, ${enc}, ${tok.scope}, ${st.user_id})
        ON CONFLICT (id) DO UPDATE SET email_address = EXCLUDED.email_address, refresh_token_enc = EXCLUDED.refresh_token_enc,
          scopes = EXCLUDED.scopes, connected_by = EXCLUDED.connected_by, connected_at = now(), last_sync_status = NULL, last_sync_error = NULL`
    }
    return back(`Connected ${profile.emailAddress}${st.label ? ` as "${st.label}"` : ''}`, true)
  } catch (e: any) {
    return back(e.message)
  } finally {
    await sql.end()
  }
})

