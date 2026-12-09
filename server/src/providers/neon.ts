import { config } from '../config.js';
import { request, errMsg, mapLimit, HttpError } from '../lib/http.js';
import { base, metric, GB, round } from '../lib/evaluate.js';
import type { CollectResult, Provider, Resource, Status } from '../types.js';

// Docs: https://api-docs.neon.tech  (SDK oficial: @neondatabase/api-client)
const API = 'https://console.neon.tech/api/v2';
const DASH = 'https://console.neon.tech/app';

const get = <T = any>(path: string) =>
  request<T>(`${API}${path}`, { headers: { Authorization: `Bearer ${config.neon.apiKey}` } });

const FREE_PLANS = ['free', 'free_v2', 'free_v3'];

export const neon: Provider = {
  id: 'neon',
  label: 'Neon',
  enabled: () => !!config.neon.apiKey,

  async collect(): Promise<CollectResult> {
    const resources: Resource[] = [];
    const errors: string[] = [];
    const orgs: { id: string; name: string; plan: string }[] = [];

    // 1) Cuenta: estado de facturación + vencimiento de tarjeta (solo con API key personal)
    try {
      const me = await get('/users/me');
      const ba = me.billing_account ?? {};
      const plan: string = me.plan ?? ba.subscription_type ?? 'free';
      const card = ba.payment_source?.card;
      const r = base({
        id: `neon:account:${me.id}`,
        provider: 'neon', kind: 'account', name: me.email ?? me.login ?? 'Neon',
        status: ba.state && ba.state !== 'active' ? 'critical' : 'ok',
        statusText: ba.state ?? 'active',
        reasons: ba.state && ba.state !== 'active' ? [`Cuenta de facturación "${ba.state}"`] : [],
        plan,
        dashboardUrl: `${DASH}/billing`,
        billing: {
          state: ba.state === 'suspended' ? 'overdue' : FREE_PLANS.includes(plan) ? 'free' : 'paid',
          plan,
          note: ba.state === 'suspended' ? 'Cuenta suspendida por facturación' : undefined,
        },
        details: { projectsLimit: me.projects_limit, branchesLimit: me.branches_limit },
      });
      if (card?.exp_year && card?.exp_month) {
        const exp = new Date(Date.UTC(card.exp_year, card.exp_month, 0)); // último día del mes
        r.details.card = `${card.brand ?? 'tarjeta'} vence ${card.exp_month}/${card.exp_year}`;
        if (exp.getTime() < Date.now()) {
          r.status = 'critical'; r.reasons.push('Tarjeta vencida'); r.billing!.state = 'overdue';
        } else if (exp.getTime() - Date.now() < 30 * 86_400_000) {
          r.status = 'warning'; r.reasons.push('Tarjeta vence este mes');
        }
      }
      resources.push(r);
    } catch (e) {
      if (!(e instanceof HttpError && [401, 403, 404].includes(e.status))) errors.push(`Cuenta: ${errMsg(e)}`);
    }

    // 2) Organizaciones
    try {
      if (config.neon.orgId) {
        const o = await get(`/organizations/${config.neon.orgId}`).catch(() => ({ id: config.neon.orgId, name: 'Organización', plan: 'unknown' }));
        orgs.push({ id: o.id, name: o.name, plan: o.plan });
      } else {
        const res = await get('/users/me/organizations');
        for (const o of res.organizations ?? []) orgs.push({ id: o.id, name: o.name, plan: o.plan });
      }
      for (const o of orgs) {
        resources.push(base({
          id: `neon:account:${o.id}`,
          provider: 'neon', kind: 'account', name: o.name, status: 'ok', statusText: o.plan, plan: o.plan,
          dashboardUrl: `${DASH}/${o.id}/billing`,
          billing: { state: FREE_PLANS.includes(o.plan) ? 'free' : 'paid', plan: o.plan },
        }));
      }
    } catch (e) { errors.push(`Organizaciones: ${errMsg(e)}`); }

    // 3) Proyectos (por organización y personales)
    const projects: any[] = [];
    const scopes = orgs.length ? orgs.map((o) => `&org_id=${o.id}`) : [''];
    for (const s of scopes) {
      try {
        const res = await get(`/projects?limit=400${s}`);
        projects.push(...(res.projects ?? []));
      } catch (e) { errors.push(`Proyectos${s}: ${errMsg(e)}`); }
    }

    // 4) Consumo del mes por proyecto (solo planes de pago; free devuelve 403)
    const usage = new Map<string, Record<string, number>>();
    for (const o of orgs) {
      if (FREE_PLANS.includes(o.plan)) continue;
      try {
        const now = new Date();
        const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
        const metrics = 'compute_unit_seconds,root_branch_bytes_month,child_branch_bytes_month,public_network_transfer_bytes';
        let cursor = '';
        do {
          const res = await get(`/consumption_history/v2/projects?org_id=${o.id}&from=${from}&to=${now.toISOString()}&granularity=monthly&metrics=${metrics}&limit=100${cursor ? `&cursor=${cursor}` : ''}`);
          for (const p of res.projects ?? []) {
            const acc: Record<string, number> = {};
            for (const per of p.periods ?? []) for (const c of per.consumption ?? []) for (const m of c.metrics ?? []) {
              acc[m.metric_name] = (acc[m.metric_name] ?? 0) + Number(m.value);
            }
            usage.set(p.project_id, acc);
          }
          cursor = res.pagination?.cursor && (res.projects ?? []).length === 100 ? res.pagination.cursor : '';
        } while (cursor);
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 403)) errors.push(`Consumo ${o.name}: ${errMsg(e)}`);
      }
    }

    await mapLimit(projects, 4, async (p) => {
      const org = orgs.find((o) => o.id === p.org_id);
      const r = base({
        id: `neon:project:${p.id}`,
        provider: 'neon', kind: 'database', name: p.name,
        status: 'ok', statusText: 'ok', plan: org?.plan, region: p.region_id,
        dashboardUrl: `${DASH}/projects/${p.id}`,
        details: { pgVersion: p.pg_version, lastActive: p.compute_last_active_at, org: org?.name },
      });

      // Endpoints de cómputo: idle = escalado a cero (normal), disabled = problema
      try {
        const eps: any[] = (await get(`/projects/${p.id}/endpoints`)).endpoints ?? [];
        const disabled = eps.filter((e) => e.disabled);
        const states = eps.map((e) => `${e.type === 'read_only' ? 'réplica' : 'principal'}: ${e.current_state}`);
        r.statusText = eps.find((e) => e.type === 'read_write')?.current_state ?? 'sin cómputo';
        r.details.endpoints = states;
        if (disabled.length) {
          r.status = 'critical' as Status;
          r.reasons.push(`${disabled.length} cómputo(s) deshabilitado(s)`);
        }
        const rw = eps.find((e) => e.type === 'read_write');
        if (rw) {
          r.details.autoscaling = `${rw.autoscaling_limit_min_cu}–${rw.autoscaling_limit_max_cu} CU`;
          r.details.suspendAfter = rw.suspend_timeout_seconds;
        }
      } catch (e) { r.reasons.push(`Cómputo: ${errMsg(e).slice(0, 80)}`); }

      // Almacenamiento: rama más grande vs límite por rama del plan
      try {
        const branches: any[] = (await get(`/projects/${p.id}/branches`)).branches ?? [];
        const biggest = branches.reduce((a, b) => ((b.logical_size ?? 0) > (a?.logical_size ?? 0) ? b : a), branches[0]);
        const limit = Number(p.branch_logical_size_limit_bytes) || 0;
        if (biggest) {
          r.capacity.push(metric('storage', `Almacenamiento (${biggest.name})`, (biggest.logical_size ?? 0) / GB, 'GB', limit > 0 ? limit / GB : undefined));
        }
        r.details.branches = branches.length;
      } catch { /* opcional */ }

      const u = usage.get(p.id);
      if (u) {
        if (u.compute_unit_seconds !== undefined) {
          const limit = Number(process.env.NEON_COMPUTE_HOURS_LIMIT) || undefined;
          r.capacity.push(metric('compute_hours', 'Horas de cómputo (mes)', u.compute_unit_seconds / 3600, 'CU-h', limit));
        }
        if (u.public_network_transfer_bytes !== undefined) {
          r.capacity.push(metric('transfer', 'Transferencia pública (mes)', u.public_network_transfer_bytes / GB, 'GB'));
        }
      } else if (p.active_time !== undefined) {
        r.performance.push(metric('active_time', 'Tiempo activo del periodo', p.active_time / 3600, 'h'));
      }
      if (p.cpu_used_sec !== undefined) r.performance.push(metric('cpu_used', 'CPU usada del periodo', round(p.cpu_used_sec / 3600, 2), 'h'));
      resources.push(r);
    });

    return { provider: 'neon', resources, errors };
  },
};
