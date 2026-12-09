// Infra Monitor · dashboard web (sin dependencias)
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PROVIDERS = {
  hostinger: 'Hostinger', vercel: 'Vercel', supabase: 'Supabase', neon: 'Neon', render: 'Render', http: 'Chequeos HTTP', otro: 'Otro',
};
const STATUS = { ok: 'OK', warning: 'Atención', critical: 'Crítico', unknown: 'Sin datos' };
const BILLING = { paid: 'Al día', due_soon: 'Próximo', overdue: 'Vencido', free: 'Gratis', unknown: 'Sin dato' };
const KIND = {
  account: 'Cuenta', subscription: 'Suscripción', payment_method: 'Método de pago', vps: 'VPS', website: 'Sitio',
  domain: 'Dominio', project: 'Proyecto', service: 'Servicio', database: 'Base de datos', endpoint: 'Endpoint',
};

const state = { token: localStorage.getItem('im_token') || '', tab: 'summary', provider: 'all', q: '', summary: null, resources: [] };

// ---------- API ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}`, ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { showLogin('Token inválido'); throw new Error('401'); }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ---------- formato ----------
const fmtNum = (v, d = 1) => (v == null ? '—' : Number(v).toLocaleString('es-MX', { maximumFractionDigits: d }));
const fmtMoney = (v, c = 'USD') => (v == null ? '—' : `${Number(v).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${c}`);
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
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

// ---------- vistas ----------
function renderSummary() {
  const s = state.summary;
  if (!s) return;
  $('#overallDot').className = `dot ${s.overall}`;
  $('#lastUpdate').textContent = `Actualizado ${ago(s.generatedAt)} · ${s.total} recursos`;
  const inc = $('#incBadge');
  inc.textContent = s.openIncidents; inc.classList.toggle('hidden', !s.openIncidents);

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
  $$('#providerCards .prov[data-provider]').forEach((el) => el.onclick = () => { state.provider = el.dataset.provider; switchTab('services'); });

  $('#attention').innerHTML = s.attention.length ? s.attention.map((r) => `
    <div class="row" data-id="${esc(r.id)}"><span class="dot ${r.status}"></span>
      <div class="main"><div>${esc(r.name)}</div><small>${PROVIDERS[r.provider]} · ${esc(r.reasons.join(' · ') || r.statusText)}</small></div>
      ${pill(r.status)}</div>`).join('') : '<div class="empty">Todo en orden ✨</div>';
  $$('#attention .row').forEach((el) => el.onclick = () => openResource(el.dataset.id));

  $('#upcoming').innerHTML = s.upcomingPayments.length ? s.upcomingPayments.map(paymentRow).join('') : '<div class="empty">Sin cobros en los próximos 30 días</div>';
  $$('#upcoming .row[data-id]').forEach((el) => el.onclick = () => openResource(el.dataset.id));
  $('#monthly').innerHTML = monthlyText(s.monthlyEstimate);

  $('#runs').innerHTML = s.runs.length ? s.runs.map((r) => `<div class="run" title="${esc(r.errors.join('\n'))}">
    <span class="dot ${r.ok ? 'ok' : 'warning'}"></span>${PROVIDERS[r.provider] || r.provider} · ${r.count} · ${ago(r.last_run)}${r.ok ? '' : ' · con errores'}</div>`).join('')
    : '<span class="muted">Aún no hay ejecuciones. Revisa tu .env y presiona Actualizar.</span>';
}

const monthlyText = (m) => {
  const e = Object.entries(m || {});
  return e.length ? `Gasto recurrente estimado: ${e.map(([c, v]) => `<b>${fmtMoney(v, c)}</b>/mes`).join(' + ')}` : '';
};

function paymentRow(p) {
  return `<div class="row" ${p.resourceId ? `data-id="${esc(p.resourceId)}"` : ''}>
    <span class="dot ${p.state === 'overdue' ? 'critical' : p.state === 'due_soon' ? 'warning' : 'ok'}"></span>
    <div class="main"><div>${esc(p.name)}</div><small>${PROVIDERS[p.provider] || esc(p.provider)} · ${p.dueDate ? fmtDate(p.dueDate) : 's/fecha'} ${p.autoRenew ? '· automático' : '· manual'}</small></div>
    <div class="right">${p.amount != null ? fmtMoney(p.amount, p.currency) : ''}<br><small>${days(p.daysLeft)}</small></div></div>`;
}

