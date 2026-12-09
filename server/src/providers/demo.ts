import { base, billingFromDates, metric } from '../lib/evaluate.js';
import type { CollectResult, Provider, Resource } from '../types.js';

// Datos de ejemplo para probar la web y la app sin tokens (DEMO=1).
const jitter = (v: number, p = 0.15) => Math.max(0, v * (1 + (Math.random() * 2 - 1) * p));
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

export const demo: Provider = {
  id: 'hostinger',
  label: 'Demo',
  enabled: () => true,
  async collect(): Promise<CollectResult> {
    const R: Resource[] = [];
    // Hostinger
    R.push(base({ id: 'hostinger:vps:1', provider: 'hostinger', kind: 'vps', name: 'srv-produccion', status: 'ok', statusText: 'running',
      plan: 'KVM 2', dashboardUrl: 'https://hpanel.hostinger.com',
      capacity: [metric('disk', 'Disco', jitter(78, 0.01), 'GB', 100), metric('bandwidth', 'Tráfico del mes', jitter(1200, 0.02), 'GB', 8000)],
      performance: [metric('cpu', 'CPU', jitter(34), '%'), metric('ram', 'RAM', jitter(6.6, 0.05), 'GB', 8), metric('uptime', 'Uptime', 41.2, 'días')],
      billing: billingFromDates({ state: 'unknown', amount: 155.88, currency: 'USD', period: '24 month', renewsAt: inDays(190), autoRenew: true }),
      details: { ip: '203.0.113.10', cpus: 2 } }));
    R.push(base({ id: 'hostinger:subscription:a1', provider: 'hostinger', kind: 'subscription', name: 'Premium Web Hosting', status: 'ok', statusText: 'active',
      billing: billingFromDates({ state: 'unknown', amount: 47.88, currency: 'USD', period: '12 month', renewsAt: inDays(9), autoRenew: false }) }));
    R.push(base({ id: 'hostinger:domain:7', provider: 'hostinger', kind: 'domain', name: 'miempresa.mx', status: 'ok', statusText: 'active',
      publicUrl: 'https://miempresa.mx', billing: billingFromDates({ state: 'unknown', expiresAt: inDays(45), autoRenew: true, amount: 21.99, currency: 'USD', period: '1 year' }) }));
    R.push(base({ id: 'hostinger:payment_method:3', provider: 'hostinger', kind: 'payment_method', name: 'Visa •••• 4242 (principal)', status: 'ok', statusText: 'valid',
      billing: { state: 'paid', expiresAt: inDays(120) } }));
    // Vercel
    R.push(base({ id: 'vercel:account:t1', provider: 'vercel', kind: 'account', name: 'Mi Equipo', status: 'ok', statusText: 'active', plan: 'pro',
      capacity: [metric('spend_mtd', 'Gasto del mes', jitter(23.4, 0.02), 'USD')],
      billing: { state: 'paid', plan: 'pro', amount: 20, currency: 'USD', period: '1 month', renewsAt: inDays(22), autoRenew: true, monthToDate: 23.4 } }));
    R.push(base({ id: 'vercel:project:p1', provider: 'vercel', kind: 'project', name: 'web-app', status: 'ok', statusText: 'READY',
      publicUrl: 'https://web-app.vercel.app', performance: [metric('build_time', 'Duración del build', jitter(48), 's')], details: { framework: 'nextjs' } }));
    R.push(base({ id: 'vercel:project:p2', provider: 'vercel', kind: 'project', name: 'landing', status: 'critical', statusText: 'ERROR',
      reasons: ['Último deploy de producción falló'], performance: [metric('build_time', 'Duración del build', 12, 's')] }));
    // Supabase
    R.push(base({ id: 'supabase:project:abc', provider: 'supabase', kind: 'project', name: 'app-prod', status: 'ok', statusText: 'ACTIVE_HEALTHY', plan: 'pro', region: 'us-east-1',
      capacity: [metric('db_size', 'Tamaño de la BD', jitter(6.9, 0.01), 'GB', 8)],
      performance: [metric('connections', 'Conexiones', Math.round(jitter(42)), '', 90), metric('requests_24h', 'Solicitudes 24 h', Math.round(jitter(182000)), 'req')],
      details: { services: { auth: 'ACTIVE_HEALTHY', db: 'ACTIVE_HEALTHY', rest: 'ACTIVE_HEALTHY', storage: 'ACTIVE_HEALTHY' } } }));
    R.push(base({ id: 'supabase:project:xyz', provider: 'supabase', kind: 'project', name: 'prototipo', status: 'warning', statusText: 'INACTIVE', plan: 'free',
      reasons: ['Proyecto pausado', 'Los proyectos gratuitos se pausan tras 7 días sin actividad'] }));
    // Neon
    R.push(base({ id: 'neon:project:n1', provider: 'neon', kind: 'database', name: 'analytics', status: 'ok', statusText: 'idle', plan: 'launch', region: 'aws-us-east-2',
      capacity: [metric('storage', 'Almacenamiento (main)', jitter(3.1, 0.01), 'GB', 10), metric('compute_hours', 'Horas de cómputo (mes)', jitter(61, 0.02), 'CU-h', 300)],
      details: { autoscaling: '0.25–2 CU' } }));
    // Render
    R.push(base({ id: 'render:service:s1', provider: 'render', kind: 'service', name: 'api-backend', status: 'ok', statusText: 'live', plan: 'starter', region: 'oregon',
      performance: [metric('cpu', 'CPU', jitter(0.21), 'CPU', 0.5), metric('ram', 'RAM', jitter(0.41, 0.05), 'GB', 0.5)] }));
    R.push(base({ id: 'render:database:d1', provider: 'render', kind: 'database', name: 'cola-jobs-db', status: 'ok', statusText: 'available', plan: 'free',
      billing: { state: 'due_soon', expiresAt: inDays(5), autoRenew: false, note: 'Postgres gratuito: se elimina al expirar si no se actualiza a un plan de pago' } }));
    // HTTP
    R.push(base({ id: 'http:endpoint:https://miempresa.mx', provider: 'http', kind: 'endpoint', name: 'Sitio principal', status: 'ok', statusText: 'HTTP 200',
      publicUrl: 'https://miempresa.mx', performance: [metric('latency', 'Latencia', jitter(240, 0.4), 'ms')], capacity: [metric('ssl_days', 'Días de SSL restantes', 58, 'días')] }));
    return { provider: 'hostinger', resources: R, errors: [] };
  },
};
