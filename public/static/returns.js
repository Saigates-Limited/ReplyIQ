/* ReplyIQ — Physical returns desk + "Refunds without return" UI (Phase 15).
   Loaded before app.js; app.js calls window.RiqReturns(helpers) once and uses what it returns.
   Nothing on these screens is ever sent to OpenAI (server-side guard). */
window.RiqReturns = function (h) {
  const { app, esc, toast, fmtDate, fmtDateTime, navigate, isManager } = h
  const err = (e) => toast(e.response?.data?.error || e.message, 'err')
  const money = (v) => (v == null || v === '' ? '—' : `£${Number(v).toFixed(2)}`)
  const ymd = (v) => (v ? String(v).slice(0, 10) : '')
  const opt = (map, cur, blank = '— choose —') => `<option value="">${blank}</option>` + Object.entries(map).map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`).join('')

  const STATUS_CLS = { label_needed: 'bg-violet-100 text-violet-800', expected: 'bg-slate-100 text-slate-700', received: 'bg-sky-100 text-sky-800', inspected: 'bg-indigo-100 text-indigo-800', outcome_agreed: 'bg-amber-100 text-amber-800', closed: 'bg-emerald-100 text-emerald-800' }
  // On-page question box in place of the browser's prompt(). Opens under the button that asked
  // (as a table row when the button is in a table) and resolves to the typed text, or null on Cancel/Esc.
  const askInline = (anchor, question, { placeholder = '', value = '', optional = false } = {}) => new Promise((resolve) => {
    document.querySelectorAll('.riq-ask').forEach((x) => x.remove())
    const row = anchor.closest('tr')
    const box = document.createElement(row ? 'tr' : 'div')
    box.className = 'riq-ask'
    const inner = `<div class="my-2 p-3 rounded-lg border border-sky-300 bg-sky-50 text-sm text-left">
        <label class="block text-slate-700 mb-1">${esc(question)}</label>
        <div class="flex gap-2"><input class="flex-1 border border-slate-300 rounded px-2 py-1 font-mono text-xs" placeholder="${esc(placeholder)}" value="${esc(value)}">
        <button type="button" data-ok class="px-3 py-1 rounded bg-sky-700 text-white">OK</button>
        <button type="button" data-no class="px-3 py-1 rounded border border-slate-300">Cancel</button></div></div>`
    box.innerHTML = row ? `<td colspan="${row.children.length}" class="px-4">${inner}</td>` : inner
    if (row) row.after(box); else anchor.insertAdjacentElement('afterend', box)
    const input = box.querySelector('input'); input.focus()
    const done = (v) => { box.remove(); resolve(v) }
    const ok = () => { const v = input.value.trim(); if (!v && !optional) { input.classList.add('border-red-500'); input.focus(); return } done(v) }
    box.querySelector('[data-ok]').onclick = ok
    box.querySelector('[data-no]').onclick = () => done(null)
    input.onkeydown = (e) => { if (e.key === 'Enter') ok(); else if (e.key === 'Escape') done(null) }
  })
  const pill = (txt, cls) => `<span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${cls}">${txt}</span>`
  let L = null // labels from the server
  const lbl = (group, v) => (L && L[group] && L[group][v]) || v || '—'

  // ───────── sub-tabs under Returns ─────────
  const TABS = [['physical', 'Physical returns', '/returns'], ['labels', 'Return labels', '/returns/labels'], ['notices', 'Amazon notices', '/returns/notices'], ['refunds', 'Refunds without return', '/returns/refunds'], ['reports', 'Reports', '/returns/reports']]
  function tabs(active, counts = {}) {
    return `<nav id="returns-tabs" class="flex flex-wrap gap-1 mb-4 border-b border-slate-200">${TABS.map(([k, l, href]) => `<a href="${href}" data-link class="px-3 py-2 text-sm -mb-px border-b-2 ${active === k ? 'border-slate-900 font-semibold' : 'border-transparent text-slate-500 hover:text-slate-800'}">${l}${counts[k] ? ` <span class="ml-1 px-1.5 rounded-full text-[10px] font-bold ${k === 'refunds' ? 'bg-red-600 text-white' : 'bg-slate-200 text-slate-700'}">${counts[k]}</span>` : ''}</a>`).join('')}</nav>`
  }
  async function counts() {
    try {
      const [{ data }, lb] = await Promise.all([axios.get('/api/returns/summary'), axios.get('/api/return-labels/summary').catch(() => ({ data: {} }))])
      return { physical: data.open, refunds: data.refund_alerts, labels: (lb.data.close_due || 0) + (lb.data.requested || 0) + (lb.data.new || 0) + (lb.data.ready || 0) + (lb.data.unmatched || 0), _labels: lb.data, _summary: data }
    } catch { return {} }
  }

  // ───────── Physical returns list ─────────
  const VIEWS = [['open', 'Open'], ['label_needed', 'Label needed'], ['expected', 'Awaiting return'], ['received', 'Received'], ['inspected', 'Inspected'], ['outcome_agreed', 'Refund/outcome due'], ['overdue', 'Overdue'], ['manager', 'Needs manager'], ['closed', 'Closed'], ['all', 'All'], ['archived', 'Archived']]
  let view = (() => { try { return localStorage.getItem('riq.returnsView') || 'open' } catch { return 'open' } })()
  let q = ''

  async function renderDesk() {
    app.innerHTML = `<p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Loading returns…</p>`
    let data, c
    try { ;[{ data }, c] = await Promise.all([axios.get('/api/returns', { params: { view, q } }), counts()]) } catch (e) { return h.renderError(e) }
    L = data.labels
    const s = c._summary || {}
    app.innerHTML = `
      <section id="returns-desk">
        <div class="flex flex-wrap items-end justify-between gap-4 mb-2">
          <div><h1 class="text-2xl font-bold"><i class="fas fa-rotate-left mr-2 text-slate-400"></i>Returns</h1><p class="text-sm text-slate-500">Label needed → Awaiting return → Received → Inspected → Refund/outcome due → Closed. Red = received but no outcome after 2 working days.</p></div>
          <div class="flex flex-wrap gap-2">
            <button id="ret-new" class="px-3 py-1.5 rounded-md bg-slate-900 text-white text-sm"><i class="fas fa-plus mr-1"></i>New return</button>
            ${isManager ? `<a href="/returns/import" data-link class="px-3 py-1.5 rounded-md border border-slate-300 text-sm bg-white"><i class="fas fa-file-import mr-1"></i>Import sheet</a><button id="ret-backfill" class="px-3 py-1.5 rounded-md border border-slate-300 text-sm bg-white" title="Create an Expected return for every Amazon return-authorisation notice that has none yet (dry run first)"><i class="fas fa-clock-rotate-left mr-1"></i>Backfill from notices</button>` : ''}
            <a href="/api/returns/export.csv" class="px-3 py-1.5 rounded-md border border-slate-300 text-sm bg-white" title="CSV of every return (filter by date on the Reports tab)"><i class="fas fa-file-csv mr-1"></i>Export</a>
          </div>
        </div>
        ${tabs('physical', c)}
        <div class="grid grid-cols-2 md:grid-cols-6 gap-3 mb-4 text-sm">
          ${[['Open', s.open, ''], ['Label needed', s.label_needed, s.label_needed ? 'text-violet-700' : ''], ['Awaiting return', s.expected, 'text-slate-600'], ['Received, no outcome', (s.received || 0) + (s.inspected || 0), 'text-sky-700'], ['Overdue', s.overdue, s.overdue ? 'text-red-700' : ''], ['Needs manager', s.manager, s.manager ? 'text-violet-700' : '']].map(([l, v, cls]) => `<div class="kpi bg-white rounded-xl shadow-sm p-3"><div class="text-xs text-slate-500">${l}</div><div class="text-2xl font-bold ${cls}">${v ?? 0}</div></div>`).join('')}
        </div>
        <div class="flex flex-wrap items-center gap-2 mb-3">
          <div class="flex flex-wrap gap-1 text-sm">${VIEWS.map(([v, l]) => `<button data-view="${v}" class="px-3 py-1.5 rounded-md ${view === v ? 'bg-slate-900 text-white' : 'bg-white border border-slate-300 hover:bg-slate-50'}">${l}</button>`).join('')}</div>
          <div class="relative ml-auto"><i class="fas fa-magnifying-glass absolute left-2.5 top-2.5 text-slate-400 text-xs"></i><input id="ret-q" class="field-input pl-7 py-1.5 text-sm mt-0" style="width:16rem" placeholder="Order ID, IMEI, tracking, SKU" value="${esc(q)}"></div>
        </div>
        <div class="bg-white rounded-xl shadow-sm overflow-hidden">
          <table class="riq"><thead class="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr>
            <th class="px-4 py-3">Order</th><th class="px-4 py-3">SKU / phones</th><th class="px-4 py-3 hidden md:table-cell">Reason</th><th class="px-4 py-3">Status</th><th class="px-4 py-3 hidden lg:table-cell">Days</th><th class="px-4 py-3 hidden lg:table-cell">Received</th><th class="px-4 py-3 hidden md:table-cell">Outcome</th>
          </tr></thead><tbody>${data.returns.length ? data.returns.map((r) => `
            <tr class="border-b border-slate-100 hover:bg-slate-50 cursor-pointer ${r.overdue ? 'bg-red-50' : ''}" data-ret="${r.id}">
              <td class="px-4 py-3"><div class="font-mono text-xs text-sky-700">${esc(r.order_id)}</div><div class="text-xs text-slate-500">${esc(r.case_ref || '')} ${r.customer_first_name ? '· ' + esc(r.customer_first_name) : r.legacy_customer_name ? '· ' + esc(r.legacy_customer_name) : ''}</div>
                ${r.is_repeat ? '<span class="pill" style="background:#fde68a;color:#78350f"><i class="fas fa-repeat"></i> REPEAT RETURN</span>' : ''}${r.battery_flag ? ' <span class="pill" style="background:#dc2626;color:#fff"><i class="fas fa-fire"></i></span>' : ''}${r.refund_event_status ? ` <span class="pill ${['alert', 'chasing', 'claim_filed'].includes(r.refund_event_status) ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-600'}" title="Amazon refund email on this order"><i class="fas fa-money-bill-transfer"></i> refund ${esc(r.refund_event_status)}</span>` : ''}</td>
              <td class="px-4 py-3 text-xs"><div class="font-medium">${esc(r.sku || '—')}</div><div class="text-slate-500">${r.quantity} phone${r.quantity === 1 ? '' : 's'}${r.imeis ? ` · <span class="font-mono">${esc(r.imeis)}</span>` : ''}</div></td>
              <td class="px-4 py-3 hidden md:table-cell text-xs text-slate-600">${esc(r.reasons ? r.reasons.split(', ').map((x) => lbl('reason', x)).join(', ') : r.amazon_reason || '—')}</td>
              <td class="px-4 py-3">${pill(lbl('status', r.status), STATUS_CLS[r.status] || '')}${r.overdue ? '<div class="text-[10px] text-red-700 font-semibold mt-1"><i class="far fa-clock"></i> overdue</div>' : ''}${r.manager_items ? '<div class="text-[10px] text-violet-700 font-semibold mt-1"><i class="fas fa-user-shield"></i> needs manager</div>' : ''}${r.lock_deadline_at ? `<div class="text-[10px] ${r.lock_overdue ? 'text-red-700' : 'text-amber-700'} mt-1"><i class="fas fa-lock"></i> unlock by ${fmtDate(r.lock_deadline_at)}</div>` : ''}</td>
              <td class="px-4 py-3 hidden lg:table-cell text-xs text-slate-600">${r.days_since_order != null ? `${r.days_since_order}d since order` : ''}${r.days_since_delivery != null ? `<div>${r.days_since_delivery}d since delivery</div>` : ''}</td>
              <td class="px-4 py-3 hidden lg:table-cell text-xs text-slate-600">${r.received_at ? `${fmtDate(r.received_at)}<div class="text-slate-400">${esc(r.received_by_name || 'import')}</div>` : '—'}</td>
              <td class="px-4 py-3 hidden md:table-cell text-xs">${r.outcomes ? r.outcomes.split(', ').map((x) => lbl('outcome', x)).join(', ') : '<span class="text-slate-300">—</span>'}</td>
            </tr>`).join('') : `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-500">${q ? 'No returns match.' : 'Nothing in this view. Returns appear automatically when Amazon authorises one, or press New return.'}</td></tr>`}</tbody></table>
        </div>
      </section>`
    app.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => { view = b.dataset.view; try { localStorage.setItem('riq.returnsView', view) } catch {} ; renderDesk() }))
    app.querySelectorAll('tr[data-ret]').forEach((tr) => (tr.onclick = () => navigate(`/returns/${tr.dataset.ret}`)))
    const qi = document.getElementById('ret-q'); let t = 0; qi.oninput = () => { clearTimeout(t); t = setTimeout(() => { q = qi.value.trim(); renderDesk().then(() => { const n = document.getElementById('ret-q'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length) } }) }, 350) }
    document.getElementById('ret-new').onclick = newReturnModal
    const bf = document.getElementById('ret-backfill'); if (bf) bf.onclick = backfillModal
  }

  async function backfillModal() {
    const m = document.createElement('div'); m.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50'
    m.innerHTML = `<div class="bg-white rounded-xl shadow-xl max-w-2xl w-full p-5 max-h-[90vh] overflow-auto"><p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Dry run — finding return notices with no return yet…</p></div>`
    document.body.appendChild(m)
    let d
    try { ;({ data: d } = await axios.post('/api/returns/backfill', { commit: false, days: 180 })) } catch (e) { m.remove(); return err(e) }
    m.firstElementChild.innerHTML = `<h3 class="font-bold text-lg mb-1"><i class="fas fa-clock-rotate-left mr-2 text-slate-400"></i>Backfill Expected returns — dry run</h3>
      <p class="text-xs text-slate-500 mb-3">${d.candidates} Amazon return-authorisation notice(s) in the last ${d.days} days have no return on their order. Nothing has been created yet. Already refunded/closed notices are skipped.</p>
      ${d.rows.length ? `<div class="overflow-auto max-h-80"><table class="riq text-xs"><thead class="text-slate-500 text-left sticky top-0 bg-white"><tr><th class="py-1 pr-3">Notice</th><th class="py-1 pr-3">Order</th><th class="py-1 pr-3">Case</th><th class="py-1 pr-3">SKU</th><th class="py-1 pr-3">Qty</th><th class="py-1 pr-3">Reason</th><th class="py-1">Notice status</th></tr></thead><tbody>${d.rows.map((r) => `<tr class="border-t border-slate-100"><td class="py-1 pr-3 whitespace-nowrap">${fmtDate(r.notice_date)}</td><td class="py-1 pr-3 font-mono">${esc(r.order_id)}</td><td class="py-1 pr-3">${esc(r.case_ref || '—')}</td><td class="py-1 pr-3">${esc(r.sku || '—')}</td><td class="py-1 pr-3">${r.quantity}</td><td class="py-1 pr-3">${esc(r.reason || '—')}</td><td class="py-1">${esc(r.notice_status)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="text-sm text-emerald-700">Nothing to backfill — every notice already has a return.</p>'}
      <div class="mt-4 flex justify-end gap-2"><button data-cancel class="px-4 py-2 rounded-md border border-slate-300 text-sm">Close</button>${d.rows.length ? `<button data-commit class="px-4 py-2 rounded-md bg-slate-900 text-white text-sm"><i class="fas fa-check mr-1"></i>Create ${d.candidates} Expected return(s)</button>` : ''}</div>`
    m.querySelector('[data-cancel]').onclick = () => m.remove()
    const cb = m.querySelector('[data-commit]'); if (cb) cb.onclick = async () => { cb.disabled = true; try { const { data: r } = await axios.post('/api/returns/backfill', { commit: true, days: 180 }); m.remove(); toast(`${r.created} Expected return(s) created`, 'ok'); h.refreshBadges(); renderDesk() } catch (e) { err(e); cb.disabled = false } }
  }

  // ───────── New return (manual Expected / Received) ─────────
  async function newReturnModal(prefill = {}) {
    let lk = { skus: [], suppliers: [] }
    try { ;({ data: lk } = await axios.get('/api/returns/lookups')) } catch (e) { return err(e) }
    const m = document.createElement('div'); m.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50'
    m.innerHTML = `<div class="bg-white rounded-xl shadow-xl max-w-lg w-full p-5">
      <h3 class="font-bold text-lg mb-3"><i class="fas fa-rotate-left mr-2 text-slate-400"></i>New return</h3>
      <div class="grid grid-cols-2 gap-3 text-sm">
        <label class="col-span-2">Order ID<input data-f="order_id" class="field-input font-mono" placeholder="123-1234567-1234567" value="${esc(prefill.order_id || '')}"></label>
        <label>SKU<select data-f="sku" class="field-input"><option value="">— choose —</option>${lk.skus.filter((s) => s.active).map((s) => `<option value="${esc(s.sku)}" ${prefill.sku === s.sku ? 'selected' : ''}>${esc(s.sku)}${s.model ? ' · ' + esc(s.model) : ''}</option>`).join('')}</select></label>
        <label>Phones in parcel<input data-f="quantity" type="number" min="1" max="10" class="field-input" value="1"></label>
        <label>Order date<input data-f="order_date" type="date" class="field-input"></label>
        <label>Delivery date<input data-f="delivery_date" type="date" class="field-input"></label>
        <label class="col-span-2">Return tracking<input data-f="return_tracking" class="field-input font-mono"></label>
        <label class="col-span-2">IMEI (first phone, optional)<input data-f="imei" class="field-input font-mono" inputmode="numeric" placeholder="15 digits"></label>
        <label class="col-span-2 flex items-center gap-2"><input type="checkbox" data-f="received"> Parcel is already here (mark Received now)</label>
      </div>
      <div class="mt-4 flex justify-end gap-2"><button data-cancel class="px-4 py-2 rounded-md border border-slate-300 text-sm">Cancel</button><button data-save class="px-4 py-2 rounded-md bg-slate-900 text-white text-sm">Create</button></div></div>`
    document.body.appendChild(m)
    m.querySelector('[data-cancel]').onclick = () => m.remove()
    m.querySelector('[data-save]').onclick = async () => {
      const v = (n) => m.querySelector(`[data-f="${n}"]`)
      const body = { order_id: v('order_id').value.trim(), sku: v('sku').value || null, quantity: Number(v('quantity').value) || 1, order_date: v('order_date').value || null, delivery_date: v('delivery_date').value || null, return_tracking: v('return_tracking').value.trim() || null, imei: v('imei').value.trim() || null, received: v('received').checked }
      try { const { data } = await axios.post('/api/returns', body); m.remove(); toast('Return created'); navigate(`/returns/${data.return.id}`) } catch (e) { err(e) }
    }
  }


  // ───────── Return detail ─────────
  async function renderReturn(id) {
    app.innerHTML = `<p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Loading return…</p>`
    let data, lk
    try { ;[{ data }, { data: lk }] = await Promise.all([axios.get(`/api/returns/${id}`), axios.get('/api/returns/lookups')]) } catch (e) { return h.renderError(e) }
    L = data.labels
    const r = data.return
    const st = r.status
    const steps = ['label_needed', 'expected', 'received', 'inspected', 'outcome_agreed', 'closed']
    const stepIdx = steps.indexOf(st)
    const locked = st === 'closed'
    const supplierOpts = (cur) => `<option value="">— choose —</option>` + lk.suppliers.filter((x) => x.active || x.code === cur).map((x) => `<option value="${esc(x.code)}" ${cur === x.code ? 'selected' : ''}>${esc(x.code)}${x.label ? ' · ' + esc(x.label) : ''}</option>`).join('')
    const skuOpts = (cur) => `<option value="">— choose —</option>` + lk.skus.filter((x) => x.active || x.sku === cur).map((x) => `<option value="${esc(x.sku)}" ${cur === x.sku ? 'selected' : ''}>${esc(x.sku)}${x.model ? ' · ' + esc(x.model) : ''}</option>`).join('') + (cur && !lk.skus.some((x) => x.sku === cur) ? `<option value="${esc(cur)}" selected>${esc(cur)} (not in list — review)</option>` : '')

    const itemCard = (it) => {
      const dis = locked ? 'disabled' : ''
      const mgr = it.needs_manager && !it.manager_cleared_at
      return `<section class="bg-white rounded-xl shadow-sm p-4 ${mgr ? 'ring-2 ring-violet-300' : ''}" data-item="${it.id}">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 class="font-semibold"><i class="fas fa-mobile-screen mr-1 text-slate-400"></i>Phone ${it.item_no}${it.imei ? ` <span class="font-mono text-sm text-slate-600 ml-2">${esc(it.imei)}</span>` : ''}</h3>
          <div class="flex flex-wrap gap-1 text-[11px]">
            ${it.imei_matches === 'no' ? pill('IMEI does NOT match dispatched', 'bg-red-100 text-red-800') : it.imei_matches === 'yes' ? pill('IMEI matches', 'bg-emerald-100 text-emerald-800') : ''}
            ${it.same_imei_returns?.length ? pill(`<i class="fas fa-repeat"></i> same IMEI returned before (${it.same_imei_returns.map((x) => '#' + x.return_id).join(', ')})`, 'bg-amber-100 text-amber-900') : ''}
            ${it.frp_lock ? pill(`<i class="fas fa-lock"></i> Activation lock${it.lock_deadline_at ? ' · unlock by ' + fmtDate(it.lock_deadline_at) : ''}`, new Date(it.lock_deadline_at) < new Date() ? 'bg-red-600 text-white' : 'bg-amber-100 text-amber-900') : ''}
            ${mgr ? pill(`<i class="fas fa-user-shield"></i> Needs manager`, 'bg-violet-100 text-violet-800') : it.manager_cleared_at ? pill(`<i class="fas fa-check"></i> Manager OK (${esc(it.manager_cleared_by_name || '')})`, 'bg-emerald-100 text-emerald-800') : ''}
          </div>
        </div>
        ${mgr ? `<div class="mb-3 rounded-md border border-violet-200 bg-violet-50 p-2 text-xs text-violet-900"><i class="fas fa-user-shield mr-1"></i>${esc(it.manager_reason || '')}${isManager ? ` <button data-clear="${it.id}" class="ml-2 px-2 py-0.5 rounded bg-violet-700 text-white">Approve as manager</button>` : ' — ask a manager'}</div>` : ''}
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
          <div class="col-span-2 md:col-span-4 text-[10px] uppercase tracking-wide text-slate-400 border-b border-slate-100 pb-1">Receiving</div>
          <label>IMEI<input data-p="imei" class="field-input font-mono" inputmode="numeric" maxlength="20" value="${esc(it.imei || '')}" ${dis}></label>
          <label>IMEI matches dispatched<select data-p="imei_matches" class="field-input" ${dis}>${['unknown', 'yes', 'no'].map((v) => `<option value="${v}" ${it.imei_matches === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <div class="col-span-2 md:col-span-4 text-[10px] uppercase tracking-wide text-slate-400 border-b border-slate-100 pb-1 mt-1">Inspection</div>
          <label>Reason<select data-p="reason_category" class="field-input" ${dis}>${opt(L.reason, it.reason_category)}</select></label>
          <label>Cable<select data-p="cable" class="field-input" ${dis}>${opt(L.cable, it.cable)}</select></label>
          <label>FRP / iCloud lock<select data-p="frp_lock" class="field-input" ${dis}><option value="" ${it.frp_lock == null ? 'selected' : ''}>— unknown —</option><option value="true" ${it.frp_lock === true ? 'selected' : ''}>Yes — locked</option><option value="false" ${it.frp_lock === false ? 'selected' : ''}>No</option></select></label>
          <label>Battery health %<input data-p="battery_health" type="number" min="0" max="100" class="field-input" value="${it.battery_health ?? ''}" ${dis}></label>
          <label class="col-span-2">Fault found<input data-p="fault_found" class="field-input" value="${esc(it.fault_found || '')}" ${dis}></label>
          <label>Supplier code<select data-p="supplier_code" class="field-input" ${dis}>${supplierOpts(it.supplier_code)}</select></label>
          <label>Photos<div class="field-input bg-slate-50 text-xs flex flex-wrap gap-1 items-center min-h-[2.4rem]">${(it.photos || []).map((p) => `<a href="/api/gmail/attachments/${p.attachment_id}" target="_blank" class="attachment-chip"><i class="fas fa-image"></i>${esc(p.filename || 'photo')}</a>`).join('')}${locked ? '' : `<button data-photo="${it.id}" class="text-sky-700 underline">+ link customer photo</button>`}</div></label>
          <div class="col-span-2 md:col-span-4 text-[10px] uppercase tracking-wide text-slate-400 border-b border-slate-100 pb-1 mt-1">Outcome</div>
          <label>Outcome<select data-p="outcome" class="field-input" ${dis}>${opt(L.outcome, it.outcome)}</select></label>
          <label>Refund amount £<input data-p="refund_amount" type="number" step="0.01" min="0" class="field-input" value="${it.refund_amount ?? ''}" ${dis}></label>
          <label>Replacement IMEI<input data-p="replacement_imei" class="field-input font-mono" inputmode="numeric" value="${esc(it.replacement_imei || '')}" ${dis}></label>
          <label>Replacement sent<input data-p="replacement_sent_on" type="date" class="field-input" value="${ymd(it.replacement_sent_on)}" ${dis}></label>
          <label>Repair completed<input data-p="repair_completed_on" type="date" class="field-input" value="${ymd(it.repair_completed_on)}" ${dis}></label>
          <label>CMS refund ticket<input data-p="cms_ticket" class="field-input font-mono" value="${esc(it.cms_ticket || '')}" ${dis}></label>
          <label>Compensation / invoice no.<input data-p="compensation_ref" class="field-input font-mono" value="${esc(it.compensation_ref || '')}" ${dis}></label>
          <label>Returned phone goes to<select data-p="stock_disposition" class="field-input" ${dis}>${opt(L.disposition, it.stock_disposition)}</select></label>
          <label class="col-span-2 md:col-span-4">Notes (this phone)<textarea data-p="notes" rows="2" class="field-input text-xs" ${dis}>${esc(it.notes || '')}</textarea></label>
        </div>
        <div class="mt-2 text-[10px] text-slate-400 flex flex-wrap gap-x-4">${it.inspected_at ? `<span>Inspected ${fmtDateTime(it.inspected_at)} by ${esc(it.inspected_by_name || '—')}</span>` : ''}${it.outcome_at ? `<span>Outcome ${fmtDateTime(it.outcome_at)} by ${esc(it.outcome_by_name || '—')}</span>` : ''}<span data-saved="${it.id}" class="text-emerald-700 opacity-0 transition-opacity">saved</span></div>
      </section>`
    }

    app.innerHTML = `
      <section id="return-screen">
        <a href="/returns" data-link class="text-sm text-slate-500 hover:text-slate-800"><i class="fas fa-arrow-left mr-1"></i>All returns</a>
        <header class="mt-2 mb-4 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div class="font-mono text-xs text-slate-500">Return #${r.id}${r.case_ref ? ` · <a href="/cases/${r.case_id}" data-link class="text-sky-700 hover:underline">${esc(r.case_ref)} — open conversation</a>` : ''}</div>
            <h1 class="text-2xl font-bold font-mono">${esc(r.order_id)}</h1>
            <div class="mt-1 flex flex-wrap items-center gap-2 text-sm">${pill(lbl('status', st), STATUS_CLS[st])}
              ${r.overdue ? pill('<i class="far fa-clock"></i> OVERDUE — no outcome after 2 working days', 'bg-red-600 text-white') : ''}
              ${r.is_repeat ? pill(`<i class="fas fa-repeat"></i> REPEAT RETURN${r.repeat_reason ? ' (same ' + r.repeat_reason + ')' : ''}`, 'bg-amber-200 text-amber-900') : ''}
              ${r.battery_flag ? pill('<i class="fas fa-fire"></i> BATTERY / HEAT', 'bg-red-600 text-white') : ''}
              ${r.review_flags?.length ? pill(`<i class="fas fa-flag"></i> ${r.review_flags.length} import item(s) to review`, 'bg-orange-100 text-orange-800') : ''}
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 text-sm">
            ${st === 'expected' || st === 'label_needed' ? `<button id="ret-receive" class="px-4 py-2 rounded-md bg-sky-600 text-white font-medium"><i class="fas fa-box-open mr-1"></i>Received</button>` : ''}
            ${['received', 'inspected', 'outcome_agreed'].includes(st) ? `<button id="ret-close" class="px-4 py-2 rounded-md bg-emerald-700 text-white font-medium" ${r.items_without_outcome || r.manager_items ? 'disabled title="Every phone needs an outcome and any manager flags cleared first"' : ''}><i class="fas fa-check mr-1"></i>Close return</button>` : ''}
            ${st === 'closed' ? `<button id="ret-reopen" class="px-3 py-2 rounded-md border border-slate-300">Reopen</button>` : ''}
            ${isManager ? (r.archived_at ? `<button id="ret-archive" data-un="1" class="px-3 py-2 rounded-md border border-slate-300 text-sm" title="Bring this return back into the lists"><i class="fas fa-box-open mr-1"></i>Unarchive</button>` : `<button id="ret-archive" class="px-3 py-2 rounded-md text-slate-600 hover:bg-slate-100" title="Archive (keeps phones, photos and history; hides from lists). Returns are never deleted."><i class="fas fa-box-archive"></i></button>`) : ''}
          </div>
        </header>
        <ol class="flex flex-wrap gap-1 mb-5 text-xs">${steps.map((s, i) => `<li class="flex items-center gap-1 px-2.5 py-1 rounded-full ${i < stepIdx ? 'bg-emerald-100 text-emerald-800' : i === stepIdx ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-400'}">${i < stepIdx ? '<i class="fas fa-check"></i>' : `<span class="font-bold">${i + 1}</span>`} ${lbl('status', s)}</li>`).join('<li class="text-slate-300 self-center">›</li>')}</ol>

        <div class="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div class="xl:col-span-2 space-y-4">
            ${r.items.map(itemCard).join('')}
            ${locked ? '' : `<button id="ret-add-item" class="text-sm text-sky-700 underline"><i class="fas fa-plus mr-1"></i>Add another phone to this parcel</button>`}
            <section class="bg-white rounded-xl shadow-sm p-4">
              <h3 class="font-semibold mb-2"><i class="fas fa-note-sticky mr-1 text-slate-400"></i>Notes (whole return)</h3>
              <textarea id="ret-notes" rows="3" class="field-input text-sm" ${locked ? 'disabled' : ''}>${esc(r.notes || '')}</textarea>
              ${r.review_flags?.length ? `<div class="mt-2 rounded-md border border-orange-200 bg-orange-50 p-2 text-xs text-orange-900"><div class="font-semibold mb-1"><i class="fas fa-flag mr-1"></i>From the sheet import — please check:</div><ul class="list-disc pl-4">${r.review_flags.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
            </section>
          </div>
          <aside class="space-y-4">
            <section class="bg-white rounded-xl shadow-sm p-4 text-sm">
              <h3 class="font-semibold mb-2"><i class="fab fa-amazon mr-1 text-slate-400"></i>Order</h3>
              <dl class="grid grid-cols-3 gap-y-1.5 text-xs">
                <dt class="text-slate-500">Marketplace</dt><dd class="col-span-2">${esc(r.marketplace || '—')}</dd>
                <dt class="text-slate-500">SKU</dt><dd class="col-span-2"><select id="ret-sku" class="field-input py-1 text-xs mt-0" ${locked ? 'disabled' : ''}>${skuOpts(r.sku)}</select></dd>
                <dt class="text-slate-500">ASIN</dt><dd class="col-span-2 font-mono">${esc(r.asin || '—')}</dd>
                <dt class="text-slate-500">Quantity</dt><dd class="col-span-2">${r.quantity}</dd>
                <dt class="text-slate-500">Order date</dt><dd class="col-span-2"><input id="ret-order-date" type="date" class="field-input py-1 text-xs mt-0" value="${ymd(r.order_date)}" ${locked ? 'disabled' : ''}>${r.days_since_order != null ? `<span class="text-slate-400 ml-1">${r.days_since_order}d ago</span>` : ''}</dd>
                <dt class="text-slate-500">Delivered</dt><dd class="col-span-2"><input id="ret-delivery-date" type="date" class="field-input py-1 text-xs mt-0" value="${ymd(r.delivery_date)}" ${locked ? 'disabled' : ''}>${r.days_since_delivery != null ? `<span class="text-slate-400 ml-1">${r.days_since_delivery}d ago (warranty clock)</span>` : ''}</dd>
                <dt class="text-slate-500">Amazon reason</dt><dd class="col-span-2">${esc(r.amazon_reason || '—')}</dd>
                ${r.customer_comment ? `<dt class="text-slate-500">Customer said</dt><dd class="col-span-2 italic">“${esc(r.customer_comment)}”</dd>` : ''}
                <dt class="text-slate-500">Outbound tracking</dt><dd class="col-span-2 font-mono">${esc(r.outbound_tracking || '—')}</dd>
                <dt class="text-slate-500">Return tracking</dt><dd class="col-span-2"><input id="ret-tracking" class="field-input py-1 text-xs mt-0 font-mono" value="${esc(r.return_tracking || '')}" ${locked ? 'disabled' : ''}></dd>
                ${r.tracking_status || r.delivered_at ? `<dt class="text-slate-500">Tracking status</dt><dd class="col-span-2 text-xs">${r.delivered_at ? `<span class="text-emerald-700 font-medium">Delivered to us ${fmtDateTime(r.delivered_at)}</span>` : esc(r.tracking_status)}${!r.delivered_at && r.tracking_event_at ? ` <span class="text-slate-500">(${fmtDateTime(r.tracking_event_at)})</span>` : ''}${r.tracking_stale_at ? ' <span class="text-red-700">· no update for 30 days: raise a carrier claim</span>' : ''}</dd>` : ''}
                <dt class="text-slate-500">Received</dt><dd class="col-span-2">${r.received_at ? `${fmtDateTime(r.received_at)}<br><span class="text-slate-400">by ${esc(r.received_by_name || 'import')}</span>` : '—'}</dd>
                ${r.closed_at ? `<dt class="text-slate-500">Closed</dt><dd class="col-span-2">${fmtDateTime(r.closed_at)} by ${esc(r.closed_by_name || '—')}</dd>` : ''}
                ${r.legacy_customer_name ? `<dt class="text-slate-500">Customer (sheet)</dt><dd class="col-span-2">${esc(r.legacy_customer_name)}</dd>` : ''}
              </dl>
            </section>
            ${r.refund_events?.length ? `<section class="bg-white rounded-xl shadow-sm p-4 text-sm">
              <h3 class="font-semibold mb-2"><i class="fas fa-money-bill-transfer mr-1 text-slate-400"></i>Amazon refund email${r.refund_events.length > 1 ? 's' : ''}</h3>
              ${r.refund_events.map((e) => `<div class="text-xs border-t border-slate-100 pt-2 mt-2 first:border-0 first:pt-0 first:mt-0"><div><strong>${esc(e.currency)} ${Number(e.amount).toFixed(2)}</strong> · ${esc(e.refund_reason || '—')}${e.is_partial ? ' · <span class="text-amber-700 font-semibold">PARTIAL</span>' : ''}</div><div class="text-slate-500">${fmtDate(e.received_at)} · ${esc(e.spc_ref || '')}</div><div class="mt-1">${pill(esc(e.status), ['alert', 'chasing', 'claim_filed'].includes(e.status) ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-700')} <a href="/returns/refunds" data-link class="text-sky-700 underline ml-1">refund check</a></div></div>`).join('')}
            </section>` : ''}
            ${r.related?.length ? `<section class="bg-white rounded-xl shadow-sm p-4 text-sm">
              <h3 class="font-semibold mb-2 text-amber-800"><i class="fas fa-repeat mr-1"></i>Other returns on this order / IMEI</h3>
              ${r.related.map((x) => `<a href="/returns/${x.id}" data-link class="block text-xs py-1 border-t border-slate-100 first:border-0 hover:text-sky-700">#${x.id} · ${lbl('status', x.status)} · ${x.received_at ? 'received ' + fmtDate(x.received_at) : 'created ' + fmtDate(x.created_at)}</a>`).join('')}
            </section>` : ''}
          </aside>
        </div>
      </section>`

    // wiring
    const reload = () => renderReturn(id)
    document.getElementById('ret-receive')?.addEventListener('click', () => receiveModal(r, reload))
    document.getElementById('ret-close')?.addEventListener('click', async () => { if (!confirm('Close this return? Refund issued / replacement or repair dispatched.')) return; try { await axios.patch(`/api/returns/${id}`, { status: 'closed' }); toast('Return closed'); h.refreshBadges(); reload() } catch (e) { err(e) } })
    document.getElementById('ret-reopen')?.addEventListener('click', async () => { try { await axios.patch(`/api/returns/${id}`, { status: 'outcome_agreed' }); toast('Reopened'); reload() } catch (e) { err(e) } })
    document.getElementById('ret-archive')?.addEventListener('click', async (e) => { const un = e.currentTarget.dataset.un === '1'; if (!un && !confirm('Archive this return? Nothing is deleted — it is hidden from the lists and counts and can be unarchived.')) return; try { await axios.post(`/api/returns/${id}/${un ? 'unarchive' : 'archive'}`); toast(un ? 'Return restored' : 'Return archived'); h.refreshBadges(); un ? reload() : navigate('/returns') } catch (e) { err(e) } })
    document.getElementById('ret-add-item')?.addEventListener('click', async () => { try { await axios.post(`/api/returns/${id}/items`); reload() } catch (e) { err(e) } })
    const patchReturn = async (body) => { try { await axios.patch(`/api/returns/${id}`, body); toast('Saved') } catch (e) { err(e); reload() } }
    document.getElementById('ret-notes')?.addEventListener('change', (e) => patchReturn({ notes: e.target.value }))
    document.getElementById('ret-tracking')?.addEventListener('change', (e) => patchReturn({ return_tracking: e.target.value }))
    document.getElementById('ret-sku')?.addEventListener('change', (e) => patchReturn({ sku: e.target.value }))
    document.getElementById('ret-order-date')?.addEventListener('change', (e) => patchReturn({ order_date: e.target.value }).then(reload))
    document.getElementById('ret-delivery-date')?.addEventListener('change', (e) => patchReturn({ delivery_date: e.target.value }).then(reload))
    app.querySelectorAll('[data-item] [data-p]').forEach((el) => {
      el.addEventListener('change', async () => {
        const itemId = el.closest('[data-item]').dataset.item
        try {
          const { data: res } = await axios.patch(`/api/returns/items/${itemId}`, { [el.dataset.p]: el.value })
          const sv = app.querySelector(`[data-saved="${itemId}"]`); if (sv) { sv.style.opacity = 1; setTimeout(() => (sv.style.opacity = 0), 1200) }
          const rule = res.rule || {}
          if (rule.managerReasons?.length) toast(`<i class="fas fa-user-shield mr-1"></i>${esc(rule.managerReasons.join(' · '))}`, 'err', true)
          else if (rule.flags?.length) toast(rule.flags.join(' · '))
          // status / flags may have moved → re-render
          if (['reason_category', 'cable', 'frp_lock', 'outcome', 'refund_amount', 'imei', 'fault_found', 'notes'].includes(el.dataset.p) || res.return.status !== st) reload()
        } catch (e) { const f = e.response?.data?.fields; toast(f ? Object.entries(f).map(([k, v]) => `${k}: ${v}`).join('; ') : e.response?.data?.error || e.message, 'err'); el.classList.add('border-red-500') }
      })
    })
    app.querySelectorAll('[data-clear]').forEach((b) => (b.onclick = async () => { try { await axios.post(`/api/returns/items/${b.dataset.clear}/manager-clear`); toast('Approved'); reload() } catch (e) { err(e) } }))
    app.querySelectorAll('[data-photo]').forEach((b) => (b.onclick = () => photoPicker(r, Number(b.dataset.photo), reload)))
  }

  function receiveModal(r, done) {
    const m = document.createElement('div'); m.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50'
    const n = r.items.length
    m.innerHTML = `<div class="bg-white rounded-xl shadow-xl max-w-lg w-full p-5">
      <h3 class="font-bold text-lg mb-1"><i class="fas fa-box-open mr-2 text-sky-600"></i>Parcel received</h3>
      <p class="text-xs text-slate-500 mb-3">Date and your name are recorded automatically. IMEIs are checked (15 digits + check digit) — a typo is refused rather than stored.</p>
      <label class="text-sm">Return tracking<input data-f="tracking" class="field-input font-mono" value="${esc(r.return_tracking || '')}"></label>
      <div class="mt-3 space-y-2">${Array.from({ length: n }, (_, i) => `<div class="grid grid-cols-5 gap-2 text-sm"><label class="col-span-3">IMEI phone ${i + 1}<input data-imei="${i}" class="field-input font-mono" inputmode="numeric" placeholder="15 digits" value="${esc(r.items[i]?.imei || '')}"></label><label class="col-span-2">Matches dispatched?<select data-match="${i}" class="field-input"><option value="unknown">unknown</option><option value="yes">yes</option><option value="no">no</option></select></label></div>`).join('')}</div>
      <div class="mt-4 flex justify-end gap-2"><button data-cancel class="px-4 py-2 rounded-md border border-slate-300 text-sm">Cancel</button><button data-save class="px-4 py-2 rounded-md bg-sky-600 text-white text-sm font-medium"><i class="fas fa-check mr-1"></i>Mark received</button></div></div>`
    document.body.appendChild(m)
    m.querySelector('[data-cancel]').onclick = () => m.remove()
    m.querySelector('[data-save]').onclick = async () => {
      const imeis = Array.from({ length: n }, (_, i) => m.querySelector(`[data-imei="${i}"]`).value.trim() || null)
      const imei_matches = Array.from({ length: n }, (_, i) => m.querySelector(`[data-match="${i}"]`).value)
      try { const { data } = await axios.post(`/api/returns/${r.id}/receive`, { return_tracking: m.querySelector('[data-f="tracking"]').value.trim() || null, imeis, imei_matches }); m.remove(); toast(data.flags?.length ? data.flags.join(' · ') : 'Marked received'); h.refreshBadges(); done() } catch (e) { err(e) }
    }
  }

  async function photoPicker(r, itemId, done) {
    if (!r.case_id) return toast('No case linked — photos come from the customer conversation', 'err')
    let atts = []
    try { const { data } = await axios.get(`/api/cases/${r.case_id}`); atts = (data.attachments || []).filter((a) => /^image\//i.test(a.mime_type)) } catch (e) { return err(e) }
    if (!atts.length) return toast('No customer photos on this case yet', 'err')
    const m = document.createElement('div'); m.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50'
    m.innerHTML = `<div class="bg-white rounded-xl shadow-xl max-w-2xl w-full p-5"><h3 class="font-bold mb-3">Link a customer photo to phone</h3><div class="flex flex-wrap gap-2">${atts.map((a) => `<button data-a="${a.id}" class="block border border-slate-200 rounded-md p-1 hover:border-sky-500"><img src="/api/gmail/attachments/${a.id}" class="h-28 w-36 object-cover rounded"><div class="text-[10px] text-slate-500 mt-1 max-w-[9rem] truncate">${esc(a.filename)}</div></button>`).join('')}</div><div class="mt-3 text-right"><button data-cancel class="px-4 py-2 rounded-md border border-slate-300 text-sm">Cancel</button></div></div>`
    document.body.appendChild(m)
    m.querySelector('[data-cancel]').onclick = () => m.remove()
    m.querySelectorAll('[data-a]').forEach((b) => (b.onclick = async () => { try { await axios.post(`/api/returns/items/${itemId}/photos`, { attachment_id: Number(b.dataset.a) }); m.remove(); done() } catch (e) { err(e) } }))
  }

  // ───────── Amazon notices tab (existing return_request tracker with the sub-tabs on top) ─────────
  async function renderNotices() {
    await h.renderTracker('return')
    const sec = app.querySelector('section'); if (!sec) return
    const c = await counts()
    sec.insertAdjacentHTML('afterbegin', tabs('notices', c))
  }

  // ───────── Refunds without return ─────────
  const RSTATUS_CLS = { open: 'bg-slate-100 text-slate-600', ok: 'bg-emerald-100 text-emerald-800', alert: 'bg-red-100 text-red-800', chasing: 'bg-amber-100 text-amber-800', claim_filed: 'bg-violet-100 text-violet-800', recovered: 'bg-emerald-100 text-emerald-800', written_off: 'bg-slate-200 text-slate-700' }
  const RVIEWS = [['alerts', 'Open alerts'], ['transit', 'Return in transit'], ['unchecked', 'Not checked yet'], ['ok', 'OK'], ['closed', 'Recovered / written off'], ['all', 'All']]
  let rview = 'alerts'
  async function renderRefunds() {
    app.innerHTML = `<p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Loading refunds…</p>`
    let data, c
    try { ;[{ data }, c] = await Promise.all([axios.get('/api/refunds', { params: { view: rview } }), counts()]) } catch (e) { return h.renderError(e) }
    const RL = data.result_labels || {}, SL = data.status_labels || {}
    const lr = data.last_run, bc = data.backcheck
    const runLine = lr ? `Last check ${fmtDateTime(lr.started_at)} — ${esc(lr.status)}${lr.summary ? ` · ${esc(summarise(lr.summary))}` : ''}` : 'No daily check has run yet (07:00 UK every day).'
    const bcLine = bc ? (bc.done ? `90-day back-check complete (started ${esc(bc.started || '')}).` : `90-day back-check in progress: ${bc.offset ?? 0} of 90 days covered (15-day windows, one per daily run; paused on Gmail rate limits).`) : 'Back-check over the last 90 days has not started yet — it runs with the first daily check.'
    app.innerHTML = `
      <section id="refunds-desk">
        <div class="flex flex-wrap items-end justify-between gap-4 mb-2">
          <div><h1 class="text-2xl font-bold"><i class="fas fa-money-bill-transfer mr-2 text-slate-400"></i>Refunds without return</h1><p class="text-sm text-slate-500">Amazon "Refund Initiated" emails (${esc(data.mailbox)}) checked daily at 07:00 UK against dispatch and received returns. Alerts clear automatically once the phone is marked Received. Nothing here is sent to customers, Amazon or OpenAI.</p></div>
          ${isManager ? `<div class="flex flex-wrap gap-2"><button id="rf-check" class="px-3 py-1.5 rounded-md bg-slate-900 text-white text-sm"><i class="fas fa-play mr-1"></i>Run check now</button><button id="rf-back" class="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-sm" title="Fetch the next 15-day window of past refund emails"><i class="fas fa-clock-rotate-left mr-1"></i>Back-check step</button><button id="rf-reparse" class="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-sm" title="Re-read every refund email from Gmail with the current parser and update the same rows (no duplicates), then re-check"><i class="fas fa-wand-magic-sparkles mr-1"></i>Re-parse all</button></div>` : ''}
        </div>
        ${tabs('refunds', c)}
        <div class="bg-white rounded-xl shadow-sm p-3 mb-4 text-xs text-slate-600 flex flex-wrap gap-x-6 gap-y-1"><span><i class="fas fa-rotate mr-1 text-slate-400"></i>${runLine}</span><span><i class="fas fa-history mr-1 text-slate-400"></i>${bcLine}</span></div>
        <div class="flex flex-wrap gap-1 text-sm mb-3 items-center">${RVIEWS.map(([v, l]) => { const n = data.counts ? data.counts[v] : null; return `<button data-rview="${v}" class="px-3 py-1.5 rounded-md ${rview === v ? 'bg-slate-900 text-white' : 'bg-white border border-slate-300 hover:bg-slate-50'}">${l}${n != null ? ` <span class="ml-1 px-1.5 rounded-full text-[10px] font-bold ${rview === v ? 'bg-white/20' : v === 'alerts' && n ? 'bg-red-600 text-white' : v === 'transit' && n ? 'bg-sky-100 text-sky-800' : 'bg-slate-200 text-slate-700'}">${n}</span>` : ''}</button>` }).join('')}<span class="ml-auto text-xs text-slate-500" title="The sidebar badge and the Open alerts count are the same number from the same query (status alert / chasing / claim filed)">${data.refunds.length} row(s) shown</span></div>
        <div class="bg-white rounded-xl shadow-sm overflow-hidden">
          <table class="riq"><thead class="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr>
            <th class="px-4 py-3">Order</th><th class="px-4 py-3">Refund</th><th class="px-4 py-3 hidden md:table-cell">Reason</th><th class="px-4 py-3">Check result</th><th class="px-4 py-3 hidden lg:table-cell">Days</th><th class="px-4 py-3">Status</th><th class="px-4 py-3 hidden lg:table-cell">Notes</th>
          </tr></thead><tbody>${data.refunds.length ? data.refunds.map((r) => {
            const isAlert = ['alert', 'chasing', 'claim_filed'].includes(r.status)
            const items = Array.isArray(r.refund_items) ? r.refund_items : []
            return `<tr class="border-b border-slate-100 ${isAlert ? 'bg-red-50/60' : ''}" data-rf="${r.id}">
              <td class="px-4 py-3 align-top"><div class="font-mono text-xs text-sky-700">${esc(r.order_id)}</div><div class="text-xs text-slate-500">${esc(r.sku || items[0]?.sku || '—')}${r.is_partial ? ' · <span class="font-semibold text-amber-700">partial</span>' : ''}${r.needs_manager ? ' · <span class="font-semibold text-violet-700">manager</span>' : ''}</div>
                ${r.refunds_on_order > 1 ? `<div class="text-[11px] font-semibold text-red-800 mt-0.5"><i class="fas fa-layer-group"></i> Multiple refunds on this order: ${r.refunds_on_order} · £${Number(r.refunds_on_order_total).toFixed(2)} total</div>` : ''}
                <div class="text-xs mt-1 flex flex-wrap gap-2">${r.case_id ? `<a href="/cases/${r.case_id}" data-link class="text-sky-700 hover:underline"><i class="fas fa-folder-open"></i> ${esc(r.case_ref || 'case')}</a>` : '<span class="text-slate-400">no case</span>'}${r.return_id || r.order_return_id ? `<a href="/returns/${r.return_id || r.order_return_id}" data-link class="text-sky-700 hover:underline"><i class="fas fa-box"></i> return ${lbl('status', r.return_status || r.order_return_status)}</a>` : `<button data-newret="${r.id}" class="text-slate-500 hover:text-slate-800"><i class="fas fa-plus"></i> return</button>`}${r.carrier_case_id ? `<a href="/carriers/${r.carrier_case_id}" data-link class="text-amber-800 hover:underline" title="Lost-parcel case on the Carrier desk"><i class="fas fa-truck-fast"></i> carrier ${esc(r.carrier_case_status || '')}</a>` : ''}<button data-src="${r.id}" class="text-slate-500 hover:text-slate-800" title="Show the Gmail message this came from and what the parser read"><i class="fas fa-envelope-open-text"></i> source</button></div></td>
              <td class="px-4 py-3 align-top text-xs"><div class="font-semibold">${r.currency === 'GBP' || !r.currency ? '£' : esc(r.currency) + ' '}${Number(r.amount ?? 0).toFixed(2)}</div><div class="text-slate-500">${fmtDate(r.received_at)}</div>${r.spc_ref ? `<div class="font-mono text-[10px] text-slate-400">${esc(r.spc_ref)}</div>` : ''}</td>
              <td class="px-4 py-3 align-top hidden md:table-cell text-xs">${esc(r.refund_reason || '—')}</td>
              <td class="px-4 py-3 align-top text-xs ${r.reconcile_result === 'transit_return_pending' ? 'text-sky-800' : /^partial_|goodwill_full/.test(r.reconcile_result || '') ? 'text-amber-800 font-medium' : isAlert ? 'text-red-800 font-medium' : 'text-slate-600'}">${r.reconcile_result ? esc(RL[r.reconcile_result] || r.reconcile_result) : '<span class="text-slate-400">not checked yet</span>'}${r.return_tracking || r.outbound_tracking ? `<div class="font-mono text-[10px] text-slate-500 mt-1">${r.return_tracking ? 'return ' + esc(r.return_tracking) : 'out ' + esc(r.outbound_tracking)}</div>` : ''}</td>
              <td class="px-4 py-3 align-top hidden lg:table-cell text-xs ${isAlert && r.days_outstanding > 7 ? 'text-red-700 font-semibold' : 'text-slate-600'}">${r.days_outstanding}d</td>
              <td class="px-4 py-3 align-top text-xs">${isAlert ? `<select data-rstatus class="field-input text-xs py-1 mt-0 min-w-[9rem]">${['alert', 'chasing', 'recovered', 'claim_filed', 'written_off'].map((s) => `<option value="${s}" ${r.status === s ? 'selected' : ''} ${!isManager && ['claim_filed', 'written_off'].includes(s) ? 'disabled' : ''}>${esc(SL[s] || s)}${!isManager && ['claim_filed', 'written_off'].includes(s) ? ' (manager)' : ''}</option>`).join('')}</select>` : pill(esc(SL[r.status] || r.status), RSTATUS_CLS[r.status] || '')}${r.alert_updated_by_name ? `<div class="text-[10px] text-slate-400 mt-1">${esc(r.alert_updated_by_name)} · ${fmtDate(r.alert_updated_at)}</div>` : ''}</td>
              <td class="px-4 py-3 align-top hidden lg:table-cell"><textarea data-rnotes rows="2" class="field-input text-xs mt-0 w-full min-w-[12rem]" placeholder="Notes (saved on blur)">${esc(r.alert_notes || '')}</textarea></td>
            </tr>`
          }).join('') : `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-500">${rview === 'alerts' ? 'No open alerts — every refund Amazon has initiated matches a received return or an undispatched order.' : 'Nothing in this view.'}</td></tr>`}</tbody></table>
        </div>
      </section>`
    app.querySelectorAll('[data-rview]').forEach((b) => (b.onclick = () => { rview = b.dataset.rview; renderRefunds() }))
    const save = async (tr, body) => { try { await axios.patch(`/api/refunds/${tr.dataset.rf}`, body); toast('Saved'); h.refreshBadges(); if (body.status) renderRefunds() } catch (e) { err(e); renderRefunds() } }
    app.querySelectorAll('[data-rstatus]').forEach((s) => (s.onchange = () => save(s.closest('tr'), { status: s.value })))
    app.querySelectorAll('[data-rnotes]').forEach((t) => { const orig = t.value; t.onblur = () => { if (t.value !== orig) save(t.closest('tr'), { notes: t.value }) } })
    app.querySelectorAll('[data-src]').forEach((b) => (b.onclick = () => sourceModal(b.dataset.src)))
    app.querySelectorAll('[data-newret]').forEach((b) => (b.onclick = () => { const r = data.refunds.find((x) => String(x.id) === b.dataset.newret); newReturnModal({ order_id: r.order_id, sku: r.sku, case_id: r.case_id }) }))
    const busy = (btn, fn) => async () => { btn.disabled = true; const old = btn.innerHTML; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Working…'; try { await fn() } catch (e) { err(e) } finally { btn.disabled = false; btn.innerHTML = old; renderRefunds() } }
    const ck = document.getElementById('rf-check'); if (ck) ck.onclick = busy(ck, async () => { const { data: d } = await axios.post('/api/refunds/check'); toast(summarise(d.summary || d), 'ok') })
    const rp = document.getElementById('rf-reparse'); if (rp) rp.onclick = busy(rp, async () => { if (!confirm('Re-read every refund email from Gmail and update the existing rows? Nothing is duplicated; alerts you have moved (chasing / claim / recovered / written off) keep their status.')) return; const { data: d } = await axios.post('/api/refunds/reparse', {}, { timeout: 180000 }); toast(`Re-parsed ${d.total}: ${d.updated} corrected, ${d.unchanged} unchanged${d.rejected?.length ? `, <strong>${d.rejected.length} left untouched</strong> (parser result failed sanity checks — open "source" on: ${d.rejected.slice(0, 5).map((x) => esc(x.order_id)).join(', ')})` : ''}${d.not_found ? `, ${d.not_found} email(s) no longer in Gmail` : ''}${d.errors?.length ? `, ${d.errors.length} error(s)` : ''} · re-check: ${d.reconcile.alerts} alert(s), ${d.reconcile.ok} OK`, d.rejected?.length ? 'err' : 'ok', true) })
    const bk = document.getElementById('rf-back'); if (bk) bk.onclick = busy(bk, async () => { const { data: d } = await axios.post('/api/refunds/backcheck', {}); toast(d.note ? d.note : `Window ${esc(d.window || '')}: ${d.messagesNew ?? 0} new, ${d.dup ?? 0} already known${d.rateLimited ? ' · Gmail rate-limited, will resume' : ''}${d.done ? ' · back-check complete' : ''}`, 'ok') })
  }
  async function sourceModal(id) {
    const m = document.createElement('div'); m.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50'
    m.innerHTML = `<div class="bg-white rounded-xl shadow-xl max-w-3xl w-full p-5 max-h-[90vh] overflow-auto"><p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Fetching the Gmail message…</p></div>`
    document.body.appendChild(m); m.onclick = (e) => { if (e.target === m) m.remove() }
    let d
    try { ;({ data: d } = await axios.get(`/api/refunds/${id}/source`, { timeout: 60000 })) } catch (e) { m.remove(); return err(e) }
    const kv = (o) => Object.entries(o || {}).map(([k, v]) => `<div class="flex gap-2 py-0.5 border-b border-slate-100"><span class="w-28 shrink-0 text-slate-500">${esc(k)}</span><span class="font-mono break-all">${esc(typeof v === 'object' ? JSON.stringify(v) : String(v ?? '—'))}</span></div>`).join('')
    const msg = d.message
    m.firstElementChild.innerHTML = `<div class="flex items-start justify-between gap-3 mb-3"><h3 class="font-bold text-lg"><i class="fas fa-envelope-open-text mr-2 text-slate-400"></i>Source of refund event #${id}</h3><button data-x class="text-slate-500 hover:text-slate-800"><i class="fas fa-xmark text-lg"></i></button></div>
      ${msg ? `<div class="rounded-lg border ${d.warnings?.length ? 'border-amber-300 bg-amber-50' : d.mismatch ? 'border-sky-300 bg-sky-50' : 'border-emerald-200 bg-emerald-50'} p-3 text-sm mb-3">
          <div class="font-semibold ${d.warnings?.length ? 'text-amber-900' : d.mismatch ? 'text-sky-900' : 'text-emerald-800'}"><i class="fas ${d.warnings?.length ? 'fa-triangle-exclamation' : d.mismatch ? 'fa-wand-magic-sparkles' : 'fa-circle-check'} mr-1"></i>${d.warnings?.length ? 'Parser result does not make sense — do not re-parse until this is fixed' : d.mismatch ? 'Current parser reads this email differently from what is stored — Re-parse all will correct it' : 'Parser result is consistent and matches what is stored'}</div>
          ${d.warnings?.length ? `<ul class="text-xs text-amber-900 mt-1 list-disc ml-5">${d.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
          ${!d.warnings?.length && d.stored_warnings?.length ? `<div class="text-xs text-slate-700 mt-1">Stored row has problems (${d.stored_warnings.length}): ${d.stored_warnings.slice(0, 4).map(esc).join('; ')}${d.stored_warnings.length > 4 ? '…' : ''}</div>` : ''}
          <div class="text-xs text-slate-600 mt-1">Found in <strong>${esc(d.found_in)}</strong>${d.tried.length ? ` (not in: ${d.tried.map((t) => esc(t.mailbox)).join(', ')})` : ''}</div></div>
        <h4 class="font-semibold text-sm mt-2 mb-1">Gmail message</h4><div class="text-xs">${kv({ subject: msg.subject, from: msg.from, to: msg.to, date: msg.date, received: fmtDateTime(msg.internal_date), labels: msg.labels.join(', ') })}</div>
        <a href="${esc(msg.web_link)}" target="_blank" rel="noopener" class="inline-block mt-1 text-xs text-sky-700 hover:underline"><i class="fas fa-arrow-up-right-from-square mr-1"></i>Open in Gmail (${esc(d.found_in)})</a>
        <div class="grid md:grid-cols-2 gap-3 mt-3 text-xs"><div><h4 class="font-semibold text-sm mb-1">Stored (at ingest)</h4>${kv(d.stored.parsed)}</div><div><h4 class="font-semibold text-sm mb-1">Re-parsed now</h4>${kv(d.reparsed)}</div></div>
        <details class="mt-3"><summary class="cursor-pointer text-sm font-medium">Email text as the parser saw it</summary><pre class="mt-2 text-[11px] whitespace-pre-wrap bg-slate-50 rounded p-2 max-h-72 overflow-auto">${esc(msg.body_excerpt)}</pre></details>`
      : `<div class="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm mb-3"><div class="font-semibold text-amber-900"><i class="fas fa-triangle-exclamation mr-1"></i>Message not fetchable from any connected mailbox</div><p class="text-xs text-amber-900 mt-1">${esc(d.note)}</p><ul class="text-xs mt-1">${d.tried.map((t) => `<li><strong>${esc(t.mailbox)}</strong>: ${esc(t.result)}</li>`).join('')}</ul></div>`}
      <h4 class="font-semibold text-sm mt-3 mb-1">Event record</h4><div class="text-xs">${kv({ gmail_message_id: d.stored.gmail_message_id, gmail_thread_id: d.stored.gmail_thread_id, stored_from_mailbox: d.stored.mailbox ? `${d.stored.mailbox} (${d.stored.mailbox_label || ''})` : 'not recorded', email_received: fmtDateTime(d.stored.received_at), created_in_replyiq: fmtDateTime(d.stored.created_at) })}</div>
      ${!msg && d.stored.raw_excerpt ? `<details class="mt-3" open><summary class="cursor-pointer text-sm font-medium">Excerpt stored at ingest</summary><pre class="mt-2 text-[11px] whitespace-pre-wrap bg-slate-50 rounded p-2 max-h-72 overflow-auto">${esc(d.stored.raw_excerpt)}</pre></details>` : ''}`
    m.querySelector('[data-x]').onclick = () => m.remove()
  }
  function summarise(s) {
    if (!s || typeof s !== 'object') return String(s ?? '')
    const parts = []
    if (s.poll) parts.push(`${s.poll.messagesNew ?? 0} new refund email(s)${s.poll.rateLimited ? ' (Gmail rate-limited)' : ''}`)
    if (s.reconcile) parts.push(`${s.reconcile.checked ?? 0} checked, ${s.reconcile.alerts ?? 0} alert(s), ${s.reconcile.cleared ?? 0} cleared${s.reconcile.transit ? `, ${s.reconcile.transit} in transit` : ''}${s.reconcile.errors?.length ? `, ${s.reconcile.errors.length} error(s)` : ''}`)
    if (s.backcheck) parts.push(s.backcheck.done ? 'back-check complete' : `back-check ${s.backcheck.window ?? ''}: ${s.backcheck.messagesNew ?? 0} new`)
    else if ('backcheck' in s) parts.push('back-check already complete')
    if (s.error) parts.push('error: ' + s.error)
    return parts.join(' · ') || JSON.stringify(s)
  }

  // ───────── Import from the Google Sheet (manager) ─────────
  let importState = null // { csv, filename, preview, overrides }
  async function renderImport() {
    if (!isManager) { app.innerHTML = '<p class="text-slate-500">Managers only.</p>'; return }
    const st = importState
    let batches = []
    try { ;({ data: { batches } } = await axios.get('/api/returns/import/batches')) } catch {}
    app.innerHTML = `
      <section id="returns-import">
        <div class="mb-4"><a href="/returns" data-link class="text-sm text-slate-500 hover:text-slate-800"><i class="fas fa-arrow-left mr-1"></i>Returns</a><h1 class="text-2xl font-bold mt-1"><i class="fas fa-file-import mr-2 text-slate-400"></i>Import returns sheet</h1>
          <p class="text-sm text-slate-500">Step 1 is always a dry run: nothing is written until you press Commit. Rows with doubtful values (bad IMEI, unknown SKU, values in the wrong column) are listed for review — they still import, with the doubtful value moved to Notes and a review flag on the return. Customer names are dropped where a case already exists for the order.</p></div>
        <div class="bg-white rounded-xl shadow-sm p-4 mb-4">
          <div class="flex flex-wrap items-center gap-3"><input type="file" id="imp-file" accept=".csv,text/csv" class="text-sm"><button id="imp-dry" class="px-3 py-1.5 rounded-md bg-slate-900 text-white text-sm" ${st?.csv ? '' : 'disabled'}><i class="fas fa-vial mr-1"></i>Dry run</button>${st?.filename ? `<span class="text-xs text-slate-500">${esc(st.filename)} · ${st.csv.split('\n').length - 1} line(s)</span>` : ''}</div>
          <p class="text-xs text-slate-400 mt-2">Expected columns: Order Date, Date of Return, Marketplace, Customer Name, Order ID, Item details, Reason, cable, Solution agreed, FRP, Notes, IMEI NO, SUPPLIER CODE, CMS REFUND TICKET NUMBER, COMPENSATION NUMBER/INVOICE. "Days since order" and "Resolution" are ignored (computed / replaced by status).</p>
        </div>
        ${st?.preview ? previewHtml(st) : ''}
        ${batches.length ? `<div class="bg-white rounded-xl shadow-sm p-4 mt-4"><h3 class="font-semibold text-sm mb-2">Previous runs</h3><table class="riq text-xs"><thead class="text-slate-500 text-left"><tr><th class="py-1 pr-3">When</th><th class="py-1 pr-3">File</th><th class="py-1 pr-3">Mode</th><th class="py-1 pr-3">Rows</th><th class="py-1 pr-3">Created</th><th class="py-1 pr-3">Updated</th><th class="py-1 pr-3">Review</th><th class="py-1">By</th></tr></thead><tbody>${batches.map((b) => `<tr class="border-t border-slate-100"><td class="py-1 pr-3">${fmtDateTime(b.created_at)}</td><td class="py-1 pr-3">${esc(b.filename || '—')}</td><td class="py-1 pr-3">${esc(b.mode)}</td><td class="py-1 pr-3">${b.row_count}</td><td class="py-1 pr-3">${b.created_count ?? '—'}</td><td class="py-1 pr-3">${b.updated_count ?? '—'}</td><td class="py-1 pr-3">${b.review_count}</td><td class="py-1">${esc(b.created_by_name || '')}</td></tr>`).join('')}</tbody></table></div>` : ''}
      </section>`
    const fi = document.getElementById('imp-file'), dry = document.getElementById('imp-dry')
    fi.onchange = () => { const f = fi.files[0]; if (!f) return; f.text().then((csv) => { importState = { csv, filename: f.name, preview: null, overrides: {} }; renderImport() }) }
    dry.onclick = () => runImport(false)
    const commit = document.getElementById('imp-commit'); if (commit) commit.onclick = () => { if (confirm(`Write ${st.preview.importable} return(s) to ReplyIQ? This cannot be undone from the screen.`)) runImport(true) }
    app.querySelectorAll('[data-skumap]').forEach((sel) => (sel.onchange = () => { if (sel.value) importState.overrides[sel.dataset.skumap] = sel.value; else delete importState.overrides[sel.dataset.skumap] }))
    const addSku = document.getElementById('imp-addsku'); if (addSku) addSku.onclick = async () => { const sku = await askInline(addSku, 'New SKU (letters, digits, - . _):'); if (!sku) return; try { await axios.post('/api/returns/lookups/sku', { sku }); toast('SKU added'); runImport(false) } catch (e) { err(e) } }
  }
  async function runImport(commit) {
    const st = importState; if (!st) return
    const btn = document.getElementById(commit ? 'imp-commit' : 'imp-dry'); if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>' + (commit ? 'Writing…' : 'Checking…') }
    try {
      const { data } = await axios.post('/api/returns/import', { csv: st.csv, filename: st.filename, commit, sku_overrides: st.overrides })
      if (commit) { toast(`Imported: ${data.created} created, ${data.updated} updated, ${data.review_count ?? data.preview?.review_count ?? 0} flagged for review`, 'ok'); importState = null; h.refreshBadges(); navigate('/returns'); return }
      st.preview = data.preview || data
      try { ;({ data: st.lookups } = await axios.get('/api/returns/lookups')) } catch {}
      renderImport()
    } catch (e) { err(e); renderImport() }
  }
  function previewHtml(st) {
    const p = st.preview, skus = st.lookups?.skus || []
    const byField = {}; for (const r of p.review) byField[r.field] = (byField[r.field] || 0) + 1
    return `<div class="bg-white rounded-xl shadow-sm p-4">
      <div class="flex flex-wrap items-center justify-between gap-3 mb-3"><h2 class="font-semibold">Dry run — ${p.rows} row(s): <span class="text-emerald-700">${p.importable} importable</span>${p.unimportable ? `, <span class="text-red-700">${p.unimportable} without a valid order ID (skipped)</span>` : ''}, <span class="${p.review_count ? 'text-amber-700' : ''}">${p.review_count} value(s) to review</span></h2>
        <button id="imp-commit" class="px-3 py-1.5 rounded-md bg-emerald-600 text-white text-sm" ${p.importable ? '' : 'disabled'}><i class="fas fa-check mr-1"></i>Commit import</button></div>
      ${p.unmatched_skus?.length ? `<div class="border border-amber-200 bg-amber-50 rounded-lg p-3 mb-3 text-sm"><div class="font-semibold text-amber-900 mb-1"><i class="fas fa-tag mr-1"></i>${p.unmatched_skus.length} SKU text(s) could not be matched — map them here or add the SKU, then re-run the dry run. Unmapped rows import with the SKU blank and the original text in Notes.</div>
        <div class="grid md:grid-cols-2 gap-2">${p.unmatched_skus.map((raw) => `<label class="flex items-center gap-2 text-xs"><span class="font-mono truncate max-w-[14rem]" title="${esc(raw)}">${esc(raw)}</span><i class="fas fa-arrow-right text-slate-400"></i><select data-skumap="${esc(raw)}" class="field-input text-xs py-1 mt-0 flex-1"><option value="">— leave unmatched —</option>${skus.map((s) => `<option value="${esc(s.sku)}" ${st.overrides[raw] === s.sku ? 'selected' : ''}>${esc(s.sku)}${s.model ? ' · ' + esc(s.model) : ''}</option>`).join('')}</select></label>`).join('')}</div>
        <button id="imp-addsku" class="mt-2 text-xs text-sky-700 hover:underline"><i class="fas fa-plus"></i> Add a SKU to the list</button></div>` : ''}
      ${p.imei_summary ? `<div class="text-xs text-slate-600 mb-2">IMEI column: <span class="inline-block mr-2 px-2 py-0.5 rounded bg-slate-100">valid <b>${p.imei_summary.ok}</b></span><span class="inline-block mr-2 px-2 py-0.5 rounded bg-slate-100">two phones from one cell <b>${p.imei_summary.split_into_two}</b></span><span class="inline-block mr-2 px-2 py-0.5 rounded bg-slate-100">serial kept in Notes <b>${p.imei_summary.serial_in_notes}</b></span><span class="inline-block mr-2 px-2 py-0.5 rounded bg-slate-100">blank, legacy (not reviewed) <b>${p.imei_summary.none_legacy}</b></span><span class="inline-block mr-2 px-2 py-0.5 rounded bg-amber-100">to review <b>${p.imei_summary.review}</b></span>${p.non_amazon ? `<span class="inline-block mr-2 px-2 py-0.5 rounded bg-sky-100">non-Amazon orders <b>${p.non_amazon}</b></span>` : ''}</div>` : ''}
      ${Object.keys(byField).length ? `<div class="text-xs text-slate-600 mb-2">Review by column: ${Object.entries(byField).map(([f, n]) => `<span class="inline-block mr-2 px-2 py-0.5 rounded bg-slate-100">${esc(f)} <b>${n}</b></span>`).join('')}</div>` : ''}
      <details class="mb-3" ${p.review_count && p.review_count <= 60 ? 'open' : ''}><summary class="cursor-pointer text-sm font-medium">Review list (${p.review_count})</summary>
        <div class="overflow-auto max-h-96 mt-2"><table class="riq text-xs"><thead class="text-slate-500 text-left sticky top-0 bg-white"><tr><th class="py-1 pr-3">Row</th><th class="py-1 pr-3">Order</th><th class="py-1 pr-3">Column</th><th class="py-1 pr-3">Value</th><th class="py-1">Why</th></tr></thead><tbody>${p.review.map((r) => `<tr class="border-t border-slate-100"><td class="py-1 pr-3">${r.row}</td><td class="py-1 pr-3 font-mono">${esc(r.order_id || '—')}</td><td class="py-1 pr-3">${esc(r.field)}</td><td class="py-1 pr-3 font-mono max-w-xs truncate" title="${esc(r.value)}">${esc(r.value)}</td><td class="py-1 text-slate-600">${esc(r.reason)}</td></tr>`).join('') || '<tr><td colspan="5" class="py-2 text-slate-400">Nothing to review.</td></tr>'}</tbody></table></div></details>
      <details><summary class="cursor-pointer text-sm font-medium">Sample of cleaned rows (first ${p.sample.length})</summary>
        <table class="riq text-xs mt-2"><thead class="text-slate-500 text-left"><tr><th class="py-1 pr-3">Row</th><th class="py-1 pr-3">Order</th><th class="py-1 pr-3">SKU</th><th class="py-1 pr-3">Reason</th><th class="py-1 pr-3">Cable</th><th class="py-1 pr-3">Outcome</th><th class="py-1 pr-3">IMEI</th><th class="py-1">Returned</th></tr></thead><tbody>${p.sample.map((r) => `<tr class="border-t border-slate-100"><td class="py-1 pr-3">${r.row}</td><td class="py-1 pr-3 font-mono">${esc(r.order_id)}</td><td class="py-1 pr-3 ${String(r.sku).startsWith('?') ? 'text-amber-700' : ''}">${esc(r.sku || '—')}</td><td class="py-1 pr-3">${esc(lbl('reason', r.reason))}</td><td class="py-1 pr-3">${esc(lbl('cable', r.cable))}</td><td class="py-1 pr-3">${esc(lbl('outcome', r.outcome))}</td><td class="py-1 pr-3">${esc(r.imei)}</td><td class="py-1">${esc(r.return_date || '—')}</td></tr>`).join('')}</tbody></table></details>
    </div>`
  }

  // ───────── Reports ─────────
  let rfrom = '', rto = ''
  async function renderReports() {
    app.innerHTML = `<p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Loading report…</p>`
    let data, c
    try { ;[{ data }, c] = await Promise.all([axios.get('/api/returns/reports', { params: { from: rfrom || undefined, to: rto || undefined } }), counts()]) } catch (e) { return h.renderError(e) }
    if (!L) { try { const { data: lk } = await axios.get('/api/returns/lookups'); L = lk.labels } catch {} }
    const qs = (rfrom || rto) ? `?${rfrom ? 'from=' + rfrom : ''}${rfrom && rto ? '&' : ''}${rto ? 'to=' + rto : ''}` : ''
    const table = (title, head, rows) => `<div class="bg-white rounded-xl shadow-sm p-4"><h3 class="font-semibold text-sm mb-2">${title}</h3>${rows.length ? `<table class="riq text-sm w-full"><thead class="text-xs text-slate-500 text-left"><tr>${head.map((x) => `<th class="py-1 pr-3">${x}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr class="border-t border-slate-100">${r.map((x, i) => `<td class="py-1 pr-3 ${i ? 'tabular-nums' : ''}">${x}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '<p class="text-xs text-slate-400">No data in this range.</p>'}</div>`
    const t = data.totals || {}, cb = data.cable || {}
    app.innerHTML = `
      <section id="returns-reports">
        <div class="flex flex-wrap items-end justify-between gap-4 mb-2">
          <div><h1 class="text-2xl font-bold"><i class="fas fa-chart-column mr-2 text-slate-400"></i>Returns reports</h1><p class="text-sm text-slate-500">Counts by date received (or created, for Expected returns). Return rate per supplier/model needs sales volumes — shown as counts until SP-API order totals are wired in.</p></div>
          <form id="rep-range" class="flex flex-wrap items-end gap-2 text-sm"><label>From<input type="date" name="from" class="field-input mt-0 py-1" value="${esc(rfrom)}"></label><label>To<input type="date" name="to" class="field-input mt-0 py-1" value="${esc(rto)}"></label><button class="px-3 py-1.5 rounded-md bg-slate-900 text-white">Apply</button><a href="/api/returns/export.csv${qs}" class="px-3 py-1.5 rounded-md border border-slate-300 bg-white"><i class="fas fa-file-csv mr-1"></i>Export CSV</a>${isManager ? `<a href="/api/returns/export.csv${qs}${qs ? '&' : '?'}include_names=1" class="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-600" title="Same export plus the customer-name column from the old sheet (legacy rows only). Managers only."><i class="fas fa-user-lock mr-1"></i>Export with legacy names</a>` : ''}</form>
        </div>
        ${tabs('reports', c)}
        <div class="grid grid-cols-2 md:grid-cols-6 gap-3 mb-4 text-sm">
          ${[['Returns', t.returns], ['Closed', t.closed], ['Missing cable', cb.missing, cb.missing ? 'text-amber-700' : ''], ['Cable damaged/burnt', cb.damaged, cb.damaged ? 'text-red-700' : ''], ['Repeat returns', data.repeat_returns, data.repeat_returns ? 'text-amber-700' : '']].map(([l, v, cls]) => `<div class="kpi bg-white rounded-xl shadow-sm p-3"><div class="text-xs text-slate-500">${l}</div><div class="text-2xl font-bold ${cls || ''}">${v ?? 0}</div></div>`).join('')}
        </div>
        <div class="grid md:grid-cols-2 gap-4">
          ${table('By supplier code', ['Supplier', 'Returns', 'Faulty'], data.by_supplier.map((r) => [esc(r.supplier_code || '— not set —'), r.returns, r.faulty]))}
          ${table('By model / SKU', ['Model', 'SKU', 'Returns'], data.by_model.map((r) => [esc(r.model || '—'), `<span class="font-mono text-xs">${esc(r.sku || '—')}</span>`, r.returns]))}
          ${table('Reasons', ['Reason', 'Phones'], data.by_reason.map((r) => [esc(lbl('reason', r.reason_category) || '— not set —'), r.n]))}
          ${table('Outcomes', ['Outcome', 'Phones', 'Refunded'], data.by_outcome.map((r) => [esc(lbl('outcome', r.outcome) || '— not set —'), r.n, money(r.refunded)]))}
        </div>
      </section>`
    document.getElementById('rep-range').onsubmit = (e) => { e.preventDefault(); const f = new FormData(e.target); rfrom = f.get('from') || ''; rto = f.get('to') || ''; renderReports() }
  }

  // ───────── Case screen panel ─────────
  async function mountCasePanel(caseId, k) {
    const el = document.getElementById('returns-panel'); if (!el) return
    let data
    try { ;({ data } = await axios.get(`/api/returns/for-case/${caseId}`)) } catch { el.innerHTML = ''; return }
    if (data.migration_needed) { el.innerHTML = ''; return }
    L = L || data.labels
    const rows = data.returns || []
    el.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-4">
      <div class="flex items-center justify-between mb-2"><h3 class="font-semibold text-sm"><i class="fas fa-box mr-1 text-slate-400"></i>Physical return${rows.length === 1 ? '' : 's'}</h3><button id="rp-new" class="text-xs text-sky-700 hover:underline"><i class="fas fa-plus"></i> ${rows.length ? 'Another' : 'Expect a return'}</button></div>
      ${rows.length ? rows.map((r) => `<a href="/returns/${r.id}" data-link class="block border border-slate-200 rounded-lg p-2 mb-2 hover:border-sky-400 ${r.overdue ? 'bg-red-50' : ''}">
          <div class="flex items-center justify-between gap-2">${pill(lbl('status', r.status), STATUS_CLS[r.status] || '')}<span class="text-xs text-slate-500">${r.received_at ? 'received ' + fmtDate(r.received_at) : r.created_at ? 'expected since ' + fmtDate(r.created_at) : ''}</span></div>
          <div class="text-xs text-slate-600 mt-1">${esc(r.sku || '—')} · ${r.quantity} phone${r.quantity === 1 ? '' : 's'}${r.imeis ? ` · <span class="font-mono">${esc(r.imeis)}</span>` : ''}${r.outcomes ? ` · ${esc(r.outcomes.split(', ').map((x) => lbl('outcome', x)).join(', '))}` : ''}</div>
          ${r.is_repeat ? '<div class="text-[11px] font-semibold text-amber-800 mt-1"><i class="fas fa-repeat"></i> Repeat return</div>' : ''}${r.overdue ? '<div class="text-[11px] font-semibold text-red-700 mt-1"><i class="far fa-clock"></i> Received, no outcome after 2 working days</div>' : ''}${r.manager_items ? '<div class="text-[11px] font-semibold text-violet-700 mt-1"><i class="fas fa-user-shield"></i> Needs manager</div>' : ''}
        </a>`).join('') : '<p class="text-xs text-slate-400">No return on this order yet. One is created automatically when Amazon sends a return authorisation.</p>'}
    </div>`
    document.getElementById('rp-new').onclick = () => newReturnModal({ order_id: k?.order_id, case_id: caseId, sku: k?.sku })
  }

  // ───────── Return labels (Royal Mail Tracked Returns → Amazon "Pending label"; migration 0031) ─────────
  // Royal Mail emails each label PDF to a connected mailbox; ReplyIQ stores it. This screen reads the order number printed on
  // the label and makes the PNG Amazon needs (pdf.js, in this browser), which fills Return tracking on the matching return.
  const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/'
  let pdfjsP = null
  const loadPdfjs = () => pdfjsP || (pdfjsP = new Promise((res, rej) => {
    if (window.pdfjsLib) return res(window.pdfjsLib)
    const s = document.createElement('script'); s.src = PDFJS + 'pdf.min.js'
    s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; res(window.pdfjsLib) }
    s.onerror = () => { pdfjsP = null; rej(new Error('Could not load the PDF reader')) }
    document.head.appendChild(s)
  }))
  const ORDER_RE = /\b(\d{3}-\d{7}-\d{7})\b/
  const blobToB64 = (blob) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(blob) })
  // Page 1 → { order, png (base64) }. The label sits top-left on an A4 page: crop to the printed area.
  async function readLabelPdf(buf) {
    const pdfjs = await loadPdfjs()
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise
    const page = await pdf.getPage(1)
    const text = (await page.getTextContent()).items.map((i) => i.str).join(' ')
    const order = (text.match(ORDER_RE) || [])[1] || null
    const vp = page.getViewport({ scale: 3 })
    const cv = document.createElement('canvas'); cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height)
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height)
    await page.render({ canvasContext: ctx, viewport: vp, intent: 'print' }).promise // 'print' renders without requestAnimationFrame, so it also finishes when the tab is in the background
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data
    let x0 = cv.width, y0 = cv.height, x1 = 0, y1 = 0
    for (let y = 0; y < cv.height; y += 2) for (let x = 0; x < cv.width; x += 2) { const i = (y * cv.width + x) * 4; if (d[i] < 200 || d[i + 1] < 200 || d[i + 2] < 200) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y } }
    const pad = 20; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(cv.width, x1 + pad); y1 = Math.min(cv.height, y1 + pad)
    const out = document.createElement('canvas'); out.width = Math.max(1, x1 - x0); out.height = Math.max(1, y1 - y0)
    out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height)
    const blob = await new Promise((r) => out.toBlob(r, 'image/png'))
    return { order, png: await blobToB64(blob) }
  }
  async function processNew(rows, onDone) {
    let n = 0
    for (const r of rows.filter((x) => x.source === 'clickdrop' && x.has_pdf && !x.has_png && x.order_id && ['ready', 'attached', 'unmatched'].includes(x.status))) {
      try {
        const { png } = await readLabelPdf(await (await fetch(`/api/return-labels/${r.id}/pdf`)).arrayBuffer())
        await axios.post(`/api/return-labels/${r.id}/match`, { order_id: r.order_id, png }); n++
      } catch (e) { toast(`${r.tracking_number}: ${e.response?.data?.error || e.message}`, 'err') }
    }
    for (const r of rows.filter((x) => x.status === 'new' && x.has_pdf)) {
      try {
        const buf = await (await fetch(`/api/return-labels/${r.id}/pdf`)).arrayBuffer()
        const read = await readLabelPdf(buf)
        // Click & Drop labels already carry their order; an emailed label is matched by the order number printed on it.
        if (r.order_id && read.order && read.order !== r.order_id) { toast(`${r.tracking_number}: label shows order ${read.order}, not ${r.order_id} — use Match`, 'err'); continue }
        const order = r.order_id || read.order, png = read.png
        if (!order) { toast(`${r.tracking_number}: no order number found on the label — use Match`, 'err'); continue }
        await axios.post(`/api/return-labels/${r.id}/match`, { order_id: order, png }); n++
      } catch (e) { toast(`${r.tracking_number}: ${e.response?.data?.error || e.message}`, 'err') }
    }
    if (n) onDone()
  }

  // Used by the "Return label" button on a reply: collect label emails, then read and match any new ones (pdf.js, here).
  async function collectLabels() {
    const { data: mail } = await axios.post('/api/return-labels/check-mail')
    const { data } = await axios.get('/api/return-labels', { params: { view: 'todo' } })
    let n = 0
    await processNew(data.rows, () => {}).catch(() => {})
    n = data.rows.filter((x) => x.status === 'new').length
    return { stored: mail.stored, processed: n }
  }

  const LSTATUS = { creating: ['Making label with Royal Mail…', 'bg-violet-100 text-violet-800'], failed: ['Check Click & Drop', 'bg-red-100 text-red-800'], requested: ['Label requested — waiting for email', 'bg-violet-100 text-violet-800'], new: ['Reading label…', 'bg-slate-100 text-slate-700'], ready: ['Ready for Amazon', 'bg-sky-100 text-sky-800'], unmatched: ['Needs a match', 'bg-amber-100 text-amber-800'], uploaded: ['Saved on Amazon', 'bg-emerald-100 text-emerald-800'], attached: ['Sent with the reply (no Amazon return)', 'bg-emerald-100 text-emerald-800'] }
  const LVIEWS = [['todo', 'To do'], ['countdown', '14-day tracking'], ['uploaded', 'Saved on Amazon (30 days)'], ['all', 'All']]
  let lview = 'todo'
  const fmtDay = (ymd) => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
  function countdownLine(r) {
    if (r.amazon_closed_at) return `<div class="text-[11px] text-slate-600 mt-1">Closed on Amazon ${fmtDateTime(r.amazon_closed_at)}${r.amazon_closed_via === 'claude_browser' ? ' (Claude)' : ''}</div>`
    if (r.first_scan_at) return `<div class="text-[11px] text-emerald-700 mt-1">Parcel moving${r.tracking_note ? ': ' + esc(r.tracking_note) : ''}</div>`
    if (!r.countdown || r.status !== 'uploaded' || (r.return_status && r.return_status !== 'expected')) return ''
    const c = r.countdown, checked = r.tracking_checked_at ? ` · tracking checked ${fmtDateTime(r.tracking_checked_at)}` : ''
    return c.due ? `<div class="text-[11px] text-red-700 font-semibold mt-1">Day ${c.day} — no scan: close the return on Amazon${checked}</div>`
      : `<div class="text-[11px] text-slate-500 mt-1">Day ${c.day} of 14 · close on ${fmtDay(c.closeOn)} if no tracking update${checked}</div>`
  }
  // Make label (Click & Drop): the Tracked Returns 48 label is made at once from the customer's address (Amazon return page →
  // Delivery Address). Royal Mail charges only when it is scanned. Label + QR code are stored; Return tracking is filled.
  function clickDropModal(done, opts = {}) {
    const m = document.createElement('div'); m.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50'
    const f = (k, label, extra = '') => `<label class="text-sm block">${label}<input data-f="${k}" class="field-input" ${extra}></label>`
    m.innerHTML = `<div class="bg-white rounded-xl shadow-xl max-w-lg w-full p-5">
      <h3 class="font-bold text-lg mb-1"><i class="fas fa-bolt mr-2 text-red-600"></i>Make label with Click &amp; Drop</h3>
      <p class="text-xs text-slate-500 mb-3">Royal Mail Tracked Returns 48 from the customer to Saisales.co.uk, made straight away (no portal, no email). Copy the name and address from the Amazon return (Delivery Address). Royal Mail charges only when the label is scanned. Check the order is under 30 days old, or flag it first.</p>
      <div id="cd-status" class="text-xs mb-3 text-slate-500"><i class="fas fa-spinner fa-spin mr-1"></i>Checking Click &amp; Drop…</div>
      <div class="grid grid-cols-2 gap-2">
        <div class="col-span-2">${f('order_id', 'Amazon order number', `placeholder="204-4119044-0651506" class="field-input font-mono" ${opts.order ? `value="${esc(opts.order)}" readonly` : ''}`)}</div>
        ${f('first_name', 'First name')}${f('last_name', 'Last name')}
        <div class="col-span-2">${f('address_line1', 'Address line 1 (house number and street, or house name)')}</div>
        <div class="col-span-2">${f('address_line2', 'Address line 2 (optional)')}</div>
        ${f('city', 'Town')}${f('postcode', 'Postcode', 'class="field-input uppercase"')}
      </div>
      ${opts.caseId ? `<label class="flex items-start gap-2 text-sm mt-3"><input data-qr type="checkbox" class="mt-1"><span>Also attach the <b>QR code</b> to the reply: the customer can show it at a Post Office instead of printing the label.</span></label>` : ''}
      <p class="text-[11px] text-slate-500 mt-2">Only for a return in <b>Label needed</b>, or from Return label on a case. Reference on the label: RET- and the case number.</p>
      <div class="mt-4 flex justify-end gap-2"><button data-cancel class="px-4 py-2 rounded-md border border-slate-300 text-sm">Cancel</button><button data-save class="px-4 py-2 rounded-md bg-red-700 text-white text-sm font-medium"><i class="fas fa-bolt mr-1"></i>Make label</button></div></div>`
    document.body.appendChild(m)
    m.querySelector('[data-cancel]').onclick = () => m.remove()
    // Saved Tracked Returns 48 code → no call to Royal Mail just to open the form; otherwise check once (read-only).
    axios.get('/api/return-labels/clickdrop/config').then(({ data: k }) => k.configured && k.service_code
      ? { data: { configured: true, ok: !k.paused_until, tracked_returns_48: true, error: k.paused_until ? `Royal Mail asked us to wait until ${new Date(k.paused_until).toLocaleTimeString('en-GB')}` : null } }
      : axios.get('/api/return-labels/clickdrop/status')).then(({ data: s }) => {
      const el = m.querySelector('#cd-status')
      el.innerHTML = !s.configured ? '<span class="text-red-700"><i class="fas fa-circle-xmark mr-1"></i>Not set up yet: the CLICK_AND_DROP_API_KEY secret is missing in Cloudflare.</span>'
        : !s.ok ? `<span class="text-red-700"><i class="fas fa-circle-xmark mr-1"></i>${esc(s.error)}</span>`
        : s.tracked_returns_48 ? '<span class="text-emerald-700"><i class="fas fa-circle-check mr-1"></i>Click &amp; Drop connected · Tracked Returns 48 available</span>'
        : `<span class="text-amber-800"><i class="fas fa-triangle-exclamation mr-1"></i>Connected, but Tracked Returns 48 is not listed (${esc((s.services || []).map((x) => x.serviceName).join(', ') || 'no return services')})</span>`
    }).catch(() => {})
    const btn = m.querySelector('[data-save]')
    btn.onclick = async () => {
      const body = {}; m.querySelectorAll('[data-f]').forEach((i) => (body[i.dataset.f] = i.value.trim()))
      if (opts.caseId) body.case_id = opts.caseId
      body.attach_qr = !!m.querySelector('[data-qr]')?.checked
      const send = (flags = {}) => axios.post('/api/return-labels/clickdrop', { ...body, ...flags })
      btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>Making label…'
      const reset = () => { btn.disabled = false; btn.innerHTML = '<i class="fas fa-bolt mr-1"></i>Make label' }
      try {
        let r
        try { ({ data: r } = await send(opts.replace ? { replace: true } : {})) } catch (e) {
          const d = e.response?.data || {}
          if (d.can_replace) {
            if (!confirm(`${d.error}.\n\nMake a replacement label? The old one is voided in ReplyIQ once the new one exists (Royal Mail only charges for labels that are scanned).`)) return reset()
            ;({ data: r } = await send({ replace: true }))
          } else if (d.code === 'check_failed' && d.id && /no clear answer/.test(d.error || '')) {
            if (!confirm(`${d.error}\n\nI have checked Click & Drop and there is no label for this return: make it now?`)) return reset()
            ;({ data: r } = await send({ retry_failed: true }))
          } else throw e
        }
        m.remove()
        toast(`Label ${r.tracking} made (${r.reference})${r.warning ? ' — ' + r.warning : ''}${r.problem ? ' — ' + r.problem : ''}`, r.warning || r.problem ? 'err' : 'ok'); done(r)
      } catch (e) { err(e); reset() }
    }
  }

  async function renderLabels() {
    app.innerHTML = `<p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Loading return labels…</p>`
    let data, c
    try { ;[{ data }, c] = await Promise.all([axios.get('/api/return-labels', { params: { view: lview } }), counts()]) } catch (e) { return h.renderError(e) }
    const rows = data.rows
    app.innerHTML = `
      <section id="return-labels">
        <div class="flex flex-wrap items-end justify-between gap-4 mb-2">
          <div><h1 class="text-2xl font-bold"><i class="fas fa-tag mr-2 text-slate-400"></i>Returns</h1>
            <p class="text-sm text-slate-500">Royal Mail Tracked Returns labels, one return at a time: <b>Make label (Click &amp; Drop)</b> does steps 1–3 in one go. Otherwise: <b>1</b> Request label (order number) → <b>2</b> make it on the Royal Mail returns portal (email saigateslimited@gmail.com) → <b>3</b> Check mail now → <b>4</b> ReplyIQ reads the label and fills <b>Return tracking</b> → <b>5</b> upload it on the Amazon return (Royal Mail, £4.00) → <b>6</b> Saved on Amazon.</p></div>
          <div class="flex flex-wrap gap-2">
            <button id="rl-cd" class="px-3 py-1.5 rounded-md bg-red-700 text-white text-sm" title="Makes the Tracked Returns 48 label straight away with Royal Mail Click & Drop: no portal, no email wait"><i class="fas fa-bolt mr-1"></i>Make label (Click &amp; Drop)</button>
            <button id="rl-req" class="px-3 py-1.5 rounded-md bg-violet-700 text-white text-sm"><i class="fas fa-plus mr-1"></i>Request label</button>
            <button id="rl-mail" class="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-sm"><i class="fas fa-envelope mr-1"></i>Check mail now</button>
            <button id="rl-upload" class="px-3 py-1.5 rounded-md bg-slate-900 text-white text-sm"><i class="fas fa-upload mr-1"></i>Upload label file</button>
            <input id="rl-file" type="file" accept="application/pdf,image/png" class="hidden">
          </div>
        </div>
        ${tabs('labels', c)}
        ${c._labels?.close_due && lview !== 'countdown' ? `<button data-lview="countdown" class="w-full text-left mb-3 px-4 py-2 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"><i class="fas fa-clock mr-1"></i>${c._labels.close_due} label${c._labels.close_due === 1 ? '' : 's'} on day 15 or later: check the Royal Mail tracking and close the return on Amazon if there is no update →</button>` : ''}
        <div class="flex flex-wrap gap-1 mb-3">${LVIEWS.map(([k, l]) => `<button data-lview="${k}" class="px-3 py-1 rounded-full text-xs ${lview === k ? 'bg-slate-900 text-white' : 'bg-white border border-slate-300 text-slate-600'}">${l}</button>`).join('')}</div>
        <div class="bg-white rounded-xl shadow-sm overflow-hidden">
          <table class="riq"><thead class="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr>
            <th class="px-4 py-3">Label received</th><th class="px-4 py-3">Order</th><th class="px-4 py-3">Tracking</th><th class="px-4 py-3">Status</th><th class="px-4 py-3 text-right">Actions</th>
          </tr></thead><tbody>${rows.length ? rows.map((r) => { const [st, cls] = LSTATUS[r.status] || [r.status, '']; return `
            <tr class="border-b border-slate-100">
              <td class="px-4 py-3 text-xs">${fmtDateTime(r.status === 'requested' ? r.requested_at : r.created_at)}<div class="text-slate-400">${r.status === 'requested' ? 'requested' : r.source === 'email' ? 'from Royal Mail email' : r.source === 'clickdrop' ? `made with Click &amp; Drop${r.cd_reference ? ' · ' + esc(r.cd_reference) : ''}` : 'uploaded'}</div></td>
              <td class="px-4 py-3">${r.order_id ? (r.return_id ? `<a href="/returns/${r.return_id}" data-link class="font-mono text-xs text-sky-700">${esc(r.order_id)}</a>` : `<span class="font-mono text-xs">${esc(r.order_id)}</span>`) : '<span class="text-slate-400 text-xs">—</span>'}<div class="text-xs text-slate-500">${esc(r.case_ref || '')} ${esc(r.sku || '')}</div></td>
              <td class="px-4 py-3 font-mono text-xs">${r.tracking_number ? `${esc(r.tracking_number)} <button class="text-slate-400 hover:text-slate-700" data-copy="${esc(r.tracking_number)}" title="Copy"><i class="far fa-copy"></i></button>` : '<span class="text-slate-400">—</span>'}</td>
              <td class="px-4 py-3">${pill(st, cls)}${r.overdue ? `<div class="text-[11px] text-red-700 font-semibold mt-1">No Royal Mail email after 15 min — check the label was created with saigateslimited@gmail.com, then Check mail now (or upload the PDF)</div>` : ''}${r.problem ? `<div class="text-[11px] text-amber-800 mt-1">${esc(r.problem)}</div>` : ''}${countdownLine(r)}${r.uploaded_at ? `<div class="text-[11px] text-emerald-700 mt-1">${fmtDateTime(r.uploaded_at)} · ${esc(r.uploaded_by_name || '')}${r.uploaded_via === 'claude_browser' ? ' (Claude)' : ''}</div>` : ''}</td>
              <td class="px-4 py-3 text-right whitespace-nowrap text-xs">
                ${r.has_png ? `<a class="px-2 py-1 rounded border border-slate-300 inline-block" href="/api/return-labels/${r.id}/png" download="${esc((r.order_id || 'label') + '_' + r.tracking_number)}.png"><i class="fas fa-image mr-1"></i>PNG</a>` : ''}
                ${r.has_pdf ? ` <a class="px-2 py-1 rounded border border-slate-300 inline-block" href="/api/return-labels/${r.id}/pdf" target="_blank" rel="noopener"><i class="fas fa-file-pdf mr-1"></i>PDF</a>` : ''}
                ${r.has_qr ? ` <a class="px-2 py-1 rounded border border-slate-300 inline-block" href="/api/return-labels/${r.id}/qr" target="_blank" rel="noopener" title="For a customer with no printer: they show this QR code at a Post Office or Royal Mail Customer Service Point"><i class="fas fa-qrcode mr-1"></i>QR</a>` : ''}
                ${['new', 'unmatched'].includes(r.status) ? ` <button class="px-2 py-1 rounded border border-amber-400 text-amber-800" data-match="${r.id}" data-trk="${esc(r.tracking_number)}">Match</button>` : ''}
                ${r.status === 'ready' ? ` <a class="px-2 py-1 rounded border border-slate-300 inline-block" target="_blank" rel="noopener" href="https://sellercentral.amazon.co.uk/manage/returns/mfn?~return_status=PendingLabel"><i class="fas fa-up-right-from-square mr-1"></i>Amazon</a> <button class="px-2 py-1 rounded bg-emerald-700 text-white" data-up="${r.id}">Saved on Amazon</button>` : ''}
                ${r.countdown && r.status === 'uploaded' && !r.first_scan_at && !r.amazon_closed_at ? ` <a class="px-2 py-1 rounded border border-slate-300 inline-block" target="_blank" rel="noopener" href="https://www.royalmail.com/track-your-item#/tracking-results/${encodeURIComponent(r.tracking_number)}"><i class="fas fa-truck mr-1"></i>Tracking</a> <button class="px-2 py-1 rounded border border-emerald-400 text-emerald-800" data-trk-res="moving" data-id="${r.id}" title="The tracking page shows the parcel scanned or moving">Moving</button> <button class="px-2 py-1 rounded border border-slate-300" data-trk-res="no_update" data-id="${r.id}">No update</button>${r.countdown.due ? ` <button class="px-2 py-1 rounded bg-red-700 text-white" data-closed="${r.id}">Closed on Amazon</button>` : ''}` : ''}
                ${r.status === 'requested' ? ` <button class="px-2 py-1 rounded border border-slate-300" data-cancel="${r.id}" title="The label was not made after all">Cancel request</button>` : ''}
                ${isManager && !['uploaded', 'requested'].includes(r.status) ? ` <button class="px-2 py-1 rounded border border-red-300 text-red-700" data-void="${r.id}" title="Wrong or duplicate label. Nothing is cancelled at Royal Mail.">Void</button>` : ''}
              </td>
            </tr>` }).join('') : `<tr><td colspan="5" class="px-4 py-8 text-center text-slate-500">${lview === 'todo' ? 'Nothing waiting. Start with Request label for each Amazon return showing “Pending label”.' : lview === 'countdown' ? 'No labels waiting for a first scan.' : 'No labels.'}</td></tr>`}</tbody></table>
        </div>
        <p class="text-xs text-slate-400 mt-2">One return at a time, one live label per order (a replacement voids the old one here). <b>14-day rule:</b> the countdown starts the day the label is saved on Amazon (day 1); from day 15, if the Royal Mail tracking page shows no update, close the return request on Amazon and press <b>Closed on Amazon</b>. Amazon form: "I will provide a prepaid postage label" → Upload label (the PNG) → Carrier <b>Royal Mail</b> → Tracking ID → Return label cost <b>4.00</b> → Save. Then press <b>Saved on Amazon</b> here.</p>
      </section>`
    const reload = () => renderLabels()
    app.querySelectorAll('[data-lview]').forEach((b) => (b.onclick = () => { lview = b.dataset.lview; reload() }))
    app.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = () => { navigator.clipboard.writeText(b.dataset.copy); toast('Copied') }))
    app.querySelectorAll('[data-up]').forEach((b) => (b.onclick = async () => { try { await axios.post(`/api/return-labels/${b.dataset.up}/uploaded`, { via: 'staff' }); toast('Marked as saved on Amazon'); reload() } catch (e) { err(e) } }))
    app.querySelectorAll('[data-void]').forEach((b) => (b.onclick = async () => { if (!confirm('Void this label? Nothing is cancelled at Royal Mail.')) return; try { await axios.post(`/api/return-labels/${b.dataset.void}/void`); reload() } catch (e) { err(e) } }))
    app.querySelectorAll('[data-match]').forEach((b) => (b.onclick = async () => {
      const order = (await askInline(b, `Amazon order number for label ${b.dataset.trk}:`, { placeholder: '204-4119044-0651506' })) || ''
      if (!order) return
      try {
        let png = null
        const row = rows.find((x) => String(x.id) === b.dataset.match)
        if (row && !row.has_png && row.has_pdf) png = (await readLabelPdf(await (await fetch(`/api/return-labels/${row.id}/pdf`)).arrayBuffer())).png
        const { data: m } = await axios.post(`/api/return-labels/${b.dataset.match}/match`, { order_id: order, png })
        toast(m.status === 'ready' ? 'Matched — Return tracking filled' : m.problem, m.status === 'ready' ? 'ok' : 'err'); reload()
      } catch (e) { err(e) }
    }))
    app.querySelectorAll('[data-trk-res]').forEach((b) => (b.onclick = async () => {
      let note = ''
      if (b.dataset.trkRes === 'moving') { note = await askInline(b, 'What does the tracking page say? (optional)', { placeholder: 'Item received at Wolverhampton DO, 3 Dec', optional: true }); if (note === null) return }
      try { await axios.post(`/api/return-labels/${b.dataset.id}/tracking`, { result: b.dataset.trkRes, note }); toast(b.dataset.trkRes === 'moving' ? 'Parcel moving — off the 14-day list' : 'Check recorded'); reload() } catch (e) { err(e) }
    }))
    app.querySelectorAll('[data-closed]').forEach((b) => (b.onclick = async () => {
      if (!confirm('Have you closed this return request on Amazon? (Only on day 15 or later, with no update on the Royal Mail tracking page.)')) return
      try { await axios.post(`/api/return-labels/${b.dataset.closed}/closed-on-amazon`, { via: 'staff' }); toast('Recorded as closed on Amazon'); reload() } catch (e) { err(e) }
    }))
    app.querySelectorAll('[data-cancel]').forEach((b) => (b.onclick = async () => { if (!confirm('Cancel this label request? Only do this if no label was made on the Royal Mail portal.')) return; try { await axios.post(`/api/return-labels/${b.dataset.cancel}/cancel`); reload() } catch (e) { err(e) } }))
    document.getElementById('rl-cd').onclick = () => clickDropModal(reload)
    document.getElementById('rl-req').onclick = async () => {
      const order = (await askInline(document.getElementById('rl-req'), 'Amazon order number for the return:', { placeholder: '204-4119044-0651506' })) || ''
      if (!order) return
      const send = (replace) => axios.post('/api/return-labels/request', { order_id: order, replace })
      try {
        let r
        try { ({ data: r } = await send(false)) } catch (e) {
          if (!e.response?.data?.can_replace) throw e
          if (!confirm(`${e.response.data.error}.\n\nMake a replacement label? The old one is voided in ReplyIQ (Royal Mail only charges for labels that are scanned).`)) return
          ;({ data: r } = await send(true))
        }
        toast(r.warning || 'Requested — now make the label on the Royal Mail portal, then press Check mail now', r.warning ? 'err' : 'ok'); reload()
      } catch (e) { err(e) }
    }
    // Check mail now: collects label emails; while a requested label is still missing, tries again every 30 s for up to 5 minutes.
    document.getElementById('rl-mail').onclick = async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true
      const started = Date.now(); let found = 0
      try {
        for (;;) {
          const { data: r } = await axios.post('/api/return-labels/check-mail'); found += r.stored
          if (r.stored || !r.waiting || Date.now() - started > 5 * 60_000 || !document.body.contains(btn)) break
          btn.innerHTML = `<i class="fas fa-spinner fa-spin mr-1"></i>Waiting for Royal Mail email… ${Math.round((Date.now() - started) / 1000)}s`
          await new Promise((res) => setTimeout(res, 30_000))
        }
        toast(found ? `${found} new label${found === 1 ? '' : 's'} found` : 'No new label email yet', found ? 'ok' : 'err'); reload()
      } catch (e) { err(e); btn.disabled = false }
    }
    const fileIn = document.getElementById('rl-file')
    document.getElementById('rl-upload').onclick = () => fileIn.click()
    fileIn.onchange = async () => {
      const f = fileIn.files[0]; if (!f) return
      try {
        const data = await blobToB64(f)
        const upBtn = document.getElementById('rl-upload')
        let tracking = (f.name.match(/[A-Z]{2}\d{9}GB/i) || [])[0] || ''
        if (!tracking) { tracking = await askInline(upBtn, `Tracking number on ${f.name}:`, { placeholder: 'XF744948407GB' }); if (tracking === null) return }
        let order = (f.name.match(ORDER_RE) || [])[1] || ''
        if (/png$/i.test(f.type) && !order) { order = await askInline(upBtn, `Amazon order number for ${f.name}:`, { placeholder: '204-4119044-0651506' }); if (order === null) return }
        const { data: r } = await axios.post('/api/return-labels/upload', { filename: f.name, data, tracking, order_id: order })
        toast(r.status === 'ready' ? 'Label added and matched' : 'Label added'); reload()
      } catch (e) { err(e) } finally { fileIn.value = '' }
    }
    // Read any new labels now (order number + PNG), then refresh once.
    if (rows.some((r) => (r.status === 'new' && r.has_pdf) || (r.source === 'clickdrop' && r.has_pdf && !r.has_png && ['ready', 'attached', 'unmatched'].includes(r.status)))) processNew(rows, reload)
  }

  // ───────── Dashboard strip (needs-attention lines) ─────────
  async function dashboardLines() {
    try {
      const { data: s } = await axios.get('/api/returns/summary')
      const lines = []
      if (s.refund_alerts) lines.push({ href: '/returns/refunds', cls: 'text-red-700', icon: 'fa-money-bill-transfer', text: `${s.refund_alerts} refund${s.refund_alerts === 1 ? '' : 's'} issued by Amazon with no phone back` })
      if (s.overdue) lines.push({ href: '/returns', cls: 'text-red-700', icon: 'fa-box-open', text: `${s.overdue} return${s.overdue === 1 ? '' : 's'} received with no outcome after 2 working days` })
      if (s.manager) lines.push({ href: '/returns', cls: 'text-violet-700', icon: 'fa-user-shield', text: `${s.manager} return${s.manager === 1 ? '' : 's'} waiting for manager approval` })
      return lines
    } catch { return [] }
  }

  // Is Click & Drop set up? (cheap: no call to Royal Mail). Used by the case's Return label panel.
  let cdConfig = null
  async function clickDropReady(force) {
    if (!cdConfig || force) { try { cdConfig = (await axios.get('/api/return-labels/clickdrop/config')).data } catch { cdConfig = { configured: false } } }
    return !!cdConfig.configured
  }
  return { collectLabels, clickDropModal, clickDropReady, renderDesk, renderReturn, renderNotices, renderRefunds, renderLabels, renderImport, renderReports, newReturnModal, mountCasePanel, dashboardLines, tabs, counts, STATUS_CLS, pill, money, ymd, opt, lbl, get L() { return L }, set L(v) { L = v } }
}
