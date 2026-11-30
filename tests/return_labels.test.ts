// Unit tests: return labels (migration 0031) — file names, tracking and order parsing, tokens, file sniffing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trackingFromFilename, normaliseTracking, orderFromText, newToken, isPdf, isPng, b64ToBytes, LABEL_QUERY } from '../src/returns/labels'

test('Tracking from the Royal Mail file name', () => {
  assert.equal(trackingFromFilename('Tracked_Returns_label_XF744948407GB.pdf'), 'XF744948407GB')
  assert.equal(trackingFromFilename('tracked_returns_label_xf744948455gb.PDF'), 'XF744948455GB')
  assert.equal(trackingFromFilename('QRCode_Image.jpeg'), null)
  assert.equal(trackingFromFilename('Tracked_Returns_label_XF74494840GB.pdf'), null) // 8 digits
})

test('Typed tracking numbers are normalised', () => {
  assert.equal(normaliseTracking('xf 7449 4840 7gb'), 'XF744948407GB')
  assert.equal(normaliseTracking('#XF744948407GB#'), 'XF744948407GB')
  assert.equal(normaliseTracking('4.00'), null)
  assert.equal(normaliseTracking(''), null)
})

test('Order number printed on the label', () => {
  assert.equal(orderFromText('Post Office - scan the above right barcode Order Number 205-2483142-3848342'), '205-2483142-3848342')
  assert.equal(orderFromText('2A-045 117 1000-722 988 681'), null)
})

test('Public tokens are 48 hex characters and unique', () => {
  const a = newToken(), b = newToken()
  assert.match(a, /^[0-9a-f]{48}$/); assert.notEqual(a, b)
})

test('File sniffing and base64', () => {
  assert.ok(isPdf(b64ToBytes(Buffer.from('%PDF-1.4 x').toString('base64'))))
  assert.ok(isPng(b64ToBytes('data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString('base64'))))
  assert.equal(isPdf(new Uint8Array([1, 2, 3, 4, 5])), false)
})

test('Gmail query finds forwarded copies too (no sender filter)', () => {
  assert.equal(LABEL_QUERY('newer_than:3d'), 'subject:"Tracked Returns label" has:attachment newer_than:3d')
})

