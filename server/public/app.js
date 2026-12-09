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

const state = {
  token: localStorage.getItem('im_token') || '',
  tab: 'summary',
  provider: 'all',
  q: '',
  summary: null,
  resources: [],
  domains: null,
  domProvider: 'all',
  domStatus: 'all',
  domType: 'all',
  domQ: '',
};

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
  const dSum = s.domains;
  const domBadge = $('#domBadge');
  if (domBadge) {
    const issues = (dSum?.down || 0);
    domBadge.textContent = issues;
    domBadge.classList.toggle('hidden', !issues);
  }
  const bar = $('#domainSummaryBar');
  if (bar && dSum && (dSum.total > 0 || dSum.running)) {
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
          ${dSum.down ? `<span class="pill critical">${dSum.down} caídos</span>` : ''}
          <span class="muted">${dSum.total} total</span>
        </div>
        <button class="small ghost" id="openDomainsBtn">Ver dominios →</button>
      </div>`;
    $('#openDomainsBtn').onclick = () => { state.domStatus = dSum.down ? 'critical' : 'all'; switchTab('domains'); };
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

// ---------- dominios (Hostinger y Vercel) ----------
const DOM_STATUS = { ok: 'En línea', warning: 'Atención', critical: 'Caído', unknown: 'Sin datos' };

function sslBadge(d) {
  if (d.sslDays == null) return '<span class="muted">—</span>';
  if (d.sslDays < 0) return pill('critical', `Vencido (${-d.sslDays} d)`);
  if (d.sslDays <= 14) return pill('warning', `${d.sslDays} d`);
  return `<span class="ssl-ok">${d.sslDays} d</span>`;
}

async function loadDomains() {
  state.domains = await api('/api/domains');
  renderDomains();
}

function renderDomains() {
  const data = state.domains;
  if (!data) { loadDomains(); return; }
  const { summary: s, items } = data;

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

  const kpiCards = [
    { key: 'all', label: 'Total dominios', val: s.total, dot: 'unknown' },
    { key: 'ok', label: 'En línea', val: s.online, dot: 'ok' },
    { key: 'warning', label: 'Atención', val: s.warning, dot: 'warning' },
    { key: 'critical', label: 'Caídos / Error', val: s.down, dot: 'critical' },
  ];
  $('#domainKpis').innerHTML = kpiCards.map((k) => `
    <div class="kpi clickable ${state.domStatus === k.key ? 'active' : ''}" data-ds="${k.key}">
      <div class="l"><span class="dot ${k.dot}"></span>${k.label}</div>
      <div class="v">${k.val}</div>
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
  const typeChips = [
    { k: 'all', l: 'Todos' },
    { k: 'custom', l: `Dominios propios (${s.custom})` },
    ...(vercelAppCount ? [{ k: 'vercelapp', l: `.vercel.app (${vercelAppCount})` }] : []),
  ];
  $('#domainTypeFilter').innerHTML = typeChips.map((c) =>
    `<button class="chip ${state.domType === c.k ? 'active' : ''}" data-dt="${c.k}">${c.l}</button>`).join('');
  $$('#domainTypeFilter .chip').forEach((b) => b.onclick = () => { state.domType = b.dataset.dt; renderDomains(); });

  const q = state.domQ.toLowerCase();
  const filtered = items.filter((d) => {
    if (state.domStatus !== 'all' && d.status !== state.domStatus) return false;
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
    return `<tr class="dom-row ${d.status}" data-host="${esc(d.host)}">
      <td>
        <div class="dom-name">
          <span class="dot ${d.status}"></span>
          <strong>${esc(d.host)}</strong>
          <a href="${esc(d.url)}" target="_blank" rel="noopener" class="ext-link" title="Abrir sitio" data-stop>↗</a>
        </div>
        ${subParts.length ? `<small class="dom-sub">${esc(subParts.join(' · '))}</small>` : ''}
      </td>
      <td><div class="prov-tags">${provTags}</div></td>
      <td>
        ${pill(d.status, DOM_STATUS[d.status] || d.status)}
        ${codeLabel ? `<br><small class="muted">${esc(codeLabel)}</small>` : ''}
      </td>
      <td class="diag">
        <div>${esc(d.diagnosis)}</div>
        ${extraReasons.length ? `<small>${esc(extraReasons.join(' · '))}</small>` : ''}
      </td>
      <td class="num" ${latClass}>${d.latencyMs != null ? `${fmtNum(d.latencyMs, 0)} ms` : '—'}</td>
      <td class="num">${sslBadge(d)}</td>
      <td class="num">
        <button class="small ghost" data-recheck="${esc(d.host)}" data-stop title="Verificar este dominio ahora">↻</button>
      </td>
    </tr>`;
  }).join('') : `<tr><td colspan="7" class="empty">${s.running ? 'Verificando dominios de Hostinger y Vercel…' : 'Sin dominios para este filtro'}</td></tr>`;

  $$('#domainsTable [data-stop]').forEach((el) => el.onclick = (e) => e.stopPropagation());
  $$('#domainsTable tr[data-host]').forEach((tr) => tr.onclick = () => openDomain(tr.dataset.host));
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
  $('#drawerBody').innerHTML = `
    <div>
      <small>Monitor de dominio · ${provTags}</small>
      <h3>${esc(d.host)}</h3>
    </div>
    <div class="drawer-status-row">
      ${pill(d.status, `${DOM_STATUS[d.status] || d.status}${d.httpStatus ? ` · HTTP ${d.httpStatus}` : ''}`)}
      <button class="small ghost" id="drawerRecheckBtn">↻ Verificar ahora</button>
    </div>
    <div class="panel">
      <h2>Diagnóstico</h2>
      <p style="margin:0 0 8px"><strong>${esc(d.diagnosis)}</strong></p>
      ${d.reasons?.length ? `<ul class="reasons">${d.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="muted" style="margin:0">Respondiendo normalmente sin incidencias.</p>'}
    </div>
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
  $('#drawerRecheckBtn').onclick = async () => {
    const btn = $('#drawerRecheckBtn');
    btn.disabled = true; btn.textContent = '⏳ Verificando…';
    await api(`/api/domains/${encodeURIComponent(host)}/check`, { method: 'POST' });
    await Promise.all([openDomain(host, hours), loadDomains()]);
    toast(`Dominio ${host} actualizado`);
  };
  $('#drawer').classList.remove('hidden');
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

// ---------- navegación / carga ----------
function switchTab(tab) {
  state.tab = tab;
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${tab}`));
  render();
}
$$('#tabs button').forEach((b) => b.onclick = () => { if (b.dataset.tab === 'services') state.provider = 'all'; switchTab(b.dataset.tab); });
$('#search').oninput = (e) => { state.q = e.target.value; renderServices(); };
$('#domainSearch').oninput = (e) => { state.domQ = e.target.value; renderDomains(); };
$('#checkDomainsBtn').onclick = async () => {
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
};

async function load() {
  [state.summary, state.resources, state.domains] = await Promise.all([
    api('/api/summary'),
    api('/api/resources'),
    api('/api/domains'),
  ]);
  render();
}
function render() {
  renderSummary();
  if (state.tab === 'services') renderServices();
  if (state.tab === 'domains') renderDomains();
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