function renderServices() {
  const provs = ['all', ...new Set(state.resources.map((r) => r.provider))];
  $('#providerFilter').innerHTML = provs.map((p) =>
    `<button class="chip ${state.provider === p ? 'active' : ''}" data-p="${p}">${p === 'all' ? 'Todos' : PROVIDERS[p]}</button>`).join('');
  $$('#providerFilter .chip').forEach((b) => b.onclick = () => { state.provider = b.dataset.p; renderServices(); });

  const q = state.q.toLowerCase();
  const order = { critical: 0, warning: 1, unknown: 2, ok: 3 };
  const list = state.resources
    .filter((r) => state.provider === 'all' || r.provider === state.provider)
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

async function renderPayments() {
  const { items, monthlyEstimate } = await api('/api/payments');
  $('#paymentsMonthly').innerHTML = monthlyText(monthlyEstimate);
  $('#paymentsTable tbody').innerHTML = items.length ? items.map((p) => `<tr>
    <td>${esc(p.name)}${p.note ? `<br><small>${esc(p.note)}</small>` : ''}</td>
    <td>${PROVIDERS[p.provider] || esc(p.provider)}${p.source === 'manual' ? ' <small>(manual)</small>' : ''}</td>
    <td>${pill(p.state, BILLING[p.state])}</td>
    <td class="num">${fmtDate(p.dueDate)}<br><small>${days(p.daysLeft)}</small></td>
    <td class="num">${p.amount != null ? fmtMoney(p.amount, p.currency) : '—'}${p.monthToDate != null ? `<br><small>mes: ${fmtMoney(p.monthToDate, p.currency)}</small>` : ''}</td>
    <td>${p.autoRenew == null ? '—' : p.autoRenew ? 'Automática' : 'Manual'}</td>
    <td>${p.source === 'manual'
      ? `<button class="small" data-paid="${p.manualId}">Pagado</button> <button class="small ghost" data-edit="${p.manualId}">Editar</button> <button class="small ghost" data-del="${p.manualId}">✕</button>`
      : p.dashboardUrl ? `<a href="${esc(p.dashboardUrl)}" target="_blank" rel="noopener">Abrir ↗</a>` : ''}</td>
  </tr>`).join('') : '<tr><td colspan="7" class="empty">Sin pagos registrados</td></tr>';

  $$('[data-paid]').forEach((b) => b.onclick = async () => { await api(`/api/manual-payments/${b.dataset.paid}/paid`, { method: 'POST' }); toast('Fecha avanzada al siguiente periodo'); renderPayments(); });
  $$('[data-del]').forEach((b) => b.onclick = async () => { if (!confirm('¿Eliminar este pago?')) return; await api(`/api/manual-payments/${b.dataset.del}`, { method: 'DELETE' }); renderPayments(); });
  $$('[data-edit]').forEach((b) => b.onclick = async () => {
    const m = (await api('/api/manual-payments')).find((x) => String(x.id) === b.dataset.edit);
    if (!m) return;
    const f = $('#manualForm');
    for (const [k, v] of Object.entries(m)) { const el = f.elements[k]; if (!el) continue; if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? ''; }
    f.scrollIntoView({ behavior: 'smooth' });
  });
}

async function renderIncidents() {
  const list = await api('/api/incidents');
  $('#incidentList').innerHTML = list.length ? list.map((i) => `
    <div class="row" data-id="${esc(i.resource_id)}"><span class="dot ${i.resolved_at ? 'ok' : i.severity}"></span>
      <div class="main"><div>${esc(i.name)} <small>· ${PROVIDERS[i.provider] || i.provider}</small></div><small>${esc(i.message)}</small></div>
      <div class="right"><small>${fmtDate(i.opened_at)} ${new Date(i.opened_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}</small><br>
      ${i.resolved_at ? `<small>resuelto ${ago(i.resolved_at)}</small>` : pill(i.severity, 'Abierto')}</div></div>`).join('')
    : '<div class="empty">Sin incidentes registrados</div>';
  $$('#incidentList .row').forEach((el) => el.onclick = () => openResource(el.dataset.id));
}

// ---------- detalle ----------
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
    <path d="${area}" fill="var(--accent)" opacity=".12"/><path d="${d}" fill="none" stroke="var(--accent)" stroke-width="1.8" vector-effect="non-scaling-stroke"/></svg>`;
}

async function openResource(id, hours = 24) {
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

// ---------- navegación / carga ----------
function switchTab(tab) {
  state.tab = tab;
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${tab}`));
  render();
}
$$('#tabs button').forEach((b) => b.onclick = () => { if (b.dataset.tab === 'services') state.provider = 'all'; switchTab(b.dataset.tab); });
$('#search').oninput = (e) => { state.q = e.target.value; renderServices(); };

async function load() {
  [state.summary, state.resources] = await Promise.all([api('/api/summary'), api('/api/resources')]);
  render();
}
function render() {
  renderSummary();
  if (state.tab === 'services') renderServices();
  if (state.tab === 'payments') renderPayments();
  if (state.tab === 'incidents') renderIncidents();
}

$('#refreshBtn').onclick = async () => {
  await api('/api/refresh', { method: 'POST' });
  toast('Consultando proveedores…');
  setTimeout(load, 6000);
};
$('#logoutBtn').onclick = () => { localStorage.removeItem('im_token'); location.reload(); };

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
  renderPayments(); load();
};

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 2600);
}

function showLogin(err = '') {
  $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); $('#loginError').textContent = err;
}
$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  state.token = $('#tokenInput').value.trim();
  localStorage.setItem('im_token', state.token);
  start();
};

async function start() {
  try {
    await load();
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    clearInterval(start.i); start.i = setInterval(load, 60_000);
  } catch (e) { if (e.message !== '401') showLogin('No se pudo conectar con el servidor'); }
}
start();
