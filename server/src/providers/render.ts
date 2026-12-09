import { config } from '../config.js';
import { request, errMsg, mapLimit } from '../lib/http.js';
import { base, daysUntil, metric, toBytes, GB } from '../lib/evaluate.js';
import type { CollectResult, Provider, Resource, Status } from '../types.js';

// Docs: https://api-docs.render.com
const API = 'https://api.render.com/v1';
const DASH = 'https://dashboard.render.com';

const get = <T = any>(path: string) =>
  request<T>(`${API}${path}`, { headers: { Authorization: `Bearer ${config.render.apiKey}` } });

/** Render pagina con cursor: [{ <key>: {...}, cursor }] */
async function listAll(path: string, key: string): Promise<any[]> {
  const out: any[] = [];
  let cursor = '';
  for (let i = 0; i < 20; i++) {
    const sep = path.includes('?') ? '&' : '?';
    const page: any[] = await get(`${path}${sep}limit=100${cursor ? `&cursor=${cursor}` : ''}`);
    out.push(...page.map((x) => x[key] ?? x));
    if (page.length < 100) break;
    cursor = page[page.length - 1].cursor;
  }
  return out;
}

const deployStatus = (s?: string): Status =>
  s === 'live' ? 'ok'
  : ['build_failed', 'update_failed', 'pre_deploy_failed'].includes(s ?? '') ? 'critical'
  : ['created', 'queued', 'build_in_progress', 'update_in_progress', 'pre_deploy_in_progress'].includes(s ?? '') ? 'ok'
  : s === 'deactivated' || s === 'canceled' ? 'warning' : 'unknown';

/** Último valor de una serie de /metrics/* */
async function lastMetric(name: string, resource: string): Promise<{ value: number; unit: string } | undefined> {
  const start = new Date(Date.now() - 30 * 60_000).toISOString();
  const series: any[] = await get(`/metrics/${name}?resource=${resource}&startTime=${start}&resolutionSeconds=60&aggregationMethod=AVG`);
  const s = series?.[0];
  const v = s?.values?.[s.values.length - 1];
  return v ? { value: Number(v.value), unit: s.unit ?? '' } : undefined;
}

