// Royal Mail Click & Drop API: Tracked Returns labels made straight from ReplyIQ (migration 0036).
// One call, POST /returns, gives the tracking number, the label and the QR code (for customers without a printer).
// The API key is the Worker secret CLICK_AND_DROP_API_KEY (the existing "Saigates Limited - API" integration in Click & Drop;
// one integration per account, so it is shared with other systems: never regenerate it from here).
// Royal Mail charges a Tracked Returns label only when it is scanned, as with the returns portal.
// Nothing here is sent to OpenAI.
import type { Bindings } from '../db'

export const CD_BASE = 'https://api.parcel.royalmail.com/api/v1'
export const CD_SERVICE_NAME = 'Tracked Returns 48'
export const CD_SERVICE_CODE = 'TSS' // Tracked Returns 48 (Click & Drop shows "TSS Tracked Returns 48 (01/584486SS)")

/** Where every return goes: the Saisales.co.uk returns address (same as on the Royal Mail returns portal labels). */
export const RETURN_ADDRESS = {
  firstName: 'Returns', lastName: 'Department', companyName: 'Saisales.co.uk',
  addressLine1: '98 High Street', addressLine2: 'Wednesfield', city: 'Wolverhampton', postcode: 'WV11 1SZ',
  country: 'United Kingdom', countryIsoCode: 'GBR',
}

export type CdEnv = Bindings & { CLICK_AND_DROP_API_KEY?: string }
export const cdConfigured = (env: CdEnv) => Boolean(env.CLICK_AND_DROP_API_KEY?.trim())

export type CdOutcome = 'rejected' | 'auth' | 'rate_limited' | 'unavailable' | 'bad_response'
/** status = what ReplyIQ answers. outcome = what happened at Royal Mail. ambiguous = the label MAY exist at Royal Mail even
 *  though we got no usable answer (timeout / 5xx / answer without a tracking number on POST): never retry those blind. */
export class ClickDropError extends Error {
  constructor(message: string, public status: number, public outcome: CdOutcome = 'rejected', public ambiguous = false,
              public httpStatus: number | null = null, public retryAfterSec: number | null = null) { super(message) }
}
export const CD_TIMEOUT_MS = 20_000

async function cdFetch(env: CdEnv, path: string, init: RequestInit = {}) {
  const key = env.CLICK_AND_DROP_API_KEY?.trim()
  if (!key) throw new ClickDropError('Click & Drop is not set up yet: add the CLICK_AND_DROP_API_KEY secret to the replyiq Worker in Cloudflare', 503, 'auth')
  const isPost = (init.method ?? 'GET').toUpperCase() === 'POST'
  let res: Response
  try {
    res = await fetch(CD_BASE + path, { ...init, signal: AbortSignal.timeout(CD_TIMEOUT_MS), headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'Content-Type': 'application/json', ...(init.headers || {}) } })
  } catch (e: any) {
    // No answer at all: for a POST we cannot know whether Royal Mail made the label.
    throw new ClickDropError(`No answer from Royal Mail Click & Drop (${e?.name === 'TimeoutError' ? 'timed out' : 'network error'}).`, 503, 'unavailable', isPost)
  }
  const text = await res.text()
  let body: any = null
  try { body = text ? JSON.parse(text) : null } catch { body = text }
  if (!res.ok) {
    const s = res.status
    if (s === 401) throw new ClickDropError('Click & Drop refused the API key (401). Check the CLICK_AND_DROP_API_KEY secret.', 502, 'auth', false, s)
    if (s === 403) throw new ClickDropError('Click & Drop says this account may not use this call (403). Returns labels need an Online Business Account.', 502, 'auth', false, s)
    if (s === 429) {
      const ra = Number(res.headers.get('Retry-After'))
      throw new ClickDropError('Royal Mail is rate-limiting this account (5 calls a second, shared with Pack & Go). Try again in a few seconds.', 429, 'rate_limited', false, s, Number.isFinite(ra) && ra > 0 ? Math.min(ra, 300) : null)
    }
    if (s >= 500) throw new ClickDropError(`Royal Mail Click & Drop is not answering properly (${s}).`, 503, 'unavailable', isPost, s)
    throw new ClickDropError(`Click & Drop error ${s}: ${cdErrorText(body)}`, 422, 'rejected', false, s)
  }
  return body
}

/** Royal Mail error bodies vary: pull out something readable, never the request (it holds the customer's address). */
export function cdErrorText(body: any): string {
  if (!body) return 'no details'
  if (typeof body === 'string') return body.slice(0, 300)
  const parts: string[] = []
  const walk = (v: any) => {
    if (!v || parts.length > 5) return
    if (typeof v === 'string') { parts.push(v); return }
    if (Array.isArray(v)) { v.forEach(walk); return }
    for (const k of ['message', 'Message', 'errorMessage', 'detail', 'title', 'description']) if (typeof v[k] === 'string') parts.push(v[k])
    for (const k of ['errors', 'Errors', 'fields', 'validationErrors']) if (v[k]) walk(v[k])
  }
  walk(body)
  return (parts.length ? [...new Set(parts)].join('; ') : JSON.stringify(body)).slice(0, 300)
}

