import type { User } from './auth'

const HEAD = (title: string) => `<!DOCTYPE html>
<html lang="en-GB">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <script>
    // Apply saved theme + sidebar state before first paint (no flash). Stored only in this browser.
    try {
      var t = localStorage.getItem('riq.theme');
      if (t === 'dark') document.documentElement.classList.add('dark');
      if (localStorage.getItem('riq.sidebar') === 'collapsed') document.documentElement.classList.add('sb-collapsed');
    } catch (e) {}
  </script>
  <script src="https://cdn.tailwindcss.com"></script>
  <script>tailwind.config = { darkMode: 'class' }</script>
  <link href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.4.0/css/all.min.css" rel="stylesheet">
  <link rel="icon" type="image/svg+xml" href="/static/favicon.svg">
  <link href="/static/style.css" rel="stylesheet">
</head>`

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!))

// HTML shell for the ReplyIQ single-page UI. All data comes from /api/*.
export const page = (user: User) => `${HEAD('ReplyIQ · Saigates Ltd')}
<body class="bg-slate-100 text-slate-800 min-h-screen">
  <div id="shell" class="min-h-screen lg:flex">
    <!-- Sidebar (dark, collapsible on small screens) -->
    <aside id="sidebar" class="sidebar bg-slate-950 text-slate-300 lg:w-60 lg:flex-shrink-0 lg:min-h-screen">
      <div class="sb-head flex items-center justify-between px-4 py-3 lg:py-4">
        <a href="/" class="flex items-center gap-2 min-w-0" data-link title="ReplyIQ">
          <span class="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-sky-500 text-white flex-shrink-0"><i class="fas fa-reply-all"></i></span>
          <span class="sb-label font-bold text-white text-lg">ReplyIQ</span>
          <span class="sb-label text-[10px] px-1.5 py-0.5 rounded bg-violet-600 text-white font-semibold">v2</span>
        </a>
        <button id="sidebar-toggle" class="lg:hidden text-slate-300 text-xl px-2" aria-label="Menu"><i class="fas fa-bars"></i></button>
        <button id="sidebar-collapse" class="hidden lg:inline-flex items-center justify-center w-7 h-7 rounded-md text-slate-400 hover:text-white hover:bg-slate-800" aria-label="Collapse sidebar" title="Collapse sidebar"><i class="fas fa-angles-left text-xs"></i></button>
      </div>
      <div class="sb-label px-4 pb-3 hidden lg:block">
        <div class="rounded-md bg-slate-800 px-3 py-2 text-xs text-slate-200 flex items-center gap-2"><span class="text-[10px] font-bold px-1 rounded bg-slate-700">GB</span> Saigates Ltd <span class="text-slate-500">· Amazon UK</span></div>
      </div>
      <nav id="side-nav" class="side-nav hidden lg:block px-2 pb-4 text-sm">
        <a href="/" data-link data-nav="dashboard" class="nav-tab" title="Dashboard"><i class="fas fa-gauge w-5"></i><span class="nav-label">Dashboard</span> <span class="nav-badge nav-badge-violet" data-badge="approvals" title="Replies awaiting approval"></span></a>
        <a href="/inbox" data-link data-nav="messages" class="nav-tab" title="Inbox"><i class="fas fa-inbox w-5"></i><span class="nav-label">Inbox</span> <span class="nav-badge" data-badge="messages"></span></a>
        <div class="nav-sub" id="inbox-folders">
          <a href="/inbox/open" data-link data-folder="open" class="nav-tab nav-sub-tab" title="Open"><i class="fas fa-envelope-open w-5"></i><span class="nav-label">Open</span> <span class="nav-badge" data-badge="folder-open"></span></a>
          <a href="/inbox/awaiting_customer" data-link data-folder="awaiting_customer" class="nav-tab nav-sub-tab" title="Awaiting customer"><i class="fas fa-hourglass-half w-5"></i><span class="nav-label">Awaiting customer</span> <span class="nav-badge nav-badge-muted" data-badge="folder-awaiting_customer"></span></a>
          <a href="/inbox/update_customer" data-link data-folder="update_customer" class="nav-tab nav-sub-tab" title="Update customer"><i class="fas fa-bell w-5"></i><span class="nav-label">Update customer</span> <span class="nav-badge nav-badge-amber" data-badge="folder-update_customer"></span></a>
          <a href="/inbox/resolved" data-link data-folder="resolved" class="nav-tab nav-sub-tab" title="Resolved"><i class="fas fa-circle-check w-5"></i><span class="nav-label">Resolved</span></a>
          ${user.role === 'manager' ? `<a href="/inbox/staff_sent" data-link data-folder="staff_sent" class="nav-tab nav-sub-tab" title="Sent by staff without manager approval"><i class="fas fa-user-clock w-5"></i><span class="nav-label">Sent by staff, no manager</span></a>` : ''}
          ${user.role === 'manager' ? `<a href="/inbox/archived" data-link data-folder="archived" class="nav-tab nav-sub-tab" title="Archive"><i class="fas fa-box-archive w-5"></i><span class="nav-label">Archive</span></a>` : ''}
        </div>
        <a href="/atoz" data-link data-nav="atoz" class="nav-tab" title="A-to-Z claims"><i class="fas fa-scale-balanced w-5"></i><span class="nav-label">A-to-Z claims</span> <span class="nav-badge" data-badge="atoz"></span></a>
        <a href="/returns" data-link data-nav="returns" class="nav-tab" title="Returns"><i class="fas fa-rotate-left w-5"></i><span class="nav-label">Returns</span> <span class="nav-badge" data-badge="returns"></span></a>
        <a href="/returns/refunds" data-link data-nav="refunds" class="nav-tab nav-sub-tab" title="Refunds without return"><i class="fas fa-money-bill-transfer w-5"></i><span class="nav-label">Refunds, no return</span> <span class="nav-badge nav-badge-red" data-badge="refund-alerts"></span></a>
        <a href="/chargebacks" data-link data-nav="chargebacks" class="nav-tab" title="Chargebacks"><i class="fas fa-credit-card w-5"></i><span class="nav-label">Chargebacks</span> <span class="nav-badge" data-badge="chargebacks"></span></a>
        <a href="/carriers" data-link data-nav="carriers" class="nav-tab" title="Carrier desk"><i class="fas fa-truck-fast w-5"></i><span class="nav-label">Carrier desk</span> <span class="nav-badge" data-badge="carriers"></span></a>
        <a href="/invoices" data-link data-nav="invoices" class="nav-tab" title="Invoices"><i class="fas fa-file-invoice w-5"></i><span class="nav-label">Invoices</span></a>
        <div class="nav-group px-3 pt-4 pb-1 text-[10px] uppercase tracking-wider text-slate-500">Reference</div>
        <a href="/policy" data-link data-nav="policy" class="nav-tab" title="Reply policy"><i class="fas fa-book w-5"></i><span class="nav-label">Reply policy</span></a>
        <a href="/decision-trees" data-link data-nav="trees" class="nav-tab" title="Decision Trees"><i class="fas fa-sitemap w-5"></i><span class="nav-label">Decision Trees</span></a>
        <a href="/templates" data-link data-nav="templates" class="nav-tab" title="Reply templates"><i class="fas fa-file-lines w-5"></i><span class="nav-label">Templates</span></a>
        <a href="/knowledge" data-link data-nav="knowledge" class="nav-tab" title="Knowledge base"><i class="fas fa-brain w-5"></i><span class="nav-label">Knowledge base</span> <span class="nav-badge nav-badge-muted" data-badge="kb"></span></a>
        <div class="nav-group px-3 pt-4 pb-1 text-[10px] uppercase tracking-wider text-slate-500">Setup</div>
        <a href="/settings" data-link data-nav="settings" class="nav-tab" title="Settings"><i class="fas fa-gear w-5"></i><span class="nav-label">Settings</span></a>
        <a href="/gmail" data-link data-nav="gmail" class="nav-tab" title="Gmail"><i class="fab fa-google w-5"></i><span class="nav-label">Gmail</span></a>
        ${user.role === 'manager' ? `<a href="/staff" data-link data-nav="staff" class="nav-tab" title="Team"><i class="fas fa-users w-5"></i><span class="nav-label">Team</span></a>` : ''}
        <div class="sb-user mt-6 px-3 pt-3 border-t border-slate-800 flex items-center gap-2">
          <span class="inline-flex items-center justify-center w-8 h-8 rounded-full flex-shrink-0 ${user.role === 'manager' ? 'bg-violet-500' : 'bg-sky-600'} text-white text-xs font-bold" title="${esc(user.name)} · ${esc(user.role)}">${esc(user.name.replace(/[^\p{L}\s]/gu, '').trim().split(/\s+/).map((p) => p[0] || '').join('').slice(0, 2).toUpperCase())}</span>
          <span class="sb-label min-w-0"><span class="block text-white text-sm truncate">${esc(user.name)}</span><span class="block text-[10px] text-emerald-400 uppercase">● ${esc(user.role)}</span></span>
          <button id="change-pw-btn" class="sb-label ml-auto text-slate-400 hover:text-white" title="Change password"><i class="fas fa-key"></i></button>
          <button id="logout-btn" class="sb-label ml-2 text-slate-400 hover:text-white" title="Sign out"><i class="fas fa-right-from-bracket"></i></button>
        </div>
      </nav>
    </aside>

    <div class="flex-1 min-w-0 flex flex-col">
      <header id="app-header" class="bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-3">
        <div class="relative flex-1 max-w-md">
          <i class="fas fa-magnifying-glass absolute left-3 top-2.5 text-slate-400 text-xs"></i>
          <input id="global-search" class="w-full rounded-md border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-sm" placeholder="Search order ID, name, subject…">
        </div>
        <span id="header-clock" class="font-mono text-xs text-slate-500 hidden md:inline ml-auto"></span>
        <button id="theme-toggle" class="inline-flex items-center justify-center w-8 h-8 rounded-md border border-slate-200 text-slate-500 hover:bg-slate-100" aria-label="Toggle dark mode" title="Dark / light mode"><i class="fas fa-moon"></i></button>
      </header>
      <main id="app" class="flex-1 min-w-0 p-3 sm:p-5">
        <p class="text-slate-500"><i class="fas fa-spinner fa-spin mr-2"></i>Loading…</p>
      </main>
    </div>
  </div>

  <div id="toast" class="fixed bottom-4 right-4 hidden px-4 py-2 rounded-lg shadow-lg text-sm text-white z-50"></div>

  <script>window.CURRENT_USER = ${JSON.stringify({ id: user.id, name: user.name, role: user.role, email: user.email })};</script>
  <script src="https://cdn.jsdelivr.net/npm/axios@1.6.0/dist/axios.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/marked@12.0.0/marked.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/dayjs@1.11.10/dayjs.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/dayjs@1.11.10/plugin/relativeTime.js"></script>
  <script>dayjs.extend(window.dayjs_plugin_relativeTime)</script>
  <script src="/static/carrier.js"></script>
  <script src="/static/returns.js"></script>
  <script src="/static/shopify.js"></script>
  <script src="/static/ebay.js"></script>
  <script src="/static/invoice-parser.js"></script>
  <script src="/static/invoice-pdf.js"></script>
  <script src="/static/invoices.js"></script>
  <script src="/static/app.js"></script>
</body>
</html>`

