// Inbox scope + RMA return statuses (1 Dec 2026). Run: npm run test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inboxScopeSql, customerMessageSql, openClaimSql, parseScope } from '../src/inbox/scope'
import { canMove, RETURN_STATUSES, STATUS_LABEL } from '../src/returns/rules'

test('inbox scope: customer message and no open claim, aliased', () => {
  const s = inboxScopeSql('c')
  assert.ok(s.includes(customerMessageSql('c')) && s.includes(`NOT ${openClaimSql('c')}`))
  assert.match(customerMessageSql('c'), /im\.case_id = c\.id AND im\.direction = 'inbound' AND im\.kind = 'message'/)
  assert.match(openClaimSql('c'), /COALESCE\(c\.a_to_z_open, FALSE\)/) // NULL flags must not hide cases
  assert.equal(parseScope(undefined), 'inbox'); assert.equal(parseScope('everything'), 'everything'); assert.equal(parseScope('x'), 'inbox')
})

test('return statuses follow the Amazon RMA order', () => {
  assert.deepEqual([...RETURN_STATUSES], ['label_needed', 'expected', 'received', 'inspected', 'outcome_agreed', 'closed'])
  assert.equal(STATUS_LABEL.expected, 'Awaiting return'); assert.equal(STATUS_LABEL.outcome_agreed, 'Refund/outcome due')
  assert.equal(canMove('label_needed', 'expected'), true)
  assert.equal(canMove('expected', 'received'), true)
  assert.equal(canMove('received', 'expected'), false) // no going back before Received
  assert.equal(canMove('inspected', 'received'), true)
  assert.equal(canMove('label_needed', 'closed'), false)
})
