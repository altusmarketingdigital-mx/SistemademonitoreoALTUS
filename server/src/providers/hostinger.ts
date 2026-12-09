import { config } from '../config.js';
import { request, errMsg, mapLimit } from '../lib/http.js';
import { base, billingFromDates, metric, toBytes, GB, MB, round } from '../lib/evaluate.js';
import type { CollectResult, Provider, Resource, Status } from '../types.js';

// Docs: https://developers.hostinger.com  (SDK oficial: hostinger-api-sdk)
const API = 'https://developers.hostinger.com';
const DASH = 'https://hpanel.hostinger.com';

const get = <T = any>(path: string) =>
  request<T>(`${API}${path}`, { headers: { Authorization: `Bearer ${config.hostinger.token}` } });

const unwrap = (r: any) => (Array.isArray(r) ? r : r?.data ?? []);

interface Sub {
  id: string; name: string; status: string; billing_period: number; billing_period_unit: string;
  currency_code: string; total_price: number; renewal_price: number; is_auto_renewed: boolean;
  created_at: string; expires_at: string | null; next_billing_at: string | null;
}
interface PM {
  id: number; name: string; identifier: string; payment_method: string; is_default: boolean;
  is_expired: boolean; is_suspended: boolean; expires_at: string;
}
interface VM {
  id: number; subscription_id: string | null; plan: string | null; hostname: string; state: string;
  cpus: number; memory: number; disk: number; bandwidth: number; ipv4: { address: string }[]; created_at: string;
}
interface MetricRes { unit: string; usage: Record<string, number> }
interface Domain { id: number; domain: string | null; type: string; status: string; expires_at: string | null }
interface Website { domain: string | null; is_enabled: boolean; username: string | null; order_id: number; website_type: string }

// Precios vienen en centavos en la API de Hostinger
const money = (cents: number) => round(cents / 100, 2);

function lastValue(m?: MetricRes | null): number | undefined {
  if (!m?.usage) return undefined;
  const keys = Object.keys(m.usage).sort((a, b) => Number(a) - Number(b));
  return keys.length ? Number(m.usage[keys[keys.length - 1]]) : undefined;
}
function avgValue(m?: MetricRes | null): number | undefined {
  const vals = m?.usage ? Object.values(m.usage).map(Number) : [];
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
}
function sumValue(m?: MetricRes | null): number | undefined {
  const vals = m?.usage ? Object.values(m.usage).map(Number) : [];
  return vals.length ? vals.reduce((a, b) => a + b, 0) : undefined;
}

const vmStatus = (s: string): Status =>
  s === 'running' ? 'ok'
  : ['starting', 'stopping', 'creating', 'initial', 'recreating', 'restoring', 'unsuspending'].includes(s) ? 'warning'
  : 'critical';

