// ALTUS · Sistema de Monitoreo — Dashboard web (sin dependencias)
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PROVIDERS = {
  hostinger: 'Hostinger', vercel: 'Vercel', supabase: 'Supabase', neon: 'Neon', render: 'Render', github: 'GitHub', http: 'Chequeos HTTP', otro: 'Otro',
};
const STATUS = { ok: 'OK', warning: 'Atención', critical: 'Crítico', unknown: 'Sin datos' };
const BILLING = { paid: 'Al día', due_soon: 'Próximo', overdue: 'Vencido', free: 'Gratis', unknown: 'Sin dato' };
const KIND = {
  account: 'Cuenta', subscription: 'Suscripción', payment_method: 'Método de pago', vps: 'VPS', website: 'Sitio',
  domain: 'Dominio', project: 'Proyecto', service: 'Servicio', database: 'Base de datos', repo: 'Repositorio', endpoint: 'Endpoint',
};
const PAY_TYPE = {
  domain: 'Dominio',
  hosting: 'Hosting / Cloud',
  vps: 'VPS / Servidor',
  email: 'Correo',
  database: 'Base de datos',
  platform: 'Plataforma / App',
  payment_method: 'Tarjeta / Método',
  other: 'Otro',
};
const DOM_STATUS = { ok: 'En línea', warning: 'Atención', critical: 'Caído', unknown: 'Sin datos' };

const nowInit = new Date();
const state = {
  token: localStorage.getItem('im_token') || '',
  user: null,
  tab: 'summary',
  provider: 'all',
  svcStatus: 'all',
  q: '',
  summary: null,
  resources: [],
  domains: null,
  domProvider: 'all',
  domStatus: 'all',
  domType: 'all',
  domQ: '',
  paymentsData: null,
  payView: 'calendar',
  payProvider: 'all',
  payType: 'all',
  payQ: '',
  calYear: nowInit.getFullYear(),
  calMonth: nowInit.getMonth(),
  calSelectedDay: null,
  incidents: [],
  incFilter: 'pending',
  incQ: '',
  githubData: null,
  ghFilter: 'pending',
  ghRepo: 'all',
  ghQ: '',
  users: [],
};

// ---------- Tema claro / oscuro ----------
function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('altus_theme', t);
  const btn = $('#themeBtn');
  if (btn) btn.textContent = t === 'dark' ? '☀ Claro' : '🌙 Oscuro';
  const metaTheme = $('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', t === 'dark' ? '#080d1a' : '#f3f6fc');
}
applyTheme(localStorage.getItem('altus_theme') || 'dark');
$('#themeBtn').onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

// ---------- Menú móvil ----------
function setMobileMenu(open) {
  $('#sidebar')?.classList.toggle('open', open);
  $('#sidebarBackdrop')?.classList.toggle('hidden', !open);
}
$('#menuToggle')?.addEventListener('click', () => setMobileMenu(true));
$('#sidebarClose')?.addEventListener('click', () => setMobileMenu(false));
$('#sidebarBackdrop')?.addEventListener('click', () => setMobileMenu(false));

// ---------- Permisos ----------
const isAdmin = () => state.user?.role === 'admin';
const can = (perm) => isAdmin() || !!state.user?.permissions?.[perm];
const canSeeDomainPayments = () => can('view_all_payments') || can('view_domain_payments');
const canSeeDomains = () => can('view_domains') || can('view_domain_payments');
const canSeeServices = () => can('view_services');
const canSeeGithub = () => can('view_github');
const canManagePayments = () => can('manage_payments');
const canRefresh = () => can('trigger_refresh');

// ---------- API ----------
async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(path, {
    ...opts,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* noop */ }
  if (res.status === 401 && !opts.noRedirect) {
    state.token = '';
    state.user = null;
    localStorage.removeItem('im_token');
    showAuth('login', data?.error || 'Sesión expirada. Inicia sesión nuevamente.');
    throw new Error('401');
  }
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

// ---------- formato ----------
const fmtNum = (v, d = 1) => (v == null ? '—' : Number(v).toLocaleString('es-MX', { maximumFractionDigits: d }));
const fmtMoney = (v, c = 'USD') => (v == null ? '—' : `${Number(v).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${c}`);
const fmtDate = (iso) => {
  if (!iso) return '—';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dt = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(iso);
  return dt.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
};
const dateKey = (iso) => {
  if (!iso) return null;
  const m = String(iso).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
};
const todayKey = () => {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
};
const monthLabel = (y, m) => {
  const s = new Date(y, m, 1).toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const sumByCurrency = (items) => {
  const totals = {};
  for (const p of items) {
    if (p.amount && p.currency && p.state !== 'free') {
      totals[p.currency] = Math.round(((totals[p.currency] || 0) + Number(p.amount)) * 100) / 100;
    }
  }
  return totals;
};
const formatTotals = (totals) => {
  const e = Object.entries(totals || {});
  return e.length ? e.map(([c, v]) => `<b>${fmtMoney(v, c)}</b>`).join(' + ') : '<span class="muted">Sin monto registrado</span>';
};
const ago = (iso) => {
  if (!iso) return '—';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'hace segundos';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} d`;
};
const days = (d) => (d == null ? '' : d < 0 ? `vencido hace ${-d} d` : d === 0 ? 'hoy' : d === 1 ? 'mañana' : `en ${d} días`);
const pill = (s, txt) => `<span class="pill ${s}">${esc(txt ?? STATUS[s] ?? s)}</span>`;
const sevOf = (pct) => (pct >= 95 ? 'critical' : pct >= 80 ? 'warning' : '');
const initialsOf = (name = '') => name.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() || '').join('') || 'A';

function metricBar(m) {
  if (m.pct == null || m.limit == null) return '';
  return `<div class="bar"><div class="lbl"><span>${esc(m.label)}</span><b>${fmtNum(m.value)} / ${fmtNum(m.limit)} ${esc(m.unit)} · ${fmtNum(m.pct, 0)}%</b></div>
    <div class="track"><div class="fill ${sevOf(m.pct)}" style="width:${Math.min(100, m.pct)}%"></div></div></div>`;
}
const metricStat = (m) => `<span>${esc(m.label)}: <b>${m.unit === 'USD' || m.unit === 'MXN' ? fmtMoney(m.value, m.unit) : `${fmtNum(m.value)} ${esc(m.unit)}`}</b></span>`;

function billingLine(b) {
  if (!b) return '';
  const date = b.renewsAt || b.expiresAt;
  const d = date ? Math.floor((new Date(date) - Date.now()) / 86400000) : null;
  const parts = [pill(b.state, BILLING[b.state])];
  if (b.plan) parts.push(`plan <b>${esc(b.plan)}</b>`);
  if (b.amount != null) parts.push(fmtMoney(b.amount, b.currency));
  if (b.monthToDate != null) parts.push(`mes: ${fmtMoney(b.monthToDate, b.currency)}`);
  if (date) parts.push(`${b.renewsAt ? 'renueva' : 'vence'} ${fmtDate(date)} (${days(d)})`);
  if (b.autoRenew != null && date) parts.push(b.autoRenew ? 'auto ✓' : 'manual');
  const [first, ...rest] = parts;
  return `<div class="billing-line">${first}<span>${rest.join(' · ')}</span></div>`;
}

// ---------- UI por usuario / rol ----------
function applyUserUI() {
  const u = state.user;
  if (!u) return;
  $('#userAvatar').textContent = initialsOf(u.name);
  $('#userName').textContent = u.name;
  $('#userRoleLabel').textContent = u.role === 'admin'
    ? 'Administrador'
    : can('view_all_payments') ? 'Acceso completo'
    : can('view_domain_payments') ? 'Pagos de dominios'
    : 'Usuario';

  $('#navServices').classList.toggle('hidden', !canSeeServices());
  $('#navDomains').classList.toggle('hidden', !canSeeDomains());
  $('#navGithub')?.classList.toggle('hidden', !canSeeGithub());
  $('#navPayments').classList.toggle('hidden', !canSeeDomainPayments());
  $('#navUsers').classList.toggle('hidden', !isAdmin());
  $('#navAdminGroup')?.classList.toggle('hidden', !isAdmin());
  $('#refreshBtn').classList.toggle('hidden', !canRefresh());
  $('#checkDomainsBtn').classList.toggle('hidden', !canRefresh());
  $('#ghSyncBtn')?.classList.toggle('hidden', !canRefresh());
  $('#ghConfigBtn')?.classList.toggle('hidden', !isAdmin());
  $('#manualPaymentPanel').classList.toggle('hidden', !canManagePayments());

  // Si la pestaña actual ya no está permitida, volver a Resumen
  if (
    (state.tab === 'services' && !canSeeServices()) ||
    (state.tab === 'domains' && !canSeeDomains()) ||
    (state.tab === 'github' && !canSeeGithub()) ||
    (state.tab === 'payments' && !canSeeDomainPayments()) ||
    (state.tab === 'users' && !isAdmin())
  ) {
    state.tab = 'summary';
  }
}

// ---------- Resumen ----------
function renderSummary() {
  const s = state.summary;
  if (!s) return;
  $('#overallDot').className = `dot ${s.overall}`;
  const lbl = $('#overallLabel');
  if (lbl) {
    lbl.textContent = s.overall === 'ok' ? 'Todo en línea'
      : s.overall === 'warning' ? 'Requiere atención'
      : s.overall === 'critical' ? 'Alertas críticas' : 'Sin datos';
  }
  $('#lastUpdate').textContent = s.refreshing
    ? `Actualizando proveedores… · ${s.total} recursos`
    : `Actualizado ${ago(s.generatedAt)} · ${s.total} recursos`;
  setRefreshBtnState(!!s.refreshing);
  const inc = $('#incBadge');
  inc.textContent = s.openIncidents; inc.classList.toggle('hidden', !s.openIncidents);

  const dSum = s.domains;
  const domBadge = $('#domBadge');
  if (domBadge) {
    const issues = dSum?.downPending ?? dSum?.down ?? 0;
    domBadge.textContent = issues;
    domBadge.classList.toggle('hidden', !issues);
  }
  const ghBadge = $('#ghBadge');
  if (ghBadge) {
    const ghUnread = s.github?.unreadEvents || 0;
    ghBadge.textContent = ghUnread;
    ghBadge.classList.toggle('hidden', !ghUnread);
  }
  const bar = $('#domainSummaryBar');
  if (bar && dSum && (dSum.total > 0 || dSum.running)) {
    const pendingDown = dSum.downPending ?? dSum.down ?? 0;
    bar.classList.remove('hidden');
    bar.innerHTML = `
      <div class="domain-bar-main">
        <div>
          <strong>Monitoreo de dominios (Hostinger y Vercel)</strong>
          <small>${dSum.running ? 'Verificando dominios…' : `Última verificación ${ago(dSum.checkedAt)}`}</small>
        </div>
        <div class="domain-bar-stats">
          <span class="pill ok">${dSum.online} en línea</span>
          ${dSum.warning ? `<span class="pill warning">${dSum.warning} atención</span>` : ''}
          ${pendingDown ? `<span class="pill critical">${pendingDown} caídos pendientes</span>` : ''}
          ${dSum.downAck ? `<span class="pill unknown">${dSum.downAck} leídos</span>` : ''}
          <span class="muted">${dSum.total} total</span>
        </div>
        <button class="small ghost" id="openDomainsBtn">Ver dominios →</button>
      </div>`;
    $('#openDomainsBtn').onclick = () => { state.domStatus = pendingDown ? 'critical' : 'all'; switchTab('domains'); };
  } else if (bar) {
    bar.classList.add('hidden');
  }

  $('#kpis').innerHTML = ['ok', 'warning', 'critical', 'unknown'].map((k) =>
    `<div class="kpi"><div class="l"><span class="dot ${k}"></span>${STATUS[k]}</div><div class="v">${s.counts[k]}</div></div>`).join('');

  $('#providerCards').innerHTML = Object.entries(PROVIDERS).filter(([id]) => id !== 'otro').map(([id, label]) => {
    const p = s.byProvider[id];
    const on = s.providersConfigured.includes(id) || p;
    if (!on) return `<div class="prov off"><div class="name"><span class="dot"></span>${label}</div><small>No configurado</small></div>`;
    const c = p?.counts || { ok: 0, warning: 0, critical: 0, unknown: 0 };
    return `<div class="prov" data-provider="${id}"><div class="name"><span class="dot ${p?.status || 'unknown'}"></span>${label}</div>
      <div class="counts"><span>${p?.total || 0} recursos</span>${c.warning ? `<span style="color:var(--warning)">${c.warning} atención</span>` : ''}${c.critical ? `<span style="color:var(--critical)">${c.critical} críticos</span>` : ''}</div></div>`;
  }).join('');
  $$('#providerCards .prov[data-provider]').forEach((el) => el.onclick = () => {
    if (!canSeeServices()) return;
    state.provider = el.dataset.provider;
    switchTab('services');
  });

  $('#attention').innerHTML = s.attention.length ? s.attention.map((r) => `
    <div class="row" data-id="${esc(r.id)}"><span class="dot ${r.status}"></span>
      <div class="main"><div>${esc(r.name)}</div><small>${PROVIDERS[r.provider]} · ${esc(r.reasons.join(' · ') || r.statusText)}</small></div>
      ${pill(r.status)}</div>`).join('') : '<div class="empty">Todo en orden ✨</div>';
  $$('#attention .row').forEach((el) => el.onclick = () => openResource(el.dataset.id));

  const upPanel = $('#upcomingPanel');
  if (s.canViewPayments) {
    upPanel.classList.remove('hidden');
    $('#upcomingTitle').innerHTML = s.paymentsScope === 'domains'
      ? 'Próximos pagos de dominios <small>30 días</small>'
      : 'Próximos pagos <small>30 días</small>';
    $('#upcoming').innerHTML = s.upcomingPayments.length
      ? s.upcomingPayments.map(paymentRow).join('')
      : '<div class="empty">Sin cobros en los próximos 30 días</div>';
    $$('#upcoming .row[data-id]').forEach((el) => el.onclick = () => openResource(el.dataset.id));
    $('#monthly').innerHTML = monthlyText(s.monthlyEstimate);
  } else {
    upPanel.classList.remove('hidden');
    $('#upcomingTitle').innerHTML = 'Próximos pagos <small>Acceso restringido</small>';
    $('#upcoming').innerHTML = '<div class="empty">Tu cuenta no tiene permiso para ver fechas de pago. Solicita acceso al administrador.</div>';
    $('#monthly').innerHTML = '';
  }

  $('#runs').innerHTML = s.runs.length ? s.runs.map((r) => `<div class="run" title="${esc(r.errors.join('\n'))}">
    <span class="dot ${r.ok ? 'ok' : 'warning'}"></span>${PROVIDERS[r.provider] || r.provider} · ${r.count} · ${ago(r.last_run)}${r.ok ? '' : ' · con errores'}</div>`).join('')
    : '<span class="muted">Aún no hay ejecuciones.</span>';
}

const monthlyText = (m) => {
  const e = Object.entries(m || {});
  return e.length ? `Gasto recurrente estimado: ${e.map(([c, v]) => `<b>${fmtMoney(v, c)}</b>/mes`).join(' + ')}` : '';
};

function paymentRow(p) {
  const typeTxt = PAY_TYPE[p.category] || 'Otro';
  const title = p.domain && p.service && p.domain !== p.service ? `${p.service} · ${p.domain}` : p.name;
  return `<div class="row" ${p.resourceId ? `data-id="${esc(p.resourceId)}"` : ''}>
    <span class="dot ${p.state === 'overdue' ? 'critical' : p.state === 'due_soon' ? 'warning' : 'ok'}"></span>
    <div class="main"><div>${esc(title)}</div><small>${PROVIDERS[p.provider] || esc(p.provider)} · ${esc(typeTxt)} · ${p.dueDate ? fmtDate(p.dueDate) : 's/fecha'} ${p.autoRenew == null ? '' : p.autoRenew ? '· automático' : '· manual'}</small></div>
    <div class="right">${p.amount != null ? fmtMoney(p.amount, p.currency) : ''}<br><small>${days(p.daysLeft)}</small></div></div>`;
}

// ---------- Servicios ----------
function renderServices() {
  const provs = ['all', ...new Set(state.resources.map((r) => r.provider))];
  $('#providerFilter').innerHTML = provs.map((p) =>
    `<button class="chip ${state.provider === p ? 'active' : ''}" data-p="${p}">${p === 'all' ? 'Todos' : PROVIDERS[p]}</button>`).join('');
  $$('#providerFilter .chip').forEach((b) => b.onclick = () => { state.provider = b.dataset.p; renderServices(); });

  const q = state.q.toLowerCase();
  const order = { critical: 0, warning: 1, unknown: 2, ok: 3 };
  const list = state.resources
    .filter((r) => state.provider === 'all' || r.provider === state.provider)
    .filter((r) => state.svcStatus === 'all' || r.status === state.svcStatus)
    .filter((r) => !q || `${r.name} ${r.kind} ${r.plan || ''} ${r.statusText}`.toLowerCase().includes(q))
    .sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));

  $('#resourceGrid').innerHTML = list.length ? list.map((r) => {
    const bars = [...r.capacity, ...r.performance].filter((m) => m.limit != null).map(metricBar).join('');
    const stats = [...r.performance, ...r.capacity].filter((m) => m.limit == null).map(metricStat).join('');
    return `<article class="card ${r.status}" data-id="${esc(r.id)}">
      <div class="card-head"><div><div class="t">${esc(r.name)}</div>
        <small>${PROVIDERS[r.provider]} · ${KIND[r.kind] || r.kind}${r.plan ? ` · ${esc(r.plan)}` : ''}${r.region ? ` · ${esc(r.region)}` : ''}</small></div>
        ${pill(r.status, r.statusText || STATUS[r.status])}</div>
      ${r.reasons.length ? `<ul class="reasons">${r.reasons.slice(0, 3).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${bars}${stats ? `<div class="stats">${stats}</div>` : ''}
      ${billingLine(r.billing)}
    </article>`;
  }).join('') : '<div class="empty">Sin resultados</div>';
  $$('#resourceGrid .card').forEach((el) => el.onclick = () => openResource(el.dataset.id));
}