export const loginPage = () => `${HEAD('Sign in · ReplyIQ')}
<body class="bg-slate-900 min-h-screen flex items-center justify-center p-4">
  <style>#login-card .hidden{display:none}</style>
  <main id="login-card" class="w-full max-w-sm bg-white rounded-2xl shadow-xl p-8">
    <div class="flex items-center gap-3 mb-6">
      <span class="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-amber-400 text-slate-900 text-lg"><i class="fas fa-reply-all"></i></span>
      <div>
        <h1 class="font-bold text-xl leading-tight">ReplyIQ</h1>
        <p class="text-xs text-slate-500">Saigates Ltd · Staff sign in</p>
      </div>
    </div>
    <form id="login-form" class="space-y-4" autocomplete="on">
      <div>
        <label for="email" class="field-label">Work email</label>
        <input id="email" name="email" type="email" required autocomplete="username" class="field-input" placeholder="you@saigates.co.uk">
      </div>
      <div>
        <label for="password" class="field-label">Password</label>
        <input id="password" name="password" type="password" required autocomplete="current-password" class="field-input">
      </div>
      <button id="login-btn" type="submit" class="w-full py-2.5 rounded-md bg-slate-900 text-white font-medium hover:bg-slate-800">
        Sign in
      </button>
    </form>

    <form id="mfa-form" class="hidden space-y-4" autocomplete="off">
      <h2 class="font-semibold">Enter your sign-in code</h2>
      <p class="text-sm text-slate-600">Open your authenticator app and type the 6-digit code for <strong>ReplyIQ</strong>.</p>
      <input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required class="field-input text-center text-2xl tracking-widest font-mono" placeholder="000000">
      <button type="submit" class="w-full py-2.5 rounded-md bg-slate-900 text-white font-medium hover:bg-slate-800">Continue</button>
    </form>

    <form id="mfa-setup-form" class="hidden space-y-3" autocomplete="off">
      <h2 class="font-semibold">Set up two-step sign-in</h2>
      <p class="text-sm text-slate-600">ReplyIQ now needs a code from an authenticator app each time you sign in. Install <strong>Google Authenticator</strong> or <strong>Microsoft Authenticator</strong> on your phone, tap <strong>+</strong> and scan this code.</p>
      <div id="mfa-qr" class="flex justify-center py-2"></div>
      <p class="text-xs text-slate-500">Can't scan? Choose "enter a setup key" and type: <span id="mfa-secret" class="font-mono text-slate-800 select-all break-all"></span></p>
      <label class="field-label" for="setup-code">Then enter the 6-digit code the app shows</label>
      <input id="setup-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required class="field-input text-center text-2xl tracking-widest font-mono" placeholder="000000">
      <button type="submit" class="w-full py-2.5 rounded-md bg-slate-900 text-white font-medium hover:bg-slate-800">Turn on and continue</button>
    </form>

    <form id="pw-form" class="hidden space-y-3" autocomplete="on">
      <h2 class="font-semibold">Choose a new password</h2>
      <p id="pw-why" class="text-sm text-slate-600">Your password needs changing before you continue.</p>
      <div><label class="field-label" for="pw-current">Current password</label><input id="pw-current" name="current" type="password" required autocomplete="current-password" class="field-input"></div>
      <div><label class="field-label" for="pw-next">New password</label><input id="pw-next" name="next" type="password" required minlength="12" autocomplete="new-password" class="field-input"></div>
      <div><label class="field-label" for="pw-confirm">Confirm new password</label><input id="pw-confirm" name="confirm" type="password" required autocomplete="new-password" class="field-input"></div>
      <p class="text-xs text-slate-500">At least 12 characters, with upper and lower case letters, a number and a special character (for example ! or -). Passwords are changed every 12 months.</p>
      <button type="submit" class="w-full py-2.5 rounded-md bg-slate-900 text-white font-medium hover:bg-slate-800">Save and continue</button>
    </form>

    <p id="login-error" class="hidden mt-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2"></p>
    <p id="step-out" class="hidden mt-4 text-xs text-center"><a href="#" class="underline text-slate-500 hover:text-slate-700">Cancel and sign out</a></p>
    <p class="mt-6 text-xs text-slate-400 text-center"><i class="fas fa-lock mr-1"></i>Staff only. Access is logged.</p>
    <p class="mt-2 text-xs text-slate-400 text-center"><a href="/privacy" class="underline hover:text-slate-600">Privacy policy</a> · Saigates Ltd</p>
  </main>
  <script src="https://cdn.jsdelivr.net/npm/axios@1.6.0/dist/axios.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js"></script>
  <script>
    const $ = (id) => document.getElementById(id)
    const err = $('login-error')
    const forms = { login: $('login-form'), mfa_verify: $('mfa-form'), mfa_setup: $('mfa-setup-form'), password_change: $('pw-form') }
    const fail = (ex, fallback) => { err.textContent = ex.response?.data?.error || fallback; err.classList.remove('hidden') }
    const done = () => {
      // Only ever go to a page on this site (pen test 20 Nov 2026: "/\\evil.com" and tab tricks used to leave it).
      let dest = '/'
      try { const u = new URL(new URLSearchParams(location.search).get('next') || '/', location.origin); if (u.origin === location.origin) dest = u.pathname + u.search + u.hash } catch {}
      location.href = dest
    }
    async function show(stage) {
      if (stage === 'full') return done()
      err.classList.add('hidden')
      for (const [k, f] of Object.entries(forms)) f.classList.toggle('hidden', k !== stage)
      $('step-out').classList.toggle('hidden', stage === 'login')
      if (stage === 'mfa_setup') {
        try {
          const { data } = await axios.post('/api/auth/mfa/setup')
          const qr = qrcode(0, 'M'); qr.addData(data.otpauth); qr.make()
          $('mfa-qr').innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2 })
          $('mfa-secret').textContent = data.secret.replace(/(.{4})/g, '$1 ').trim()
        } catch (ex) { fail(ex, 'Could not start setup') }
      }
      const first = forms[stage]?.querySelector('input'); if (first) first.focus()
    }
    const busy = (form, on) => { const b = form.querySelector('button[type=submit]'); b.disabled = on; b.classList.toggle('opacity-60', on) }
    forms.login.addEventListener('submit', async (e) => {
      e.preventDefault(); err.classList.add('hidden'); busy(forms.login, true)
      try {
        const { data } = await axios.post('/api/auth/login', { email: forms.login.email.value, password: forms.login.password.value })
        forms.login.password.value = ''
        show(data.next || 'full')
      } catch (ex) { fail(ex, 'Sign in failed') } finally { busy(forms.login, false) }
    })
    for (const [stage, path] of [['mfa_verify', '/api/auth/mfa/verify'], ['mfa_setup', '/api/auth/mfa/enable']]) {
      forms[stage].addEventListener('submit', async (e) => {
        e.preventDefault(); err.classList.add('hidden'); busy(forms[stage], true)
        try { const { data } = await axios.post(path, { code: forms[stage].code.value }); show(data.next) }
        catch (ex) {
          if (ex.response?.status === 401 && /Authentication required/.test(ex.response?.data?.error || '')) return show('login')
          forms[stage].code.value = ''; fail(ex, 'That code did not work')
        } finally { busy(forms[stage], false) }
      })
    }
    forms.password_change.addEventListener('submit', async (e) => {
      e.preventDefault(); err.classList.add('hidden')
      const f = forms.password_change
      if (f.next.value !== f.confirm.value) return fail({}, 'The new passwords do not match')
      busy(f, true)
      try { await axios.post('/api/auth/password', { current: f.current.value, next: f.next.value }); done() }
      catch (ex) { fail(ex, 'Could not change the password') } finally { busy(f, false) }
    })
    $('step-out').querySelector('a').onclick = async (e) => { e.preventDefault(); await axios.post('/api/auth/logout').catch(() => {}); location.reload() }
    // Part-way through signing in (e.g. after a reload)? Carry on from that step.
    axios.get('/api/auth/me').then(({ data }) => { if (data.stage && data.stage !== 'full') show(data.stage) }).catch(() => {})
  </script>
</body>
</html>`

