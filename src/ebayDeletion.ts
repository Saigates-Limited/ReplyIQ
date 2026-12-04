// eBay Marketplace Account Deletion notifications (required by eBay for every production keyset).
//
// eBay calls  <site>/ebay/account-deletion :
//   • GET ?challenge_code=… when the endpoint is saved in the developer portal → we answer
//     {"challengeResponse": hex(SHA-256(challengeCode + verificationToken + endpointUrl))}.
//   • POST {metadata:{topic:"MARKETPLACE_ACCOUNT_DELETION"}, notification:{data:{username,userId,eiasToken}}} when an eBay
//     user closes their account / asks for deletion → we answer 200 at once (eBay needs a quick 2xx), and, if the
//     x-ebay-signature header verifies against eBay's public key, remove that user's personal data from ReplyIQ:
//     the username is scrubbed from every stored text of their cases, cases.ebay_buyer is blanked, and the first name
//     taken from the eBay order goes too. Order facts hold no personal data and stay. Nothing is deleted outright.
// Secret: EBAY_VERIFICATION_TOKEN (32–80 characters: letters, digits, _ and -), the same value typed in the portal.
import type { Bindings, Sql } from './db'
import { scrubText, logSecurity } from './security'
import { redactPii } from './ai'

const scrubPatterns = (t: string) => redactPii(t, { customer_first_name: '' } as any)

export const EBAY_DELETION_PATH = '/ebay/account-deletion'
export const endpointUrl = (reqUrl: string) => new URL(EBAY_DELETION_PATH, new URL(reqUrl).origin).href

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

export async function challengeResponse(challengeCode: string, verificationToken: string, endpoint: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(challengeCode + verificationToken + endpoint)))
}

// ───────── Signature (x-ebay-signature: base64 JSON {alg, kid, signature, digest}; ECDSA over the raw body) ─────────
/** DER ECDSA signature → raw r||s (what WebCrypto verifies). */
export function derToRaw(der: Uint8Array, size = 32): Uint8Array {
  if (der[0] !== 0x30) return der // already raw
  let i = 2
  if (der[1] & 0x80) i = 2 + (der[1] & 0x7f)
  const read = () => {
    if (der[i++] !== 0x02) throw new Error('bad DER')
    const len = der[i++]
    let v = der.slice(i, i + len); i += len
    while (v.length > size && v[0] === 0) v = v.slice(1)
    const out = new Uint8Array(size); out.set(v, size - v.length); return out
  }
  const r = read(), s = read()
  const raw = new Uint8Array(size * 2); raw.set(r, 0); raw.set(s, size); return raw
}
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

let appToken: { token: string; exp: number } | null = null
async function ebayAppToken(env: Bindings): Promise<string> {
  if (appToken && appToken.exp - Date.now() > 60_000) return appToken.token
  const res = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + btoa(`${env.EBAY_CLIENT_ID}:${env.EBAY_CLIENT_SECRET}`) },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' }),
  })
  const j: any = await res.json().catch(() => ({}))
  if (!res.ok || !j.access_token) throw new Error(`eBay app token failed (${res.status})`)
  appToken = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 7200) * 1000 }
  return appToken.token
}
const keyCache = new Map<string, { key: string; algorithm: string; digest: string }>()
async function publicKey(env: Bindings, kid: string) {
  const hit = keyCache.get(kid); if (hit) return hit
  const res = await fetch(`https://api.ebay.com/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`, { headers: { Authorization: `Bearer ${await ebayAppToken(env)}`, Accept: 'application/json' } })
  const j: any = await res.json().catch(() => ({}))
  if (!res.ok || !j.key) throw new Error(`eBay public key ${kid} not found (${res.status})`)
  keyCache.set(kid, j); return j as { key: string; algorithm: string; digest: string }
}

/** Verify eBay's signature on a raw body with a given PEM key (exported for tests). */
export async function verifyWithKey(pem: string, digest: string, signatureB64: string, body: string): Promise<boolean> {
  const der = b64(pem.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, ''))
  const key = await crypto.subtle.importKey('spki', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  const hash = /256/.test(digest) ? 'SHA-256' : 'SHA-1'
  return crypto.subtle.verify({ name: 'ECDSA', hash }, key, derToRaw(b64(signatureB64)) as Uint8Array<ArrayBuffer>, new TextEncoder().encode(body))
}

export async function verifyEbaySignature(env: Bindings, header: string | null | undefined, body: string): Promise<boolean> {
  if (!header || !env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET) return false
  try {
    const h = JSON.parse(atob(header)) as { kid?: string; signature?: string; digest?: string }
    if (!h.kid || !h.signature) return false
    const k = await publicKey(env, h.kid)
    return await verifyWithKey(k.key, h.digest || k.digest || 'SHA1', h.signature, body)
  } catch (e) {
    console.error('ebay signature check failed', e)
    return false
  }
}

/** Remove one eBay user's personal data from ReplyIQ. Returns how many cases were touched. */
export async function forgetEbayUser(sql: Sql, username: string): Promise<number> {
  const u = username.trim()
  if (u.length < 2) return 0
  let cases: any[] = []
  try { cases = await sql`SELECT id, internal_notes, customer_first_name FROM cases WHERE lower(ebay_buyer) = lower(${u})` } catch { return 0 }
  for (const c of cases) {
    const k = { first: c.customer_first_name !== 'Customer' ? c.customer_first_name : null, email: u }
    await sql.begin(async (tx: any) => {
      for (const m of await tx`SELECT id, body FROM messages WHERE case_id = ${c.id}`) {
        const body = scrubText(m.body, k, scrubPatterns)
        if (body !== m.body) await tx`UPDATE messages SET body = ${body} WHERE id = ${m.id}`
      }
      for (const d of await tx`SELECT id, draft_text, original_text FROM drafts WHERE case_id = ${c.id}`) {
        await tx`UPDATE drafts SET draft_text = ${scrubText(d.draft_text, k, scrubPatterns)}, original_text = ${scrubText(d.original_text, k, scrubPatterns)} WHERE id = ${d.id}`
      }
      await tx`UPDATE cases SET ebay_buyer = NULL, customer_first_name = 'Customer', internal_notes = ${scrubText(c.internal_notes, k, scrubPatterns)}, pii_purged_at = now() WHERE id = ${c.id}`
    })
  }
  return cases.length
}

export async function handleDeletionNotification(env: Bindings, sql: Sql, body: string, signature: string | null) {
  let username = ''
  try { const j = JSON.parse(body); if (j?.metadata?.topic && j.metadata.topic !== 'MARKETPLACE_ACCOUNT_DELETION') return; username = String(j?.notification?.data?.username ?? '') } catch { return }
  if (!username) return
  const verified = await verifyEbaySignature(env, signature, body)
  const n = verified ? await forgetEbayUser(sql, username) : 0
  await logSecurity(sql, { event: 'ebay_account_deletion', detail: { verified, cases_cleared: n } } as any).catch(() => {})
}