/** GET /returns/services: free, creates nothing. Used to check the key and find the Tracked Returns 48 code. */
export async function cdReturnServices(env: CdEnv): Promise<{ serviceCode: string; serviceName: string }[]> {
  const b = await cdFetch(env, '/returns/services')
  return (b?.services ?? []).map((s: any) => ({ serviceCode: String(s.serviceCode ?? ''), serviceName: String(s.serviceName ?? '') }))
}

export type ReturnAddressIn = {
  firstName: string; lastName: string; addressLine1: string; addressLine2?: string; addressLine3?: string
  city: string; county?: string; postcode: string
}

/** Validate and tidy the customer's address. Returns an error message or the cleaned address. */
export function cleanCustomerAddress(b: any): { error: string } | { address: ReturnAddressIn } {
  const s = (v: any, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
  let firstName = s(b.first_name, 150), lastName = s(b.last_name, 150)
  // Amazon sometimes shows one name only: Royal Mail needs both, so the one name goes in both boxes' places sensibly.
  if (!lastName && firstName.includes(' ')) { const i = firstName.lastIndexOf(' '); lastName = firstName.slice(i + 1); firstName = firstName.slice(0, i) }
  if (!lastName) lastName = '-'
  const address: ReturnAddressIn = {
    firstName, lastName,
    addressLine1: s(b.address_line1, 250), addressLine2: s(b.address_line2, 250) || undefined, addressLine3: s(b.address_line3, 250) || undefined,
    city: s(b.city, 100), county: s(b.county, 250) || undefined, postcode: s(b.postcode, 25).toUpperCase(),
  }
  if (!address.firstName) return { error: 'Customer name is required' }
  if (!address.addressLine1) return { error: 'Address line 1 (house number and street) is required' }
  if (!/\d/.test(address.addressLine1) && !address.addressLine2) return { error: 'Address line 1 has no house number: put the house name in line 1 and the street in line 2' }
  if (!address.city) return { error: 'Town is required' }
  if (!/^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/.test(address.postcode)) return { error: 'That does not look like a UK postcode' }
  return { address }
}

export type DecodedDoc = { bytes: Uint8Array; mime: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/gif' } | null

/** The API returns the label and QR code as strings (base64, a data: URL, or a link). Decode whatever came back. */
export async function decodeDoc(v: unknown): Promise<DecodedDoc> {
  const s = String(v ?? '').trim()
  if (!s) return null
  let bytes: Uint8Array
  if (/^https:\/\//i.test(s)) {
    const r = await fetch(s)
    if (!r.ok) return null
    bytes = new Uint8Array(await r.arrayBuffer())
  } else {
    try {
      const clean = s.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '')
      const bin = atob(clean)
      bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    } catch { return null }
  }
  const h = bytes
  if (h[0] === 0x25 && h[1] === 0x50 && h[2] === 0x44 && h[3] === 0x46) return { bytes, mime: 'application/pdf' }
  if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47) return { bytes, mime: 'image/png' }
  if (h[0] === 0xff && h[1] === 0xd8) return { bytes, mime: 'image/jpeg' }
  if (h[0] === 0x47 && h[1] === 0x49 && h[2] === 0x46) return { bytes, mime: 'image/gif' }
  return null
}

export type CreatedReturn = { tracking: string; label: DecodedDoc; qr: DecodedDoc; uniqueItemId: string | null; serviceCode: string }

/** Pick Tracked Returns 48 from Royal Mail's list (by name, else the TSS code). null = not on this account. */
export function pickTrackedReturns48(list: { serviceCode: string; serviceName: string }[]) {
  return list.find((x) => x.serviceName.toLowerCase() === CD_SERVICE_NAME.toLowerCase()) ?? list.find((x) => x.serviceCode === CD_SERVICE_CODE) ?? null
}

/** POST /returns: make one Tracked Returns 48 label from the customer's address to Saisales.co.uk. ONE call to Royal Mail:
 *  the service code is looked up separately (GET /returns/services) and kept, so making a label does not also list services. */
export async function cdCreateReturn(env: CdEnv, customer: ReturnAddressIn, reference: string, serviceCode: string = CD_SERVICE_CODE): Promise<CreatedReturn> {
  const body = {
    service: { serviceCode },
    shipment: {
      shippingAddress: { ...customer, country: 'United Kingdom', countryIsoCode: 'GBR' },
      returnAddress: RETURN_ADDRESS,
      customerReference: { reference: reference.slice(0, 50) },
    },
  }
  const r = await cdFetch(env, '/returns', { method: 'POST', body: JSON.stringify(body) })
  const tracking = String(r?.shipment?.trackingNumber ?? '').replace(/\s+/g, '').toUpperCase()
  if (!tracking) throw new ClickDropError('Click & Drop answered without a tracking number. Check Click & Drop before trying again.', 502, 'bad_response', true, 200)
  return { tracking, label: await decodeDoc(r?.label), qr: await decodeDoc(r?.qrCode), uniqueItemId: r?.shipment?.uniqueItemId ?? null, serviceCode }
}