export const setupPage = () => `${HEAD('First-run setup · ReplyIQ')}
<body class="bg-slate-900 min-h-screen flex items-center justify-center p-4">
  <main id="setup-card" class="w-full max-w-md bg-white rounded-2xl shadow-xl p-8">
    <div class="flex items-center gap-3 mb-2">
      <span class="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-amber-400 text-slate-900 text-lg"><i class="fas fa-reply-all"></i></span>
      <div>
        <h1 class="font-bold text-xl leading-tight">ReplyIQ — first-run setup</h1>
        <p class="text-xs text-slate-500">Saigates Ltd</p>
      </div>
    </div>
    <p class="text-sm text-slate-600 mb-6">No staff accounts exist yet. Create the first <strong>manager</strong> account. This page disappears permanently once an account exists.</p>
    <form id="setup-form" class="space-y-4" autocomplete="off">
      <div><label for="name" class="field-label">Your name</label><input id="name" name="name" required class="field-input"></div>
      <div><label for="email" class="field-label">Work email</label><input id="email" name="email" type="email" required class="field-input"></div>
      <div><label for="password" class="field-label">Password (12+ characters, upper and lower case, a number and a special character)</label><input id="password" name="password" type="password" minlength="12" required autocomplete="new-password" class="field-input"></div>
      <div><label for="confirm" class="field-label">Confirm password</label><input id="confirm" name="confirm" type="password" required autocomplete="new-password" class="field-input"></div>
      <p id="setup-error" class="hidden text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2"></p>
      <button id="setup-btn" type="submit" class="w-full py-2.5 rounded-md bg-slate-900 text-white font-medium hover:bg-slate-800">Create manager account</button>
    </form>
  </main>
  <script src="https://cdn.jsdelivr.net/npm/axios@1.6.0/dist/axios.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/marked@12.0.0/marked.min.js"></script>
  <script>
    const form = document.getElementById('setup-form'), err = document.getElementById('setup-error'), btn = document.getElementById('setup-btn');
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); err.classList.add('hidden');
      if (form.password.value !== form.confirm.value) { err.textContent = 'Passwords do not match'; err.classList.remove('hidden'); return; }
      btn.disabled = true; btn.textContent = 'Creating…';
      try {
        await axios.post('/api/auth/setup', { name: form.name.value, email: form.email.value, password: form.password.value });
        location.href = '/login';
      } catch (ex) {
        err.textContent = ex.response?.data?.error || 'Setup failed'; err.classList.remove('hidden');
        btn.disabled = false; btn.textContent = 'Create manager account';
      }
    });
  </script>
</body>
</html>`

