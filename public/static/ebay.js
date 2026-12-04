/* ReplyIQ — eBay on the case page and in Settings.
   Loaded before app.js; app.js calls window.RiqEbay(helpers) once and uses what it returns.
   Replies to eBay buyers go through the normal Send button: the server posts them into the buyer's eBay conversation. */
window.RiqEbay = function (h) {
  const { esc, toast, fmtDate, fmtDateTime, isManager } = h
  const err = (e) => toast(e.response?.data?.error || e.message, 'err')
  const pill = (txt, cls) => `<span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${cls}">${esc(txt)}</span>`
  const STATUS_CLS = (s) => /PAID|FULFILLED|DELIVERED|REFUNDED/.test(s) ? 'bg-emerald-100 text-emerald-800' : /PENDING|IN_PROGRESS|PARTIAL/.test(s) ? 'bg-amber-100 text-amber-800' : /CANCEL|FAIL/.test(s) ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-700'
  const nice = (s) => String(s || '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())
  const head = (extra = '') => `<div class="flex items-center justify-between mb-2"><h2 class="font-semibold"><i class="fab fa-ebay mr-2 text-blue-600"></i>eBay order ${extra}</h2>`

  // ───────── Case panel ─────────
  async function mountCasePanel(caseId, k) {
    const el = document.getElementById('ebay-panel'); if (!el) return
    if (k.channel !== 'ebay') { el.innerHTML = ''; el.classList.add('hidden'); return }
    el.classList.remove('hidden')
    el.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-5">${head()}</div><p class="text-sm text-slate-500"><i class="fas fa-spinner fa-spin mr-1"></i>Checking eBay…</p></div>`
    let d
    try { ;({ data: d } = await axios.get(`/api/ebay/cases/${caseId}`, { timeout: 30000 })) } catch (e) {
      el.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-5">${head()}</div><p class="text-sm text-red-700">${esc(e.response?.data?.error || e.message)}</p></div>`
      return
    }
    const linkBox = `<div class="mt-3 flex gap-2"><input id="eb-link-id" class="field-input font-mono text-xs mt-0" placeholder="12-34567-89012" style="max-width:10rem"><button id="eb-link" class="text-xs px-2 py-1 rounded border border-slate-300">Link order</button></div>`
    const others = (d.other_orders || []).length ? `<div class="mt-2 text-xs text-slate-500">Other orders from this buyer: ${d.other_orders.map((x) => `<button data-link-order="${esc(x.order)}" class="font-mono underline">${esc(x.order)}</button> (${fmtDate(x.placed)}${x.total ? `, £${Number(x.total).toFixed(2)}` : ''})`).join(', ')}</div>` : ''
    const who = `<div class="text-xs text-slate-500 mb-2">Buyer <span class="font-mono">${esc(d.buyer || '—')}</span>${d.links?.item ? ` · <a href="${esc(d.links.item)}" target="_blank" rel="noopener" class="underline">listing ${esc(d.item_id)}</a>` : ''}</div>`
    const o = d.order
    if (!o) {
      el.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-5">${head()}</div>${who}
        <p class="text-sm text-slate-500">No eBay order found for this buyer in the last 90 days. If they gave an order number, link it here. The AI will ask for it otherwise.</p>${linkBox}${others}</div>`
      wire(caseId, el); return
    }
    const ship = (o.shipments || []).map((s) => `<div>${s.carrier ? esc(s.carrier) + ' ' : ''}<span class="font-mono">${esc(s.tracking || '—')}</span><span class="text-slate-400"> · sent ${fmtDate(s.sent)}</span></div>`).join('') || '—'
    const refunds = (o.refunds || []).map((r) => `${esc(r.amount || '')} ${r.status ? pill(nice(r.status), STATUS_CLS(r.status)) : ''} <span class="text-slate-400">${fmtDate(r.date)}</span>`).join('<br>') || '—'
    el.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-5">
      ${head(`<span class="font-mono">${esc(o.order)}</span>`)}
        <span class="flex gap-1">${d.links?.order ? `<a href="${esc(d.links.order)}" target="_blank" rel="noopener" class="text-xs px-2 py-1 rounded border border-slate-300 hover:bg-slate-50">eBay <i class="fas fa-up-right-from-square"></i></a>` : ''}</span></div>
      ${who}
      ${d.warning ? `<p class="text-xs text-amber-700 mb-2">${esc(d.warning)}</p>` : ''}
      <dl class="grid grid-cols-3 gap-y-1 text-xs">
        <dt class="text-slate-500">Placed</dt><dd class="col-span-2">${fmtDateTime(o.placed)}</dd>
        <dt class="text-slate-500">Payment</dt><dd class="col-span-2">${o.payment_status ? pill(nice(o.payment_status), STATUS_CLS(o.payment_status)) : '—'} ${esc(o.total || '')}</dd>
        <dt class="text-slate-500">Dispatch</dt><dd class="col-span-2">${o.fulfilment_status ? pill(nice(o.fulfilment_status), STATUS_CLS(o.fulfilment_status)) : '—'}${o.cancel_status && o.cancel_status !== 'NONE_REQUESTED' ? ' ' + pill('Cancel: ' + nice(o.cancel_status), 'bg-red-100 text-red-800') : ''}</dd>
        <dt class="text-slate-500">Items</dt><dd class="col-span-2">${(o.items || []).map((i) => `${esc(i.title)} ×${i.quantity}${i.price ? ` · ${esc(i.price)}` : ''}`).join('<br>') || '—'}</dd>
        <dt class="text-slate-500">Shipments</dt><dd class="col-span-2">${ship}</dd>
        <dt class="text-slate-500">Refunds</dt><dd class="col-span-2">${refunds}</dd>
      </dl>
      <p class="text-[11px] text-slate-400 mt-2">Returns, refunds and cancellations are done on eBay. Replies sent from ReplyIQ go into this buyer's eBay messages (text only, up to 2,000 characters).</p>
      <details class="mt-2 text-xs"><summary class="cursor-pointer text-slate-500">Wrong order?</summary>${linkBox}${others}</details>
    </div>`
    wire(caseId, el)
  }
  function wire(caseId, el) {
    const link = async (id) => {
      try { await axios.post(`/api/ebay/cases/${caseId}/link`, { order_id: id }); toast(`Order ${id} linked`); h.renderCase(caseId) } catch (e) { err(e) }
    }
    el.querySelector('#eb-link')?.addEventListener('click', () => { const v = el.querySelector('#eb-link-id').value.trim(); if (v) link(v) })
    el.querySelectorAll('[data-link-order]').forEach((b) => b.addEventListener('click', () => link(b.dataset.linkOrder)))
  }

  // ───────── Settings card ─────────
  async function settingsCard(el) {
    if (!el) return
    const qs = new URLSearchParams(location.search)
    if (/#ebay-card/.test(location.hash) || qs.has('ok') || qs.has('error')) {
      if (qs.get('ok')) toast(qs.get('ok')); if (qs.get('error')) toast(qs.get('error'), 'err')
      history.replaceState(null, '', '/settings')
    }
    let s
    try { ;({ data: s } = await axios.get('/api/ebay/status')) } catch (e) { el.innerHTML = `<h2 class="font-semibold mb-2"><i class="fab fa-ebay mr-2 text-blue-600"></i>eBay</h2><p class="text-sm text-red-700">${esc(e.response?.data?.error || e.message)}</p>`; return }
    const row = (k, v) => `<div class="flex justify-between gap-3 py-1 border-b border-slate-100"><span class="text-slate-500">${k}</span><span class="text-right">${v}</span></div>`
    const cn = s.connection
    const expSoon = cn?.refresh_expires_at && new Date(cn.refresh_expires_at).getTime() - Date.now() < 30 * 86400_000
    el.innerHTML = `<h2 class="font-semibold mb-3"><i class="fab fa-ebay mr-2 text-blue-600"></i>eBay</h2>
      <div class="text-sm">
        ${row('App keys', s.configured ? '<span class="text-emerald-700"><i class="fas fa-circle-check mr-1"></i>Set</span>' : '<span class="text-amber-700"><i class="fas fa-circle-exclamation mr-1"></i>Not set</span>')}
        ${row('Database', s.migration_applied ? '<span class="text-emerald-700">0036 applied</span>' : '<span class="text-amber-700">Run db/migrations/0036_ebay.sql</span>')}
        ${row('Seller account', cn ? `<span class="text-emerald-700"><i class="fas fa-circle-check mr-1"></i>${esc(cn.username)}</span>` : '<span class="text-amber-700">Not connected</span>')}
        ${cn ? row('Access valid until', `<span class="${expSoon ? 'text-red-700 font-semibold' : ''}">${fmtDate(cn.refresh_expires_at)}${expSoon ? ' — reconnect soon' : ''}</span>`) : ''}
        ${cn ? row('Last sync', cn.last_sync_at ? `${fmtDateTime(cn.last_sync_at)} ${cn.last_sync_status === 'error' ? `<span class="text-red-700">· ${esc(cn.last_sync_error || 'error')}</span>` : cn.last_sync_error ? `<span class="text-amber-700">· ${esc(cn.last_sync_error)}</span>` : '<span class="text-emerald-700">· ok</span>'}` : 'not yet (every 15 minutes)') : ''}
        ${row('eBay cases', s.cases ? `${s.cases.open} open · ${s.cases.cases} in all` : '—')}
      </div>
      ${isManager ? `<div class="mt-3 flex flex-wrap items-center gap-2">
        <button id="eb-connect" class="text-sm px-3 py-1.5 rounded-md ${cn ? 'border border-slate-300' : 'bg-slate-900 text-white'}" ${s.configured && s.migration_applied ? '' : 'disabled'}>${cn ? 'Reconnect' : 'Connect eBay'}</button>
        ${cn ? '<button id="eb-test" class="text-sm px-3 py-1.5 rounded-md border border-slate-300">Test connection</button><button id="eb-sync" class="text-sm px-3 py-1.5 rounded-md border border-slate-300">Sync now</button><button id="eb-disconnect" class="text-sm px-3 py-1.5 rounded-md text-red-700 hover:bg-red-50">Disconnect</button>' : ''}
        <span id="eb-result" class="text-xs"></span></div>
      ${cn ? '' : `<details class="mt-3 text-xs text-slate-600" ${s.configured ? '' : 'open'}><summary class="cursor-pointer font-medium">How to connect</summary><ol class="list-decimal pl-5 mt-2 space-y-1">
        <li>developer.ebay.com → Application Keys → <strong>Production</strong> keyset: copy the App ID (Client ID) and Cert ID (Client Secret).</li>
        <li>Alerts &amp; Notifications → Marketplace Account Deletion: endpoint <code>${esc(s.callback_url.replace(/\/auth\/ebay\/callback$/, '/ebay/account-deletion'))}</code> and the same verification token as the Worker secret <code>EBAY_VERIFICATION_TOKEN</code> (eBay keeps the keyset disabled until this is saved).</li>
        <li>Same keyset → User Tokens → <em>Get a Token from eBay via Your Application</em> → add an eBay Redirect URL (RuName). Set its <strong>auth accepted URL</strong> to <code>${esc(s.callback_url)}</code>, the declined URL to <code>${esc(s.callback_url.replace(/\/auth\/ebay\/callback$/, '/settings'))}</code> and the privacy policy URL to <code>${esc(s.callback_url.replace(/\/auth\/ebay\/callback$/, '/privacy'))}</code>. Copy the RuName (looks like <code>Saigates_Limit-Saigates-ReplyI-abcde</code>).</li>
        <li>Add Worker secrets <code>EBAY_CLIENT_ID</code>, <code>EBAY_CLIENT_SECRET</code>, <code>EBAY_RUNAME</code> and <code>EBAY_VERIFICATION_TOKEN</code> (Cloudflare → Workers → replyiq → Settings → Variables &amp; Secrets, type Secret). Do not paste them anywhere else.</li>
        <li>Run <code>db/migrations/0036_ebay.sql</code>, reload this page, press <strong>Connect eBay</strong> and sign in as the Saigates seller account.</li>
        <li>Scopes requested: ${s.scopes.map((x) => `<code>${esc(x.split('/').pop())}</code>`).join(', ')}. If eBay says a scope is not allowed, the keyset needs the Message API enabled (eBay Developers → Application Growth Check).</li></ol></details>`}` : ''}`
    const out = el.querySelector('#eb-result')
    el.querySelector('#eb-connect')?.addEventListener('click', async () => { try { const { data } = await axios.post('/api/ebay/connect'); location.href = data.url } catch (e) { err(e) } })
    el.querySelector('#eb-test')?.addEventListener('click', async (e) => {
      e.target.disabled = true; out.textContent = 'testing…'
      try { const { data } = await axios.post('/api/ebay/test'); out.innerHTML = data.ok ? `<span class="text-emerald-700">✓ ${esc(data.detail)}</span>` : `<span class="text-red-700">✗ ${esc(data.detail)}</span>` } catch (x) { out.innerHTML = `<span class="text-red-700">${esc(x.response?.data?.error || x.message)}</span>` }
      e.target.disabled = false
    })
    el.querySelector('#eb-sync')?.addEventListener('click', async (e) => {
      e.target.disabled = true; out.textContent = 'reading eBay messages…'
      try { const { data } = await axios.post('/api/ebay/sync', {}, { timeout: 120000 }); out.innerHTML = data.error ? `<span class="text-red-700">${esc(data.error)}</span>` : `<span class="text-emerald-700">✓ ${data.conversations} conversation(s) checked · ${data.messagesNew} new message(s) · ${data.casesNew} new case(s)${data.skipped.length ? ` · ${data.skipped.length} skipped` : ''}</span>` } catch (x) { out.innerHTML = `<span class="text-red-700">${esc(x.response?.data?.error || x.message)}</span>` }
      e.target.disabled = false
    })
    el.querySelector('#eb-disconnect')?.addEventListener('click', () => {
      const m = document.createElement('div'); m.className = 'fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50'
      m.innerHTML = `<div class="bg-white rounded-xl shadow-xl max-w-md w-full p-5"><h3 class="font-bold text-lg mb-2">Disconnect eBay?</h3><p class="text-sm text-slate-600">ReplyIQ stops reading and replying to eBay messages. Cases and messages already here stay.</p>
        <div class="mt-4 flex justify-end gap-2"><button data-cancel class="px-4 py-2 rounded-md border border-slate-300 text-sm">Cancel</button><button data-ok class="px-4 py-2 rounded-md bg-red-600 text-white text-sm">Disconnect</button></div></div>`
      document.body.appendChild(m)
      m.querySelector('[data-cancel]').onclick = () => m.remove()
      m.querySelector('[data-ok]').onclick = async () => { try { await axios.post('/api/ebay/disconnect'); m.remove(); toast('eBay disconnected'); settingsCard(el) } catch (e) { err(e) } }
    })
  }

  return { mountCasePanel, settingsCard }
}
