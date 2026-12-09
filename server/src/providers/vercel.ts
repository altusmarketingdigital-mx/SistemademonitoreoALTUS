import { config } from '../config.js';
import { request, errMsg, mapLimit } from '../lib/http.js';
import { base, billingFromDates, metric, round } from '../lib/evaluate.js';
import type { CollectResult, Provider, Resource, Status } from '../types.js';

// Docs: https://vercel.com/docs/rest-api  (SDK oficial: @vercel/sdk)
const API = 'https://api.vercel.com';

function url(path: string, params: Record<string, string | number | undefined> = {}) {
  const u = new URL(API + path);
  if (config.vercel.teamId) u.searchParams.set('teamId', config.vercel.teamId);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, String(v));
  return u.toString();
}
const auth = () => ({ Authorization: `Bearer ${config.vercel.token}` });
const get = <T = any>(path: string, params?: Record<string, string | number | undefined>) =>
  request<T>(url(path, params), { headers: auth() });

const deployStatus = (s?: string): Status =>
  s === 'READY' ? 'ok' : s === 'ERROR' ? 'critical'
  : ['BUILDING', 'QUEUED', 'INITIALIZING'].includes(s ?? '') ? 'ok'
  : s === 'CANCELED' ? 'warning' : 'unknown';

const softBlockText: Record<string, string> = {
  UNPAID_INVOICE: 'Factura sin pagar',
  ENTERPRISE_UNPAID_INVOICE: 'Factura sin pagar',
  SUBSCRIPTION_CANCELED: 'Suscripción cancelada',
  SUBSCRIPTION_EXPIRED: 'Suscripción expirada',
  FAIR_USE_LIMITS_EXCEEDED: 'Límites de uso justo excedidos',
  EXPOSURE_CAP_EXCEEDED: 'Tope de gasto alcanzado',
};

