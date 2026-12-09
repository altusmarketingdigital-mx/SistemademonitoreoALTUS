import tls from 'node:tls';
import { config } from './config.js';
import {
  createIncident, getDomainCheck, listDomainChecks, listResources, openIncident,
  pruneDomainChecks, resolveIncident, updateIncident, upsertDomainCheck,
} from './db.js';
import { daysUntil, worst } from './lib/evaluate.js';
import { errMsg, mapLimit } from './lib/http.js';
import { notify } from './notify.js';
import type { DomainCheck, DomainSource, Resource, Status } from './types.js';

interface DomainTarget {
  host: string;
  url: string;
  providers: ('hostinger' | 'vercel')[];
  sources: DomainSource[];
  isCustomDomain: boolean;
}

let running = false;
let lastCheckedAt: string | null = null;

export const isDomainCheckRunning = () => running;

function normalizeHost(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  try {
    const u = s.includes('://') ? new URL(s) : new URL(`https://${s}`);
    const h = u.hostname.replace(/\.$/, '');
    if (!h || !h.includes('.')) return null;
    return h;
  } catch {
    return null;
  }
}

function canonicalKey(host: string): string {
  return host.startsWith('www.') ? host.slice(4) : host;
}

/** Descubre automáticamente todos los dominios de Hostinger y Vercel desde los recursos recolectados. */
export function discoverDomains(): DomainTarget[] {
  const resources = listResources();
  const map = new Map<string, DomainTarget>();

  const add = (rawHost: string, r: Resource, preferUrl = false) => {
    const fullHost = normalizeHost(rawHost);
    if (!fullHost) return;
    if (r.provider !== 'hostinger' && r.provider !== 'vercel') return;

    const key = canonicalKey(fullHost);
    const url = `https://${fullHost}`;
    const src: DomainSource = {
      provider: r.provider,
      kind: r.kind,
      resourceId: r.id,
      resourceName: r.name,
      providerStatus: r.status,
      providerStatusText: r.statusText,
      providerReasons: r.reasons,
      dashboardUrl: r.dashboardUrl,
    };

    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        host: key,
        url,
        providers: [r.provider],
        sources: [src],
        isCustomDomain: !key.endsWith('.vercel.app'),
      });
      return;
    }

    if (!existing.providers.includes(r.provider)) {
      existing.providers.push(r.provider);
      existing.providers.sort();
    }
    if (!existing.sources.some((s) => s.resourceId === src.resourceId)) {
      existing.sources.push(src);
    }
    // Si Vercel sirve la versión www (o preferUrl), usar esa URL exacta para la prueba HTTP
    if (preferUrl) existing.url = url;
  };

  for (const r of resources) {
    if (r.provider === 'hostinger' && (r.kind === 'domain' || r.kind === 'website')) {
      add(r.publicUrl || r.name, r, false);
    } else if (r.provider === 'vercel' && r.kind === 'domain') {
      add(r.publicUrl || r.name, r, true);
    } else if (r.provider === 'vercel' && r.kind === 'project') {
      const rawAliases = Array.isArray(r.details?.aliases) ? (r.details.aliases as string[]) : [];
      const candidates = rawAliases.length ? rawAliases : (r.publicUrl ? [r.publicUrl] : []);
      const hosts = candidates.map(normalizeHost).filter((h): h is string => !!h);
      const custom = hosts.filter((h) => !h.endsWith('.vercel.app'));
      if (custom.length) {
        // Deduplicar www + apex dentro del mismo proyecto, prefiriendo el primero de Vercel
        const seenKeys = new Set<string>();
        for (const h of custom) {
          const k = canonicalKey(h);
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);
          add(h, r, true);
        }
      } else if (hosts.length) {
        // Sin dominio propio: usar el dominio principal .vercel.app (el más corto/limpio)
        const best = [...hosts].sort((a, b) => a.length - b.length)[0];
        add(best, r, true);
      }
    }
  }

  return [...map.values()].sort((a, b) => a.host.localeCompare(b.host));
}

