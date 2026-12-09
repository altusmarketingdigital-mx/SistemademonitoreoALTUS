import { config } from '../config.js';
import { request, errMsg } from '../lib/http.js';
import { base, metric, GB, round } from '../lib/evaluate.js';
import type { CollectResult, Provider, Resource, Status } from '../types.js';

// Docs: https://supabase.com/docs/reference/api  (límite: 60 req/min por usuario)
const API = 'https://api.supabase.com';
const DASH = 'https://supabase.com/dashboard';

const call = <T = any>(path: string, method = 'GET', body?: unknown) =>
  request<T>(`${API}${path}`, { method, body, headers: { Authorization: `Bearer ${config.supabase.token}` } });

// Tamaño de base incluido por plan (para % de capacidad). Ajustable con SUPABASE_DB_LIMIT_GB.
const DB_LIMIT_GB: Record<string, number> = { free: 0.5, pro: 8, team: 8, enterprise: 8, platform: 8 };

const projectStatus = (s: string): Status =>
  s === 'ACTIVE_HEALTHY' ? 'ok'
  : ['COMING_UP', 'RESTORING', 'UPGRADING', 'RESTARTING', 'RESIZING', 'PAUSING'].includes(s) ? 'warning'
  : s === 'INACTIVE' ? 'warning'
  : 'critical';

const statusText: Record<string, string> = {
  INACTIVE: 'Proyecto pausado',
  ACTIVE_UNHEALTHY: 'Proyecto activo pero con servicios caídos',
  INIT_FAILED: 'Falló la inicialización',
  RESTORE_FAILED: 'Falló la restauración',
  PAUSE_FAILED: 'Falló la pausa',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const supabase: Provider = {
  id: 'supabase',
  label: 'Supabase',
  enabled: () => !!config.supabase.token,

  async collect(): Promise<CollectResult> {
    const resources: Resource[] = [];
    const errors: string[] = [];
    const orgPlan = new Map<string, string>();

    // 1) Organizaciones -> plan
    try {
      const orgs: any[] = await call('/v1/organizations');
      for (const o of orgs) {
        let plan = 'free';
        try { plan = (await call(`/v1/organizations/${o.slug ?? o.id}`)).plan ?? 'free'; } catch { /* plan desconocido */ }
        orgPlan.set(o.id, plan);
        orgPlan.set(o.slug ?? o.id, plan);
        resources.push(base({
          id: `supabase:account:${o.id}`,
          provider: 'supabase', kind: 'account', name: o.name,
          status: 'ok', statusText: plan, plan,
          dashboardUrl: `${DASH}/org/${o.slug ?? o.id}/billing`,
          billing: {
            state: plan === 'free' ? 'free' : 'unknown',
            plan,
            note: plan === 'free' ? undefined
              : 'La API de Supabase no expone facturas: registra la fecha de cobro en Pagos para recibir recordatorios',
          },
        }));
      }
    } catch (e) { errors.push(`Organizaciones: ${errMsg(e)}`); }

    // 2) Proyectos -> estado, salud por servicio, tamaño de BD, add-ons
    try {
      const projects: any[] = await call('/v1/projects');
      for (const p of projects) {
        const ref = p.ref ?? p.id;
        const plan = orgPlan.get(p.organization_id) ?? orgPlan.get(p.organization_slug) ?? 'free';
        const r = base({
          id: `supabase:project:${ref}`,
          provider: 'supabase', kind: 'project', name: p.name,
          status: projectStatus(p.status), statusText: p.status,
          reasons: statusText[p.status] ? [statusText[p.status]] : [],
          plan, region: p.region,
          dashboardUrl: `${DASH}/project/${ref}`,
          publicUrl: `https://${ref}.supabase.co`,
          details: { postgres: p.database?.version, createdAt: p.created_at },
        });
        if (p.status === 'INACTIVE' && plan === 'free') {
          r.reasons.push('Los proyectos gratuitos se pausan tras 7 días sin actividad');
        }

        if (p.status !== 'INACTIVE') {
          // Salud por servicio
          try {
            const t0 = Date.now();
            const health: any[] = await call(`/v1/projects/${ref}/health?services=auth,db,pooler,realtime,rest,storage`);
            r.performance.push(metric('api_latency', 'Latencia API de gestión', Date.now() - t0, 'ms'));
            const down = health.filter((h) => (h.status ?? (h.healthy ? 'ACTIVE_HEALTHY' : 'UNHEALTHY')) !== 'ACTIVE_HEALTHY');
            r.details.services = Object.fromEntries(health.map((h) => [h.name, h.status ?? (h.healthy ? 'ACTIVE_HEALTHY' : 'UNHEALTHY')]));
            if (down.length) {
              r.status = down.some((h) => h.name === 'db') ? 'critical' : 'warning';
              r.reasons.push(`Servicios con problemas: ${down.map((h) => h.name).join(', ')}`);
            }
          } catch (e) { r.reasons.push(`Salud: ${errMsg(e).slice(0, 80)}`); }

          // Tamaño de base de datos y conexiones (requiere permiso de lectura de BD en el token)
          try {
            const q = `select pg_database_size(current_database()) as bytes,
                      (select count(*) from pg_stat_activity) as conns,
                      (select setting::int from pg_settings where name='max_connections') as max_conns`;
            const rows: any[] = await call(`/v1/projects/${ref}/database/query`, 'POST', { query: q, read_only: true });
            const row = rows?.[0];
            if (row) {
              const limit = Number(process.env.SUPABASE_DB_LIMIT_GB) || DB_LIMIT_GB[plan] || 0.5;
              r.capacity.push(metric('db_size', 'Tamaño de la BD', Number(row.bytes) / GB, 'GB', limit));
              r.performance.push(metric('connections', 'Conexiones', Number(row.conns), '', Number(row.max_conns)));
            }
          } catch (e) { r.details.dbSizeNote = 'Sin acceso a consulta SQL con este token'; }

          // Solicitudes últimas 24 h
          try {
            const u = await call(`/v1/projects/${ref}/analytics/endpoints/usage.api-requests-count`);
            const rows: any[] = u?.result ?? [];
            const total = rows.reduce((a, x) => a + Number(x.count ?? x.total_requests ?? 0), 0);
            if (rows.length) r.performance.push(metric('requests_24h', 'Solicitudes 24 h', total, 'req'));
          } catch { /* opcional */ }
        }

        // Add-ons de cómputo (costo extra)
        try {
          const a = await call(`/v1/projects/${ref}/billing/addons`);
          const sel: any[] = a?.selected_addons ?? [];
          const monthly = sel.reduce((acc, x) => {
            const price = x.variant?.price;
            return acc + (price?.interval === 'hourly' ? Number(price.amount) * 730 : Number(price?.amount ?? 0));
          }, 0);
          r.details.addons = sel.map((x) => `${x.type}: ${x.variant?.name ?? x.variant?.id}`);
          if (sel.length) {
            r.billing = { state: 'unknown', plan, amount: round(monthly, 2), currency: 'USD', period: '1 month', note: 'Costo estimado de add-ons' };
          }
        } catch { /* opcional */ }

        resources.push(r);
        await sleep(300); // respetar el límite de 60 req/min
      }
    } catch (e) { errors.push(`Proyectos: ${errMsg(e)}`); }

    return { provider: 'supabase', resources, errors };
  },
};