export const vercel: Provider = {
  id: 'vercel',
  label: 'Vercel',
  enabled: () => !!config.vercel.token,

  async collect(): Promise<CollectResult> {
    const resources: Resource[] = [];
    const errors: string[] = [];
    let slug = '';

    // 1) Cuenta / equipo: plan + bloqueos por falta de pago
    try {
      const acct = config.vercel.teamId
        ? await get(`/v2/teams/${config.vercel.teamId}`)
        : (await get('/v2/user')).user;
      slug = acct.slug ?? acct.username ?? '';
      const plan: string = acct.billing?.plan ?? acct.plan ?? (config.vercel.teamId ? 'pro' : 'hobby');
      const sb = acct.softBlock;
      const blocked = !!sb?.blockedAt || !!sb?.reason;
      const r = base({
        id: `vercel:account:${acct.id ?? acct.uid}`,
        provider: 'vercel', kind: 'account', name: acct.name ?? acct.username ?? 'Vercel',
        status: blocked ? 'critical' : 'ok',
        statusText: blocked ? `blocked:${sb.reason}` : acct.billing?.status ?? 'active',
        reasons: blocked ? [softBlockText[sb.reason] ?? `Cuenta bloqueada (${sb.reason})`] : [],
        plan,
        dashboardUrl: `https://vercel.com/${slug}/~/settings/billing`,
        billing: {
          state: blocked && /UNPAID|EXPIRED/.test(sb.reason ?? '') ? 'overdue' : plan === 'hobby' ? 'free' : 'paid',
          plan,
          renewsAt: acct.billing?.period?.end ? new Date(acct.billing.period.end).toISOString() : undefined,
          autoRenew: true,
          note: blocked ? softBlockText[sb.reason] : undefined,
        },
      });

      // Gasto del mes (FOCUS v1.3, JSONL). Solo planes de pago / equipos.
      try {
        const now = new Date();
        const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
        const text = await request<string>(url('/v1/billing/charges', { from, to: now.toISOString() }), {
          headers: auth(), raw: true, timeoutMs: 60_000,
        });
        let total = 0; let currency = 'USD';
        const byService: Record<string, number> = {};
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          const c = JSON.parse(line);
          const cost = Number(c.BilledCost ?? c.EffectiveCost ?? 0);
          total += cost;
          currency = c.BillingCurrency ?? currency;
          const svc = c.ServiceName ?? 'Otro';
          byService[svc] = (byService[svc] ?? 0) + cost;
        }
        r.billing!.monthToDate = round(total, 2);
        r.billing!.currency = currency;
        r.capacity.push(metric('spend_mtd', 'Gasto del mes', total, currency));
        r.details.spendByService = Object.fromEntries(
          Object.entries(byService).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => [k, round(v, 2)]),
        );
      } catch (e) {
        r.details.spendNote = 'Gasto no disponible vía API para esta cuenta';
      }
      resources.push(r);
    } catch (e) { errors.push(`Cuenta: ${errMsg(e)}`); }

    // 2) Proyectos + último deploy de producción
    try {
      const projects: any[] = [];
      let until: number | undefined;
      do {
        const page = await get('/v10/projects', { limit: 100, until });
        projects.push(...(page.projects ?? []));
        until = page.pagination?.next ?? undefined;
      } while (until && projects.length < 500);

      await mapLimit(projects, 4, async (p) => {
        const r = base({
          id: `vercel:project:${p.id}`,
          provider: 'vercel', kind: 'project', name: p.name,
          status: 'unknown', statusText: 'sin deploys',
          dashboardUrl: `https://vercel.com/${slug}/${p.name}`,
          details: { framework: p.framework, nodeVersion: p.nodeVersion },
        });
        try {
          const d = (await get('/v7/deployments', { projectId: p.id, target: 'production', limit: 5 })).deployments ?? [];
          const last = d[0];
          if (last) {
            const state = last.readyState ?? last.state;
            r.status = deployStatus(state);
            r.statusText = state;
            const aliases: string[] = Array.isArray(p.targets?.production?.alias) ? p.targets.production.alias.filter(Boolean) : [];
            if (aliases.length) r.details.aliases = aliases;
            r.publicUrl = aliases[0] ? `https://${aliases[0]}` : `https://${last.url}`;
            if (state === 'ERROR') r.reasons.push('Último deploy de producción falló');
            if (last.ready && last.buildingAt) {
              r.performance.push(metric('build_time', 'Duración del build', (last.ready - last.buildingAt) / 1000, 's'));
            }
            const failed = d.filter((x: any) => (x.readyState ?? x.state) === 'ERROR').length;
            r.performance.push(metric('deploy_success', 'Éxito últimos deploys', ((d.length - failed) / d.length) * 100, '%'));
            // Éxito alto es bueno: no queremos que dispare umbral de capacidad
            delete r.performance[r.performance.length - 1].pct;
            r.details.lastDeployAt = new Date(last.createdAt ?? last.created).toISOString();
            r.details.lastCommit = last.meta?.githubCommitMessage ?? last.meta?.gitlabCommitMessage;
          }
        } catch (e) { r.reasons.push(`Deploys: ${errMsg(e).slice(0, 80)}`); }
        resources.push(r);
      });
    } catch (e) { errors.push(`Proyectos: ${errMsg(e)}`); }

    // 3) Dominios comprados en Vercel -> vencimiento
    try {
      const doms = (await get('/v5/domains', { limit: 100 })).domains ?? [];
      for (const d of doms) {
        if (!d.expiresAt && d.serviceType !== 'zeit.world') continue; // solo los registrados en Vercel
        resources.push(base({
          id: `vercel:domain:${d.name}`,
          provider: 'vercel', kind: 'domain', name: d.name,
          status: d.verified === false ? 'warning' : 'ok',
          statusText: d.verified === false ? 'unverified' : 'verified',
          reasons: d.verified === false ? ['Dominio sin verificar'] : [],
          dashboardUrl: `https://vercel.com/${slug}/~/domains/${d.name}`,
          publicUrl: `https://${d.name}`,
          billing: billingFromDates({
            state: 'unknown',
            expiresAt: d.expiresAt ? new Date(d.expiresAt).toISOString() : undefined,
            autoRenew: !!d.renew,
          }),
        }));
      }
    } catch (e) { errors.push(`Dominios: ${errMsg(e)}`); }

    return { provider: 'vercel', resources, errors };
  },
};
