/* ReplyIQ — Carrier desk UI (Royal Mail / DPD / FedEx / Evri investigations and claims).
   Loaded before app.js; app.js calls window.RiqCarrier(helpers) once and uses what it returns. */
window.RiqCarrier = function (h) {
  const { app, esc, toast, fmtDate, fmtDateTime, navigate, isManager } = h
  const err = (e) => toast(e.response?.data?.error || e.message, 'err')

  const STATUS_CLS = {
    to_raise: 'bg-sky-100 text-sky-800',
    awaiting_carrier: 'bg-blue-100 text-blue-800',
    sla_breach: 'bg-red-600 text-white',
    action_needed: 'bg-amber-100 text-amber-800',
    claim_form_needed: 'bg-orange-100 text-orange-800',
    claim_submitted: 'bg-violet-100 text-violet-800',
    escalated: 'bg-violet-100 text-violet-800',
    paid: 'bg-emerald-100 text-emerald-800',
    partially_paid: 'bg-emerald-100 text-emerald-800',
    rejected: 'bg-rose-100 text-rose-800',
    closed: 'bg-slate-200 text-slate-700',
  }
  const STATUS_LABEL = {
    to_raise: 'Ready to raise', awaiting_carrier: 'Awaiting carrier', sla_breach: 'Carrier overdue', action_needed: 'Action needed from us',
    claim_form_needed: 'Claim to submit', claim_submitted: 'Claim submitted', escalated: 'Escalated', paid: 'Paid', partially_paid: 'Partially paid', rejected: 'Rejected', closed: 'Closed',
  }
  const ISSUE_LABEL = {
    lost: 'Lost / no tracking update', delivered_not_received: 'Delivered but not received', empty_parcel: 'Empty parcel / contents missing', damaged: 'Damaged in transit',
    wrong_item: 'Wrong item', pod_request: 'Proof of delivery request', return_to_sender: 'Return to sender', postage_refund: 'Postage refund', other: 'Other',
  }
  const KIND_LABEL = { investigation: 'Investigation email', chase: 'Chase email', challenge: 'Challenge email', info_reply: 'Reply with information', claim_pack: 'Claim pack', postage_refund: 'Postage refund request' }
  const CARRIER_ICON = { royal_mail: 'fa-envelope', dpd: 'fa-truck', fedex: 'fa-plane', evri: 'fa-box', other: 'fa-truck-fast' }
  const money = (v) => (v == null || v === '' ? '—' : `£${Number(v).toFixed(2)}`)
  const chip = (s) => `<span class="inline-block px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${STATUS_CLS[s] || 'bg-slate-100 text-slate-700'}">${esc(STATUS_LABEL[s] || s)}</span>`
  const parcelName = (k) => `<i class="fas ${CARRIER_ICON[k.carrier] || 'fa-truck'} mr-1 text-slate-400"></i>${esc(k.carrier_label || k.carrier)} <span class="font-mono">${esc(k.tracking || '—')}</span>`
  const lastRef = (k) => (k.carrier_refs || []).slice(-1)[0]
  // Countdown to "claim if not redelivered by…" (claim_from). The 15-minute job moves the parcel to Claim to submit when it ends.
  const countdownText = (iso) => {
    const ms = new Date(iso) - Date.now()
    if (ms <= 0) return 'Claim due now'
    const m = Math.floor(ms / 60000), dd = Math.floor(m / 1440), hh = Math.floor((m % 1440) / 60), mm = m % 60
    return `Claim in ${dd ? `${dd}d ` : ''}${dd || hh ? `${hh}h ` : ''}${dd ? '' : `${mm}m`}`.trim()
  }
  const claimCountdown = (k) => k.status === 'awaiting_carrier' && k.claim_from
    ? `<span data-countdown="${esc(k.claim_from)}" title="Carrier asked us to wait for redelivery until ${esc(fmtDateTime(k.claim_from))}" class="pill text-[10px] ${new Date(k.claim_from) <= new Date() ? 'bg-red-600 text-white' : 'bg-amber-100 text-amber-900'}"><i class="fas fa-hourglass-half"></i> ${esc(countdownText(k.claim_from))}</span>` : ''
  setInterval(() => document.querySelectorAll('[data-countdown]').forEach((el) => {
    const iso = el.dataset.countdown; el.innerHTML = `<i class="fas fa-hourglass-half"></i> ${esc(countdownText(iso))}`
    if (new Date(iso) <= new Date()) { el.classList.remove('bg-amber-100', 'text-amber-900'); el.classList.add('bg-red-600', 'text-white') }
  }), 60000)

  // ───────── Draft review modal (one click = approve + send) ─────────
  async function openDraft(ccId, draftId, opts = {}) {
    let data
    try { ;({ data } = await axios.get(`/api/carrier/cases/${ccId}`)) } catch (e) { return err(e) }
    const k = data.carrier_case
    const d = (data.drafts || []).find((x) => x.id === draftId)
    if (!d) return toast('That draft is no longer available', 'err')
    const pack = d.kind === 'claim_pack'
    const queueTxt = opts.queue ? ` <span class="text-xs font-normal text-slate-500">· ${opts.index + 1} of ${opts.queue.length}</span>` : ''
    const blockedMgr = d.needs_manager && !isManager
    const modal = document.createElement('div')
    modal.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-2 sm:p-4 z-50'
    modal.innerHTML = `
      <div class="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[95vh] flex flex-col" role="dialog" aria-label="Review carrier email">
        <div class="px-5 py-3 border-b border-slate-100 flex items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="font-semibold">${esc(KIND_LABEL[d.kind] || d.kind)}${queueTxt}</div>
            <div class="text-xs text-slate-500 mt-0.5">${parcelName(k)} · ${chip(k.display_status)} · ${esc(k.issue_label)}${lastRef(k) ? ` · case ${esc(lastRef(k))}` : ''}${k.case_ref ? ` · <a href="/cases/${k.case_id}" data-link class="underline">${esc(k.case_ref)}</a>` : ''}</div>
          </div>
          <button data-x class="text-slate-400 hover:text-slate-700 text-lg" aria-label="Close"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="p-5 overflow-auto space-y-3">
          ${d.missing?.length ? `<div class="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900"><i class="fas fa-circle-exclamation mr-1"></i><strong>Check before sending:</strong> ${d.missing.map(esc).join(' · ')}</div>` : ''}
          ${d.auto_created ? '<div class="text-[11px] text-slate-500"><i class="fas fa-robot mr-1"></i>Prepared automatically because the carrier\'s reply time passed. Nothing is sent until you press the button.</div>' : ''}
          ${pack ? `<div class="rounded-md bg-violet-50 border border-violet-200 px-3 py-2 text-xs text-violet-900"><i class="fas fa-paste mr-1"></i>A claim pack is pasted into the carrier's claims portal, not emailed. Copy it, submit the claim, then record it below.</div>` : `
          <div><label class="field-label">To</label><input data-f="to_address" class="field-input font-mono text-sm" value="${esc(d.to_address || '')}" placeholder="carrier email address"></div>`}
          <div><label class="field-label">${pack ? 'Title' : 'Subject'}</label><input data-f="subject" class="field-input text-sm" value="${esc(d.subject)}"></div>
          <div><label class="field-label">${pack ? 'Claim pack' : 'Email'}</label><textarea data-f="body" rows="16" class="field-input font-mono text-xs leading-relaxed">${esc(d.body)}</textarea></div>
          ${pack ? `<div class="grid grid-cols-2 gap-3"><div><label class="field-label">Claim reference (from the portal)</label><input data-claim-ref class="field-input" placeholder="optional"></div><div><label class="field-label">Amount claimed (£)</label><input data-claimed type="number" step="0.01" min="0" class="field-input" value="${esc(k.claimed ?? k.value ?? '')}"></div></div>` : ''}
          ${blockedMgr ? '<div class="text-xs text-violet-800 bg-violet-50 border border-violet-200 rounded-md px-3 py-2"><i class="fas fa-user-shield mr-1"></i>This one needs a manager to approve and send.</div>' : ''}
          <p class="text-[10px] text-slate-400"><i class="fas fa-lock mr-1"></i>Written from a template on our server — the customer's name and address go to the carrier only and never to the AI. Emails can only be sent to carrier addresses.</p>
        </div>
        <div class="px-5 py-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div class="flex gap-2">
            <button data-discard class="text-xs px-3 py-2 rounded-md border border-slate-300 text-slate-600 hover:text-red-700">Discard</button>
            <button data-save class="text-xs px-3 py-2 rounded-md border border-slate-300 text-slate-700 hidden">Save changes</button>
            ${opts.queue ? '<button data-skip class="text-xs px-3 py-2 rounded-md border border-slate-300 text-slate-700">Skip</button>' : ''}
          </div>
          ${pack
            ? `<div class="flex gap-2"><button data-copy class="text-sm px-3 py-2 rounded-md border border-slate-300"><i class="far fa-copy mr-1"></i>Copy</button><button data-submitted class="text-sm px-4 py-2 rounded-md bg-violet-600 text-white font-medium"><i class="fas fa-check mr-1"></i>Mark claim submitted</button></div>`
            : `<button data-send ${blockedMgr ? 'disabled' : ''} class="text-sm px-4 py-2 rounded-md bg-emerald-600 text-white font-medium disabled:opacity-50"><i class="fas fa-paper-plane mr-1"></i>Approve &amp; send</button>`}
        </div>
      </div>`
    document.body.appendChild(modal)
    const f = (n) => modal.querySelector(`[data-f="${n}"]`)
    const current = () => ({ to_address: f('to_address')?.value.trim() ?? d.to_address, subject: f('subject').value.trim(), body: f('body').value.trim() })
    const dirty = () => { const c = current(); return c.subject !== d.subject.trim() || c.body !== d.body.trim() || (!pack && c.to_address !== (d.to_address || '')) }
    const saveBtn = modal.querySelector('[data-save]')
    const sendBtn = modal.querySelector('[data-send]')
    const syncBtn = () => { saveBtn.classList.toggle('hidden', !dirty()); if (sendBtn && !blockedMgr) sendBtn.innerHTML = `<i class="fas fa-paper-plane mr-1"></i>Approve &amp; send${current().to_address ? ` to ${esc(current().to_address)}` : ''}` }
    modal.querySelectorAll('[data-f]').forEach((el) => el.addEventListener('input', syncBtn)); syncBtn()
    const close = () => modal.remove()
    const next = () => { close(); if (opts.queue && opts.index + 1 < opts.queue.length) { const n = opts.queue[opts.index + 1]; openDraft(n.ccId, n.draftId, { ...opts, index: opts.index + 1 }) } else opts.onDone?.() }
    const save = async () => { const { data: r } = await axios.patch(`/api/carrier/drafts/${d.id}`, current()); Object.assign(d, r.draft); syncBtn(); return r.draft }
    modal.querySelector('[data-x]').onclick = () => { close(); opts.onDone?.() }
    modal.addEventListener('click', (e) => { if (e.target.closest('a[data-link]')) close() })
    modal.querySelector('[data-skip]')?.addEventListener('click', next)
    saveBtn.onclick = async () => { try { await save(); toast('Saved') } catch (e) { err(e) } }
    modal.querySelector('[data-discard]').onclick = async () => { if (!confirm('Discard this draft?')) return; try { await axios.post(`/api/carrier/drafts/${d.id}/discard`); toast('Discarded'); next() } catch (e) { err(e) } }
    modal.querySelector('[data-copy]')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(`${f('subject').value}\n\n${f('body').value}`); toast('Copied — paste it into the claims portal') } catch { f('body').select(); document.execCommand('copy'); toast('Copied') } })
    modal.querySelector('[data-submitted]')?.addEventListener('click', async (e) => {
      e.target.disabled = true
      try { if (dirty()) await save(); await axios.post(`/api/carrier/cases/${ccId}/claim-submitted`, { claim_ref: modal.querySelector('[data-claim-ref]').value.trim(), claimed: modal.querySelector('[data-claimed]').value }); toast('Claim recorded — decision clock started'); next() } catch (ex) { err(ex); e.target.disabled = false }
    })
    sendBtn?.addEventListener('click', async () => {
      sendBtn.disabled = true; sendBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Sending…'
      try {
        if (dirty()) await save()
        const c = current()
        await axios.post(`/api/carrier/drafts/${d.id}/send`, { confirm_to: c.to_address, confirm_subject: c.subject, confirm_body: c.body }, { timeout: 30000 })
        toast(`Sent to ${c.to_address}`); h.refreshBadges?.(); next()
      } catch (e) { err(e); sendBtn.disabled = false; syncBtn() }
    })
  }

  // ───────── Case screen panel ─────────
  async function mountCasePanel(caseId, kase) {
    const el = document.getElementById('carrier-panel')
    if (!el) return
    let data
    try { ;({ data } = await axios.get(`/api/carrier/for-case/${caseId}`)) } catch { el.remove(); return }
    if (data.migration_needed) { el.innerHTML = '<p class="text-xs text-slate-400">Carrier desk: run migration 0015 to enable.</p>'; return }
    const ccs = data.carrier_cases || []
    const det = data.detection
    const pf = data.prefill || {}
    const openOnes = ccs.filter((k) => !['paid', 'partially_paid', 'rejected', 'closed'].includes(k.status))
    if (!ccs.length && !det && !pf.tracking) { el.classList.add('hidden'); return }
    el.classList.remove('hidden')
    const issueSel = (val) => `<select data-issue class="field-input py-1 text-xs mt-0">${Object.entries(ISSUE_LABEL).map(([v, l]) => `<option value="${v}" ${v === val ? 'selected' : ''}>${l}</option>`).join('')}</select>`
    const offer = !openOnes.length ? `
      <div class="rounded-lg border ${det ? 'border-amber-300 bg-amber-50' : 'border-slate-200'} p-3 text-sm">
        ${det ? `<div class="text-amber-900 text-xs mb-2"><i class="fas fa-triangle-exclamation mr-1"></i><strong>Customer reports: ${esc(det.label)}</strong>${det.phrase ? ` — “${esc(det.phrase)}”` : ''}</div>` : ''}
        <div class="text-xs text-slate-600 mb-2">${pf.tracking ? `<span class="font-mono">${esc(pf.tracking)}</span>${pf.carrier ? ` · ${esc(pf.carrier.replace('_', ' '))}` : ''}${pf.package_status ? ` · Amazon: ${esc(pf.package_status)}` : ''}${pf.delivered_at ? ` ${fmtDate(pf.delivered_at)}` : pf.promised_by ? ` · promised by ${fmtDate(pf.promised_by)}` : ''}` : 'No tracking number yet — fetch the Amazon order or type it in Case details.'}</div>
        <div class="mb-2"><label class="field-label">Delivery address <span class="normal-case font-normal">(goes to the carrier only, never to the AI — helps them check the GPS scan)</span></label><input data-addr class="field-input mt-0 text-xs" value="${esc(kase.customer_address || '')}" placeholder="optional: house, street, town, postcode"></div>
        <div class="flex flex-wrap items-center gap-2">${issueSel(det?.issue || 'lost')}<button data-open class="px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium" ${pf.tracking || kase.tracking_number ? '' : 'disabled'}><i class="fas fa-magnifying-glass mr-1"></i>Open carrier investigation</button></div>
      </div>` : ''
    el.innerHTML = `
      <div class="flex items-center justify-between mb-2"><h2 class="font-semibold"><i class="fas fa-truck-fast mr-2 text-slate-400"></i>Carrier</h2><a href="/carriers" data-link class="text-xs text-slate-500 hover:underline">Carrier desk →</a></div>
      <div class="space-y-2">
        ${ccs.map((k) => `
          <div class="rounded-lg border border-slate-200 p-3 text-sm">
            <div class="flex items-center justify-between gap-2"><a href="/carriers/${k.id}" data-link class="hover:underline min-w-0 truncate">${parcelName(k)}</a>${chip(k.display_status)}</div>
            <div class="text-xs text-slate-500 mt-1">${esc(k.issue_label)}${lastRef(k) ? ` · case ${esc(lastRef(k))}` : ''}${k.waiting_working_days != null && !['paid', 'partially_paid', 'rejected', 'closed'].includes(k.status) ? ` · waiting ${k.waiting_working_days} working day${k.waiting_working_days === 1 ? '' : 's'}` : ''}${k.sla_due_at && k.display_status !== 'sla_breach' && ['awaiting_carrier', 'claim_submitted', 'escalated'].includes(k.status) ? ` · reply due ${fmtDate(k.sla_due_at)}` : ''}</div>
            ${k.next_action ? `<div class="text-xs mt-1"><i class="fas fa-arrow-right mr-1 text-slate-400"></i>${esc(k.next_action)}</div>` : ''}
            ${k.last_event ? `<div class="text-[11px] text-slate-400 mt-1">Latest: ${esc(k.last_event)}</div>` : ''}
            ${k.customer_update_due ? `<div class="mt-2 rounded-md bg-sky-50 border border-sky-200 px-2 py-1.5 text-xs text-sky-900 flex flex-wrap items-center gap-2"><span><i class="fas fa-bullhorn mr-1"></i>New carrier news for the customer.</span><button data-cust-draft class="px-2 py-1 rounded bg-sky-600 text-white">Draft customer update</button><button data-told="${k.id}" class="underline">Already told</button></div>` : ''}
            ${(k.live_drafts || []).length ? `<div class="mt-2 flex flex-wrap gap-1">${k.live_drafts.map((d) => `<button data-draft="${d.id}" data-cc="${k.id}" class="px-2 py-1 rounded-md bg-emerald-600 text-white text-xs"><i class="fas ${d.kind === 'claim_pack' ? 'fa-paste' : 'fa-paper-plane'} mr-1"></i>Review ${esc((KIND_LABEL[d.kind] || d.kind).toLowerCase())}</button>`).join('')}</div>` : ''}
          </div>`).join('')}
        ${offer}
      </div>`
    el.querySelectorAll('[data-draft]').forEach((b) => (b.onclick = () => openDraft(Number(b.dataset.cc), Number(b.dataset.draft), { onDone: () => h.renderCase(caseId) })))
    el.querySelectorAll('[data-told]').forEach((b) => (b.onclick = async () => { try { await axios.patch(`/api/carrier/cases/${b.dataset.told}`, { customer_update_due: false }); h.renderCase(caseId) } catch (e) { err(e) } }))
    el.querySelectorAll('[data-cust-draft]').forEach((b) => (b.onclick = () => h.generate(caseId, 'customer')))
    el.querySelector('[data-open]')?.addEventListener('click', async (e) => {
      const issue = el.querySelector('[data-issue]').value
      const addr = el.querySelector('[data-addr]')?.value.trim() ?? ''
      const go = async (force) => {
        e.target.disabled = true
        try {
          if (addr !== (kase.customer_address || '')) await axios.patch(`/api/cases/${caseId}`, { customer_address: addr })
          const { data: r } = await axios.post('/api/carrier/open', { case_id: caseId, issue, force }, { timeout: 30000 })
          toast(r.created ? 'Investigation prepared — review and send' : 'Parcel already on the carrier desk')
          if (r.draft_id) openDraft(r.carrier_case_id, r.draft_id, { onDone: () => h.renderCase(caseId) })
          else h.renderCase(caseId)
        } catch (ex) {
          const d = ex.response?.data
          if (d?.code === 'too_early' && confirm(d.error)) return go(true)
          err(ex)
        } finally { e.target.disabled = false }
      }
      go(false)
    })
  }

  // ───────── Carrier desk page ─────────
  let deskView = (() => { try { return localStorage.getItem('riq.carrierView') || 'chase' } catch { return 'chase' } })()
  const VIEWS = [['chase', 'Chase now'], ['on_us', 'Needs us'], ['order_id', 'Missing order ID'], ['waiting', 'Waiting'], ['open', 'All open'], ['closed', 'Closed'], ['all', 'Everything']]
  const dueLabel = (iso) => { if (!iso) return '—'; const late = new Date(iso) < new Date(); return `<span class="${late ? 'deadline-overdue font-semibold' : ''}">${late ? 'overdue · ' : 'by '}${fmtDate(iso)}</span>` }

  // Order-ID task list: one row per parcel without an order ID, with its own deadline (backlog 2 working days, new parcels 1)
  function orderIdTable(cases) {
    return `<div class="bg-white rounded-xl shadow-sm overflow-x-auto">
      <div class="px-4 py-3 text-sm text-slate-600 border-b border-slate-100"><i class="fas fa-link mr-1 text-slate-400"></i>Add the customer's order ID so every investigation and claim links back to the customer's message. Search the tracking number in Seller Central, Pack &amp; Go or Click &amp; Drop. If the parcel has no customer order (postage refund, inbound delivery), press <em>No order</em>.</div>
      <table class="riq w-full text-sm">
        <thead class="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr>
          <th class="px-4 py-3">Parcel</th><th class="px-4 py-3 hidden md:table-cell">References</th><th class="px-4 py-3 hidden sm:table-cell">Status</th><th class="px-4 py-3">Due</th><th class="px-4 py-3">Order ID</th>
        </tr></thead>
        <tbody>${cases.length ? cases.map((k) => `
          <tr class="border-t border-slate-100" data-oi-row="${k.id}">
            <td class="px-4 py-3"><a href="/carriers/${k.id}" data-link class="hover:underline">${parcelName(k)}</a>${k.product ? `<div class="text-xs text-slate-400 truncate max-w-[16rem]">${esc(k.product)}</div>` : ''}</td>
            <td class="px-4 py-3 hidden md:table-cell text-xs font-mono">${(k.carrier_refs || []).length ? `case ${esc((k.carrier_refs || []).join(', '))}` : ''}${k.claim_ref ? `<div>claim ${esc(k.claim_ref)}</div>` : ''}${k.claimed ? `<div class="font-sans text-slate-500">${money(k.claimed)} claimed</div>` : ''}</td>
            <td class="px-4 py-3 hidden sm:table-cell">${chip(k.display_status)}</td>
            <td class="px-4 py-3 whitespace-nowrap text-xs">${dueLabel(k.order_id_due)}</td>
            <td class="px-4 py-3"><div class="flex gap-1 items-center">
              <input data-oi="${k.id}" class="field-input mt-0 text-sm font-mono w-48" placeholder="e.g. 202-5745896-9109132">
              <button data-oi-save="${k.id}" class="px-2 py-1.5 rounded-md bg-slate-900 text-white text-xs">Save</button>
              <button data-oi-none="${k.id}" class="px-2 py-1.5 rounded-md border border-slate-300 text-xs whitespace-nowrap" title="This parcel has no customer order">No order</button>
            </div></td>
          </tr>`).join('') : '<tr><td colspan="5" class="px-4 py-10 text-center text-slate-500">Every parcel has an order ID.</td></tr>'}</tbody>
      </table></div>`
  }
  function wireOrderIdTable(onDone) {
    const save = async (id, body, row) => {
      try { await axios.patch(`/api/carrier/cases/${id}`, body); row.remove(); toast(body.no_order ? 'Marked: no customer order' : 'Order ID saved'); h.refreshBadges?.(); if (!app.querySelector('[data-oi-row]')) onDone() } catch (e) { err(e) }
    }
    app.querySelectorAll('[data-oi-save]').forEach((b) => (b.onclick = () => {
      const id = b.dataset.oiSave, input = app.querySelector(`[data-oi="${id}"]`), v = input.value.trim()
      if (!v) return input.focus()
      save(id, { order_id: v }, b.closest('tr'))
    }))
    app.querySelectorAll('[data-oi]').forEach((i) => (i.onkeydown = (e) => { if (e.key === 'Enter') app.querySelector(`[data-oi-save="${i.dataset.oi}"]`).click() }))
    app.querySelectorAll('[data-oi-none]').forEach((b) => (b.onclick = () => { if (confirm('Confirm this parcel has no customer order (e.g. postage refund or a delivery to us)?')) save(b.dataset.oiNone, { no_order: true }, b.closest('tr')) }))
  }

  async function renderDesk() {
    app.innerHTML = `<p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Loading carrier desk…</p>`
    let s, list
    try {
      const [a, b] = await Promise.all([axios.get('/api/carrier/summary'), axios.get('/api/carrier/cases', { params: { view: deskView } })])
      s = a.data; list = b.data
    } catch (e) { return h.renderError(e) }
    if (s.migration_needed) { app.innerHTML = '<div class="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Run <code>db/migrations/0015_carrier_desk.sql</code> in the Supabase SQL editor to switch on the carrier desk.</div>'; return }
    const ready = list.cases.flatMap((k) => (k.live_drafts || []).filter((d) => d.kind !== 'claim_pack' && (!d.needs_manager || isManager)).map((d) => ({ ccId: k.id, draftId: d.id })))
    app.innerHTML = `
      <section id="carrier-desk">
        <div class="flex flex-wrap items-end justify-between gap-3 mb-4">
          <div><h1 class="text-2xl font-bold"><i class="fas fa-truck-fast mr-2 text-slate-400"></i>Carrier desk</h1>
            <p class="text-sm text-slate-500">Investigations and claims with Royal Mail, DPD, FedEx and Evri. Carrier replies are read every 15 minutes; chases are prepared automatically when a reply is late. Nothing is sent without your click.</p></div>
          <div class="flex flex-wrap gap-2 text-sm">
            ${ready.length ? `<button id="cd-queue" class="px-3 py-2 rounded-md bg-emerald-600 text-white font-medium"><i class="fas fa-paper-plane mr-1"></i>Review ${ready.length} ready email${ready.length === 1 ? '' : 's'}</button>` : ''}
            <a href="/carriers/kpis" data-link class="px-3 py-2 rounded-md border border-slate-300 bg-white"><i class="fas fa-chart-line mr-1"></i>KPIs</a>
            <button id="cd-sync" class="px-3 py-2 rounded-md border border-slate-300 bg-white"><i class="fas fa-rotate mr-1"></i>Check carrier mail</button>
            <button id="cd-new" class="px-3 py-2 rounded-md border border-slate-300 bg-white"><i class="fas fa-plus mr-1"></i>Add parcel</button>
            <button id="cd-settings" class="px-3 py-2 rounded-md border border-slate-300 bg-white" title="Carrier desk settings"><i class="fas fa-gear"></i></button>
          </div>
        </div>
        <div class="grid grid-cols-2 lg:grid-cols-${s.missing_order_id == null ? 6 : 7} gap-3 mb-4">
          <div class="kpi" style="--kpi:#2563eb"><div class="l">Open parcels</div><div class="v">${s.open}</div><div class="text-xs text-slate-500">${Object.entries(s.by_carrier).map(([c, n]) => `${esc(c)} ${n}`).join(' · ') || '—'}</div></div>
          <div class="kpi" style="--kpi:#dc2626"><div class="l">Chase now</div><div class="v ${s.chase_now ? 'text-red-700' : ''}">${s.chase_now}</div><div class="text-xs text-slate-500">carrier reply overdue</div></div>
          <div class="kpi" style="--kpi:#f59e0b"><div class="l">Needs us</div><div class="v">${s.on_us}</div><div class="text-xs text-slate-500">raise, reply or claim</div></div>
          ${s.missing_order_id == null ? '' : `<div data-view="order_id" role="button" tabindex="0" class="kpi cursor-pointer hover:bg-slate-50" style="--kpi:#64748b"><div class="l">Missing order ID</div><div class="v ${s.missing_order_id_overdue ? 'text-red-700' : ''}">${s.missing_order_id}</div><div class="text-xs text-slate-500">${s.missing_order_id_overdue ? `${s.missing_order_id_overdue} overdue` : 'link to the customer'}</div></div>`}
          <div class="kpi" style="--kpi:#0ea5e9"><div class="l">Tell the customer</div><div class="v">${s.customer_updates_due}</div><div class="text-xs text-slate-500">carrier news to pass on</div></div>
          <div class="kpi" style="--kpi:#7c3aed"><div class="l">At risk</div><div class="v">${money(s.at_risk)}</div><div class="text-xs text-slate-500">value of open parcels</div></div>
          <div class="kpi" style="--kpi:#16a34a"><div class="l">Recovered</div><div class="v">${money(s.recovered)}</div><div class="text-xs text-slate-500">paid by carriers to date</div></div>
        </div>
        <div class="flex flex-wrap gap-1 mb-3 text-sm">${VIEWS.map(([v, l]) => `<button data-view="${v}" class="px-3 py-1.5 rounded-md ${deskView === v ? 'bg-slate-900 text-white' : 'bg-white border border-slate-300'}">${l}${v === 'order_id' && s.missing_order_id ? ` <span class="ml-1 px-1.5 rounded-full text-[10px] ${s.missing_order_id_overdue ? 'bg-red-600 text-white' : 'bg-slate-200 text-slate-700'}">${s.missing_order_id}</span>` : ''}</button>`).join('')}</div>
        ${deskView === 'order_id' ? orderIdTable(list.cases) : `<div class="bg-white rounded-xl shadow-sm overflow-x-auto">
          <table class="riq w-full text-sm">
            <thead class="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr>
              <th class="px-4 py-3">Status</th><th class="px-4 py-3">Parcel</th><th class="px-4 py-3 hidden md:table-cell">Issue</th><th class="px-4 py-3">Waiting</th><th class="px-4 py-3 hidden lg:table-cell">Next step</th><th class="px-4 py-3 hidden sm:table-cell">Value / paid</th><th class="px-4 py-3"></th>
            </tr></thead>
            <tbody>${list.cases.length ? list.cases.map((k) => `
              <tr class="border-t border-slate-100 hover:bg-slate-50 cursor-pointer" data-cc="${k.id}">
                <td class="px-4 py-3">${chip(k.display_status)}${claimCountdown(k) ? `<div class="mt-1">${claimCountdown(k)}</div>` : ''}${k.customer_update_due ? '<div class="mt-1"><span class="pill bg-sky-100 text-sky-800 text-[10px]"><i class="fas fa-bullhorn"></i> tell customer</span></div>' : ''}</td>
                <td class="px-4 py-3"><div>${parcelName(k)}</div><div class="text-xs text-slate-500">${k.order_id ? `<span class="font-mono">${esc(k.order_id)}</span>` : ''}${k.case_ref ? ` · <a href="/cases/${k.case_id}" data-link class="underline" onclick="event.stopPropagation()">${esc(k.case_ref)}</a>` : ''}${lastRef(k) ? ` · case ${esc(lastRef(k))}` : ''}</div></td>
                <td class="px-4 py-3 hidden md:table-cell text-xs">${esc(k.issue_label)}${k.product ? `<div class="text-slate-400 truncate max-w-[14rem]">${esc(k.product)}</div>` : ''}</td>
                <td class="px-4 py-3 whitespace-nowrap text-xs">${k.waiting_working_days != null && !['paid', 'partially_paid', 'rejected', 'closed'].includes(k.status) ? `<span class="${k.display_status === 'sla_breach' ? 'deadline-overdue font-semibold' : ''}">${k.waiting_working_days} wd</span>` : '—'}${k.sla_due_at && ['awaiting_carrier', 'claim_submitted', 'escalated'].includes(k.status) ? `<div class="text-slate-400">due ${fmtDate(k.sla_due_at)}</div>` : ''}</td>
                <td class="px-4 py-3 hidden lg:table-cell text-xs max-w-sm">${esc(k.next_action || '')}${k.last_event ? `<div class="text-slate-400 truncate">${esc(k.last_event)}</div>` : ''}</td>
                <td class="px-4 py-3 hidden sm:table-cell whitespace-nowrap text-xs">${money(k.value)}${k.paid ? `<div class="text-emerald-700">paid ${money(k.paid)}</div>` : ''}</td>
                <td class="px-4 py-3 text-right whitespace-nowrap">${(k.live_drafts || []).map((d) => `<button data-draft="${d.id}" data-ccid="${k.id}" class="px-2 py-1 rounded-md ${d.kind === 'claim_pack' ? 'bg-violet-600' : 'bg-emerald-600'} text-white text-xs mb-1"><i class="fas ${d.kind === 'claim_pack' ? 'fa-paste' : 'fa-paper-plane'} mr-1"></i>${d.kind === 'claim_pack' ? 'Claim' : d.kind === 'chase' ? 'Chase' : d.kind === 'investigation' ? 'Raise' : 'Email'}</button>`).join(' ')}</td>
              </tr>`).join('') : `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-500">${deskView === 'chase' ? 'Nothing to chase. Every carrier is inside its reply time.' : 'Nothing here.'}</td></tr>`}</tbody>
          </table>
        </div>`}
        <p class="text-[11px] text-slate-400 mt-2">Reply times: Royal Mail 3 working days, DPD / FedEx / Evri 5, claim decisions 10 (England &amp; Wales bank holidays skipped; list runs to ${esc(s.bank_holidays_until || '')}).</p>
      </section>`
    app.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => { deskView = b.dataset.view; try { localStorage.setItem('riq.carrierView', deskView) } catch {} ; renderDesk() }))
    if (deskView === 'order_id') wireOrderIdTable(renderDesk)
    app.querySelectorAll('tr[data-cc]').forEach((tr) => (tr.onclick = (e) => { if (e.target.closest('button,a')) return; navigate(`/carriers/${tr.dataset.cc}`) }))
    app.querySelectorAll('[data-draft]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); openDraft(Number(b.dataset.ccid), Number(b.dataset.draft), { onDone: renderDesk }) }))
    document.getElementById('cd-queue')?.addEventListener('click', () => openDraft(ready[0].ccId, ready[0].draftId, { queue: ready, index: 0, onDone: renderDesk }))
    document.getElementById('cd-sync').onclick = async (e) => {
      e.target.disabled = true; e.target.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Checking…'
      try { const { data: r } = await axios.post('/api/carrier/sync', {}, { timeout: 60000 }); toast(`${r.messagesNew} new carrier email(s)${r.prepared ? ` · ${r.prepared} email(s) prepared` : ''}${r.mailboxes ? '' : ' — no mailbox is set to receive carrier mail (Gmail page)'}`, r.mailboxes ? 'ok' : 'err'); renderDesk() } catch (ex) { err(ex); renderDesk() }
    }
    document.getElementById('cd-new').onclick = newParcel
    document.getElementById('cd-settings').onclick = settingsModal
  }

  function newParcel() {
    const modal = document.createElement('div')
    modal.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50'
    modal.innerHTML = `<div class="bg-white rounded-xl shadow-xl max-w-md w-full p-5 space-y-3">
      <h2 class="font-semibold">Add a parcel</h2>
      <p class="text-xs text-slate-500">For parcels with no Amazon conversation (eBay, Temu, B2B). For an Amazon customer, use <em>Open carrier investigation</em> on their case instead — it fills everything in.</p>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="field-label">Carrier</label><select data-n="carrier" class="field-input"><option value="royal_mail">Royal Mail</option><option value="dpd">DPD</option><option value="fedex">FedEx</option><option value="evri">Evri</option></select></div>
        <div><label class="field-label">Tracking number</label><input data-n="tracking" class="field-input font-mono"></div>
        <div><label class="field-label">Order reference</label><input data-n="order_id" class="field-input font-mono" placeholder="optional"></div>
        <div><label class="field-label">Value (£)</label><input data-n="value" type="number" step="0.01" class="field-input"></div>
        <div class="col-span-2"><label class="field-label">Issue</label><select data-n="issue" class="field-input">${Object.entries(ISSUE_LABEL).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
        <div class="col-span-2"><label class="field-label">Contents</label><input data-n="product" class="field-input" placeholder="e.g. Apple iPhone 13 128GB Blue"></div>
      </div>
      <div class="flex justify-end gap-2"><button data-cancel class="px-3 py-2 rounded-md border border-slate-300 text-sm">Cancel</button><button data-ok class="px-3 py-2 rounded-md bg-slate-900 text-white text-sm">Add &amp; draft investigation</button></div>
    </div>`
    document.body.appendChild(modal)
    modal.querySelector('[data-cancel]').onclick = () => modal.remove()
    modal.querySelector('[data-ok]').onclick = async () => {
      const v = Object.fromEntries([...modal.querySelectorAll('[data-n]')].map((el) => [el.dataset.n, el.value.trim()]))
      try { const { data: r } = await axios.post('/api/carrier/cases', v); modal.remove(); openDraft(r.carrier_case_id, r.draft_id, { onDone: renderDesk }) } catch (e) { err(e) }
    }
  }

  async function settingsModal() {
    let data
    try { ;({ data } = await axios.get('/api/carrier/settings')) } catch (e) { return err(e) }
    const s = data.settings
    const ro = isManager ? '' : 'disabled'
    const modal = document.createElement('div')
    modal.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-2 sm:p-4 z-50'
    modal.innerHTML = `<div class="bg-white rounded-xl shadow-xl max-w-2xl w-full max-h-[95vh] overflow-auto p-5 space-y-4">
      <div class="flex items-center justify-between"><h2 class="font-semibold">Carrier desk settings</h2><button data-x class="text-slate-400"><i class="fas fa-xmark"></i></button></div>
      ${isManager ? '' : '<p class="text-xs text-slate-500">Only a manager can change these.</p>'}
      <section><h3 class="field-label mb-1">Mailboxes that receive carrier mail</h3>
        <div class="space-y-1 text-sm">${(data.mailboxes || []).map((m) => `<label class="flex items-center gap-2"><input type="checkbox" data-mb="${m.id}" ${m.carrier_mail ? 'checked' : ''} ${ro}> ${esc(m.label)} <span class="text-xs text-slate-500">${esc(m.email)}</span></label>`).join('') || '<p class="text-xs text-slate-500">No Gmail mailbox connected yet.</p>'}</div>
        <p class="text-[11px] text-slate-400 mt-1">Tick the mailbox that gets Royal Mail / DPD replies (e.g. the one that receives copies of ecom@saigates.com). Connect more mailboxes on the Gmail page.</p></section>
      <section class="grid sm:grid-cols-2 gap-3">
        <div><label class="field-label">Send carrier emails from mailbox</label><select data-s="send_mailbox_id" class="field-input" ${ro}><option value="">Automatic (first carrier mailbox)</option>${(data.mailboxes || []).map((m) => `<option value="${m.id}" ${s.send_mailbox_id === m.id ? 'selected' : ''}>${esc(m.label)} · ${esc(m.email)}</option>`).join('')}</select></div>
        <div><label class="field-label">"From" address (optional alias)</label><input data-s="from_address" class="field-input" value="${esc(s.from_address || '')}" placeholder="e.g. ecom@saigates.com" ${ro}><p class="text-[10px] text-slate-400 mt-0.5">Must be a verified "Send mail as" address in that Gmail account, or Gmail uses the account's own address.</p></div>
        <div><label class="field-label">From name</label><input data-s="from_name" class="field-input" value="${esc(s.from_name)}" ${ro}></div>
        <div><label class="field-label">Cc (comma separated)</label><input data-s="cc" class="field-input" value="${esc((s.cc || []).join(', '))}" ${ro}></div>
        <div class="sm:col-span-2"><label class="field-label">Signature (under the staff member's name)</label><textarea data-s="signature" rows="5" class="field-input text-xs font-mono" ${ro}>${esc(s.signature)}</textarea></div>
      </section>
      <section><h3 class="field-label mb-1">Carrier addresses</h3><div class="grid sm:grid-cols-2 gap-3">${Object.entries(data.defaults).filter(([id]) => id !== 'other').map(([id, d]) => `<div><label class="field-label">${esc(d.label)} <span class="normal-case font-normal">· reply ${d.reply_days} wd</span></label><input data-addr="${id}" class="field-input text-sm" value="${esc(s.addresses?.[id] || '')}" placeholder="${esc(d.to || 'not set — add one to email them')}" ${ro}></div>`).join('')}</div>
        <div class="mt-2"><label class="field-label">Extra allowed recipient domains</label><input data-s="extra_allowed_domains" class="field-input text-sm" value="${esc((s.extra_allowed_domains || []).join(', '))}" placeholder="e.g. a carrier account manager's domain" ${ro}></div></section>
      ${data.kpi ? `<section class="grid sm:grid-cols-3 gap-3">
        <div><label class="field-label">Owner of new carrier cases</label><select data-s="owner_id" class="field-input" ${ro}><option value="">Unassigned</option>${(data.staff || []).map((u) => `<option value="${u.id}" ${s.owner_id === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select><p class="text-[10px] text-slate-400 mt-0.5">KPIs are reported per owner.</p></div>
        <div><label class="field-label">KPI target (working days)</label><input data-k="target_days" type="number" min="1" max="10" class="field-input" value="${esc(data.kpi.target_days)}" ${ro}></div>
        <div><label class="field-label">KPIs count from</label><input data-k="start" type="date" class="field-input" value="${esc(data.kpi.start)}" ${ro}></div>
      </section>` : ''}
      <section class="space-y-1 text-sm">
        <label class="flex items-center gap-2"><input type="checkbox" data-s="auto_open" ${s.auto_open ? 'checked' : ''} ${ro}> When a customer reports a delivery problem, prepare the investigation email automatically (still needs your click to send)</label>
        <label class="flex items-center gap-2"><input type="checkbox" data-s="auto_chase" ${s.auto_chase ? 'checked' : ''} ${ro}> When a carrier's reply is late, prepare a chase email automatically</label>
      </section>
      ${isManager ? `<section class="rounded-md border border-slate-200 p-3"><h3 class="field-label mb-1">Import from the old Carrier Claims Desk</h3><p class="text-xs text-slate-500 mb-2">Choose the <code>carrier-claims-export.json</code> file. Existing parcels are updated, nothing is deleted, nothing is sent.</p><input type="file" accept="application/json" data-import class="text-xs"><p class="text-xs text-slate-500 mt-1" data-import-status></p></section>` : ''}
      <div class="flex justify-end gap-2"><button data-x class="px-3 py-2 rounded-md border border-slate-300 text-sm">Close</button>${isManager ? '<button data-save class="px-3 py-2 rounded-md bg-slate-900 text-white text-sm">Save</button>' : ''}</div>
    </div>`
    document.body.appendChild(modal)
    modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => modal.remove()))
    modal.querySelectorAll('[data-mb]').forEach((cb) => (cb.onchange = async () => { try { await axios.patch(`/api/gmail/mailboxes/${cb.dataset.mb}`, { carrier_mail: cb.checked }); toast('Mailbox updated') } catch (e) { err(e); cb.checked = !cb.checked } }))
    modal.querySelector('[data-import]')?.addEventListener('change', async (e) => {
      const file = e.target.files[0]; if (!file) return
      try {
        const json = JSON.parse(await file.text())
        const cases = Array.isArray(json) ? json : json.cases
        if (!confirm(`Import ${cases?.length || 0} parcel(s)?`)) return
        // Chunked: the Worker has a small CPU budget per request, so 120 parcels in one go trips Cloudflare's limit
        const CHUNK = 15, total = { created: 0, updated: 0, skipped: [] }
        const label = modal.querySelector('[data-import-status]')
        for (let i = 0; i < cases.length; i += CHUNK) {
          if (label) label.textContent = `Importing ${Math.min(i + CHUNK, cases.length)} / ${cases.length}…`
          const { data: r } = await axios.post('/api/carrier/import', { cases: cases.slice(i, i + CHUNK) }, { timeout: 60000 })
          total.created += r.created; total.updated += r.updated; total.skipped.push(...(r.skipped || []))
        }
        toast(`Imported: ${total.created} new, ${total.updated} updated${total.skipped.length ? `, ${total.skipped.length} skipped` : ''}`); modal.remove(); renderDesk()
      } catch (ex) { err(ex) }
    })
    modal.querySelector('[data-save]')?.addEventListener('click', async () => {
      const v = (n) => modal.querySelector(`[data-s="${n}"]`)
      const body = {
        send_mailbox_id: v('send_mailbox_id').value || null, from_address: v('from_address').value, from_name: v('from_name').value, cc: v('cc').value,
        signature: v('signature').value, extra_allowed_domains: v('extra_allowed_domains').value, auto_open: v('auto_open').checked, auto_chase: v('auto_chase').checked,
        addresses: Object.fromEntries([...modal.querySelectorAll('[data-addr]')].map((el) => [el.dataset.addr, el.value.trim()])),
      }
      if (v('owner_id')) body.owner_id = v('owner_id').value || null
      try {
        await axios.put('/api/carrier/settings', body)
        const kt = modal.querySelector('[data-k="target_days"]'), ks = modal.querySelector('[data-k="start"]')
        if (kt && (String(kt.value) !== String(data.kpi.target_days) || ks.value !== data.kpi.start)) await axios.put('/api/carrier/kpi-settings', { target_days: Number(kt.value), start: ks.value })
        toast('Settings saved'); modal.remove()
      } catch (e) { err(e) }
    })
  }

  // ───────── One parcel ─────────
  // ───────── Claim box: wait → lodge → decision (chase if late) → outcome ─────────
  const OUTCOMES = [['paid', 'Paid in full'], ['partially_paid', 'Part paid'], ['rejected', 'Rejected'], ['withdrawn', 'No claim needed (parcel found / delivered)']]
  function claimBox(k, messages) {
    const portal = k.carrier === 'royal_mail' ? 'the Royal Mail business claims portal (Account Claims)' : "the carrier's claims process"
    const lodged = [...(messages || [])].reverse().find((m) => m.kind === 'claim_submitted')
    const outcome = [...(messages || [])].reverse().find((m) => m.kind === 'claim_outcome')
    const box = (title, body, tone = 'border-slate-200') => `<div id="claim-box" class="bg-white rounded-xl shadow-sm p-4 border ${tone}"><h2 class="font-semibold mb-2"><i class="fas fa-file-invoice-dollar mr-2 text-slate-400"></i>${title}</h2>${body}</div>`
    const outcomeForm = (preset = 'paid') => `
      <div class="mt-3 border-t border-slate-100 pt-3"><div class="text-xs font-semibold text-slate-600 mb-2">Record the outcome</div>
        <div class="grid grid-cols-2 gap-2">
          <select data-oc class="field-input text-sm mt-0 col-span-2">${OUTCOMES.map(([v, l]) => `<option value="${v}" ${v === preset ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <input data-oc-amount type="number" step="0.01" min="0" class="field-input text-sm mt-0" placeholder="Amount paid (£)" value="${esc(k.claimed ?? k.value ?? '')}">
          <input data-oc-note class="field-input text-sm mt-0" placeholder="Note (optional)">
        </div>
        <button data-oc-save class="mt-2 px-3 py-1.5 rounded-md bg-slate-900 text-white text-sm"><i class="fas fa-check mr-1"></i>Record outcome</button></div>`
    if (k.status === 'awaiting_carrier' && k.claim_from) return box('Claim: waiting for redelivery', `
      <p class="text-sm">${esc(k.carrier_label || k.carrier)} asked us to wait while they redeliver. If it isn't delivered by <strong>${esc(fmtDateTime(k.claim_from))}</strong>, the parcel moves to <em>Claim to submit</em> automatically.</p>
      <div class="mt-2">${claimCountdown(k)}</div>
      <p class="mt-2 text-xs text-slate-500">If the customer confirms it arrived, record "No claim needed".</p>${outcomeForm('withdrawn')}`, 'border-amber-200')
    if (k.status === 'claim_form_needed') return box('Claim: lodge it now', `
      <ol class="text-sm list-decimal ml-5 space-y-1"><li>Lodge the claim on ${esc(portal)} (the <em>Claim pack</em> email below has the wording to paste).</li><li>Type the claim reference and amount here and press <strong>Claim lodged</strong>. The decision clock starts then.</li></ol>
      <div class="mt-3 grid grid-cols-2 gap-2"><input data-cl-ref class="field-input text-sm mt-0 font-mono" placeholder="Claim reference" value="${esc(k.claim_ref || '')}"><input data-cl-amt type="number" step="0.01" min="0" class="field-input text-sm mt-0" placeholder="Amount (£)" value="${esc(k.claimed ?? k.value ?? '')}"></div>
      <button data-cl-save class="mt-2 px-3 py-1.5 rounded-md bg-emerald-600 text-white text-sm"><i class="fas fa-check mr-1"></i>Claim lodged</button>`, 'border-red-200')
    if (['claim_submitted', 'escalated'].includes(k.status)) {
      const late = k.display_status === 'sla_breach'
      return box(late ? 'Claim: decision overdue, chase now' : 'Claim: waiting for the decision', `
        <dl class="grid grid-cols-2 gap-y-1 text-sm"><dt class="text-slate-500">Reference</dt><dd class="font-mono">${esc(k.claim_ref || '—')}</dd><dt class="text-slate-500">Claimed</dt><dd>${money(k.claimed)}</dd>
          <dt class="text-slate-500">Lodged</dt><dd>${lodged ? esc(fmtDateTime(lodged.sent_at)) : '—'}</dd><dt class="text-slate-500">Decision due</dt><dd class="${late ? 'deadline-overdue font-semibold' : ''}">${fmtDate(k.sla_due_at)}</dd></dl>
        ${late ? `<button data-make="chase" class="mt-2 px-3 py-1.5 rounded-md bg-red-600 text-white text-sm"><i class="fas fa-bullhorn mr-1"></i>Chase the claim</button><p class="mt-1 text-xs text-slate-500">Or chase on the portal / by phone and add a note, then record the outcome when it comes.</p>` : '<p class="mt-2 text-xs text-slate-500">ReplyIQ reads the carrier\'s emails. If the decision comes on the portal or by letter, record it here.</p>'}
        ${outcomeForm('paid')}`, late ? 'border-red-300' : 'border-sky-200')
    }
    if (outcome && ['paid', 'partially_paid', 'rejected', 'closed'].includes(k.status)) return box('Claim: outcome', `<p class="text-sm">${esc(outcome.summary || outcome.body)}</p><p class="text-xs text-slate-500 mt-1">${esc(fmtDateTime(outcome.sent_at))}</p>`, 'border-emerald-200')
    return ''
  }

  async function renderParcel(id) {
    app.innerHTML = `<p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Loading parcel…</p>`
    let data
    try { ;({ data } = await axios.get(`/api/carrier/cases/${id}`)) } catch (e) { return h.renderError(e) }
    const k = data.carrier_case
    const live = data.drafts.filter((d) => ['draft', 'approved'].includes(d.status))
    const closed = ['paid', 'partially_paid', 'rejected', 'closed'].includes(k.status)
    const icon = (m) => (m.direction === 'outbound' ? 'fa-paper-plane text-emerald-600' : m.direction === 'note' ? 'fa-note-sticky text-slate-400' : m.kind === 'auto_ack' ? 'fa-robot text-slate-400' : /decision|settled/.test(m.kind) ? 'fa-gavel text-violet-600' : m.kind === 'info_request' ? 'fa-circle-question text-amber-600' : 'fa-envelope text-sky-600')
    const actions = [
      ['investigation', 'Investigation', !k.raised_at],
      ['chase', 'Chase', !!k.raised_at && !closed],
      ['info_reply', 'Reply with info', k.status === 'action_needed'],
      ['challenge', 'Challenge decision', k.status === 'rejected' || k.carrier_reply_type === 'decision'],
      ['claim_pack', 'Claim pack', ['claim_form_needed', 'rejected', 'awaiting_carrier', 'escalated'].includes(k.status)],
      ['postage_refund', 'Postage refund', k.issue === 'postage_refund'],
    ].filter(([, , show]) => show)
    const field = (name, label, val, type = 'text', extra = '') => `<div><label class="field-label">${label}</label><input data-p="${name}" type="${type}" ${type === 'number' ? 'step="0.01" min="0"' : ''} class="field-input text-sm ${extra}" value="${esc(val ?? '')}"></div>`
    app.innerHTML = `
      <section id="carrier-parcel">
        <a href="/carriers" data-link class="text-sm text-slate-500 hover:text-slate-800"><i class="fas fa-arrow-left mr-1"></i>Carrier desk</a>
        <header class="mt-2 mb-4 flex flex-wrap items-start justify-between gap-3">
          <div><h1 class="text-2xl font-bold">${parcelName(k)}</h1>
            <div class="mt-1 flex flex-wrap items-center gap-2 text-sm">${chip(k.display_status)}${claimCountdown(k)}<span class="text-slate-500">${esc(k.issue_label)}</span>${k.case_ref ? `<a href="/cases/${k.case_id}" data-link class="text-xs px-2 py-0.5 rounded-full bg-slate-100 hover:bg-slate-200"><i class="fab fa-amazon mr-1"></i>${esc(k.case_ref)} · ${esc(k.customer_first_name || '')}</a>` : ''}${k.order_id ? `<span class="font-mono text-xs text-slate-500">${esc(k.order_id)}</span>` : ''}</div>
            ${k.next_action ? `<div class="mt-2 text-sm"><i class="fas fa-arrow-right mr-1 text-slate-400"></i>${esc(k.next_action)}${k.next_due ? ` <span class="text-slate-400">· ${fmtDate(k.next_due)}</span>` : ''}</div>` : ''}
          </div>
          <div class="flex flex-wrap gap-2">${live.map((d) => `<button data-draft="${d.id}" class="px-3 py-2 rounded-md bg-emerald-600 text-white text-sm"><i class="fas fa-paper-plane mr-1"></i>Review ${esc((KIND_LABEL[d.kind] || d.kind).toLowerCase())}</button>`).join('')}</div>
        </header>
        <div class="grid grid-cols-1 xl:grid-cols-5 gap-4">
          <div class="xl:col-span-3 space-y-4">
            <div class="bg-white rounded-xl shadow-sm p-4">
              <h2 class="font-semibold mb-3">Timeline</h2>
              <ol class="space-y-3">${data.messages.length ? data.messages.map((m) => `
                <li class="flex gap-3"><i class="fas ${icon(m)} mt-1 w-4 text-center"></i><div class="min-w-0 flex-1">
                  <div class="text-xs text-slate-500">${fmtDateTime(m.sent_at)} · ${m.direction === 'outbound' ? `to ${esc(m.to_addr || '')}` : m.direction === 'note' ? 'note' : `from ${esc(m.from_addr || '')}`}${m.sent_by_name ? ` · ${esc(m.sent_by_name)}` : ''}</div>
                  <div class="text-sm font-medium">${esc(m.summary || (m.direction === 'inbound' ? m.kind_label : m.subject) || '')}</div>
                  ${m.body && m.direction !== 'note' ? `<details class="mt-1"><summary class="text-xs text-slate-500 cursor-pointer">${esc(m.subject || 'Show email')}</summary><div class="message-body text-xs text-slate-700 mt-1 p-2 rounded bg-slate-50 max-h-72 overflow-auto">${esc(m.body)}</div></details>` : m.direction === 'note' && m.body !== m.summary ? `<div class="text-xs text-slate-600">${esc(m.body)}</div>` : ''}
                </div></li>`).join('') : '<li class="text-sm text-slate-400">No emails yet.</li>'}</ol>
              <div class="mt-4 flex gap-2"><input id="cp-note" class="field-input mt-0 text-sm" placeholder="Add a note (phone call, portal update…)"><button id="cp-note-add" class="px-3 py-2 rounded-md border border-slate-300 text-sm whitespace-nowrap">Add note</button></div>
            </div>
            <div class="bg-white rounded-xl shadow-sm p-4">
              <h2 class="font-semibold mb-2">Prepare an email</h2>
              <div class="flex flex-wrap gap-2">${actions.map(([kind, label]) => `<button data-make="${kind}" class="px-3 py-1.5 rounded-md border border-slate-300 text-sm">${label}</button>`).join('') || '<span class="text-sm text-slate-400">Nothing to send for this status.</span>'}</div>
              ${data.drafts.filter((d) => d.status === 'sent').length ? `<details class="mt-3 text-sm"><summary class="cursor-pointer text-slate-600">${data.drafts.filter((d) => d.status === 'sent').length} sent</summary><ul class="mt-2 space-y-1 text-xs">${data.drafts.filter((d) => d.status === 'sent').map((d) => `<li>${fmtDateTime(d.sent_at)} · ${esc(KIND_LABEL[d.kind] || d.kind)} · ${esc(d.sent_by_name || '')}</li>`).join('')}</ul></details>` : ''}
            </div>
          </div>
          <aside class="xl:col-span-2 space-y-4">${claimBox(k, data.messages)}<div class="bg-white rounded-xl shadow-sm p-4">
            <div class="flex items-center justify-between mb-3"><h2 class="font-semibold">Details</h2><span id="cp-saved" class="text-xs text-emerald-600 opacity-0 transition-opacity">Saved</span></div>
            <div class="grid grid-cols-2 gap-3">
              <div><label class="field-label">Status</label><select data-p="status" class="field-input text-sm">${Object.entries(STATUS_LABEL).filter(([v]) => v !== 'sla_breach').map(([v, l]) => `<option value="${v}" ${k.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
              <div><label class="field-label">Issue</label><select data-p="issue" class="field-input text-sm">${Object.entries(ISSUE_LABEL).map(([v, l]) => `<option value="${v}" ${k.issue === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
              ${field('value', 'Value (£)', k.value, 'number')}${field('claimed', 'Claimed (£)', k.claimed, 'number')}
              ${field('paid', 'Paid (£)', k.paid, 'number')}${field('paid_on', 'Paid on', k.paid_on ? String(k.paid_on).slice(0, 10) : '', 'date')}
              ${field('posted_on', 'Posted', k.posted_on ? String(k.posted_on).slice(0, 10) : '', 'date')}${field('service', 'Service', k.service)}
              <div class="col-span-2">${field('product', 'Contents', k.product)}</div>
              <div class="col-span-2">${field('carrier_refs', 'Carrier case references', (k.carrier_refs || []).join(', '), 'text', 'font-mono')}</div>
              ${field('claim_ref', 'Claim reference', k.claim_ref, 'text', 'font-mono')}
              <div><label class="field-label">Order ID ${!k.order_id && !k.no_order ? '<span class="text-red-600 normal-case font-normal">· needed</span>' : ''}</label><input data-p="order_id" class="field-input text-sm font-mono" value="${esc(k.order_id ?? '')}" placeholder="${k.no_order ? 'no customer order' : 'e.g. 202-5745896-9109132'}">
                ${'no_order' in k ? `<label class="mt-1 flex items-center gap-1 text-[11px] text-slate-500"><input type="checkbox" data-no-order ${k.no_order ? 'checked' : ''}> No customer order</label>` : ''}</div>
              ${'assigned_to' in k ? `<div class="col-span-2"><label class="field-label">Owner</label><select data-owner class="field-input text-sm" ${isManager ? '' : 'disabled'}><option value="">Unassigned</option>${(data.staff || []).map((u) => `<option value="${u.id}" ${k.assigned_to === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>` : ''}
              <div class="col-span-2"><label class="field-label">Notes</label><textarea data-p="notes" rows="3" class="field-input text-sm">${esc(k.notes || '')}</textarea></div>
            </div>
            <dl class="mt-4 grid grid-cols-2 gap-y-1 text-xs text-slate-500">
              <dt>Raised</dt><dd>${fmtDateTime(k.raised_at)}</dd><dt>Our last email</dt><dd>${fmtDateTime(k.last_us_at)}</dd>
              <dt>Carrier's last reply</dt><dd>${fmtDateTime(k.last_carrier_at)}${k.carrier_reply_type ? ` (${esc(k.carrier_reply_type.replace('_', ' '))})` : ''}</dd>
              <dt>Reply due</dt><dd>${fmtDate(k.sla_due_at)}</dd><dt>Source</dt><dd>${esc(k.source)}</dd>
            </dl>
          </div></aside>
        </div>
      </section>`
    const saved = document.getElementById('cp-saved')
    app.querySelectorAll('[data-p]').forEach((el) => (el.onchange = async () => {
      try { await axios.patch(`/api/carrier/cases/${id}`, { [el.dataset.p]: el.value }); saved.style.opacity = 1; setTimeout(() => (saved.style.opacity = 0), 1200); if (el.dataset.p === 'status' || el.dataset.p === 'order_id') renderParcel(id) } catch (e) { err(e) }
    }))
    document.querySelector('[data-no-order]')?.addEventListener('change', async (e) => { try { await axios.patch(`/api/carrier/cases/${id}`, { no_order: e.target.checked }); renderParcel(id) } catch (ex) { err(ex); e.target.checked = !e.target.checked } })
    document.querySelector('[data-owner]')?.addEventListener('change', async (e) => { try { await axios.patch(`/api/carrier/cases/${id}`, { assigned_to: e.target.value || null }); saved.style.opacity = 1; setTimeout(() => (saved.style.opacity = 0), 1200) } catch (ex) { err(ex) } })
    app.querySelectorAll('[data-draft]').forEach((b) => (b.onclick = () => openDraft(id, Number(b.dataset.draft), { onDone: () => renderParcel(id) })))
    app.querySelectorAll('[data-make]').forEach((b) => (b.onclick = async () => {
      try { const { data: r } = await axios.post(`/api/carrier/cases/${id}/drafts`, { kind: b.dataset.make }); openDraft(id, r.draft.id, { onDone: () => renderParcel(id) }) } catch (e) { err(e) }
    }))
    document.querySelector('[data-cl-save]')?.addEventListener('click', async (e) => {
      const ref = app.querySelector('[data-cl-ref]').value.trim(), amt = app.querySelector('[data-cl-amt]').value
      if (!ref && !confirm('No claim reference typed. Record the claim as lodged anyway?')) return
      e.target.disabled = true
      try { await axios.post(`/api/carrier/cases/${id}/claim-submitted`, { claim_ref: ref, claimed: amt }); toast('Claim recorded — decision clock started'); renderParcel(id) } catch (ex) { err(ex); e.target.disabled = false }
    })
    document.querySelector('[data-oc-save]')?.addEventListener('click', async (e) => {
      const outcome = app.querySelector('[data-oc]').value, amount = app.querySelector('[data-oc-amount]').value, note = app.querySelector('[data-oc-note]').value
      const label = (OUTCOMES.find(([v]) => v === outcome) || [])[1]
      if (!confirm(`Record "${label}"${['paid', 'partially_paid'].includes(outcome) ? ` (£${Number(amount || 0).toFixed(2)})` : ''} and close this parcel?`)) return
      e.target.disabled = true
      try { await axios.post(`/api/carrier/cases/${id}/outcome`, { outcome, amount: ['paid', 'partially_paid'].includes(outcome) ? amount : '', note }); toast('Outcome recorded'); renderParcel(id) } catch (ex) { err(ex); e.target.disabled = false }
    })
    document.getElementById('cp-note-add').onclick = async () => {
      const t = document.getElementById('cp-note').value.trim(); if (!t) return
      try { await axios.post(`/api/carrier/cases/${id}/note`, { text: t }); renderParcel(id) } catch (e) { err(e) }
    }
  }

  // ───────── KPI report ─────────
  let kpiRange = null
  const pctCls = (p) => (p == null ? 'text-slate-400' : p >= 95 ? 'text-emerald-700' : p >= 80 ? 'text-amber-600' : 'text-red-700')
  const STATE_CHIP = { on_time: 'bg-emerald-100 text-emerald-800', late: 'bg-rose-100 text-rose-800', overdue: 'bg-red-600 text-white', open: 'bg-sky-100 text-sky-800' }
  const STATE_LABEL = { on_time: 'On time', late: 'Late', overdue: 'Overdue', open: 'Due' }
  async function renderKpis() {
    app.innerHTML = `<p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Loading KPIs…</p>`
    let r
    try { ;({ data: r } = await axios.get('/api/carrier/kpis', { params: kpiRange || {} })) } catch (e) {
      if (e.response?.data?.migration_needed) { app.innerHTML = '<div class="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Run <code>db/migrations/0030_carrier_kpis.sql</code> in the Supabase SQL editor to switch on carrier KPIs.</div>'; return }
      return h.renderError(e)
    }
    const t = r.kpi.target_days
    const row = (i) => `<tr class="border-t border-slate-100">
        <td class="px-3 py-2"><span class="pill ${STATE_CHIP[i.state]} text-[10px]">${STATE_LABEL[i.state]}</span></td>
        <td class="px-3 py-2 text-xs">${esc(i.step_title)}</td>
        <td class="px-3 py-2 text-xs"><a href="/carriers/${i.carrier_case_id}" data-link class="font-mono hover:underline">${esc(i.tracking || `#${i.carrier_case_id}`)}</a>${i.case_ref ? ` <span class="text-slate-400">${esc(i.case_ref)}</span>` : ''}</td>
        <td class="px-3 py-2 text-xs whitespace-nowrap">${fmtDateTime(i.started_at)}</td>
        <td class="px-3 py-2 text-xs whitespace-nowrap">${fmtDate(i.due_at)}</td>
        <td class="px-3 py-2 text-xs whitespace-nowrap">${i.done_at ? fmtDateTime(i.done_at) : '—'}</td>
        <td class="px-3 py-2 text-xs text-right">${i.working_days}</td>
        <td class="px-3 py-2 text-xs">${esc(i.owner || '')}</td></tr>`
    const table = (rows, empty) => `<div class="overflow-x-auto"><table class="riq w-full text-sm"><thead class="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500"><tr>
        <th class="px-3 py-2"></th><th class="px-3 py-2">Step</th><th class="px-3 py-2">Parcel</th><th class="px-3 py-2">Started</th><th class="px-3 py-2">Due</th><th class="px-3 py-2">Done</th><th class="px-3 py-2 text-right">Working days</th><th class="px-3 py-2">Who</th></tr></thead>
        <tbody>${rows.length ? rows.map(row).join('') : `<tr><td colspan="8" class="px-3 py-6 text-center text-slate-500">${empty}</td></tr>`}</tbody></table></div>`
    app.innerHTML = `
      <section id="carrier-kpis">
        <a href="/carriers" data-link class="text-sm text-slate-500 hover:text-slate-800"><i class="fas fa-arrow-left mr-1"></i>Carrier desk</a>
        <div class="mt-2 mb-4 flex flex-wrap items-end justify-between gap-3">
          <div><h1 class="text-2xl font-bold"><i class="fas fa-chart-line mr-2 text-slate-400"></i>Carrier KPIs</h1>
            <p class="text-sm text-slate-500">Each step must be done within <strong>${t} working day${t === 1 ? '' : 's'}</strong> of the trigger (weekends and bank holidays don't count). Scored from ${fmtDate(r.kpi.start)}.</p></div>
          <div class="flex flex-wrap items-end gap-2 text-sm">
            <div><label class="field-label">From</label><input id="kp-from" type="date" class="field-input mt-0" value="${esc(r.range.from)}"></div>
            <div><label class="field-label">To</label><input id="kp-to" type="date" class="field-input mt-0" value="${esc(r.range.to)}"></div>
            <button id="kp-go" class="px-3 py-2 rounded-md bg-slate-900 text-white">Show</button>
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-6 gap-3 mb-5">${r.steps.map((x) => `
          <div class="bg-white rounded-xl shadow-sm p-4">
            <div class="text-sm font-semibold">${esc(x.title)}</div>
            <div class="text-[11px] text-slate-500 leading-tight mt-0.5">${esc(x.from)} → ${esc(x.to.charAt(0).toLowerCase() + x.to.slice(1))}</div>
            <div class="mt-3 text-3xl font-bold ${pctCls(x.on_time_pct)}">${x.on_time_pct == null ? '—' : `${x.on_time_pct}%`}</div>
            <div class="text-[11px] text-slate-500">on time${x.avg_days != null ? ` · avg ${x.avg_days} wd` : ''}</div>
            <div class="mt-2 flex flex-wrap gap-x-3 text-xs"><span class="text-emerald-700">${x.on_time} on time</span><span class="text-rose-700">${x.late} late</span><span class="${x.overdue ? 'text-red-700 font-semibold' : 'text-slate-500'}">${x.overdue} overdue</span><span class="text-sky-700">${x.open} due</span></div>
          </div>`).join('')}</div>
        <div class="bg-white rounded-xl shadow-sm mb-5 overflow-x-auto">
          <h2 class="font-semibold px-4 pt-4 pb-2">By person</h2>
          <table class="riq w-full text-sm"><thead class="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500"><tr><th class="px-4 py-2">Person</th>${r.steps.map((x) => `<th class="px-4 py-2">${esc(x.title)}</th>`).join('')}</tr></thead>
            <tbody>${r.people.length ? r.people.map((p) => `<tr class="border-t border-slate-100"><td class="px-4 py-2 font-medium">${esc(p.name)}</td>${p.steps.map((x) => `<td class="px-4 py-2">${x.total ? `<span class="font-semibold ${pctCls(x.on_time_pct)}">${x.on_time_pct == null ? '—' : `${x.on_time_pct}%`}</span> <span class="text-xs text-slate-500">${x.on_time}/${x.on_time + x.late + x.overdue}${x.overdue ? ` · <span class="text-red-700">${x.overdue} overdue</span>` : ''}${x.avg_days != null ? ` · ${x.avg_days} wd` : ''}</span>` : '<span class="text-slate-300">—</span>'}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${r.steps.length + 1}" class="px-4 py-6 text-center text-slate-500">Nothing to score in this period yet.</td></tr>`}</tbody></table>
        </div>
        <div class="bg-white rounded-xl shadow-sm mb-5"><h2 class="font-semibold px-4 pt-4 pb-2">Missed or overdue <span class="text-sm font-normal text-slate-500">(${r.misses.length}, slowest first)</span></h2>${table(r.misses, 'Nothing missed in this period.')}</div>
        <div class="bg-white rounded-xl shadow-sm"><h2 class="font-semibold px-4 pt-4 pb-2">Due next <span class="text-sm font-normal text-slate-500">(${r.due.length})</span></h2>${table(r.due, 'Nothing waiting.')}</div>
      </section>`
    document.getElementById('kp-go').onclick = () => { kpiRange = { from: document.getElementById('kp-from').value, to: document.getElementById('kp-to').value }; renderKpis() }
  }

  // ───────── Dashboard strip + sidebar badge ─────────
  async function dashboardStrip() {
    try {
      const { data: s } = await axios.get('/api/carrier/summary')
      if (s.migration_needed || (!s.open && !s.recovered)) return ''
      return `<a href="/carriers" data-link class="block mb-4 rounded-xl border border-slate-200 bg-white p-4 hover:bg-slate-50">
        <div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <span class="font-semibold"><i class="fas fa-truck-fast mr-1 text-slate-400"></i>Carrier desk</span>
          <span><strong class="${s.chase_now ? 'text-red-700' : ''}">${s.chase_now}</strong> to chase</span>
          <span><strong>${s.on_us}</strong> need us</span>
          <span><strong>${s.customer_updates_due}</strong> customer update${s.customer_updates_due === 1 ? '' : 's'}</span>
          <span><strong>${s.drafts_ready}</strong> email${s.drafts_ready === 1 ? '' : 's'} ready</span>
          ${s.missing_order_id ? `<span><strong class="${s.missing_order_id_overdue ? 'text-red-700' : ''}">${s.missing_order_id}</strong> missing order ID</span>` : ''}
          <span class="text-slate-500">${money(s.at_risk)} at risk · ${money(s.recovered)} recovered</span>
        </div></a>`
    } catch { return '' }
  }
  async function badgeCount() {
    try { const { data: s } = await axios.get('/api/carrier/summary'); return (s.chase_now || 0) + (s.on_us || 0) + (s.customer_updates_due || 0) + (s.missing_order_id_overdue || 0) } catch { return 0 }
  }

  return { renderDesk, renderParcel, renderKpis, mountCasePanel, dashboardStrip, badgeCount, openDraft }
}
