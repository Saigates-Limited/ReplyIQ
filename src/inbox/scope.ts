// Inbox scope (1 Dec 2026, Sagar): like Amazon's Buyer Messages, the Inbox shows only conversations where a customer
// actually wrote to us. Return-authorisation and refund notices with no customer message live under Returns; open
// A-to-z claims and chargebacks live on their own tabs (A-to-Z claims, Chargebacks). Search can still reach everything.
// `alias` is the cases table alias used in the surrounding query.

/** A customer (or Amazon Customer Service on their behalf) wrote a message on this case. */
export const customerMessageSql = (alias = 'cases') =>
  `EXISTS (SELECT 1 FROM messages im WHERE im.case_id = ${alias}.id AND im.direction = 'inbound' AND im.kind = 'message')`

/** An A-to-z claim or chargeback is still open on this case. */
export const openClaimSql = (alias = 'cases') =>
  `(COALESCE(${alias}.a_to_z_open, FALSE) OR COALESCE(${alias}.chargeback_open, FALSE) OR EXISTS (SELECT 1 FROM amazon_events ce WHERE ce.case_id = ${alias}.id AND (ce.kind LIKE 'atoz%' OR ce.kind = 'chargeback') AND ce.status NOT IN ('won','lost','closed')))`

/** Cases that belong in the Inbox. */
export const inboxScopeSql = (alias = 'cases') => `(${customerMessageSql(alias)} AND NOT ${openClaimSql(alias)})`

export type Scope = 'inbox' | 'everything'
export const parseScope = (v: string | undefined | null): Scope => (v === 'everything' ? 'everything' : 'inbox')