export const privacyPage = () => `${HEAD('Privacy Policy · ReplyIQ · Saigates Ltd')}
<body class="bg-slate-100 text-slate-800 min-h-screen">
  <header class="bg-slate-900 text-white">
    <div class="max-w-3xl mx-auto px-4 py-3 flex items-center gap-3">
      <span class="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-amber-400 text-slate-900"><i class="fas fa-reply-all"></i></span>
      <span><span class="font-bold text-lg leading-tight block">ReplyIQ</span><span class="text-xs text-slate-300 block">Saigates Ltd · Amazon UK Customer Service</span></span>
      <a href="/login" class="ml-auto text-sm text-slate-300 hover:text-white">Staff sign in</a>
    </div>
  </header>
  <main id="privacy-policy" class="max-w-3xl mx-auto px-4 py-10">
    <article class="bg-white rounded-xl shadow-sm p-8 space-y-6 leading-relaxed">
      <header>
        <h1 class="text-2xl font-bold">Privacy Policy</h1>
        <p class="text-sm text-slate-500 mt-1">ReplyIQ — an internal customer-service tool operated by Saigates Ltd. Last updated 20 November 2026.</p>
      </header>

      <section>
        <h2 class="font-semibold text-lg mb-2">What ReplyIQ is</h2>
        <p>ReplyIQ is used only by Saigates Ltd staff. It helps us answer messages from customers who have bought from us on Amazon UK. It is not a consumer product and has no public sign-up.</p>
      </section>

      <section>
        <h2 class="font-semibold text-lg mb-2">What data we process and why</h2>
        <ul class="list-disc pl-5 space-y-1">
          <li><strong>Customer messages.</strong> ReplyIQ reads Amazon customer messages that arrive in our Amazon Seller Central Gmail inbox (Gmail read permission) so that our staff can see and reply to them in one place, and sends staff-approved replies from that same inbox (Gmail send permission).</li>
          <li><strong>Order details</strong> for our own Amazon orders (order number, product, dates, tracking), read from Amazon's Selling Partner API or entered by staff, so that replies are accurate.</li>
          <li><strong>Buyer name and billing address</strong>, read from Amazon for one order at a time, only when a member of staff creates a VAT invoice for that order. They appear on the invoice and are stored only with the saved invoice. Each lookup is logged.</li>
          <li><strong>Staff accounts</strong> (name, work email, hashed password) so that only authorised staff can use the tool.</li>
        </ul>
        <p class="mt-2">Every reply to a customer is written as a draft and reviewed by a member of staff. A reply is sent only when a member of staff approves it and presses <strong>Send</strong>; the send goes through our Gmail account using the Gmail send permission. Nothing is sent automatically.</p>
      </section>

      <section>
        <h2 class="font-semibold text-lg mb-2">AI drafting</h2>
        <p>To help staff write replies, ReplyIQ sends a reduced version of the case to OpenAI. Before anything is sent we remove personal details: only the customer's first name is included, and surnames, email addresses, phone numbers, postal addresses and postcodes are stripped from the message text. Requests are made with OpenAI's <code>store: false</code> setting, so OpenAI does not retain the content for training or storage.</p>
        <p class="mt-2">The text sent to OpenAI may include a device's <strong>IMEI number</strong> (the 15-digit serial of a phone), for example when a customer quotes it or when we confirm a replacement handset. IMEIs are not redacted. They are sent without the customer's name or address, only the first name is ever included, and with <code>store: false</code> as above.</p>
      </section>

      <section>
        <h2 class="font-semibold text-lg mb-2">Where data is stored</h2>
        <p>Case data is stored in our Supabase (PostgreSQL) database hosted in London, United Kingdom, encrypted at rest (AES-256), and accessed through Cloudflare over HTTPS. Access requires a named staff login with a password of at least 12 characters, changed every 12 months, and a code from an authenticator app (multi-factor authentication). Sign-ins, failed sign-ins and buyer-address lookups are recorded in a security log that cannot be edited. The Google sign-in token for the connected mailbox is stored encrypted (AES-256) and is never shown in the browser. Only a manager can connect or disconnect the mailbox.</p>
      </section>

      <section>
        <h2 class="font-semibold text-lg mb-2">What we do not do</h2>
        <ul class="list-disc pl-5 space-y-1">
          <li>We do not sell personal data.</li>
          <li>We do not share data with third parties for advertising or marketing.</li>
          <li>We do not use Gmail data for any purpose other than reading and replying to our customers' messages.</li>
        </ul>
      </section>

      <section>
        <h2 class="font-semibold text-lg mb-2">Google API Services</h2>
        <p>ReplyIQ's use of information received from Google APIs adheres to the <a class="text-sky-700 underline" href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener" target="_blank">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
      </section>

      <section>
        <h2 class="font-semibold text-lg mb-2">Retention and your rights</h2>
        <p>When a case is closed and the customer has not written for 30 days (and no A-to-Z claim, chargeback or return is still open), ReplyIQ automatically removes the customer's name, email address, phone number and postal address from the case and from every stored message and draft. Whatever the case status, this happens no later than 90 days after the order shipped. VAT invoices are kept for the six years UK VAT law requires and are then deleted. Customers may ask us what we hold about them, or ask us to correct or delete it, by contacting us below.</p>
      </section>

      <section>
        <h2 class="font-semibold text-lg mb-2">Security incidents</h2>
        <p>If we discover unauthorised access to customer data we revoke access, rotate credentials, work out what was affected, and notify Amazon (security@amazon.com) within 24 hours and the Information Commissioner's Office within 72 hours where required.</p>
      </section>

      <section>
        <h2 class="font-semibold text-lg mb-2">Contact</h2>
        <p>Saigates Ltd — <a class="text-sky-700 underline" href="mailto:bijalshah.cc@gmail.com">bijalshah.cc@gmail.com</a></p>
      </section>
    </article>
    <p class="text-xs text-slate-400 mt-6 text-center">&copy; 2026 Saigates Ltd</p>
  </main>
</body>
</html>`