export const hostinger: Provider = {
  id: 'hostinger',
  label: 'Hostinger',
  enabled: () => !!config.hostinger.token,

  async collect(): Promise<CollectResult> {
    const resources: Resource[] = [];
    const errors: string[] = [];
    const subsById = new Map<string, Sub>();

    // 1) Suscripciones -> estado de pago / renovación
    try {
      const subs = unwrap(await get('/api/billing/v1/subscriptions')) as Sub[];
      for (const s of subs) {
        subsById.set(s.id, s);
        if (['cancelled', 'transferred'].includes(s.status)) continue;
        const billing = billingFromDates({
          state: s.status === 'paused' ? 'overdue' : 'unknown',
          amount: money(s.renewal_price ?? s.total_price),
          currency: s.currency_code,
          period: `${s.billing_period} ${s.billing_period_unit}`,
          renewsAt: s.next_billing_at ?? undefined,
          expiresAt: s.expires_at ?? undefined,
          autoRenew: s.is_auto_renewed,
          note: s.status === 'paused' ? 'Suscripción pausada (posible falta de pago)' : undefined,
        });
        resources.push(base({
          id: `hostinger:subscription:${s.id}`,
          provider: 'hostinger', kind: 'subscription', name: s.name,
          status: s.status === 'active' || s.status === 'in_trial' || s.status === 'future' ? 'ok'
            : s.status === 'not_renewing' ? 'warning' : 'critical',
          statusText: s.status,
          reasons: s.status === 'not_renewing' ? ['No se renovará automáticamente'] : [],
          dashboardUrl: `${DASH}/billing/subscriptions`,
          billing,
          details: { subscriptionId: s.id, createdAt: s.created_at },
        }));
      }
    } catch (e) { errors.push(`Suscripciones: ${errMsg(e)}`); }

    // 2) Métodos de pago -> tarjeta vencida / suspendida
    try {
      const pms = unwrap(await get('/api/billing/v1/payment-methods')) as PM[];
      for (const p of pms) {
        const bad = p.is_expired || p.is_suspended;
        resources.push(base({
          id: `hostinger:payment_method:${p.id}`,
          provider: 'hostinger', kind: 'payment_method',
          name: `${p.name} ${p.identifier}${p.is_default ? ' (principal)' : ''}`,
          status: bad ? (p.is_default ? 'critical' : 'warning') : 'ok',
          statusText: p.is_expired ? 'expired' : p.is_suspended ? 'suspended' : 'valid',
          reasons: p.is_expired ? ['Método de pago vencido'] : p.is_suspended ? ['Método de pago suspendido'] : [],
          dashboardUrl: `${DASH}/billing/payment-methods`,
          billing: { state: bad ? 'overdue' : 'paid', expiresAt: p.expires_at, note: bad ? 'Actualiza tu método de pago' : undefined },
          details: { type: p.payment_method, isDefault: p.is_default },
        }));
      }
    } catch (e) { errors.push(`Métodos de pago: ${errMsg(e)}`); }

    // 3) VPS -> estado + capacidad + rendimiento (últimas 2 h)
    try {
      const vms = unwrap(await get('/api/vps/v1/virtual-machines')) as VM[];
      const to = new Date();
      const from = new Date(to.getTime() - 2 * 3600_000);
      const monthStart = new Date(to.getFullYear(), to.getMonth(), 1);
      await mapLimit(vms, 3, async (vm) => {
        const r = base({
          id: `hostinger:vps:${vm.id}`,
          provider: 'hostinger', kind: 'vps', name: vm.hostname,
          status: vmStatus(vm.state), statusText: vm.state,
          reasons: vm.state === 'running' ? [] : [`VPS en estado "${vm.state}"`],
          plan: vm.plan ?? undefined,
          dashboardUrl: `${DASH}/vps/${vm.id}/overview`,
          details: { ip: vm.ipv4?.[0]?.address, cpus: vm.cpus, memoryMB: vm.memory, diskMB: vm.disk },
        });
        const sub = vm.subscription_id ? subsById.get(vm.subscription_id) : undefined;
        if (sub) {
          r.billing = billingFromDates({
            state: 'unknown', amount: money(sub.renewal_price), currency: sub.currency_code,
            renewsAt: sub.next_billing_at ?? undefined, expiresAt: sub.expires_at ?? undefined, autoRenew: sub.is_auto_renewed,
          });
        }
        try {
          const q = `?date_from=${from.toISOString()}&date_to=${to.toISOString()}`;
          const m = await get(`/api/vps/v1/virtual-machines/${vm.id}/metrics${q}`);
          const cpu = lastValue(m.cpu_usage);
          const ram = lastValue(m.ram_usage);
          const disk = lastValue(m.disk_space);
          const uptime = lastValue(m.uptime);
          if (cpu !== undefined) r.performance.push(metric('cpu', 'CPU', cpu, '%'));
          if (ram !== undefined) {
            const usedGB = toBytes(ram, m.ram_usage?.unit) / GB;
            r.performance.push(metric('ram', 'RAM', usedGB, 'GB', vm.memory * MB / GB));
          }
          const cpuAvg = avgValue(m.cpu_usage);
          if (cpuAvg !== undefined) r.performance.push(metric('cpu_avg', 'CPU promedio 2h', cpuAvg, '%'));
          if (disk !== undefined) {
            r.capacity.push(metric('disk', 'Disco', toBytes(disk, m.disk_space?.unit) / GB, 'GB', vm.disk * MB / GB));
          }
          if (uptime !== undefined) {
            const unit = (m.uptime?.unit ?? '').toLowerCase();
            const secs = unit.startsWith('ms') || unit.startsWith('milli') ? uptime / 1000 : uptime;
            r.performance.push(metric('uptime', 'Uptime', secs / 86400, 'días'));
          }
        } catch (e) { r.reasons.push(`Sin métricas: ${errMsg(e).slice(0, 80)}`); }

        // Tráfico del mes vs ancho de banda del plan
        try {
          const q = `?date_from=${monthStart.toISOString()}&date_to=${to.toISOString()}`;
          const m = await get(`/api/vps/v1/virtual-machines/${vm.id}/metrics${q}`);
          const out = sumValue(m.outgoing_traffic) ?? 0;
          const inc = sumValue(m.incoming_traffic) ?? 0;
          const usedGB = (toBytes(out, m.outgoing_traffic?.unit) + toBytes(inc, m.incoming_traffic?.unit)) / GB;
          if (vm.bandwidth) r.capacity.push(metric('bandwidth', 'Tráfico del mes', usedGB, 'GB', vm.bandwidth * MB / GB));
        } catch { /* opcional */ }
        resources.push(r);
      });
    } catch (e) { errors.push(`VPS: ${errMsg(e)}`); }

    // 4) Dominios -> vencimiento
    try {
      const domains = unwrap(await get('/api/domains/v1/portfolio')) as Domain[];
      for (const d of domains) {
        if (!d.domain || d.status === 'deleted') continue;
        const st: Status = d.status === 'active' ? 'ok'
          : ['pending_setup', 'pending_verification', 'requested'].includes(d.status) ? 'warning' : 'critical';
        resources.push(base({
          id: `hostinger:domain:${d.id}`,
          provider: 'hostinger', kind: 'domain', name: d.domain,
          status: st, statusText: d.status,
          reasons: st === 'ok' ? [] : [`Dominio en estado "${d.status}"`],
          dashboardUrl: `${DASH}/domain/${d.domain}`,
          publicUrl: `https://${d.domain}`,
          billing: d.type.startsWith('free')
            ? { state: 'free', expiresAt: d.expires_at ?? undefined, note: 'Dominio gratuito incluido en plan' }
            : billingFromDates({ state: d.status === 'expired' ? 'overdue' : 'unknown', expiresAt: d.expires_at ?? undefined }),
          details: { type: d.type },
        }));
      }
    } catch (e) { errors.push(`Dominios: ${errMsg(e)}`); }

    // 5) Sitios de hosting compartido / cloud
    try {
      const sites = unwrap(await get('/api/hosting/v1/websites?per_page=100')) as Website[];
      for (const w of sites) {
        if (!w.domain) continue;
        resources.push(base({
          id: `hostinger:website:${w.domain}`,
          provider: 'hostinger', kind: 'website', name: w.domain,
          status: w.is_enabled ? 'ok' : 'critical', statusText: w.is_enabled ? 'enabled' : 'disabled',
          reasons: w.is_enabled ? [] : ['Sitio deshabilitado'],
          dashboardUrl: `${DASH}/websites/${w.domain}`,
          publicUrl: `https://${w.domain}`,
          details: { type: w.website_type, username: w.username, orderId: w.order_id },
        }));
      }
    } catch (e) { errors.push(`Sitios: ${errMsg(e)}`); }

    return { provider: 'hostinger', resources, errors };
  },
};
