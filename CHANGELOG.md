# ReplyIQ change log

Newest first. One line per change that reached `main` (merging deploys). Pull request and migration numbers are in brackets.

## December 2026
- 9 Dec: Carrier claims, start to finish: a countdown while the carrier redelivers; a Claim box on the parcel page to mark the claim lodged, chase an overdue decision and record the outcome (paid, part paid, rejected, no claim needed); new KPI "Chase claim" (chase within 1 working day of the decision date) (#30).
- 9 Dec: Click & Drop labels: RET- reference, duplicate lock, shared pause after Royal Mail errors, label only for a logged return (#29, migration 0038).
- 9 Dec: Carrier desk waits for redelivery before claiming when the carrier asks (#26, migration 0037).
- 9 Dec: Saisales refunds: agents' £15 limit is per order in total; approvals only for the exact text the manager saw (#28).
- 9 Dec: Saisales: a quoted order links only when the sender's email matches the order (#27).
- 8 Dec: Return labels screen asks for the order number, tracking number, SKU and tracking note in a box on the page instead of a browser pop-up (Planned item 6).
- 7 Dec: DeviceIQ returns feed and Royal Mail tracking for returns.
- 7 Dec: Return label PDFs are read in a background tab (#20).
- 3 Dec: Return checklist may repeat without the repeat-wording warning; a label that went out with a reply leaves To do (#18).
- 3 Dec: AI drafts know when a return label is already attached (#17).
- 1 Dec: A sent reply leaves the draft panel; safety banner no longer says manager approval (#15).
- 1 Dec: Battery/heat cases no longer need a manager (#14); safety check accepts more wordings (#13).
- 1 Dec: Uploaded labels kept when matched again (#12).
- 1 Dec: 14-day rule for return labels with no tracking update (#11, migration 0033).

## November 2026
- 30 Nov: Return labels screen for Amazon "Pending label" returns (#6, migration 0031; README #7).
- 27 Nov: Carrier KPIs and Missing order ID task (#5, migration 0030).
- 27 Nov: Shopify (Saisales.co.uk) integration: Saisales mail and contact-form messages become cases, order panel, refunds (agents up to £15), returns and labels (#4, migration 0029).
- 21 Nov: Weekend and bank holiday replies, off until switched on (migration 0027).
- 20 Nov: Security controls for the Tax Invoicing review: MFA, password rules, lockout, security log, data clean-up, release scans (migration 0026). First annual penetration test; 3 findings fixed.
- 20 Nov: VAT Margin Scheme note on by default, per-order toggle.
- 19 Nov: AI Overview on every case (migration 0025).
- 18 Nov: Resolved cases reopen when the customer writes again; guards against replies that look automatic.
- 17 Nov: Attachments stored on the server (migration 0024); managers can create a New ticket.
- 16 Nov: Invoice generator (migration 0023); attachments on Gmail replies.