export const render: Provider = {
  id: 'render',
  label: 'Render',
  enabled: () => !!config.render.apiKey,

  async collect(): Promise<CollectResult> {
    const resources: Resource[] = [];
    const errors: string[] = [];

    // 1) Workspaces (Render no expone facturación por API -> pagos manuales)
    try {
      const owners = await listAll('/owners', 'owner');
      for (const o of owners) {
        resources.push(base({
          id: `render:account:${o.id}`,
          provider: 'render', kind: 'account', name: o.name ?? o.email,
          status: 'ok', statusText: o.type ?? 'workspace',
          dashboardUrl: `${DASH}/billing`,
          billing: { state: 'unknown', note: 'Render no expone facturas por API: registra el cobro mensual en Pagos' },
          details: { email: o.email, type: o.type },
        }));
      }
    } catch (e) { errors.push(`Workspaces: ${errMsg(e)}`); }

    // 2) Servicios: suspendidos, último deploy, CPU/RAM
    try {
      const services = await listAll('/services?includePreviews=false', 'service');
      await mapLimit(services, 4, async (s) => {
        const sd = s.serviceDetails ?? {};
        const plan: string = sd.plan ?? s.plan ?? (s.type === 'static_site' ? 'static' : 'unknown');
        const suspended = s.suspended === 'suspended';
        const r = base({
          id: `render:service:${s.id}`,
          provider: 'render', kind: 'service', name: s.name,
          status: suspended ? 'critical' : 'unknown',
          statusText: suspended ? 'suspended' : 'unknown',
          reasons: suspended ? [`Servicio suspendido${s.suspenders?.length ? ` (${s.suspenders.join(', ')})` : ''}`] : [],
          plan, region: sd.region ?? s.region,
          dashboardUrl: s.dashboardUrl ?? `${DASH}/web/${s.id}`,
          publicUrl: sd.url ?? s.url,
          details: { type: s.type, instances: sd.numInstances, autoDeploy: s.autoDeploy, branch: s.branch },
        });
        if (suspended && s.suspenders?.includes('billing')) {
          r.billing = { state: 'overdue', note: 'Suspendido por facturación' };
        }
        if (plan === 'free') r.details.note = 'Instancia gratuita: se duerme tras 15 min sin tráfico';

        if (!suspended) {
          try {
            const deps: any[] = (await get(`/services/${s.id}/deploys?limit=5`)).map((x: any) => x.deploy ?? x);
            const last = deps[0];
            if (last) {
              r.status = deployStatus(last.status);
              r.statusText = last.status;
              if (r.status === 'critical') r.reasons.push(`Último deploy: ${last.status}`);
              if (last.finishedAt && last.createdAt) {
                r.performance.push(metric('build_time', 'Duración del deploy', (Date.parse(last.finishedAt) - Date.parse(last.createdAt)) / 1000, 's'));
              }
              r.details.lastDeployAt = last.finishedAt ?? last.createdAt;
              r.details.lastCommit = last.commit?.message?.split('\n')[0];
            } else {
              r.status = 'ok'; r.statusText = 'sin deploys';
            }
          } catch (e) { r.reasons.push(`Deploys: ${errMsg(e).slice(0, 80)}`); }

          // Métricas (solo instancias de pago)
          if (plan !== 'free' && s.type !== 'static_site') {
            try {
              const [cpu, cpuLim, mem, memLim] = await Promise.all([
                lastMetric('cpu', s.id), lastMetric('cpu-limit', s.id),
                lastMetric('memory', s.id), lastMetric('memory-limit', s.id),
              ]);
              if (cpu) r.performance.push(metric('cpu', 'CPU', cpu.value, 'CPU', cpuLim?.value));
              if (mem) {
                r.performance.push(metric('ram', 'RAM', toBytes(mem.value, mem.unit) / GB, 'GB',
                  memLim ? toBytes(memLim.value, memLim.unit) / GB : undefined));
              }
            } catch { /* opcional */ }
          }
        }
        resources.push(r);
      });
    } catch (e) { errors.push(`Servicios: ${errMsg(e)}`); }

    // 3) Postgres: estado, expiración del plan gratuito, disco
    try {
      const dbs = await listAll('/postgres', 'postgres');
      await mapLimit(dbs, 4, async (d) => {
        const st: Status = d.suspended === 'suspended' ? 'critical'
          : d.status === 'available' ? 'ok'
          : ['creating', 'config_restart', 'maintenance_in_progress', 'recovery_in_progress', 'updating_instance'].includes(d.status) ? 'warning'
          : 'critical';
        const r = base({
          id: `render:database:${d.id}`,
          provider: 'render', kind: 'database', name: d.name,
          status: st, statusText: d.status,
          reasons: st === 'ok' ? [] : [`Postgres en estado "${d.status}"`],
          plan: d.plan, region: d.region,
          dashboardUrl: d.dashboardUrl ?? `${DASH}/d/${d.id}`,
          details: { version: d.version, highAvailability: d.highAvailabilityEnabled },
        });
        if (d.expiresAt) {
          const days = daysUntil(d.expiresAt)!;
          r.billing = { state: days < 0 ? 'overdue' : days <= 7 ? 'due_soon' : 'free', expiresAt: d.expiresAt, autoRenew: false,
            note: 'Postgres gratuito: se elimina al expirar si no se actualiza a un plan de pago' };
        }
        try {
          const [used, cap] = await Promise.all([lastMetric('disk-usage', d.id), lastMetric('disk-capacity', d.id)]);
          if (used) {
            r.capacity.push(metric('disk', 'Disco', toBytes(used.value, used.unit) / GB, 'GB',
              cap ? toBytes(cap.value, cap.unit) / GB : d.diskSizeGB));
          }
          const conns = await lastMetric('active-connections', d.id);
          if (conns) r.performance.push(metric('connections', 'Conexiones activas', conns.value, ''));
        } catch { /* opcional */ }
        resources.push(r);
      });
    } catch (e) { errors.push(`Postgres: ${errMsg(e)}`); }

    // 4) Key Value (Redis/Valkey)
    try {
      const kvs = await listAll('/key-value', 'keyValue');
      for (const k of kvs) {
        const ok = k.status === 'available';
        resources.push(base({
          id: `render:database:${k.id}`,
          provider: 'render', kind: 'database', name: `${k.name} (Key Value)`,
          status: ok ? 'ok' : 'warning', statusText: k.status ?? 'unknown',
          reasons: ok ? [] : [`Key Value en estado "${k.status}"`],
          plan: k.plan, region: k.region,
          dashboardUrl: k.dashboardUrl ?? `${DASH}`,
        }));
      }
    } catch { /* no todos los workspaces tienen Key Value */ }

    return { provider: 'render', resources, errors };
  },
};