function certInfo(host: string, port = 443): Promise<{ expiresAt?: string; days?: number; issuer?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: { expiresAt?: string; days?: number; issuer?: string }) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    try {
      const sock = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: 7000 }, () => {
        const c = sock.getPeerCertificate();
        sock.end();
        if (c?.valid_to) {
          const expiresAt = new Date(c.valid_to).toISOString();
          const rawIssuer = c.issuer?.O || c.issuer?.CN;
          const issuer = Array.isArray(rawIssuer) ? rawIssuer[0] : rawIssuer;
          done({ expiresAt, days: daysUntil(expiresAt), issuer });
        } else {
          done({});
        }
      });
      sock.on('error', () => done({}));
      sock.on('timeout', () => { sock.destroy(); done({}); });
    } catch {
      done({});
    }
  });
}

function classifyError(err: unknown): { code: string; message: string; isSsl: boolean } {
  const e = err as any;
  const cause = e?.cause ?? e;
  const code = String(cause?.code || e?.code || e?.name || '').toUpperCase();
  const raw = errMsg(cause || e);

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /ENOTFOUND|getaddrinfo/i.test(raw)) {
    return { code: 'DNS_ERROR', message: 'Sin DNS: el dominio no resuelve (revisa registros DNS o si venció)', isSsl: false };
  }
  if (code === 'ABORTERROR' || code === 'TIMEOUTERROR' || code === 'ETIMEDOUT' || code.includes('TIMEOUT') || /aborted|timeout/i.test(raw)) {
    return { code: 'TIMEOUT', message: 'Tiempo de espera agotado (>12 s sin respuesta)', isSsl: false };
  }
  if (code === 'ECONNREFUSED') {
    return { code: 'CONN_REFUSED', message: 'Conexión rechazada por el servidor destino', isSsl: false };
  }
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE') {
    return { code: 'CONN_RESET', message: 'El servidor cerró la conexión inesperadamente', isSsl: false };
  }
  if (code === 'CERT_HAS_EXPIRED' || /certificate has expired/i.test(raw)) {
    return { code: 'SSL_EXPIRED', message: 'Certificado SSL vencido', isSsl: true };
  }
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /altnames|does not match/i.test(raw)) {
    return { code: 'SSL_MISMATCH', message: 'Certificado SSL no corresponde a este dominio', isSsl: true };
  }
  if (code.includes('CERT') || code.includes('SSL') || code.includes('TLS') || /certificate|tls|ssl/i.test(raw)) {
    return { code: 'SSL_ERROR', message: `Error de certificado SSL (${code || raw.slice(0, 60)})`, isSsl: true };
  }
  return { code: code || 'FETCH_ERROR', message: `Sin respuesta: ${raw.slice(0, 100)}`, isSsl: false };
}

function httpReasonText(status: number): string {
  const map: Record<number, string> = {
    400: 'Solicitud inválida',
    401: 'Requiere autenticación (protegido)',
    403: 'Acceso denegado / bloqueado',
    404: 'Página no encontrada (404)',
    410: 'Recurso eliminado (410)',
    429: 'Demasiadas solicitudes (rate limit)',
    500: 'Error interno del servidor (500)',
    502: 'Bad Gateway (502)',
    503: 'Servicio no disponible (503)',
    504: 'Tiempo de espera agotado en gateway (504)',
    520: 'Error desconocido del servidor origen (520)',
    521: 'Servidor web caído (521)',
    522: 'Tiempo de conexión agotado (522)',
    523: 'Origen inalcanzable (523)',
    525: 'Fallo de handshake SSL (525)',
    526: 'Certificado SSL inválido (526)',
  };
  return map[status] ?? `HTTP ${status}`;
}

