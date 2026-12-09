import tls from 'node:tls';
import { config } from '../config.js';
import { base, daysUntil, metric } from '../lib/evaluate.js';
import { errMsg } from '../lib/http.js';
import type { CollectResult, Provider, Resource } from '../types.js';

/** Fecha de expiración del certificado SSL. */
function certExpiry(host: string, port = 443): Promise<string | undefined> {
  return new Promise((resolve) => {
    const sock = tls.connect({ host, port, servername: host, timeout: 8000 }, () => {
      const c = sock.getPeerCertificate();
      sock.end();
      resolve(c?.valid_to ? new Date(c.valid_to).toISOString() : undefined);
    });
    sock.on('error', () => resolve(undefined));
    sock.on('timeout', () => { sock.destroy(); resolve(undefined); });
  });
}

async function check(name: string, url: string): Promise<Resource> {
  const r = base({
    id: `http:endpoint:${url}`,
    provider: 'http', kind: 'endpoint', name, status: 'ok', statusText: '', publicUrl: url,
  });
  const t0 = performance.now();
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 15_000);
    const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal, headers: { 'User-Agent': 'InfraMonitor/1.0' } });
    await res.arrayBuffer();
    clearTimeout(to);
    const ms = performance.now() - t0;
    r.statusText = `HTTP ${res.status}`;
    r.performance.push(metric('latency', 'Latencia', ms, 'ms'));
    if (res.status >= 500) { r.status = 'critical'; r.reasons.push(`Responde ${res.status}`); }
    else if (res.status >= 400) { r.status = 'warning'; r.reasons.push(`Responde ${res.status}`); }
  } catch (e) {
    r.status = 'critical';
    r.statusText = 'sin respuesta';
    r.reasons.push(`Sin respuesta: ${errMsg(e).slice(0, 80)}`);
  }
  const u = new URL(url);
  if (u.protocol === 'https:') {
    const exp = await certExpiry(u.hostname, Number(u.port) || 443);
    if (exp) {
      const d = daysUntil(exp)!;
      r.details.sslExpiresAt = exp;
      r.capacity.push(metric('ssl_days', 'Días de SSL restantes', d, 'días'));
      if (d < 0) { r.status = 'critical'; r.reasons.push('Certificado SSL vencido'); }
      else if (d <= 7) { r.status = r.status === 'critical' ? 'critical' : 'warning'; r.reasons.push(`SSL vence en ${d} días`); }
    }
  }
  return r;
}

export const httpChecks: Provider = {
  id: 'http',
  label: 'Chequeos HTTP',
  enabled: () => config.httpChecks.length > 0,
  async collect(): Promise<CollectResult> {
    const resources = await Promise.all(config.httpChecks.map((c) => check(c.name, c.url)));
    return { provider: 'http', resources, errors: [] };
  },
};