// ---------- Pagos y Calendario ----------
function payTypePill(cat) {
  return `<span class="type-tag ${esc(cat || 'other')}">${esc(PAY_TYPE[cat] || 'Otro')}</span>`;
}

function payDomainCell(p) {
  if (!p.domain) return '<span class="muted">—</span>';
  const clean = p.domain.replace(/^https?:\/\//, '');
  return `<a href="https://${esc(clean)}" target="_blank" rel="noopener" data-stop>${esc(clean)} ↗</a>`;
}

function payActionsCell(p) {
  if (p.source === 'manual' && canManagePayments()) {
    return `<button class="small" data-paid="${p.manualId}" data-stop>Pagado</button> <button class="small ghost" data-edit="${p.manualId}" data-stop>Editar</button> <button class="small ghost" data-del="${p.manualId}" data-stop>✕</button>`;
  }
  return p.dashboardUrl ? `<a href="${esc(p.dashboardUrl)}" target="_blank" rel="noopener" data-stop>Abrir ↗</a>` : '';
}

function paymentTableRow(p) {
  const rowClick = p.resourceId ? `data-open-res="${esc(p.resourceId)}" class="clickable-row"` : '';
  return `<tr ${rowClick}>
    <td class="num" data-label="Fecha"><div class="cell-val"><span>${fmtDate(p.dueDate)}</span><small>${days(p.daysLeft)}</small></div></td>
    <td data-label="Tipo"><div class="cell-val">${payTypePill(p.category)}</div></td>
    <td data-label="Proveedor"><div class="cell-val"><span>${PROVIDERS[p.provider] || esc(p.provider)}${p.source === 'manual' ? ' <small>(manual)</small>' : ''}</span></div></td>
    <td data-label="Servicio"><div class="cell-val"><strong>${esc(p.service || p.name)}</strong>${p.note ? `<small>${esc(p.note)}</small>` : ''}</div></td>
    <td data-label="Dominio"><div class="cell-val">${payDomainCell(p)}</div></td>
    <td data-label="Estado"><div class="cell-val">${pill(p.state, BILLING[p.state])}</div></td>
    <td class="num" data-label="Monto"><div class="cell-val"><span>${p.amount != null ? fmtMoney(p.amount, p.currency) : '—'}</span>${p.monthToDate != null ? `<small>mes: ${fmtMoney(p.monthToDate, p.currency)}</small>` : ''}</div></td>
    <td data-label="Renovación"><div class="cell-val">${p.autoRenew == null ? '—' : p.autoRenew ? 'Automática' : 'Manual'}</div></td>
    <td class="num card-actions-cell" data-label=""><div class="cell-val">${payActionsCell(p)}</div></td>
  </tr>`;
}

function bindPaymentActions(root = document) {
  $$('[data-stop]', root).forEach((el) => el.onclick = (e) => e.stopPropagation());
  $$('[data-open-res]', root).forEach((el) => el.onclick = () => openResource(el.dataset.openRes));
  $$('[data-paid]', root).forEach((b) => b.onclick = async (e) => {
    e.stopPropagation();
    await api(`/api/manual-payments/${b.dataset.paid}/paid`, { method: 'POST' });
    toast('Fecha avanzada al siguiente periodo');
    await loadPayments();
  });
  $$('[data-del]', root).forEach((b) => b.onclick = async (e) => {
    e.stopPropagation();
    if (!confirm('¿Eliminar este pago?')) return;
    await api(`/api/manual-payments/${b.dataset.del}`, { method: 'DELETE' });
    await loadPayments();
  });
  $$('[data-edit]', root).forEach((b) => b.onclick = async (e) => {
    e.stopPropagation();
    const m = (await api('/api/manual-payments')).find((x) => String(x.id) === b.dataset.edit);
    if (!m) return;
    const f = $('#manualForm');
    for (const [k, v] of Object.entries(m)) {
      const el = f.elements[k];
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = !!v;
      else el.value = v ?? '';
    }
    f.scrollIntoView({ behavior: 'smooth' });
  });
}

async function loadPayments() {
  if (!canSeeDomainPayments()) return;
  state.paymentsData = await api('/api/payments');
  renderPayments();
}

function renderPayments() {
  if (!canSeeDomainPayments()) return;
  if (!state.paymentsData) { loadPayments(); return; }
  const { items: allItems, monthlyEstimate, scope } = state.paymentsData;

  $('#paymentsScopeBanner').classList.toggle('hidden', scope !== 'domains');
  $('#payTypeFilter').classList.toggle('hidden', scope === 'domains');

  const q = state.payQ.toLowerCase();
  const filtered = allItems.filter((p) => {
    if (state.payProvider !== 'all' && p.provider !== state.payProvider) return false;
    if (scope !== 'domains' && state.payType !== 'all' && (p.category || 'other') !== state.payType) return false;
    if (q) {
      const hay = `${p.name} ${p.service || ''} ${p.domain || ''} ${p.provider} ${PAY_TYPE[p.category] || ''} ${p.note || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const curMonthPrefix = `${state.calYear}-${String(state.calMonth + 1).padStart(2, '0')}`;
  const monthItems = filtered
    .filter((p) => (dateKey(p.dueDate) || '').startsWith(curMonthPrefix))
    .sort((a, b) => (dateKey(a.dueDate) || '').localeCompare(dateKey(b.dueDate) || ''));
  const next30 = filtered.filter((p) => p.daysLeft != null && p.daysLeft >= 0 && p.daysLeft <= 30);
  const overdue = filtered.filter((p) => p.state === 'overdue');
  const monthTotals = sumByCurrency(monthItems);
  const next30Totals = sumByCurrency(next30);
  const estEntries = Object.entries(monthlyEstimate || {});

  $('#paymentKpis').innerHTML = `
    <div class="kpi">
      <div class="l"><span class="dot ok"></span>${esc(monthLabel(state.calYear, state.calMonth))}</div>
      <div class="v">${monthItems.length}</div>
      <small>${formatTotals(monthTotals)}</small>
    </div>
    <div class="kpi">
      <div class="l"><span class="dot warning"></span>Próximos 30 días</div>
      <div class="v">${next30.length}</div>
      <small>${formatTotals(next30Totals)}</small>
    </div>
    <div class="kpi clickable" id="kpiOverdueJump">
      <div class="l"><span class="dot critical"></span>Vencidos</div>
      <div class="v">${overdue.length}</div>
      <small>${overdue.length ? 'Clic para revisar vencidos' : 'Sin pagos vencidos'}</small>
    </div>
    <div class="kpi">
      <div class="l"><span class="dot"></span>Gasto mensual est.</div>
      <div class="v" style="font-size:20px;line-height:1.4">${estEntries.length ? estEntries.map(([c, v]) => fmtMoney(v, c)).join('<br>') : '—'}</div>
      <small>Recurrentes conocidos</small>
    </div>`;
  $('#kpiOverdueJump').onclick = () => {
    if (!overdue.length) return;
    const dk = dateKey(overdue[0].dueDate);
    if (dk) {
      const [y, m] = dk.split('-').map(Number);
      state.calYear = y;
      state.calMonth = m - 1;
      state.calSelectedDay = dk;
      state.payView = 'calendar';
      renderPayments();
    } else {
      state.payView = 'all';
      renderPayments();
    }
  };

  $$('#paymentViewTabs .chip').forEach((b) => b.classList.toggle('active', b.dataset.pv === state.payView));
  $('#paymentsCalendarWrap').classList.toggle('hidden', state.payView !== 'calendar');
  $('#paymentsAgendaWrap').classList.toggle('hidden', state.payView !== 'agenda');
  $('#paymentsTablePanel').classList.toggle('hidden', state.payView === 'agenda');
  $('#paymentsMonthly').innerHTML = monthlyText(monthlyEstimate);

  if (state.payView === 'calendar') {
    const y = state.calYear;
    const m = state.calMonth;
    $('#calMonthTitle').textContent = monthLabel(y, m);
    $('#calMonthSummary').innerHTML = `${monthItems.length} pago(s) · ${formatTotals(monthTotals)}`;

    const monthCounts = new Map();
    for (const p of filtered) {
      const dk = dateKey(p.dueDate);
      if (!dk) continue;
      const mk = dk.slice(0, 7);
      monthCounts.set(mk, (monthCounts.get(mk) || 0) + 1);
    }
    const sortedMonths = [...monthCounts.keys()].sort();
    const jump = $('#calJump');
    jump.innerHTML = `<option value="">Ir a mes con pagos…</option>` + sortedMonths.map((mk) => {
      const [yy, mm] = mk.split('-').map(Number);
      const sel = mk === curMonthPrefix ? 'selected' : '';
      return `<option value="${mk}" ${sel}>${esc(monthLabel(yy, mm - 1))} (${monthCounts.get(mk)})</option>`;
    }).join('');

    const byDay = new Map();
    for (const p of monthItems) {
      const dk = dateKey(p.dueDate);
      if (!dk) continue;
      if (!byDay.has(dk)) byDay.set(dk, []);
      byDay.get(dk).push(p);
    }

    const firstDay = new Date(y, m, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const today = todayKey();
    const cells = [];

    for (let i = 0; i < startOffset; i++) cells.push('<div class="cal-cell empty-cell"></div>');
    for (let d = 1; d <= daysInMonth; d++) {
      const dk = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const evs = byDay.get(dk) || [];
      const isToday = dk === today;
      const isSel = dk === state.calSelectedDay;
      const pills = evs.slice(0, 3).map((ev) => {
        const lbl = ev.domain || ev.service || ev.name;
        return `<div class="cal-ev ${ev.state}" title="${esc(`${PAY_TYPE[ev.category] || 'Otro'} · ${PROVIDERS[ev.provider] || ev.provider} · ${ev.service || ev.name}${ev.domain ? ` (${ev.domain})` : ''}${ev.amount ? ` · ${fmtMoney(ev.amount, ev.currency)}` : ''}`)}">${esc(lbl)}</div>`;
      }).join('');
      const more = evs.length > 3 ? `<div class="cal-more">+${evs.length - 3} más</div>` : '';
      cells.push(`<div class="cal-cell ${evs.length ? 'has-events' : ''} ${isToday ? 'today' : ''} ${isSel ? 'selected' : ''}" data-day="${dk}">
        <div class="cal-day-num"><span>${d}</span>${evs.length ? `<small class="cal-cnt">${evs.length}</small>` : ''}</div>
        <div class="cal-evs">${pills}${more}</div>
      </div>`);
    }
    const trailing = (7 - (cells.length % 7)) % 7;
    for (let i = 0; i < trailing; i++) cells.push('<div class="cal-cell empty-cell"></div>');

    $('#calGrid').innerHTML = cells.join('');
    $$('#calGrid .cal-cell[data-day]').forEach((el) => el.onclick = () => {
      state.calSelectedDay = state.calSelectedDay === el.dataset.day ? null : el.dataset.day;
      renderPayments();
    });

    const showDay = state.calSelectedDay && state.calSelectedDay.startsWith(curMonthPrefix);
    const sideItems = showDay ? (byDay.get(state.calSelectedDay) || []) : monthItems;
    $('#calShowMonth').classList.toggle('hidden', !showDay);
    $('#calSideTitle').textContent = showDay
      ? `${fmtDate(state.calSelectedDay)} (${sideItems.length})`
      : `Pagos de ${monthLabel(y, m)} (${sideItems.length})`;

    $('#calSideList').innerHTML = sideItems.length ? sideItems.map((p) => `
      <div class="cal-item ${p.state}" ${p.resourceId ? `data-open-res="${esc(p.resourceId)}"` : ''}>
        <div class="cal-item-top">
          <div class="cal-item-badges">
            ${payTypePill(p.category)}
            <span class="prov-tag ${esc(p.provider)}">${PROVIDERS[p.provider] || esc(p.provider)}</span>
          </div>
          ${pill(p.state, BILLING[p.state])}
        </div>
        <div class="cal-item-title">${esc(p.service || p.name)}</div>
        ${p.domain ? `<div class="cal-item-domain">Dominio: ${payDomainCell(p)}</div>` : ''}
        <div class="cal-item-meta">
          <span>📅 ${fmtDate(p.dueDate)} (${days(p.daysLeft)})</span>
          <span>${p.amount != null ? `<b>${fmtMoney(p.amount, p.currency)}</b>` : 'Sin monto'}</span>
          <span>${p.autoRenew == null ? '' : p.autoRenew ? 'Auto ✓' : 'Manual'}</span>
        </div>
        ${p.note ? `<small class="muted">${esc(p.note)}</small>` : ''}
        <div class="cal-item-actions">${payActionsCell(p)}</div>
      </div>`).join('')
      : `<div class="empty">${showDay ? 'No hay pagos programados este día.' : 'No hay pagos en este mes para el filtro actual.'}</div>`;
    bindPaymentActions($('#calSideList'));

    $('#paymentsTableTitle').textContent = `Detalle de ${monthLabel(y, m)} (${monthItems.length})`;
    $('#paymentsTable tbody').innerHTML = monthItems.length
      ? monthItems.map(paymentTableRow).join('')
      : '<tr><td colspan="9" class="empty">Sin pagos en este mes. Usa ◀ ▶ o el selector para ir a otro mes.</td></tr>';
    bindPaymentActions($('#paymentsTable'));
  }

  if (state.payView === 'agenda') {
    const dated = filtered
      .filter((p) => dateKey(p.dueDate))
      .sort((a, b) => dateKey(a.dueDate).localeCompare(dateKey(b.dueDate)));
    const groups = new Map();
    for (const p of dated) {
      const mk = dateKey(p.dueDate).slice(0, 7);
      if (!groups.has(mk)) groups.set(mk, []);
      groups.get(mk).push(p);
    }
    const wrap = $('#paymentsAgendaWrap');
    wrap.innerHTML = groups.size ? [...groups.entries()].map(([mk, list]) => {
      const [yy, mm] = mk.split('-').map(Number);
      const tots = sumByCurrency(list);
      return `<div class="panel agenda-month">
        <div class="panel-head">
          <h2>${esc(monthLabel(yy, mm - 1))} <small>${list.length} pago(s)</small></h2>
          <div class="monthly inline">${formatTotals(tots)}</div>
        </div>
        <div class="table-wrap">
          <table class="table responsive-cards">
            <thead><tr><th>Fecha</th><th>Tipo</th><th>Proveedor</th><th>Servicio</th><th>Dominio</th><th>Estado</th><th>Monto</th><th>Renovación</th><th></th></tr></thead>
            <tbody>${list.map(paymentTableRow).join('')}</tbody>
          </table>
        </div>
      </div>`;
    }).join('') : '<div class="panel"><div class="empty">Sin pagos con fecha para este filtro</div></div>';
    bindPaymentActions(wrap);
  }

  if (state.payView === 'all') {
    $('#paymentsTableTitle').textContent = `Todos los pagos y cuentas (${filtered.length})`;
    $('#paymentsTable tbody').innerHTML = filtered.length
      ? filtered.map(paymentTableRow).join('')
      : '<tr><td colspan="9" class="empty">Sin pagos registrados</td></tr>';
    bindPaymentActions($('#paymentsTable'));
  }
}

// ---------- Incidentes ----------
async function loadIncidents() {
  state.incidents = await api('/api/incidents');
  renderIncidents();
}

function renderIncidents() {
  const list = state.incidents || [];
  const pending = list.filter((i) => !i.resolved_at && !i.read_at);
  const read = list.filter((i) => !i.resolved_at && !!i.read_at);
  const resolved = list.filter((i) => !!i.resolved_at);

  const badge = $('#incBadge');
  if (badge) {
    badge.textContent = pending.length;
    badge.classList.toggle('hidden', !pending.length);
  }

  const markAllBtn = $('#markAllReadBtn');
  if (markAllBtn) {
    markAllBtn.disabled = !pending.length;
    markAllBtn.classList.toggle('hidden', !pending.length && state.incFilter !== 'pending');
  }

  const chips = [
    { k: 'pending', l: `Pendientes (${pending.length})` },
    { k: 'read', l: `Leídos (${read.length})` },
    { k: 'resolved', l: `Resueltos (${resolved.length})` },
    { k: 'all', l: `Todos (${list.length})` },
  ];
  $('#incidentFilter').innerHTML = chips.map((c) =>
    `<button class="chip ${state.incFilter === c.k ? 'active' : ''}" data-if="${c.k}">${c.l}</button>`).join('');
  $$('#incidentFilter .chip').forEach((b) => b.onclick = () => { state.incFilter = b.dataset.if; renderIncidents(); });

  const q = state.incQ.toLowerCase();
  const base = state.incFilter === 'pending' ? pending
    : state.incFilter === 'read' ? read
    : state.incFilter === 'resolved' ? resolved : list;
  const filtered = q
    ? base.filter((i) => `${i.name} ${i.provider} ${i.message} ${i.read_by || ''}`.toLowerCase().includes(q))
    : base;

  const titles = {
    pending: `Incidentes pendientes (${filtered.length})`,
    read: `Incidentes marcados como leídos (${filtered.length})`,
    resolved: `Incidentes resueltos (${filtered.length})`,
    all: `Todos los incidentes (${filtered.length})`,
  };
  $('#incidentsTitle').textContent = titles[state.incFilter] || 'Incidentes';

  const emptyMsg = state.incFilter === 'pending'
    ? 'No hay incidentes pendientes sin leer ✨'
    : 'Sin incidentes en esta vista';

  $('#incidentList').innerHTML = filtered.length ? filtered.map((i) => {
    const isResolved = !!i.resolved_at;
    const isRead = !!i.read_at;
    const dotClass = isResolved ? 'ok' : i.severity;
    const statusBadge = isResolved
      ? `<small class="muted">resuelto ${ago(i.resolved_at)}</small>`
      : isRead
        ? `${pill('unknown', 'Leído')} <small class="muted">${i.read_by ? `por ${esc(i.read_by)}` : ''}</small>`
        : pill(i.severity, 'Pendiente');
    const actionBtn = isResolved
      ? ''
      : isRead
        ? `<button class="small ghost" data-inc-unread="${i.id}" data-stop title="Volver a pendientes">↩ Pendiente</button>`
        : `<button class="small ghost" data-inc-read="${i.id}" data-stop title="Marcar como leído">✓ Leído</button>`;

    return `<div class="row inc-row ${isRead ? 'is-read' : ''}" data-id="${esc(i.resource_id)}">
      <span class="dot ${dotClass}"></span>
      <div class="main">
        <div class="inc-title-line">${esc(i.name)} <span class="prov-tag ${esc(i.provider)}">${PROVIDERS[i.provider] || esc(i.provider)}</span></div>
        <small>${esc(i.message)}</small>
      </div>
      <div class="inc-right">
        <div class="right">
          <small>${fmtDate(i.opened_at)} ${new Date(i.opened_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}</small><br>
          ${statusBadge}
        </div>
        ${actionBtn}
      </div>
    </div>`;
  }).join('') : `<div class="empty">${emptyMsg}</div>`;

  $$('#incidentList [data-stop]').forEach((el) => el.onclick = (e) => e.stopPropagation());
  $$('#incidentList .row').forEach((el) => el.onclick = () => openResource(el.dataset.id));
  $$('#incidentList [data-inc-read]').forEach((btn) => btn.onclick = async (e) => {
    e.stopPropagation();
    btn.disabled = true;
    try {
      await api(`/api/incidents/${btn.dataset.incRead}/read`, { method: 'POST', body: { read: true } });
      await loadIncidents();
      toast('Marcado como leído');
    } catch (err) {
      toast(err.message || 'No se pudo marcar');
      btn.disabled = false;
    }
  });
  $$('#incidentList [data-inc-unread]').forEach((btn) => btn.onclick = async (e) => {
    e.stopPropagation();
    btn.disabled = true;
    try {
      await api(`/api/incidents/${btn.dataset.incUnread}/read`, { method: 'POST', body: { read: false } });
      await loadIncidents();
      toast('Movido a pendientes');
    } catch (err) {
      toast(err.message || 'No se pudo actualizar');
      btn.disabled = false;
    }
  });
}

// ---------- Dominios (Hostinger y Vercel) ----------
function sslBadge(d) {
  if (d.sslDays == null) return '<span class="muted">—</span>';
  if (d.sslDays < 0) return pill('critical', `Vencido (${-d.sslDays} d)`);
  if (d.sslDays <= 14) return pill('warning', `${d.sslDays} d`);
  return `<span class="ssl-ok">${d.sslDays} d</span>`;
}

async function loadDomains() {
  if (!canSeeDomains()) return;
  state.domains = await api('/api/domains');
  renderDomains();
}

function renderDomains() {
  if (!canSeeDomains()) return;
  const data = state.domains;
  if (!data) { loadDomains(); return; }
  const { summary: s, items, canViewDomainPayments: showPay } = data;

  $('#domPayColHead').classList.toggle('hidden', !showPay);

  const meta = $('#domainMeta');
  if (meta) {
    meta.textContent = s.running
      ? '· verificando en tiempo real…'
      : s.checkedAt ? `· verificado ${ago(s.checkedAt)} (${s.total} dominios)` : '· pendiente de primera verificación';
  }
  const checkBtn = $('#checkDomainsBtn');
  if (checkBtn) {
    checkBtn.disabled = !!s.running;
    checkBtn.textContent = s.running ? '⏳ Verificando…' : '↻ Verificar dominios';
  }

  const pendingDownTotal = s.downPending ?? s.down ?? 0;
  const domBadge = $('#domBadge');
  if (domBadge) {
    domBadge.textContent = pendingDownTotal;
    domBadge.classList.toggle('hidden', !pendingDownTotal);
  }

  const kpiCards = [
    { key: 'all', label: 'Total dominios', val: s.total, dot: 'unknown', sub: '' },
    { key: 'ok', label: 'En línea', val: s.online, dot: 'ok', sub: '' },
    { key: 'warning', label: 'Atención', val: s.warning, dot: 'warning', sub: '' },
    {
      key: 'critical',
      label: 'Caídos pendientes',
      val: pendingDownTotal,
      dot: 'critical',
      sub: s.downAck ? `${s.downAck} marcados como leídos` : '',
    },
  ];
  $('#domainKpis').innerHTML = kpiCards.map((k) => `
    <div class="kpi clickable ${state.domStatus === k.key ? 'active' : ''}" data-ds="${k.key}">
      <div class="l"><span class="dot ${k.dot}"></span>${k.label}</div>
      <div class="v">${k.val}</div>
      ${k.sub ? `<small class="muted">${k.sub}</small>` : ''}
    </div>`).join('');
  $$('#domainKpis .kpi').forEach((el) => el.onclick = () => {
    state.domStatus = state.domStatus === el.dataset.ds ? 'all' : el.dataset.ds;
    renderDomains();
  });

  const bothCount = items.filter((d) => d.providers.includes('hostinger') && d.providers.includes('vercel')).length;
  const provChips = [
    { k: 'all', l: `Todos (${s.total})` },
    { k: 'hostinger', l: `Hostinger (${s.hostinger})` },
    { k: 'vercel', l: `Vercel (${s.vercel})` },
    ...(bothCount ? [{ k: 'both', l: `En ambos (${bothCount})` }] : []),
  ];
  $('#domainProviderFilter').innerHTML = provChips.map((c) =>
    `<button class="chip ${state.domProvider === c.k ? 'active' : ''}" data-dp="${c.k}">${c.l}</button>`).join('');
  $$('#domainProviderFilter .chip').forEach((b) => b.onclick = () => { state.domProvider = b.dataset.dp; renderDomains(); });

  const vercelAppCount = items.filter((d) => !d.isCustomDomain).length;
  const typeSel = $('#domainTypeFilter');
  if (typeSel) {
    typeSel.innerHTML = `
      <option value="all">Todos los tipos (${s.total})</option>
      <option value="custom">Dominios propios (${s.custom})</option>
      ${vercelAppCount ? `<option value="vercelapp">.vercel.app (${vercelAppCount})</option>` : ''}`;
    typeSel.value = state.domType;
  }

  // Conteos de estado respetando los filtros activos de plataforma, tipo y búsqueda
  const q = state.domQ.toLowerCase();
  const baseMatches = items.filter((d) => {
    if (state.domProvider === 'both' && !(d.providers.includes('hostinger') && d.providers.includes('vercel'))) return false;
    if ((state.domProvider === 'hostinger' || state.domProvider === 'vercel') && !d.providers.includes(state.domProvider)) return false;
    if (state.domType === 'custom' && !d.isCustomDomain) return false;
    if (state.domType === 'vercelapp' && d.isCustomDomain) return false;
    if (q) {
      const hay = `${d.host} ${d.url} ${d.diagnosis} ${d.reasons.join(' ')} ${d.sources.map((x) => x.resourceName).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const stCounts = { all: baseMatches.length, ok: 0, warning: 0, critical: 0, ack: 0 };
  for (const d of baseMatches) {
    if (d.status === 'critical') {
      if (d.acknowledgedAt) stCounts.ack++;
      else stCounts.critical++;
    } else if (stCounts[d.status] !== undefined) {
      stCounts[d.status]++;
    }
  }
  const statusChips = [
    { k: 'all', l: `Todos (${stCounts.all})`, dot: '' },
    { k: 'ok', l: `En línea (${stCounts.ok})`, dot: 'ok' },
    { k: 'warning', l: `Atención (${stCounts.warning})`, dot: 'warning' },
    { k: 'critical', l: `Caídos pendientes (${stCounts.critical})`, dot: 'critical' },
    ...(stCounts.ack || state.domStatus === 'ack' ? [{ k: 'ack', l: `Caídos leídos (${stCounts.ack})`, dot: 'unknown' }] : []),
  ];
  $('#domainStatusFilter').innerHTML = statusChips.map((c) =>
    `<button class="chip chip-status ${state.domStatus === c.k ? 'active' : ''}" data-ds-chip="${c.k}">${c.dot ? `<span class="dot ${c.dot}"></span>` : ''}${c.l}</button>`).join('');
  $$('#domainStatusFilter .chip').forEach((b) => b.onclick = () => {
    state.domStatus = b.dataset.dsChip;
    renderDomains();
  });

  const ackAllBtn = $('#ackAllDownBtn');
  if (ackAllBtn) {
    ackAllBtn.classList.toggle('hidden', pendingDownTotal === 0);
  }

  const filtered = baseMatches.filter((d) => {
    if (state.domStatus === 'all') return true;
    if (state.domStatus === 'critical') return d.status === 'critical' && !d.acknowledgedAt;
    if (state.domStatus === 'ack') return d.status === 'critical' && !!d.acknowledgedAt;
    return d.status === state.domStatus;
  });

  const colSpan = showPay ? 8 : 7;
  const tbody = $('#domainsTable tbody');
  tbody.innerHTML = filtered.length ? filtered.map((d) => {
    const projectNames = d.sources.filter((x) => x.kind === 'project').map((x) => x.resourceName);
    const subParts = [];
    if (projectNames.length) subParts.push(`Proyecto: ${projectNames.join(', ')}`);
    if (d.finalUrl && d.finalUrl.replace(/\/$/, '') !== d.url.replace(/\/$/, '')) {
      subParts.push(`→ ${d.finalUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}`);
    }
    const provTags = d.providers.map((p) => `<span class="prov-tag ${p}">${PROVIDERS[p]}</span>`).join(' ');
    const codeLabel = d.httpStatus ? `HTTP ${d.httpStatus}` : (d.errorCode || '');
    const extraReasons = d.reasons.filter((r) => r !== d.diagnosis).slice(0, 2);
    const latClass = d.latencyMs != null && d.latencyMs > 1500 ? 'style="color:var(--warning)"' : '';
    const payCell = showPay
      ? `<td class="num" data-label="Fecha de pago"><div class="cell-val">${d.payment?.dueDate ? `<span>${fmtDate(d.payment.dueDate)}</span><small>${days(d.payment.daysLeft)}${d.payment.autoRenew != null ? (d.payment.autoRenew ? ' · auto' : ' · manual') : ''}</small>` : '<span class="muted">—</span>'}</div></td>`
      : '';
    const isAck = d.status === 'critical' && !!d.acknowledgedAt;
    const ackBtn = d.status === 'critical'
      ? (isAck
        ? `<button class="small ghost" data-dom-unack="${esc(d.host)}" data-stop title="Volver a pendientes">↩</button>`
        : `<button class="small ghost" data-dom-ack="${esc(d.host)}" data-stop title="Marcar caído como leído">✓ Leído</button>`)
      : '';
    return `<tr class="dom-row ${d.status} ${isAck ? 'is-read' : ''}" data-host="${esc(d.host)}">
      <td class="card-primary-cell" data-label="Dominio">
        <div class="dom-name">
          <span class="dot ${isAck ? 'unknown' : d.status}"></span>
          <strong>${esc(d.host)}</strong>
          <a href="${esc(d.url)}" target="_blank" rel="noopener" class="ext-link" title="Abrir sitio" data-stop>↗</a>
        </div>
        ${subParts.length ? `<small class="dom-sub">${esc(subParts.join(' · '))}</small>` : ''}
      </td>
      <td data-label="Plataforma"><div class="cell-val"><div class="prov-tags">${provTags}</div></div></td>
      <td data-label="Estado">
        <div class="cell-val">
          ${isAck ? pill('unknown', 'Caído · Leído') : pill(d.status, DOM_STATUS[d.status] || d.status)}
          ${codeLabel ? `<small class="muted">${esc(codeLabel)}</small>` : ''}
        </div>
      </td>
      <td class="diag" data-label="Diagnóstico">
        <div class="cell-val diag-val">
          <div>${esc(d.diagnosis)}</div>
          ${extraReasons.length ? `<small>${esc(extraReasons.join(' · '))}</small>` : ''}
          ${isAck && d.acknowledgedBy ? `<small>Leído por ${esc(d.acknowledgedBy)}</small>` : ''}
        </div>
      </td>
      ${payCell}
      <td class="num" data-label="Latencia" ${latClass}><div class="cell-val">${d.latencyMs != null ? `${fmtNum(d.latencyMs, 0)} ms` : '—'}</div></td>
      <td class="num" data-label="SSL"><div class="cell-val">${sslBadge(d)}</div></td>
      <td class="num card-actions-cell" data-label="">
        <div class="dom-actions">
          ${ackBtn}
          ${canRefresh() ? `<button class="small ghost" data-recheck="${esc(d.host)}" data-stop title="Verificar este dominio ahora">↻</button>` : ''}
        </div>
      </td>
    </tr>`;
  }).join('') : `<tr><td colspan="${colSpan}" class="empty">${s.running ? 'Verificando dominios de Hostinger y Vercel…' : 'Sin dominios para este filtro'}</td></tr>`;

  $$('#domainsTable [data-stop]').forEach((el) => el.onclick = (e) => e.stopPropagation());
  $$('#domainsTable tr[data-host]').forEach((tr) => tr.onclick = () => openDomain(tr.dataset.host));
  $$('#domainsTable [data-dom-ack]').forEach((btn) => btn.onclick = async (e) => {
    e.stopPropagation();
    btn.disabled = true;
    try {
      await api(`/api/domains/${encodeURIComponent(btn.dataset.domAck)}/ack`, { method: 'POST', body: { read: true } });
      await Promise.all([loadDomains(), loadIncidents()]);
      toast(`${btn.dataset.domAck} marcado como leído`);
    } catch (err) {
      toast(err.message || 'No se pudo marcar');
      btn.disabled = false;
    }
  });
  $$('#domainsTable [data-dom-unack]').forEach((btn) => btn.onclick = async (e) => {
    e.stopPropagation();
    btn.disabled = true;
    try {
      await api(`/api/domains/${encodeURIComponent(btn.dataset.domUnack)}/ack`, { method: 'POST', body: { read: false } });
      await Promise.all([loadDomains(), loadIncidents()]);
      toast(`${btn.dataset.domUnack} movido a pendientes`);
    } catch (err) {
      toast(err.message || 'No se pudo actualizar');
      btn.disabled = false;
    }
  });
  $$('#domainsTable [data-recheck]').forEach((btn) => btn.onclick = async (e) => {
    e.stopPropagation();
    const host = btn.dataset.recheck;
    btn.disabled = true;
    btn.textContent = '…';
    try {
      const updated = await api(`/api/domains/${encodeURIComponent(host)}/check`, { method: 'POST' });
      toast(`${host}: ${updated.diagnosis}`);
      await loadDomains();
    } catch {
      toast(`Error al verificar ${host}`);
      btn.disabled = false;
      btn.textContent = '↻';
    }
  });
}

async function openDomain(host, hours = 24) {
  const d = await api(`/api/domains/${encodeURIComponent(host)}?hours=${hours}`);
  const provTags = d.providers.map((p) => `<span class="prov-tag ${p}">${PROVIDERS[p]}</span>`).join(' ');
  const payBlock = d.canViewDomainPayments && d.payment
    ? `<div class="panel">
        <h2>Fecha de pago y renovación</h2>
        <dl class="kv">
          <dt>Próximo cobro / venc.</dt><dd><strong>${fmtDate(d.payment.dueDate)}</strong> (${days(d.payment.daysLeft)})</dd>
          ${d.payment.expiresAt && d.payment.expiresAt.slice(0, 10) !== (d.payment.dueDate || '').slice(0, 10) ? `<dt>Dominio vence</dt><dd>${fmtDate(d.payment.expiresAt)}</dd>` : ''}
          <dt>Estado</dt><dd>${pill(d.payment.state, BILLING[d.payment.state])}</dd>
          ${d.payment.amount != null ? `<dt>Monto</dt><dd><b>${fmtMoney(d.payment.amount, d.payment.currency)}</b></dd>` : ''}
          ${d.payment.autoRenew != null ? `<dt>Renovación</dt><dd>${d.payment.autoRenew ? 'Automática ✓' : 'Manual'}</dd>` : ''}
        </dl>
      </div>`
    : '';

  $('#drawerBody').innerHTML = `
    <div>
      <small>Monitor de dominio · ${provTags}</small>
      <h3>${esc(d.host)}</h3>
    </div>
    <div class="drawer-status-row">
      ${pill(d.status, `${DOM_STATUS[d.status] || d.status}${d.httpStatus ? ` · HTTP ${d.httpStatus}` : ''}${d.acknowledgedAt ? ' · Leído' : ''}`)}
      <div class="toolbar-group">
        ${d.status === 'critical' ? `<button class="small ghost" id="drawerAckBtn">${d.acknowledgedAt ? '↩ Pendiente' : '✓ Marcar leído'}</button>` : ''}
        ${canRefresh() ? '<button class="small ghost" id="drawerRecheckBtn">↻ Verificar ahora</button>' : ''}
      </div>
    </div>
    <div class="panel">
      <h2>Diagnóstico</h2>
      <p style="margin:0 0 8px"><strong>${esc(d.diagnosis)}</strong></p>
      ${d.reasons?.length ? `<ul class="reasons">${d.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="muted" style="margin:0">Respondiendo normalmente sin incidencias.</p>'}
    </div>
    ${payBlock}
    <div class="range">${[24, 168, 720].map((h) => `<button class="small ${h === hours ? '' : 'ghost'}" data-dh="${h}">${h === 24 ? '24 h' : h === 168 ? '7 días' : '30 días'}</button>`).join('')}</div>
    <div class="panel chart-wrap">
      <div class="lbl"><span>Latencia HTTP</span><b>${d.latencyMs != null ? `${fmtNum(d.latencyMs, 0)} ms` : '—'}</b></div>
      ${sparkline(d.latencyHistory || [], 'ms')}
    </div>
    <div class="panel">
      <h2>Detalles técnicos</h2>
      <dl class="kv">
        <dt>URL probada</dt><dd><a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.url)} ↗</a></dd>
        ${d.finalUrl ? `<dt>URL final</dt><dd><a href="${esc(d.finalUrl)}" target="_blank" rel="noopener">${esc(d.finalUrl)} ↗</a></dd>` : ''}
        <dt>Estado HTTP</dt><dd>${d.httpStatus ?? 'Sin respuesta'}${d.errorCode ? ` (${esc(d.errorCode)})` : ''}</dd>
        <dt>Latencia</dt><dd>${d.latencyMs != null ? `${fmtNum(d.latencyMs, 0)} ms` : '—'}</dd>
        <dt>Certificado SSL</dt><dd>${d.sslExpiresAt ? `${fmtDate(d.sslExpiresAt)} (${days(d.sslDays)})${d.sslIssuer ? ` · ${esc(d.sslIssuer)}` : ''}` : 'No disponible'}</dd>
        <dt>Última revisión</dt><dd>${ago(d.checkedAt)}</dd>
      </dl>
    </div>
    <div class="panel">
      <h2>Recursos vinculados</h2>
      <div class="list">
        ${(d.sources || []).map((s) => `
          <div class="row" data-src-id="${esc(s.resourceId)}">
            <span class="dot ${s.providerStatus}"></span>
            <div class="main">
              <div>${esc(s.resourceName)} <small>· ${PROVIDERS[s.provider]} · ${KIND[s.kind] || s.kind}</small></div>
              <small>${esc(s.providerReasons?.join(' · ') || s.providerStatusText)}</small>
            </div>
            ${s.dashboardUrl ? `<a href="${esc(s.dashboardUrl)}" target="_blank" rel="noopener" class="small" data-stop>Panel ↗</a>` : ''}
          </div>`).join('')}
      </div>
    </div>
    ${d.incidents?.length ? `<div class="panel"><h2>Historial de incidentes</h2>${d.incidents.map((i) => `<div class="row"><span class="dot ${i.resolved_at ? 'ok' : i.severity}"></span>
      <div class="main"><div>${esc(i.message)}</div><small>${fmtDate(i.opened_at)}${i.resolved_at ? ` → ${fmtDate(i.resolved_at)}` : ' · abierto'}</small></div></div>`).join('')}</div>` : ''}`;

  $$('#drawerBody [data-dh]').forEach((b) => b.onclick = () => openDomain(host, Number(b.dataset.dh)));
  $$('#drawerBody [data-stop]').forEach((el) => el.onclick = (e) => e.stopPropagation());
  $$('#drawerBody [data-src-id]').forEach((el) => el.onclick = () => openResource(el.dataset.srcId));
  const ackBtn = $('#drawerAckBtn');
  if (ackBtn) {
    ackBtn.onclick = async () => {
      ackBtn.disabled = true;
      const nextRead = !d.acknowledgedAt;
      await api(`/api/domains/${encodeURIComponent(host)}/ack`, { method: 'POST', body: { read: nextRead } });
      await Promise.all([openDomain(host, hours), loadDomains(), loadIncidents()]);
      toast(nextRead ? `${host} marcado como leído` : `${host} movido a pendientes`);
    };
  }
  const reBtn = $('#drawerRecheckBtn');
  if (reBtn) {
    reBtn.onclick = async () => {
      reBtn.disabled = true; reBtn.textContent = '⏳ Verificando…';
      await api(`/api/domains/${encodeURIComponent(host)}/check`, { method: 'POST' });
      await Promise.all([openDomain(host, hours), loadDomains()]);
      toast(`Dominio ${host} actualizado`);
    };
  }
  $('#drawer').classList.remove('hidden');
}

// ---------- Usuarios y Permisos (Admin) ----------
function permSwitch(uid, key, checked, disabled) {
  return `<label class="switch">
    <input type="checkbox" data-uid="${uid}" data-perm="${key}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
    <span class="slider"></span>
  </label>`;
}

async function loadUsers() {
  if (!isAdmin()) return;
  state.users = await api('/api/users');
  renderUsers();
}

function renderUsers() {
  if (!isAdmin()) return;
  const users = state.users || [];
  const admins = users.filter((u) => u.role === 'admin').length;
  const withDomPay = users.filter((u) => u.permissions?.view_domain_payments || u.role === 'admin').length;
  const actives = users.filter((u) => u.active).length;

  $('#userKpis').innerHTML = `
    <div class="kpi"><div class="l"><span class="dot"></span>Total usuarios</div><div class="v">${users.length}</div></div>
    <div class="kpi"><div class="l"><span class="dot ok"></span>Activos</div><div class="v">${actives}</div></div>
    <div class="kpi"><div class="l"><span class="dot ok"></span>Con pagos de dominios</div><div class="v">${withDomPay}</div></div>
    <div class="kpi"><div class="l"><span class="dot warning"></span>Administradores</div><div class="v">${admins}</div></div>`;

  const tbody = $('#usersTable tbody');
  tbody.innerHTML = users.map((u) => {
    const isSelf = u.id === state.user?.id;
    const isAdm = u.role === 'admin';
    const p = u.permissions || {};
    return `<tr>
      <td>
        <div class="user-cell">
          <span class="avatar">${esc(initialsOf(u.name))}</span>
          <div>
            <strong>${esc(u.name)} ${isSelf ? '<small>(tú)</small>' : ''}</strong>
            <small>${esc(u.email)} · ${u.lastLoginAt ? `último acceso ${ago(u.lastLoginAt)}` : 'sin accesos aún'}</small>
          </div>
        </div>
      </td>
      <td>
        <select class="small" data-role-uid="${u.id}" ${isSelf ? 'disabled title="No puedes cambiar tu propio rol"' : ''}>
          <option value="member" ${u.role === 'member' ? 'selected' : ''}>Usuario</option>
          <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option>
        </select>
      </td>
      <td>${permSwitch(u.id, 'view_domain_payments', p.view_domain_payments, isAdm)}</td>
      <td>${permSwitch(u.id, 'view_all_payments', p.view_all_payments, isAdm)}</td>
      <td>${permSwitch(u.id, 'manage_payments', p.manage_payments, isAdm)}</td>
      <td>${permSwitch(u.id, 'view_domains', p.view_domains, isAdm)}</td>
      <td>${permSwitch(u.id, 'view_services', p.view_services, isAdm)}</td>
      <td>${permSwitch(u.id, 'view_github', p.view_github, isAdm)}</td>
      <td>${permSwitch(u.id, 'trigger_refresh', p.trigger_refresh, isAdm)}</td>
      <td>${permSwitch(u.id, '__active', u.active, isSelf)}</td>
      <td class="num">
        <button class="small ghost" data-pwd-uid="${u.id}" title="Cambiar contraseña">🔑</button>
        ${!isSelf ? `<button class="small danger" data-del-uid="${u.id}" title="Eliminar usuario">✕</button>` : ''}
      </td>
    </tr>`;
  }).join('');

  $$('#usersTable [data-perm]').forEach((chk) => {
    chk.onchange = async () => {
      const uid = Number(chk.dataset.uid);
      const key = chk.dataset.perm;
      try {
        if (key === '__active') {
          await api(`/api/users/${uid}`, { method: 'PATCH', body: { active: chk.checked } });
        } else {
          await api(`/api/users/${uid}`, { method: 'PATCH', body: { permissions: { [key]: chk.checked } } });
        }
        toast('Permisos actualizados');
        await loadUsers();
      } catch (e) {
        toast(e.message || 'No se pudo actualizar');
        await loadUsers();
      }
    };
  });

  $$('#usersTable [data-role-uid]').forEach((sel) => {
    sel.onchange = async () => {
      const uid = Number(sel.dataset.roleUid);
      try {
        await api(`/api/users/${uid}`, { method: 'PATCH', body: { role: sel.value } });
        toast('Rol actualizado');
        await loadUsers();
      } catch (e) {
        toast(e.message || 'No se pudo cambiar el rol');
        await loadUsers();
      }
    };
  });

  $$('#usersTable [data-pwd-uid]').forEach((btn) => {
    btn.onclick = async () => {
      const uid = Number(btn.dataset.pwdUid);
      const pwd = prompt('Nueva contraseña (mínimo 6 caracteres):');
      if (!pwd) return;
      if (pwd.length < 6) { toast('Mínimo 6 caracteres'); return; }
      try {
        await api(`/api/users/${uid}`, { method: 'PATCH', body: { password: pwd } });
        toast('Contraseña actualizada');
      } catch (e) {
        toast(e.message || 'Error al actualizar contraseña');
      }
    };
  });

  $$('#usersTable [data-del-uid]').forEach((btn) => {
    btn.onclick = async () => {
      const uid = Number(btn.dataset.delUid);
      if (!confirm('¿Eliminar este usuario permanentemente?')) return;
      try {
        await api(`/api/users/${uid}`, { method: 'DELETE' });
        toast('Usuario eliminado');
        await loadUsers();
      } catch (e) {
        toast(e.message || 'No se pudo eliminar');
      }
    };
  });
}

// ---------- Detalle de recurso ----------
function sparkline(points, unit) {
  if (points.length < 2) return '<div class="empty">Aún no hay suficiente historial</div>';
  const W = 500, H = 90, P = 4;
  const xs = points.map((p) => p.ts), ys = points.map((p) => p.value);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = Math.min(0, ...ys), y1 = Math.max(...ys, unit === '%' ? 100 : 0) || 1;
  const X = (x) => P + ((x - x0) / (x1 - x0 || 1)) * (W - 2 * P);
  const Y = (y) => H - P - ((y - y0) / (y1 - y0 || 1)) * (H - 2 * P);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.ts).toFixed(1)},${Y(p.value).toFixed(1)}`).join('');
  const area = `${d}L${X(x1)},${H - P}L${X(x0)},${H - P}Z`;
  const guide = unit === '%' ? `<line x1="${P}" x2="${W - P}" y1="${Y(80)}" y2="${Y(80)}" stroke="var(--warning)" stroke-dasharray="3 4" stroke-width="1"/>` : '';
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${guide}
    <path d="${area}" fill="var(--accent-2)" opacity=".15"/><path d="${d}" fill="none" stroke="var(--accent-2)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}

async function openResource(id, hours = 24) {
  if (id.startsWith('domain:')) return openDomain(id.slice(7), hours);
  const r = await api(`/api/resources/${encodeURIComponent(id)}`);
  const metrics = [...r.performance, ...r.capacity];
  const hist = await Promise.all(metrics.map((m) => api(`/api/resources/${encodeURIComponent(id)}/history?key=${m.key}&hours=${hours}`)));
  const details = Object.entries(r.details || {}).filter(([, v]) => v != null && v !== '');
  $('#drawerBody').innerHTML = `
    <div><small>${PROVIDERS[r.provider]} · ${KIND[r.kind] || r.kind}</small><h3>${esc(r.name)}</h3></div>
    <div>${pill(r.status, `${STATUS[r.status]} · ${r.statusText}`)}</div>
    ${r.reasons.length ? `<ul class="reasons">${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <div class="range">${[24, 168, 720].map((h) => `<button class="small ${h === hours ? '' : 'ghost'}" data-h="${h}">${h === 24 ? '24 h' : h === 168 ? '7 días' : '30 días'}</button>`).join('')}</div>
    ${metrics.map((m, i) => `<div class="panel chart-wrap"><div class="lbl"><span>${esc(m.label)}</span>
      <b>${fmtNum(m.value)} ${esc(m.unit)}${m.limit != null ? ` / ${fmtNum(m.limit)} (${fmtNum(m.pct, 0)}%)` : ''}</b></div>
      ${sparkline(hist[i], m.pct != null ? '%' : m.unit)}</div>`).join('')}
    ${r.billing ? `<div class="panel"><h2>Facturación</h2>${billingLine(r.billing)}${r.billing.note ? `<p class="muted">${esc(r.billing.note)}</p>` : ''}</div>` : ''}
    <div class="panel"><h2>Detalles</h2><dl class="kv">
      ${r.plan ? `<dt>Plan</dt><dd>${esc(r.plan)}</dd>` : ''}${r.region ? `<dt>Región</dt><dd>${esc(r.region)}</dd>` : ''}
      ${details.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</dd>`).join('')}
      <dt>Revisado</dt><dd>${ago(r.checkedAt)}</dd></dl>
      <p>${r.dashboardUrl ? `<a href="${esc(r.dashboardUrl)}" target="_blank" rel="noopener">Abrir en ${PROVIDERS[r.provider]} ↗</a>` : ''}
      ${r.publicUrl ? ` · <a href="${esc(r.publicUrl)}" target="_blank" rel="noopener">${esc(r.publicUrl)} ↗</a>` : ''}</p></div>
    ${r.incidents?.length ? `<div class="panel"><h2>Historial de incidentes</h2>${r.incidents.map((i) => `<div class="row"><span class="dot ${i.resolved_at ? 'ok' : i.severity}"></span>
      <div class="main"><div>${esc(i.message)}</div><small>${fmtDate(i.opened_at)}${i.resolved_at ? ` → ${fmtDate(i.resolved_at)}` : ' · abierto'}</small></div></div>`).join('')}</div>` : ''}`;
  $$('#drawerBody [data-h]').forEach((b) => b.onclick = () => openResource(id, Number(b.dataset.h)));
  $('#drawer').classList.remove('hidden');
}
$$('#drawer [data-close]').forEach((el) => el.onclick = () => $('#drawer').classList.add('hidden'));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#drawer').classList.add('hidden'); });

const PAGE_TITLES = {
  summary: 'Resumen general',
  services: 'Servicios e infraestructura',
  domains: 'Monitoreo de dominios',
  github: 'GitHub · Cambios en proyectos',
  payments: 'Calendario de pagos',
  incidents: 'Incidentes y alertas',
  users: 'Usuarios y permisos',
};

// ---------- GitHub (Cambios, Repositorios y Webhook) ----------
async function loadGithub() {
  if (!canSeeGithub()) return;
  state.githubData = await api('/api/github');
  renderGithub();
}

function renderGithub() {
  if (!canSeeGithub()) return;
  const data = state.githubData;
  if (!data) { loadGithub(); return; }
  const { configured, repos, events, summary: s, config: ghCfg } = data;

  const ghBadge = $('#ghBadge');
  if (ghBadge) {
    const unreadCount = s?.unreadEvents || 0;
    ghBadge.textContent = unreadCount;
    ghBadge.classList.toggle('hidden', !unreadCount);
  }

  $('#githubSetupBanner')?.classList.toggle('hidden', configured || events.length > 0);
  const unreadEvents = events.filter((e) => !e.readAt);
  const readEvents = events.filter((e) => !!e.readAt);
  const actionErrors = events.filter((e) => e.eventType === 'workflow' && e.status !== 'ok');

  $('#githubKpis').innerHTML = `
    <div class="kpi"><div class="l"><span class="dot ok"></span>Repositorios</div><div class="v">${s.totalRepos}</div></div>
    <div class="kpi clickable ${state.ghFilter === 'pending' ? 'active' : ''}" data-ghk="pending">
      <div class="l"><span class="dot ${unreadEvents.length ? 'warning' : 'ok'}"></span>Cambios pendientes</div>
      <div class="v">${unreadEvents.length}</div>
    </div>
    <div class="kpi"><div class="l"><span class="dot"></span>Cambios últimas 24 h</div><div class="v">${s.todayEvents}</div></div>
    <div class="kpi"><div class="l"><span class="dot"></span>Última actividad</div>
      <div class="v" style="font-size:18px;line-height:1.35">${s.lastEventAt ? ago(s.lastEventAt) : '—'}</div>
      <small class="muted">${s.lastEventRepo ? esc(s.lastEventRepo) : 'Sin actividad aún'}</small>
    </div>`;
  $$('#githubKpis .kpi[data-ghk]').forEach((el) => el.onclick = () => {
    state.ghFilter = el.dataset.ghk;
    renderGithub();
  });

  const filterChips = [
    { k: 'pending', l: `Pendientes (${unreadEvents.length})` },
    { k: 'read', l: `Leídos (${readEvents.length})` },
    { k: 'all', l: `Todos (${events.length})` },
    ...(actionErrors.length ? [{ k: 'actions', l: `Errores Actions (${actionErrors.length})` }] : []),
  ];
  $('#githubFilter').innerHTML = filterChips.map((c) =>
    `<button class="chip ${state.ghFilter === c.k ? 'active' : ''}" data-ghf="${c.k}">${c.l}</button>`).join('');
  $$('#githubFilter .chip').forEach((b) => b.onclick = () => { state.ghFilter = b.dataset.ghf; renderGithub(); });

  const repoNames = [...new Set([...repos.map((r) => r.name), ...events.map((e) => e.repo)])].sort();
  const repoSel = $('#githubRepoFilter');
  if (repoSel) {
    repoSel.innerHTML = `<option value="all">Todos los repositorios (${repoNames.length})</option>` +
      repoNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    repoSel.value = repoNames.includes(state.ghRepo) ? state.ghRepo : 'all';
  }

  $('#ghMarkAllReadBtn')?.classList.toggle('hidden', !unreadEvents.length);
  $('#ghSyncBtn')?.classList.toggle('hidden', !canRefresh() || !configured);

  const q = state.ghQ.toLowerCase();
  const baseList = state.ghFilter === 'pending' ? unreadEvents
    : state.ghFilter === 'read' ? readEvents
    : state.ghFilter === 'actions' ? actionErrors
    : events;
  const filteredEvents = baseList.filter((e) => {
    if (state.ghRepo !== 'all' && e.repo !== state.ghRepo) return false;
    if (q) {
      const hay = `${e.repo} ${e.branch} ${e.actor} ${e.title} ${(e.commits || []).map((c) => c.message).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const typeLabel = { push: 'Push', workflow: 'Actions', pull_request: 'Pull Request' };
  $('#githubFeedTitle').textContent = `Actividad y cambios (${filteredEvents.length})`;
  $('#githubFeed').innerHTML = filteredEvents.length ? filteredEvents.map((e) => {
    const isRead = !!e.readAt;
    const commitsHtml = (e.commits || []).slice(0, 4).map((c) => `
      <div class="gh-commit">
        <code>${esc(c.sha)}</code>
        <span>${esc(c.message)}</span>
      </div>`).join('');
    const readBtn = isRead
      ? `<button class="small ghost" data-gh-unread="${e.id}" title="Volver a pendientes">↩ Pendiente</button>`
      : `<button class="small ghost" data-gh-read="${e.id}" title="Marcar como leído">✓ Leído</button>`;
    return `<article class="gh-event ${esc(e.status)} ${isRead ? 'is-read' : ''}">
      <div class="gh-event-head">
        <div class="gh-event-left">
          <span class="dot ${isRead ? 'unknown' : e.status}"></span>
          <strong>${esc(e.repo)}</strong>
          ${e.branch ? `<span class="gh-branch">${esc(e.branch)}</span>` : ''}
          ${pill(e.status === 'ok' ? 'paid' : e.status, typeLabel[e.eventType] || e.eventType)}
          <small class="muted">${e.source === 'webhook' ? '⚡ Tiempo real' : '↻ API'}</small>
        </div>
        <div class="gh-event-right">
          <small class="muted">${ago(e.createdAt)}</small>
          ${readBtn}
          ${e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener"><button type="button" class="small ghost">Ver ↗</button></a>` : ''}
        </div>
      </div>
      <div><strong>${esc(e.title)}</strong></div>
      ${commitsHtml ? `<div class="gh-commits">${commitsHtml}</div>` : ''}
      <div class="gh-meta">
        <span>👤 ${esc(e.actor)}</span>
        <span>${e.commitCount} commit(s)</span>
        ${e.commitSha ? `<span><code>${esc(e.commitSha)}</code></span>` : ''}
        ${isRead && e.readBy ? `<span>Leído por ${esc(e.readBy)}</span>` : ''}
      </div>
    </article>`;
  }).join('') : `<div class="empty">${
    !configured && !events.length
      ? 'Aún no hay repositorios ni webhooks recibidos. Presiona "⚙ Configurar" para conectar GitHub.'
      : state.ghFilter === 'pending'
        ? 'No hay cambios pendientes sin leer ✨'
        : 'Sin actividad para este filtro'
  }</div>`;

  $$('#githubFeed [data-gh-read]').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    await api(`/api/github/events/${b.dataset.ghRead}/read`, { method: 'POST', body: { read: true } });
    await loadGithub();
    toast('Cambio marcado como leído');
  });
  $$('#githubFeed [data-gh-unread]').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    await api(`/api/github/events/${b.dataset.ghUnread}/read`, { method: 'POST', body: { read: false } });
    await loadGithub();
    toast('Cambio movido a pendientes');
  });

  // Repositorios monitoreados
  const filteredRepos = repos.filter((r) => {
    if (state.ghRepo !== 'all' && r.name !== state.ghRepo) return false;
    if (q) {
      const hay = `${r.name} ${r.details?.lastCommitMsg || ''} ${r.details?.lastCommitAuthor || ''} ${r.details?.language || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  $('#githubReposMeta').textContent = `(${filteredRepos.length} de ${repos.length})`;
  $('#githubReposGrid').innerHTML = filteredRepos.length ? filteredRepos.map((r) => {
    const d = r.details || {};
    return `<article class="card ${r.status}" data-gh-res="${esc(r.id)}">
      <div class="card-head">
        <div>
          <div class="t">${esc(r.name)}</div>
          <small>${esc(r.plan || '')}${d.language ? ` · ${esc(d.language)}` : ''}${d.branch ? ` · ${esc(d.branch)}` : ''}</small>
        </div>
        ${pill(r.status, r.statusText)}
      </div>
      ${r.reasons.length ? `<ul class="reasons">${r.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${d.lastCommitMsg ? `<div class="muted" style="font-size:12.5px">${esc(d.lastCommitMsg)}</div>` : ''}
      <div class="stats">
        ${d.lastCommitAuthor ? `<span>Autor: <b>${esc(d.lastCommitAuthor)}</b></span>` : ''}
        ${d.pushedAt ? `<span>Push: <b>${ago(d.pushedAt)}</b></span>` : ''}
      </div>
    </article>`;
  }).join('') : `<div class="empty">${configured ? 'Sin repositorios para este filtro' : 'Configura un GITHUB_TOKEN o envía un webhook para listar repositorios.'}</div>`;
  $$('#githubReposGrid [data-gh-res]').forEach((el) => el.onclick = () => openResource(el.dataset.ghRes));
  void ghCfg;
}

async function openGithubConfig() {
  if (!isAdmin()) return;
  const data = state.githubData || await api('/api/github');
  const cfg = data.config;
  if (!cfg) { toast('Solo administradores'); return; }

  $('#drawerBody').innerHTML = `
    <div>
      <small>GitHub · Webhook en tiempo real + API</small>
      <h3>Configurar monitoreo de GitHub</h3>
    </div>
    <div class="panel">
      <h2>1. Webhook en tiempo real (aviso al instante)</h2>
      <p class="muted" style="margin:0 0 10px">En tu organización de GitHub (<code>Settings → Webhooks → Add webhook</code>) o en un repositorio específico, pega estos datos:</p>
      <dl class="kv" style="margin-bottom:10px">
        <dt>Payload URL</dt><dd><code style="overflow-wrap:anywhere">${esc(cfg.webhookUrl)}</code></dd>
        <dt>Content type</dt><dd><code>application/json</code></dd>
        <dt>Secret</dt><dd><code style="overflow-wrap:anywhere">${esc(cfg.webhookSecret)}</code></dd>
        <dt>Eventos</dt><dd><code>Push</code> (o <em>Send me everything</em> / <em>Workflow runs</em> + <em>Pull requests</em>)</dd>
      </dl>
      <div class="toolbar-group">
        <button id="copyGhWhUrlBtn" class="small ghost">📋 Copiar URL</button>
        <button id="copyGhWhSecBtn" class="small ghost">📋 Copiar Secret</button>
      </div>
    </div>
    <div class="panel">
      <h2>2. Token API de GitHub (listar todos los repositorios)</h2>
      <p class="muted" style="margin:0 0 10px">Genera un token en <a href="https://github.com/settings/tokens" target="_blank" rel="noopener">github.com/settings/tokens ↗</a> con permiso <code>repo</code> (para ver repos privados y commits):</p>
      <form id="ghCfgForm" class="form">
        <label class="wide">Personal Access Token (<code>GITHUB_TOKEN</code>)
          <input name="token" type="password" placeholder="${cfg.tokenSet ? '•••••••• (guardado — deja vacío para conservar)' : 'ghp_... o github_pat_...'}" ${cfg.tokenFromEnv ? 'disabled' : ''} />
        </label>
        <label class="wide">Organizaciones adicionales (opcional, separadas por coma)
          <input name="orgs" value="${esc(cfg.orgs || '')}" placeholder="ej. altusmarketingdigital-mx" />
        </label>
        <div class="wide form-actions">
          <button type="submit" class="btn-primary">Guardar y sincronizar</button>
        </div>
      </form>
    </div>`;

  $('#copyGhWhUrlBtn').onclick = async () => {
    await navigator.clipboard.writeText(cfg.webhookUrl);
    toast('Payload URL copiada ✓');
  };
  $('#copyGhWhSecBtn').onclick = async () => {
    await navigator.clipboard.writeText(cfg.webhookSecret);
    toast('Webhook Secret copiado ✓');
  };
  $('#ghCfgForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const tokVal = f.elements.token.value.trim();
    const orgsVal = f.elements.orgs.value.trim();
    await api('/api/github/config', {
      method: 'POST',
      body: {
        token: tokVal ? tokVal : '__KEEP__',
        orgs: orgsVal,
      },
    });
    toast('Configuración guardada · sincronizando GitHub…');
    $('#drawer').classList.add('hidden');
    setTimeout(() => { loadGithub(); load(); }, 2500);
  };
  $('#drawer').classList.remove('hidden');
}

// ---------- Navegación y carga ----------
function switchTab(tab) {
  state.tab = tab;
  $$('#tabs button[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${tab}`));
  const pt = $('#pageTitle');
  if (pt) pt.textContent = PAGE_TITLES[tab] || 'ALTUS Monitor';
  setMobileMenu(false);
  render();
}
$('#brandHome').onclick = () => switchTab('summary');
$$('#tabs button[data-tab]').forEach((b) => b.onclick = () => { if (b.dataset.tab === 'services') state.provider = 'all'; switchTab(b.dataset.tab); });
$('#search').oninput = (e) => { state.q = e.target.value; renderServices(); };
$('#serviceStatusFilter').onchange = (e) => { state.svcStatus = e.target.value; renderServices(); };
$('#domainTypeFilter').onchange = (e) => { state.domType = e.target.value; renderDomains(); };
$('#domainSearch').oninput = (e) => { state.domQ = e.target.value; renderDomains(); };
$('#githubRepoFilter').onchange = (e) => { state.ghRepo = e.target.value; renderGithub(); };
$('#githubSearch').oninput = (e) => { state.ghQ = e.target.value; renderGithub(); };
$('#ghMarkAllReadBtn').onclick = async () => {
  try {
    const res = await api('/api/github/events/read-all', { method: 'POST' });
    await loadGithub();
    toast(`${res.updated ?? 0} cambio(s) marcados como leídos`);
  } catch (err) {
    toast(err.message || 'No se pudieron marcar como leídos');
  }
};
$('#ghSyncBtn').onclick = async () => {
  const btn = $('#ghSyncBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Sincronizando…';
  try {
    await api('/api/github/sync', { method: 'POST' });
    await Promise.all([loadGithub(), load()]);
    toast('Repositorios de GitHub actualizados ✓');
  } catch (err) {
    toast(err.message || 'No se pudo sincronizar GitHub');
  } finally {
    btn.disabled = false;
    btn.textContent = '↻ Sincronizar';
  }
};
$('#ghConfigBtn').onclick = () => openGithubConfig();
$('#ackAllDownBtn').onclick = async () => {
  try {
    const res = await api('/api/domains/ack-down', { method: 'POST' });
    await Promise.all([loadDomains(), loadIncidents()]);
    toast(`${res.updated ?? 0} dominio(s) caídos marcados como leídos`);
  } catch (err) {
    toast(err.message || 'No se pudieron marcar como leídos');
  }
};
$('#incidentSearch').oninput = (e) => { state.incQ = e.target.value; renderIncidents(); };
$('#markAllReadBtn').onclick = async () => {
  try {
    const res = await api('/api/incidents/read-all', { method: 'POST' });
    await loadIncidents();
    toast(`${res.updated ?? 0} incidente(s) marcados como leídos`);
  } catch (err) {
    toast(err.message || 'No se pudieron marcar como leídos');
  }
};
$$('#paymentViewTabs .chip').forEach((b) => b.onclick = () => { state.payView = b.dataset.pv; renderPayments(); });
$('#payProviderFilter').onchange = (e) => { state.payProvider = e.target.value; renderPayments(); };
$('#payTypeFilter').onchange = (e) => { state.payType = e.target.value; renderPayments(); };
$('#paySearch').oninput = (e) => { state.payQ = e.target.value; renderPayments(); };
$('#calPrev').onclick = () => {
  state.calMonth--;
  if (state.calMonth < 0) { state.calMonth = 11; state.calYear--; }
  state.calSelectedDay = null;
  renderPayments();
};
$('#calNext').onclick = () => {
  state.calMonth++;
  if (state.calMonth > 11) { state.calMonth = 0; state.calYear++; }
  state.calSelectedDay = null;
  renderPayments();
};
$('#calToday').onclick = () => {
  const n = new Date();
  state.calYear = n.getFullYear();
  state.calMonth = n.getMonth();
  state.calSelectedDay = todayKey();
  renderPayments();
};
$('#calJump').onchange = (e) => {
  if (!e.target.value) return;
  const [y, m] = e.target.value.split('-').map(Number);
  state.calYear = y;
  state.calMonth = m - 1;
  state.calSelectedDay = null;
  renderPayments();
};
$('#calShowMonth').onclick = () => { state.calSelectedDay = null; renderPayments(); };

$('#checkDomainsBtn').onclick = async () => {
  try {
    await api('/api/domains/check', { method: 'POST' });
    toast('Verificando dominios de Hostinger y Vercel…');
    await loadDomains();
    let tries = 0;
    const poll = setInterval(async () => {
      tries++;
      await loadDomains();
      if (!state.domains?.summary?.running || tries >= 20) {
        clearInterval(poll);
        load();
      }
    }, 2500);
  } catch (e) {
    toast(e.message || 'No se pudo iniciar la verificación');
  }
};

async function load() {
  const reqs = [
    api('/api/summary'),
    api('/api/resources'),
    canSeeDomains() ? api('/api/domains') : Promise.resolve(null),
    canSeeGithub() ? api('/api/github') : Promise.resolve(null),
    canSeeDomainPayments() ? api('/api/payments') : Promise.resolve(null),
    api('/api/incidents'),
    isAdmin() ? api('/api/users') : Promise.resolve([]),
  ];
  [state.summary, state.resources, state.domains, state.githubData, state.paymentsData, state.incidents, state.users] = await Promise.all(reqs);
  render();
}

function render() {
  renderSummary();
  if (state.tab === 'services' && canSeeServices()) renderServices();
  if (state.tab === 'domains' && canSeeDomains()) renderDomains();
  if (state.tab === 'github' && canSeeGithub()) renderGithub();
  if (state.tab === 'payments' && canSeeDomainPayments()) renderPayments();
  if (state.tab === 'incidents') renderIncidents();
  if (state.tab === 'users' && isAdmin()) renderUsers();
}

function setRefreshBtnState(busy) {
  const btn = $('#refreshBtn');
  if (!btn) return;
  btn.disabled = busy;
  btn.classList.toggle('is-busy', busy);
  const label = btn.querySelector('span');
  if (label) label.textContent = busy ? 'Actualizando…' : 'Actualizar';
}

let refreshPoll = null;
$('#refreshBtn').onclick = async () => {
  try {
    setRefreshBtnState(true);
    await api('/api/refresh', { method: 'POST' });
    toast('Actualizando proveedores y dominios…');
    clearInterval(refreshPoll);
    let tries = 0;
    refreshPoll = setInterval(async () => {
      tries++;
      try {
        await load();
        if (!state.summary?.refreshing || tries >= 25) {
          clearInterval(refreshPoll);
          refreshPoll = null;
          setRefreshBtnState(false);
          toast('Datos actualizados ✓');
        }
      } catch {
        clearInterval(refreshPoll);
        refreshPoll = null;
        setRefreshBtnState(false);
      }
    }, 3000);
  } catch (e) {
    setRefreshBtnState(false);
    toast(e.message || 'No se pudo iniciar la actualización');
  }
};

$('#logoutBtn').onclick = async () => {
  try { await api('/api/auth/logout', { method: 'POST', noRedirect: true }); } catch { /* noop */ }
  state.token = '';
  state.user = null;
  localStorage.removeItem('im_token');
  clearInterval(start.i);
  showAuth('login');
};

$('#manualForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = Object.fromEntries(new FormData(f));
  body.auto_renew = f.elements.auto_renew.checked;
  body.amount = Number(body.amount || 0);
  if (body.id) await api(`/api/manual-payments/${body.id}`, { method: 'PUT', body });
  else await api('/api/manual-payments', { method: 'POST', body });
  f.reset(); f.elements.id.value = '';
  toast('Pago guardado');
  await loadPayments(); load();
};

$('#newUserRole').onchange = (e) => {
  const isAdm = e.target.value === 'admin';
  $$('#newUserPerms input[type="checkbox"]').forEach((c) => {
    if (isAdm) c.checked = true;
    c.disabled = isAdm;
  });
};

$('#createUserForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {
    name: f.elements.name.value.trim(),
    email: f.elements.email.value.trim(),
    password: f.elements.password.value,
    role: f.elements.role.value,
    permissions: {
      view_domain_payments: f.elements.view_domain_payments.checked,
      view_all_payments: f.elements.view_all_payments.checked,
      manage_payments: f.elements.manage_payments.checked,
      view_domains: f.elements.view_domains.checked,
      view_services: f.elements.view_services.checked,
      view_github: f.elements.view_github.checked,
      trigger_refresh: f.elements.trigger_refresh.checked,
    },
  };
  try {
    await api('/api/users', { method: 'POST', body });
    f.reset();
    $$('#newUserPerms input[type="checkbox"]').forEach((c) => { c.disabled = false; });
    toast('Usuario creado correctamente');
    await loadUsers();
  } catch (err) {
    toast(err.message || 'No se pudo crear el usuario');
  }
};

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 2800);
}

// ---------- PWA & Notificaciones Push (iPhone / iPad / Navegador) ----------
let swReg = null;

function isAppleMobile() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}
function detectDeviceLabel() {
  const ua = navigator.userAgent || '';
  if (/iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return 'Android';
  if (/Mac/i.test(ua)) return 'Mac';
  if (/Win/i.test(ua)) return 'Windows';
  return 'Navegador';
}
function urlBase64ToUint8Array(base64String) {
  const pad = '='.repeat((4 - (base64String.length % 4)) % 4);
  const b64 = (base64String + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function initServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    swReg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data?.type === 'open-resource' && e.data.resourceId && state.user) {
        openResource(e.data.resourceId);
      }
    });
  } catch { /* noop */ }
}

async function getCurrentPushSub() {
  if (!swReg) await initServiceWorker();
  if (!swReg?.pushManager) return null;
  try { return await swReg.pushManager.getSubscription(); } catch { return null; }
}

async function refreshPushIndicator() {
  const sub = await getCurrentPushSub();
  const dot = $('#pushDot');
  const lbl = $('#pushBtnLabel');
  if (dot) {
    dot.className = sub ? 'dot ok' : 'dot';
    dot.classList.toggle('hidden', !sub);
  }
  if (lbl) lbl.textContent = sub ? 'Alertas ON' : 'Alertas';
}

async function openPushPanel() {
  const apple = isAppleMobile();
  const standalone = isStandalone();
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const currentSub = await getCurrentPushSub();
  let serverData = { publicKey: '', devices: [] };
  try { serverData = await api('/api/push/public-key'); } catch { /* noop */ }
  const devLabel = detectDeviceLabel();
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';

  let statusHtml = '';
  let actionHtml = '';

  if (apple && !standalone) {
    statusHtml = pill('warning', 'Instala la app en tu pantalla de inicio');
    actionHtml = `
      <div class="panel ios-guide">
        <h2>Cómo instalar ALTUS en tu ${esc(devLabel)}</h2>
        <p class="muted" style="margin:0 0 10px">Apple requiere abrir la app desde la pantalla de inicio para recibir notificaciones Push en iPhone y iPad:</p>
        <ol class="guide-steps">
          <li>En <strong>Safari</strong>, toca el botón <strong>Compartir</strong> (cuadro con flecha hacia arriba <code>↑</code>).</li>
          <li>Desliza y selecciona <strong>Agregar a pantalla de inicio</strong> (<em>Add to Home Screen</em>).</li>
          <li>Abre el nuevo icono de <strong>ALTUS</strong> desde tu pantalla de inicio y vuelve a tocar <strong>Alertas</strong> para activarlas.</li>
        </ol>
      </div>`;
  } else if (!supported) {
    statusHtml = pill('unknown', 'Navegador sin soporte Web Push');
    actionHtml = `<div class="panel"><p class="muted" style="margin:0">Este navegador no soporta notificaciones Push. Usa Safari en iPhone/iPad (iOS 16.4+ agregada a pantalla de inicio), Chrome o Edge en HTTPS.</p></div>`;
  } else if (perm === 'denied') {
    statusHtml = pill('critical', 'Permiso bloqueado');
    actionHtml = `<div class="panel"><p class="muted" style="margin:0">Las notificaciones están bloqueadas en los ajustes de tu ${esc(devLabel)}. Actívalas en <b>Ajustes → Notificaciones → ALTUS</b> y vuelve a intentarlo.</p></div>`;
  } else if (currentSub) {
    statusHtml = pill('ok', `Activas en este ${devLabel}`);
    actionHtml = `
      <div class="panel push-actions-card">
        <p style="margin:0 0 10px">Este <b>${esc(devLabel)}</b> recibirá notificaciones instantáneas ante cualquier caída, alerta o pago próximo.</p>
        <div class="toolbar-group">
          <button id="pushTestBtn" class="btn-primary">🔔 Enviar notificación de prueba</button>
          <button id="pushDisableBtn" class="ghost">Desactivar aquí</button>
        </div>
      </div>`;
  } else {
    statusHtml = pill('warning', `Desactivadas en este ${devLabel}`);
    actionHtml = `
      <div class="panel push-actions-card">
        <p style="margin:0 0 10px">Activa las notificaciones push para recibir avisos en tu <b>${esc(devLabel)}</b> incluso con la pantalla bloqueada.</p>
        <button id="pushEnableBtn" class="btn-primary btn-lg">🔔 Activar notificaciones en este ${esc(devLabel)}</button>
      </div>`;
  }

  $('#drawerBody').innerHTML = `
    <div>
      <small>App iPhone · iPad · Web Push</small>
      <h3>Notificaciones en tiempo real</h3>
    </div>
    <div>${statusHtml}</div>
    ${actionHtml}
    <div class="panel">
      <h2>Qué notificaciones recibirás</h2>
      <ul class="push-bullets">
        <li><b>Dominios caídos o recuperados:</b> errores DNS, HTTP 500/503, timeouts y SSL vencido (Hostinger y Vercel).</li>
        <li><b>Servicios e infraestructura:</b> deploys fallidos, proyectos pausados, CPU/RAM/disco al límite.</li>
        <li><b>Pagos próximos:</b> resumen diario con renovaciones y cobros de los próximos 7 días.</li>
      </ul>
    </div>
    <div class="panel">
      <h2>Tus dispositivos conectados (${serverData.devices?.length || 0})</h2>
      <div class="list">
        ${serverData.devices?.length ? serverData.devices.map((d) => `
          <div class="row">
            <span class="dot ok"></span>
            <div class="main">
              <div>${esc(d.deviceLabel)}${currentSub?.endpoint === d.endpoint ? ' <small>(este dispositivo)</small>' : ''}</div>
              <small>Activado ${ago(d.createdAt)}${d.lastUsedAt ? ` · último envío ${ago(d.lastUsedAt)}` : ''}</small>
            </div>
          </div>`).join('') : '<div class="empty">Aún no hay dispositivos vinculados a tu cuenta.</div>'}
      </div>
    </div>`;

  const enableBtn = $('#pushEnableBtn');
  if (enableBtn) {
    enableBtn.onclick = async () => {
      enableBtn.disabled = true;
      enableBtn.textContent = 'Activando…';
      try {
        const resPerm = await Notification.requestPermission();
        if (resPerm !== 'granted') throw new Error('Permiso de notificaciones no concedido');
        if (!swReg) await initServiceWorker();
        await navigator.serviceWorker.ready;
        const keyRes = await api('/api/push/public-key');
        const sub = await swReg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyRes.publicKey),
        });
        const j = sub.toJSON();
        await api('/api/push/subscribe', {
          method: 'POST',
          body: { endpoint: j.endpoint, keys: j.keys, deviceLabel: devLabel },
        });
        toast(`Notificaciones activadas en ${devLabel} ✓`);
        await refreshPushIndicator();
        await openPushPanel();
      } catch (err) {
        toast(err.message || 'No se pudieron activar las notificaciones');
        enableBtn.disabled = false;
        enableBtn.textContent = `🔔 Activar notificaciones en este ${devLabel}`;
      }
    };
  }

  const testBtn = $('#pushTestBtn');
  if (testBtn) {
    testBtn.onclick = async () => {
      testBtn.disabled = true;
      try {
        await api('/api/push/test', { method: 'POST', body: { endpoint: currentSub?.endpoint } });
        toast('Notificación de prueba enviada ✓');
      } catch (err) {
        toast(err.message || 'No se pudo enviar la prueba');
      } finally {
        testBtn.disabled = false;
      }
    };
  }

  const disBtn = $('#pushDisableBtn');
  if (disBtn) {
    disBtn.onclick = async () => {
      disBtn.disabled = true;
      try {
        const ep = currentSub?.endpoint;
        if (currentSub) await currentSub.unsubscribe();
        if (ep) await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: ep } });
        toast('Notificaciones desactivadas en este dispositivo');
        await refreshPushIndicator();
        await openPushPanel();
      } catch (err) {
        toast(err.message || 'Error al desactivar');
        disBtn.disabled = false;
      }
    };
  }

  $('#drawer').classList.remove('hidden');
}

$('#pushBtn').onclick = () => openPushPanel();
initServiceWorker();

// ---------- Widget para Mac / iPhone / iPad ----------
function buildScriptableCode(baseUrl, token) {
  return `// ALTUS Monitor · Widget para Mac, iPhone y iPad (Scriptable)
const BASE_URL = "${baseUrl}";
const TOKEN = "${token}";

async function loadData() {
  const req = new Request(\`\${BASE_URL}/api/widget?token=\${encodeURIComponent(TOKEN)}\`);
  req.timeoutInterval = 12;
  return await req.loadJSON();
}

function statusColor(s) {
  if (s === "critical" || s === "overdue") return new Color("#f87171");
  if (s === "warning" || s === "due_soon") return new Color("#fbbf24");
  return new Color("#34d399");
}

function daysTxt(d) {
  if (d == null) return "";
  if (d < 0) return \`venc. \${-d}d\`;
  if (d === 0) return "hoy";
  if (d === 1) return "mañana";
  return \`en \${d}d\`;
}

const w = new ListWidget();
w.url = BASE_URL;
w.setPadding(14, 15, 14, 15);
const bg = new LinearGradient();
bg.colors = [new Color("#0a1020"), new Color("#0f1c3f")];
bg.locations = [0, 1];
w.backgroundGradient = bg;

try {
  const d = await loadData();
  const fam = config.widgetFamily || "medium";

  // Header
  const head = w.addStack();
  head.centerAlignContent();
  const title = head.addText("ALTUS");
  title.font = Font.heavySystemFont(13);
  title.textColor = Color.white();
  head.addSpacer(6);
  const dot = head.addText("● " + d.statusLabel);
  dot.font = Font.semiboldSystemFont(11);
  dot.textColor = statusColor(d.overall);
  head.addSpacer();
  const upd = head.addText(new Date(d.updatedAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" }));
  upd.font = Font.systemFont(10);
  upd.textColor = new Color("#94a3b8");

  w.addSpacer(8);

  // KPIs
  const row = w.addStack();
  row.spacing = 8;
  const addKpi = (val, label, color) => {
    const box = row.addStack();
    box.layoutVertically();
    box.backgroundColor = new Color("#182235", 0.9);
    box.cornerRadius = 10;
    box.setPadding(6, 8, 6, 8);
    const v = box.addText(String(val));
    v.font = Font.boldSystemFont(fam === "small" ? 16 : 18);
    v.textColor = color;
    const l = box.addText(label);
    l.font = Font.mediumSystemFont(9);
    l.textColor = new Color("#94a3b8");
  };
  addKpi(d.domains.online, "En línea", new Color("#34d399"));
  addKpi(d.domains.downPending, "Caídos", d.domains.downPending > 0 ? new Color("#f87171") : new Color("#94a3b8"));
  if (fam !== "small") {
    addKpi(d.pendingIncidents, "Pendientes", d.pendingIncidents > 0 ? new Color("#fbbf24") : new Color("#94a3b8"));
  }

  // Alertas y pagos en Medium / Large
  if (fam !== "small") {
    w.addSpacer(8);
    const maxItems = fam === "large" ? 4 : 2;
    if (d.topAlerts && d.topAlerts.length) {
      const h = w.addText("ALERTAS PRIORITARIAS");
      h.font = Font.boldSystemFont(9);
      h.textColor = new Color("#22d3ee");
      w.addSpacer(3);
      for (const a of d.topAlerts.slice(0, maxItems)) {
        const line = w.addStack();
        line.centerAlignContent();
        const t = line.addText(\`● \${a.name}\`);
        t.font = Font.mediumSystemFont(11);
        t.textColor = statusColor(a.status);
        t.lineLimit = 1;
        line.addSpacer();
        const p = line.addText(a.provider);
        p.font = Font.systemFont(10);
        p.textColor = new Color("#94a3b8");
      }
    }
    if (fam === "large" && d.nextPayments && d.nextPayments.length) {
      w.addSpacer(8);
      const hp = w.addText("PRÓXIMOS PAGOS");
      hp.font = Font.boldSystemFont(9);
      hp.textColor = new Color("#22d3ee");
      w.addSpacer(3);
      for (const p of d.nextPayments.slice(0, 4)) {
        const line = w.addStack();
        line.centerAlignContent();
        const t = line.addText(\`● \${p.domain || p.service}\`);
        t.font = Font.mediumSystemFont(11);
        t.textColor = Color.white();
        t.lineLimit = 1;
        line.addSpacer();
        const m = line.addText(\`\${daysTxt(p.daysLeft)}\${p.amount ? \` · $\${Math.round(p.amount)}\` : ""}\`);
        m.font = Font.systemFont(10);
        m.textColor = statusColor(p.state);
      }
    }
  }
} catch (err) {
  const e = w.addText("ALTUS · Sin conexión");
  e.textColor = new Color("#f87171");
  e.font = Font.semiboldSystemFont(12);
}

if (config.runsInWidget) {
  Script.setWidget(w);
} else {
  await w.presentMedium();
}
Script.complete();
`;
}

function buildSwiftBarCode(baseUrl, token) {
  return `#!/usr/bin/env bash
# <xbar.title>ALTUS Monitor</xbar.title>
# <xbar.version>v1.0</xbar.version>
# <xbar.author>ALTUS Marketing Digital</xbar.author>
# <xbar.desc>Estado en vivo de servidores, dominios y pagos en la barra de menú de Mac</xbar.desc>
# <swiftbar.hideAbout>true</swiftbar.hideAbout>
# <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>

BASE_URL="${baseUrl}"
TOKEN="${token}"

JSON=$(curl -fsS --max-time 10 "\${BASE_URL}/api/widget?token=\${TOKEN}" 2>/dev/null)
if [ -z "$JSON" ]; then
  echo "ALTUS ! | color=#f87171"
  echo "---"
  echo "Sin conexión con \${BASE_URL} | color=#f87171"
  echo "Abrir ALTUS Monitor | href=\${BASE_URL}"
  exit 0
fi

python3 - "$BASE_URL" <<'PY' "$JSON"
import json, sys
base = sys.argv[1]
d = json.loads(sys.argv[2])
overall = d.get("overall", "ok")
dom = d.get("domains", {})
down = dom.get("downPending", 0)
inc = d.get("pendingIncidents", 0)

color = "#34d399" if overall == "ok" else "#fbbf24" if overall == "warning" else "#f87171"
icon = "●"
badge = f" {down}↓" if down else (f" {inc}!" if inc else "")
print(f"{icon} ALTUS{badge} | color={color}")
print("---")
print(f"Estado: {d.get('statusLabel')} ({d.get('resources',{}).get('total',0)} recursos) | color={color}")
print(f"Dominios: {dom.get('online',0)} en línea · {dom.get('warning',0)} atención · {down} caídos pendientes")
print(f"Incidentes pendientes: {inc}")

alerts = d.get("topAlerts") or []
if alerts:
    print("---")
    print("Alertas prioritarias")
    for a in alerts[:5]:
        ac = "#f87171" if a.get("status") == "critical" else "#fbbf24"
        msg = (a.get("message") or "")[:55]
        print(f"• {a.get('name')} ({a.get('provider')}) — {msg} | color={ac} href={base}/?open={a.get('resourceId','')}")

pays = d.get("nextPayments") or []
if pays:
    print("---")
    print("Próximos pagos (30 días)")
    for p in pays[:5]:
        lbl = p.get("domain") or p.get("service")
        dl = p.get("daysLeft")
        when = "hoy" if dl == 0 else (f"venc. {-dl}d" if (dl is not None and dl < 0) else f"en {dl}d")
        amt = f" · {p['amount']} {p.get('currency','')}" if p.get("amount") else ""
        print(f"• {lbl} ({when}{amt}) | href={base}")

print("---")
print(f"Abrir ALTUS Monitor | href={base}")
print("Actualizar ahora | refresh=true")
PY
`;
}

function buildUbersichtCode(baseUrl, token) {
  return `// ALTUS Monitor · Widget de Escritorio para macOS Sequoia (Übersicht)
const BASE_URL = "${baseUrl}";
const TOKEN = "${token}";

export const refreshFrequency = 60000;
export const command = \`curl -fsS --max-time 10 "\${BASE_URL}/api/widget?token=\${TOKEN}" || echo '{"error":"Sin conexión"}'\`;

export const className = \`
  top: 28px;
  right: 28px;
  width: 310px;
  color: #f1f5f9;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  user-select: none;
  z-index: 1;
\`;

const statusColor = (s) =>
  s === "critical" || s === "overdue" ? "#f87171" : s === "warning" || s === "due_soon" ? "#fbbf24" : "#34d399";
const daysTxt = (d) =>
  d == null ? "" : d < 0 ? \`venc. \${-d}d\` : d === 0 ? "hoy" : d === 1 ? "mañana" : \`en \${d}d\`;

export const render = ({ output, error }) => {
  let d = null;
  try { d = JSON.parse(output || "{}"); } catch { d = { error: "Sin datos" }; }
  const boxStyle = {
    background: "linear-gradient(150deg, rgba(10,16,32,0.88), rgba(15,28,63,0.86))",
    backdropFilter: "blur(18px)",
    WebkitBackdropFilter: "blur(18px)",
    border: "1px solid rgba(148,163,184,0.22)",
    borderRadius: "18px",
    padding: "14px 16px",
    boxShadow: "0 16px 40px rgba(2,6,23,0.45)",
  };
  if (error || !d || d.error) {
    return (
      <div style={boxStyle}>
        <div style={{ fontWeight: 800, letterSpacing: "2px", fontSize: "13px" }}>ALTUS</div>
        <div style={{ color: "#f87171", fontSize: "12px", marginTop: "6px" }}>{d?.error || "Sin conexión"}</div>
      </div>
    );
  }
  const col = statusColor(d.overall);
  const kpiStyle = { flex: 1, background: "rgba(24,34,53,0.85)", border: "1px solid rgba(148,163,184,0.14)", borderRadius: "10px", padding: "7px 8px" };
  return (
    <div style={boxStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
          <span style={{ fontWeight: 800, letterSpacing: "2.2px", fontSize: "13px" }}>ALTUS</span>
          <span style={{ color: col, fontSize: "11px", fontWeight: 600 }}>● {d.statusLabel}</span>
        </div>
        <span style={{ fontSize: "10px", color: "#94a3b8" }}>{new Date(d.updatedAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
      <div style={{ display: "flex", gap: "7px", marginBottom: "10px" }}>
        <div style={kpiStyle}><div style={{ fontSize: "18px", fontWeight: 700, color: "#34d399" }}>{d.domains?.online ?? 0}</div><div style={{ fontSize: "9.5px", color: "#94a3b8" }}>En línea</div></div>
        <div style={kpiStyle}><div style={{ fontSize: "18px", fontWeight: 700, color: d.domains?.downPending > 0 ? "#f87171" : "#94a3b8" }}>{d.domains?.downPending ?? 0}</div><div style={{ fontSize: "9.5px", color: "#94a3b8" }}>Caídos</div></div>
        <div style={kpiStyle}><div style={{ fontSize: "18px", fontWeight: 700, color: d.pendingIncidents > 0 ? "#fbbf24" : "#94a3b8" }}>{d.pendingIncidents ?? 0}</div><div style={{ fontSize: "9.5px", color: "#94a3b8" }}>Pendientes</div></div>
      </div>
      {d.topAlerts?.length > 0 && (
        <div style={{ marginBottom: "9px" }}>
          <div style={{ fontSize: "9.5px", fontWeight: 700, letterSpacing: "0.08em", color: "#22d3ee", marginBottom: "4px" }}>ALERTAS PRIORITARIAS</div>
          {d.topAlerts.slice(0, 3).map((a, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px", marginBottom: "3px", gap: "8px" }}>
              <span style={{ color: statusColor(a.status), overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>● {a.name}</span>
              <span style={{ color: "#94a3b8", fontSize: "10px", flexShrink: 0 }}>{a.provider}</span>
            </div>
          ))}
        </div>
      )}
      {d.nextPayments?.length > 0 && (
        <div>
          <div style={{ fontSize: "9.5px", fontWeight: 700, letterSpacing: "0.08em", color: "#22d3ee", marginBottom: "4px" }}>PRÓXIMOS PAGOS</div>
          {d.nextPayments.slice(0, 3).map((p, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px", marginBottom: "3px", gap: "8px" }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>● {p.domain || p.service}</span>
              <span style={{ color: statusColor(p.state), fontSize: "10.5px", flexShrink: 0 }}>{daysTxt(p.daysLeft)}{p.amount ? \` · $\${Math.round(p.amount)}\` : ""}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
`;
}

async function openMacWidgetPanel() {
  setMobileMenu(false);
  let tokData = { token: '', canRotate: false };
  try { tokData = await api('/api/widget/token'); } catch (e) { toast(e.message || 'Sin permiso'); return; }
  const baseUrl = location.origin;
  const widgetUrl = `${baseUrl}/widget.html?token=${encodeURIComponent(tokData.token)}`;

  $('#drawerBody').innerHTML = `
    <div>
      <small>macOS Sequoia · iPhone · iPad</small>
      <h3>Widgets para Mac</h3>
    </div>
    <div class="panel">
      <h2>1. Escritorio de Mac Sequoia (Übersicht · gratis)</h2>
      <p class="muted" style="margin:0 0 10px">Funciona directo en cualquier Mac (Intel o Apple Silicon, macOS Sequoia 15.6). Instala <a href="https://tracesof.net/uebersicht/" target="_blank" rel="noopener">Übersicht ↗</a>, descarga este archivo y colócalo en su carpeta de widgets:</p>
      <div class="toolbar-group">
        <button id="downloadUbersichtBtn" class="btn-primary small">⬇ Descargar altus-monitor.jsx</button>
      </div>
    </div>
    <div class="panel">
      <h2>2. Barra de Menú de Mac (SwiftBar · gratis)</h2>
      <p class="muted" style="margin:0 0 10px">Coloca <b>● ALTUS</b> arriba junto al reloj de tu Mac con menú desplegable de dominios caídos y pagos próximos. Instala <a href="https://swiftbar.app" target="_blank" rel="noopener">SwiftBar ↗</a> y guarda este archivo en tu carpeta de plugins:</p>
      <div class="toolbar-group">
        <button id="downloadSwiftBarBtn" class="btn-primary small">⬇ Descargar altus-monitor.1m.sh</button>
      </div>
    </div>
    <div class="panel">
      <h2>3. Escritorio vía iPhone (Continuidad de Sequoia + Scriptable)</h2>
      <p class="muted" style="margin:0 0 10px">Instala <b>Scriptable</b> en tu <b>iPhone</b>, pega este código y luego en tu Mac haz <em>clic derecho en el Escritorio → Editar widgets → Scriptable</em> (macOS Sequoia muestra tus widgets del iPhone directo en el Escritorio):</p>
      <div class="toolbar-group">
        <button id="copyScriptableBtn" class="small ghost">📋 Copiar código Scriptable</button>
      </div>
    </div>
    <div class="panel">
      <h2>4. App en el Dock / Web Widget compacto</h2>
      <p class="muted" style="margin:0 0 10px">En <b>Safari de Mac</b> ve a <em>Archivo → Agregar al Dock</em> para tener ALTUS como app de escritorio, o usa esta URL compacta en cualquier Web Widget:</p>
      <div class="toolbar-group">
        <a href="${esc(widgetUrl)}" target="_blank" rel="noopener"><button type="button" class="small ghost">Abrir /widget.html ↗</button></a>
        <button id="copyWidgetUrlBtn" class="small ghost">📋 Copiar URL</button>
      </div>
    </div>
    <div class="panel">
      <h2>Token permanente de Widget</h2>
      <p class="muted" style="margin:0 0 8px">Usado también por la extensión nativa <b>AltusWidget (Xcode / WidgetKit)</b>:</p>
      <code style="display:block;padding:8px 10px;overflow-wrap:anywhere;margin-bottom:10px">${esc(tokData.token)}</code>
      <div class="toolbar-group">
        <button id="copyWidgetTokBtn" class="small ghost">📋 Copiar token</button>
        ${tokData.canRotate ? '<button id="rotateWidgetTokBtn" class="small danger">↻ Regenerar token</button>' : ''}
      </div>
    </div>`;

  $('#downloadUbersichtBtn').onclick = () => {
    const blob = new Blob([buildUbersichtCode(baseUrl, tokData.token)], { type: 'text/javascript' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'altus-monitor.jsx';
    a.click();
    URL.revokeObjectURL(a.href);
    toast('altus-monitor.jsx descargado ✓ (muévelo a la carpeta de widgets de Übersicht)');
  };
  $('#copyScriptableBtn').onclick = async () => {
    await navigator.clipboard.writeText(buildScriptableCode(baseUrl, tokData.token));
    toast('Código Scriptable copiado ✓ (ya incluye tu URL y token)');
  };
  $('#downloadSwiftBarBtn').onclick = () => {
    const blob = new Blob([buildSwiftBarCode(baseUrl, tokData.token)], { type: 'text/x-shellscript' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'altus-monitor.1m.sh';
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Plugin SwiftBar descargado (hazlo ejecutable con chmod +x)');
  };
  $('#copyWidgetUrlBtn').onclick = async () => {
    await navigator.clipboard.writeText(widgetUrl);
    toast('URL del widget copiada ✓');
  };
  $('#copyWidgetTokBtn').onclick = async () => {
    await navigator.clipboard.writeText(tokData.token);
    toast('Token copiado ✓');
  };
  const rotBtn = $('#rotateWidgetTokBtn');
  if (rotBtn) {
    rotBtn.onclick = async () => {
      if (!confirm('¿Regenerar el token? Los widgets existentes deberán actualizarse con el nuevo token.')) return;
      await api('/api/widget/token/rotate', { method: 'POST' });
      toast('Token regenerado');
      await openMacWidgetPanel();
    };
  }
  $('#drawer').classList.remove('hidden');
}
$('#macWidgetBtn')?.addEventListener('click', () => openMacWidgetPanel());

// ---------- Pantalla de Auth (Login / Registro) ----------
function setAuthMode(mode) {
  const isReg = mode === 'register';
  $('#showLoginTab').classList.toggle('active', !isReg);
  $('#showRegisterTab').classList.toggle('active', isReg);
  $('#loginForm').classList.toggle('hidden', isReg);
  $('#registerForm').classList.toggle('hidden', !isReg);
  $('#loginError').textContent = '';
  $('#registerError').textContent = '';
}
$('#showLoginTab').onclick = () => setAuthMode('login');
$('#showRegisterTab').onclick = () => setAuthMode('register');

function showAuth(mode = 'login', err = '', hasUsers = true) {
  $('#app').classList.add('hidden');
  $('#authScreen').classList.remove('hidden');
  $('#firstUserBanner').classList.toggle('hidden', hasUsers);
  setAuthMode(mode);
  if (err) {
    if (mode === 'register') $('#registerError').textContent = err;
    else $('#loginError').textContent = err;
  }
}

$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#loginError').textContent = '';
  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      noRedirect: true,
      body: {
        email: $('#loginEmail').value.trim(),
        password: $('#loginPassword').value,
      },
    });
    state.token = res.token;
    state.user = res.user;
    localStorage.setItem('im_token', res.token);
    $('#loginForm').reset();
    await enterApp();
  } catch (err) {
    $('#loginError').textContent = err.message || 'Correo o contraseña incorrectos';
  }
};

$('#registerForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#registerError').textContent = '';
  const p1 = $('#regPassword').value;
  const p2 = $('#regPassword2').value;
  if (p1 !== p2) {
    $('#registerError').textContent = 'Las contraseñas no coinciden';
    return;
  }
  try {
    const res = await api('/api/auth/register', {
      method: 'POST',
      noRedirect: true,
      body: {
        name: $('#regName').value.trim(),
        email: $('#regEmail').value.trim(),
        password: p1,
      },
    });
    state.token = res.token;
    state.user = res.user;
    localStorage.setItem('im_token', res.token);
    $('#registerForm').reset();
    toast(res.user.role === 'admin' ? 'Cuenta de Administrador creada' : 'Cuenta creada correctamente');
    await enterApp();
  } catch (err) {
    $('#registerError').textContent = err.message || 'No se pudo crear la cuenta';
  }
};

async function enterApp() {
  applyUserUI();
  await load();
  $('#authScreen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  switchTab(state.tab);
  refreshPushIndicator();
  const deepId = new URLSearchParams(location.search).get('open');
  if (deepId) {
    history.replaceState({}, '', '/');
    openResource(deepId).catch(() => {});
  }
  clearInterval(start.i);
  start.i = setInterval(load, 60_000);
}

async function start() {
  try {
    const st = await api('/api/auth/status', { noRedirect: true });
    if (st.authenticated && st.user) {
      state.user = st.user;
      await enterApp();
    } else {
      showAuth(st.hasUsers ? 'login' : 'register', '', st.hasUsers);
    }
  } catch {
    showAuth('login', 'No se pudo conectar con el servidor', true);
  }
}
start();