async function probeTarget(target: DomainTarget): Promise<DomainCheck> {
  const checkedAt = new Date().toISOString();
  const reasons: string[] = [];
  let status: Status = 'ok';
  let online = false;
  let httpStatus: number | undefined;
  let latencyMs: number | undefined;
  let finalUrl: string | undefined;
  let errorCode: string | undefined;
  let diagnosis = 'En línea';

  const probeUrl = target.url;
  const hostForTls = new URL(probeUrl).hostname;

  const t0 = performance.now();
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 12_000);
    const res = await fetch(probeUrl, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'InfraMonitor/1.0 (+https://github.com/altusmarketingdigital-mx/SistemademonitoreoALTUS)' },
    });
    // Consumir/cancelar body para liberar sockets
    try { await res.body?.cancel(); } catch { /* noop */ }
    clearTimeout(to);

    latencyMs = Math.round(performance.now() - t0);
    httpStatus = res.status;
    if (res.url && res.url.replace(/\/$/, '') !== probeUrl.replace(/\/$/, '')) {
      finalUrl = res.url;
    }

    if (res.status >= 200 && res.status < 400) {
      online = true;
      status = 'ok';
      diagnosis = `En línea · HTTP ${res.status}`;
      if (latencyMs > config.latencyWarnMs) {
        status = 'warning';
        reasons.push(`Respuesta lenta (${latencyMs} ms)`);
      }
    } else if (res.status === 401 || res.status === 403) {
      online = true;
      status = 'warning';
      errorCode = `HTTP_${res.status}`;
      diagnosis = `En línea (protegido · HTTP ${res.status})`;
      reasons.push(`HTTP ${res.status}: ${httpReasonText(res.status)}`);
    } else if (res.status >= 400 && res.status < 500) {
      online = false;
      status = 'warning';
      errorCode = `HTTP_${res.status}`;
      diagnosis = `Problema: ${httpReasonText(res.status)}`;
      reasons.push(`Responde HTTP ${res.status} (${httpReasonText(res.status)})`);
    } else {
      online = false;
      status = 'critical';
      errorCode = `HTTP_${res.status}`;
      diagnosis = `Caído: ${httpReasonText(res.status)}`;
      reasons.push(`Error del servidor: ${httpReasonText(res.status)}`);
    }
  } catch (err) {
    latencyMs = Math.round(performance.now() - t0);
    const info = classifyError(err);
    errorCode = info.code;
    online = false;
    status = 'critical';
    diagnosis = info.message;
    reasons.push(info.message);

    // Si falló únicamente por SSL, verificar si responde por HTTP plano para dar mejor diagnóstico
    if (info.isSsl) {
      try {
        const ctrl = new AbortController();
        const to = setTimeout(() => ctrl.abort(), 6000);
        const httpRes = await fetch(probeUrl.replace(/^https:/, 'http:'), { redirect: 'manual', signal: ctrl.signal });
        try { await httpRes.body?.cancel(); } catch { /* noop */ }
        clearTimeout(to);
        httpStatus = httpRes.status;
        reasons.push(`Por HTTP sin cifrar responde ${httpRes.status}, pero HTTPS falla`);
      } catch { /* también falla por HTTP */ }
    }
  }

  // Certificado SSL (inspeccionar host final si redirigió a HTTPS, o el host original)
  let sslHost = hostForTls;
  if (finalUrl?.startsWith('https://')) {
    try { sslHost = new URL(finalUrl).hostname; } catch { /* noop */ }
  }
  const ssl = await certInfo(sslHost);
  if (ssl.days !== undefined) {
    if (ssl.days < 0) {
      status = 'critical';
      reasons.push(`Certificado SSL vencido hace ${-ssl.days} día(s)`);
      if (online) diagnosis = `SSL vencido hace ${-ssl.days} día(s)`;
    } else if (ssl.days <= 14) {
      status = worst(status, 'warning');
      reasons.push(`Certificado SSL vence en ${ssl.days} día(s)`);
    }
  }

  // Cruzar alertas del proveedor (ej. dominio expirado en Hostinger o deploy fallido en Vercel)
  for (const s of target.sources) {
    if (s.providerStatus === 'critical' || s.providerStatus === 'warning') {
      const label = s.provider === 'hostinger' ? 'Hostinger' : 'Vercel';
      const detail = s.providerReasons.length ? s.providerReasons.join(', ') : s.providerStatusText;
      const note = `${label}: ${detail}`;
      if (!reasons.includes(note)) reasons.push(note);
      // Si el sitio HTTP responde bien pero el proveedor reporta alerta, marcar al menos 'warning'
      if (status === 'ok') {
        status = 'warning';
        diagnosis = `En línea · Aviso en ${label}`;
      }
    }
  }

  return {
    host: target.host,
    url: probeUrl,
    finalUrl,
    providers: target.providers,
    sources: target.sources,
    isCustomDomain: target.isCustomDomain,
    online,
    status,
    httpStatus,
    latencyMs,
    sslExpiresAt: ssl.expiresAt,
    sslDays: ssl.days,
    sslIssuer: ssl.issuer,
    errorCode,
    diagnosis,
    reasons,
    checkedAt,
  };
}

