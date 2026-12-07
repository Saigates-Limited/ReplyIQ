// Bearer token for DeviceIQ's read-only returns feed. A manager issues it in Settings; only its SHA-256 hash is stored
// (app_settings 'deviceiq_token'), the token itself is shown once. Rotate = issue a new one (the old one stops at once).
import type { Sql } from '../db'

const KEY = 'deviceiq_token'
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, '0')).join('')
export const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))

/** Constant-time compare of two hex strings. */
export function sameHex(a: string, b: string) {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

export async function issueToken(sql: Sql, userId: number) {
  const token = 'diq_' + hex(crypto.getRandomValues(new Uint8Array(32)))
  const value = { hash: await sha256(token), last4: token.slice(-4), created_at: new Date().toISOString(), created_by: userId, last_used_at: null }
  await sql`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (${KEY}, ${sql.json(value as any)}, ${userId}, now())
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`
  return { token, last4: value.last4 }
}

export async function revokeToken(sql: Sql) { await sql`DELETE FROM app_settings WHERE key = ${KEY}` }

export async function tokenStatus(sql: Sql) {
  const [r] = await sql`SELECT value FROM app_settings WHERE key = ${KEY}`
  const v = typeof r?.value === 'string' ? JSON.parse(r.value) : r?.value
  return v?.hash ? { issued: true, last4: v.last4, created_at: v.created_at, last_used_at: v.last_used_at ?? null } : { issued: false }
}

/** True when the Authorization header carries the current token. Records last use at most once a minute. */
export async function checkBearer(sql: Sql, header: string | undefined | null) {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '')
  if (!m) return false
  const [r] = await sql`SELECT value FROM app_settings WHERE key = ${KEY}`
  const v = typeof r?.value === 'string' ? JSON.parse(r.value) : r?.value
  if (!v?.hash || !sameHex(await sha256(m[1]), v.hash)) return false
  if (!v.last_used_at || Date.now() - Date.parse(v.last_used_at) > 60_000)
    await sql`UPDATE app_settings SET value = jsonb_set(value::jsonb, '{last_used_at}', to_jsonb(now())) WHERE key = ${KEY}`.catch(() => {})
  return true
}