async function handleDomainTransition(d: DomainCheck) {
  const resId = `domain:${d.host}`;
  const inc = openIncident(resId);
  const providerTag = d.providers.join('+');
  // Solo abrir incidentes por problemas de disponibilidad reales (caído / HTTP error / SSL)
  const isDown = !d.online || d.status === 'critical';
  const asResource: Resource = {
    id: resId,
    provider: d.providers[0] ?? 'http',
    kind: 'domain',
    name: d.host,
    status: d.status,
    statusText: d.diagnosis,
    reasons: d.reasons,
    publicUrl: d.url,
    capacity: [],
    performance: [],
    details: {},
    checkedAt: d.checkedAt,
  };

  if (isDown && !inc) {
    createIncident(asResource);
    // Solo notificar si ya existía una comprobación previa (evitar tormenta en el arranque inicial)
    const prev = getDomainCheck(d.host);
    if (prev && prev.online) {
      await notify({
        level: d.status === 'critical' ? 'critical' : 'warning',
        title: `Dominio caído: ${d.host} (${providerTag})`,
        body: d.reasons.join(' · ') || d.diagnosis,
        resourceId: resId,
      });
    }
  } else if (isDown && inc) {
    if (inc.severity !== d.status) updateIncident(inc.id, asResource);
  } else if (!isDown && inc && d.status === 'ok') {
    resolveIncident(inc.id);
    await notify({
      level: 'resolved',
      title: `Dominio recuperado: ${d.host}`,
      body: d.diagnosis,
      resourceId: resId,
    });
  }
}

export async function checkAllDomains(): Promise<DomainCheck[]> {
  if (running) return listDomainChecks();
  running = true;
  const t0 = Date.now();
  try {
    const targets = discoverDomains();
    if (!targets.length) return [];
    const results: DomainCheck[] = [];
    await mapLimit(targets, 10, async (t) => {
      const res = await probeTarget(t);
      await handleDomainTransition(res);
      upsertDomainCheck(res);
      results.push(res);
    });
    pruneDomainChecks(targets.map((t) => t.host));
    lastCheckedAt = new Date().toISOString();
    const down = results.filter((r) => r.status === 'critical').length;
    const warn = results.filter((r) => r.status === 'warning').length;
    console.log(`[domains] ${results.length} dominios verificados en ${Date.now() - t0} ms (en línea: ${results.filter((r) => r.online).length}, atención: ${warn}, caídos: ${down})`);
    return results;
  } finally {
    running = false;
  }
}

export async function checkSingleDomain(host: string): Promise<DomainCheck | null> {
  const key = canonicalKey(normalizeHost(host) ?? host.toLowerCase());
  const target = discoverDomains().find((t) => t.host === key);
  if (!target) return null;
  const res = await probeTarget(target);
  await handleDomainTransition(res);
  upsertDomainCheck(res);
  return res;
}

export function getDomainsOverview() {
  const items = listDomainChecks();
  const order: Record<Status, number> = { critical: 0, warning: 1, unknown: 2, ok: 3 };
  items.sort((a, b) => {
    const o = order[a.status] - order[b.status];
    if (o !== 0) return o;
    const ackDiff = (a.acknowledgedAt ? 1 : 0) - (b.acknowledgedAt ? 1 : 0);
    return ackDiff || a.host.localeCompare(b.host);
  });

  let online = 0, warning = 0, down = 0, downPending = 0, downAck = 0, unknown = 0, hostinger = 0, vercel = 0, custom = 0;
  for (const d of items) {
    if (d.status === 'critical') {
      down++;
      if (d.acknowledgedAt) downAck++;
      else downPending++;
    } else if (d.status === 'warning') warning++;
    else if (d.status === 'ok') online++;
    else unknown++;
    if (d.providers.includes('hostinger')) hostinger++;
    if (d.providers.includes('vercel')) vercel++;
    if (d.isCustomDomain) custom++;
  }

  return {
    summary: {
      total: items.length,
      online,
      warning,
      down,
      downPending,
      downAck,
      unknown,
      hostinger,
      vercel,
      custom,
      checkedAt: lastCheckedAt ?? items[0]?.checkedAt ?? null,
      running,
    },
    items,
  };
}
