import { config } from './config.js';
import { listManual, listResources } from './db.js';
import { daysUntil } from './lib/evaluate.js';
import type { BillingState, ProviderId, Resource } from './types.js';

export type PaymentCategory =
  | 'domain'
  | 'hosting'
  | 'vps'
  | 'email'
  | 'database'
  | 'platform'
  | 'payment_method'
  | 'other';

export interface PaymentItem {
  key: string;
  source: 'api' | 'manual';
  manualId?: number;
  resourceId?: string;
  provider: ProviderId | string;
  category: PaymentCategory;
  name: string;
  service: string;
  domain?: string;
  plan?: string;
  amount?: number;
  currency?: string;
  period?: string;
  dueDate?: string;
  expiresAt?: string;
  daysLeft?: number;
  autoRenew?: boolean;
  state: BillingState;
  monthToDate?: number;
  note?: string;
  dashboardUrl?: string;
}

function classifyResource(r: Resource): PaymentCategory {
  const n = r.name.toLowerCase();
  if (r.kind === 'domain' || /\bdomain\b|dominio/.test(n)) return 'domain';
  if (r.kind === 'payment_method') return 'payment_method';
  if (r.kind === 'vps' || /\bkvm\b|\bvps\b/.test(n)) return 'vps';
  if (/\bemail\b|correo|mail/.test(n)) return 'email';
  if (r.kind === 'website' || /hosting|cloud\s+startup|cloud\s+prof|shared|business\s+web|premium\s+web/.test(n)) return 'hosting';
  if (r.kind === 'database' || r.provider === 'neon' || r.provider === 'supabase') return 'database';
  if (r.kind === 'project' || r.kind === 'service' || r.kind === 'account') return 'platform';
  return 'other';
}

function classifyManual(category?: string, name = '', provider = ''): PaymentCategory {
  const c = (category ?? '').toLowerCase();
  if (['domain', 'hosting', 'vps', 'email', 'database', 'platform', 'payment_method', 'other'].includes(c)) {
    return c as PaymentCategory;
  }
  const n = name.toLowerCase();
  if (/dominio|domain|\.[a-z]{2,}(\.[a-z]{2})?\b/.test(n)) return 'domain';
  if (/correo|email|mail/.test(n)) return 'email';
  if (/vps|kvm|servidor/.test(n)) return 'vps';
  if (/hosting|cloud/.test(n)) return 'hosting';
  if (/base de datos|postgres|supabase|neon|\bdb\b/.test(n) || provider === 'supabase' || provider === 'neon') return 'database';
  if (provider === 'render' || provider === 'vercel') return 'platform';
  return 'other';
}

function extractTldFromSubName(name: string): string | null {
  const m = name.trim().match(/^(\.[A-Z0-9.-]+)\s+Domain$/i);
  return m ? m[1].toLowerCase() : null;
}

function dayDiff(aIso?: string, bIso?: string): number | null {
  if (!aIso || !bIso) return null;
  const a = new Date(aIso.slice(0, 10) + 'T00:00:00Z').getTime();
  const b = new Date(bIso.slice(0, 10) + 'T00:00:00Z').getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((a - b) / 86_400_000);
}

/** Une lo que reportan las APIs con los pagos capturados a mano, enriqueciendo tipo, servicio y dominio. */
export function allPayments(): PaymentItem[] {
  const resources = listResources();
  const out: PaymentItem[] = [];

  // Índice de dominios y VPS de Hostinger para cruzar con las suscripciones genéricas (".COM Domain", "KVM 1", etc.)
  const hostingerDomains = resources.filter((r) => r.provider === 'hostinger' && r.kind === 'domain');
  const hostingerVps = resources.filter((r) => r.provider === 'hostinger' && r.kind === 'vps');
  const matchedDomainIds = new Set<string>();

  // Emparejar suscripción de dominio de Hostinger -> dominio real del portafolio
  // Hostinger cobra renovación automática ~27 días antes de expires_at; manual en la misma fecha (0 días).
  function matchHostingerDomain(sub: Resource): Resource | undefined {
    const tld = extractTldFromSubName(sub.name);
    const subDue = sub.billing?.renewsAt ?? sub.billing?.expiresAt;
    if (!tld || !subDue) return undefined;

    const candidates = hostingerDomains.filter((d) => {
      if (matchedDomainIds.has(d.id)) return false;
      const dn = d.name.toLowerCase();
      if (!dn.endsWith(tld)) return false;
      // Evitar que ".mx" capture ".com.mx" cuando existe una suscripción ".com.mx"
      if (tld === '.mx' && dn.endsWith('.com.mx')) return false;
      return true;
    });

    const targetDelta = sub.billing?.autoRenew ? 27 : 0;
    let best: { d: Resource; dist: number } | undefined;
    for (const d of candidates) {
      const diff = dayDiff(d.billing?.expiresAt, subDue);
      if (diff === null) continue;
      const dist = Math.abs(diff - targetDelta);
      // Tolerancia de ±4 días respecto al delta esperado (0d manual o ~27d automático)
      if (dist <= 4 && (!best || dist < best.dist)) {
        best = { d, dist };
      }
    }
    if (best) {
      matchedDomainIds.add(best.d.id);
      return best.d;
    }
    return undefined;
  }

  // Emparejar suscripción de VPS (ej. KVM 1) con su hostname real
  function matchHostingerVps(sub: Resource): Resource | undefined {
    const subDue = (sub.billing?.renewsAt ?? sub.billing?.expiresAt ?? '').slice(0, 10);
    return hostingerVps.find((v) => {
      const vDue = (v.billing?.renewsAt ?? v.billing?.expiresAt ?? '').slice(0, 10);
      return (v.plan && v.plan.toLowerCase() === sub.name.toLowerCase()) || (subDue && vDue === subDue);
    });
  }

  // Procesar primero suscripciones para que las coincidencias de dominios queden resueltas antes de los dominios sueltos
  const orderedResources = [...resources].sort((a, b) =>
    (a.kind === 'subscription' ? 0 : 1) - (b.kind === 'subscription' ? 0 : 1));

  for (const r of orderedResources) {
    if (!r.billing) continue;
    // El VPS de Hostinger repite la suscripción que ya aparece por separado
    if (r.provider === 'hostinger' && r.kind === 'vps') continue;
    // Si este dominio de Hostinger ya se vinculó a su suscripción (que tiene monto + renovación), evitar duplicarlo
    if (r.provider === 'hostinger' && r.kind === 'domain' && matchedDomainIds.has(r.id)) continue;

    const b = r.billing;
    const due = b.renewsAt ?? b.expiresAt;
    const category = classifyResource(r);

    let domain: string | undefined;
    let service = r.name;
    let name = r.name;
    let note = b.note;
    let expiresAt = b.expiresAt;
    let dashboardUrl = r.dashboardUrl;

    if (r.kind === 'domain') {
      domain = r.name;
      service = 'Renovación de dominio';
    } else if (r.provider === 'hostinger' && r.kind === 'subscription') {
      const dom = matchHostingerDomain(r);
      if (dom) {
        domain = dom.name;
        service = r.name;
        name = dom.name;
        expiresAt = dom.billing?.expiresAt;
        dashboardUrl = dom.dashboardUrl ?? dashboardUrl;
        if (expiresAt && due && expiresAt.slice(0, 10) !== due.slice(0, 10)) {
          const expTxt = new Date(expiresAt).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
          note = note ? `${note} · Dominio vence ${expTxt}` : `Dominio vence ${expTxt}`;
        }
      } else if (category === 'vps') {
        const vps = matchHostingerVps(r);
        if (vps) {
          domain = vps.name;
          dashboardUrl = vps.dashboardUrl ?? dashboardUrl;
        }
      }
    } else if (r.publicUrl) {
      try {
        const h = new URL(r.publicUrl).hostname;
        if (h && !h.endsWith('.supabase.co')) domain = h;
      } catch { /* noop */ }
    }

    out.push({
      key: r.id,
      source: 'api',
      resourceId: r.id,
      provider: r.provider,
      category,
      name,
      service,
      domain,
      plan: b.plan ?? r.plan,
      amount: b.amount,
      currency: b.currency,
      period: b.period,
      dueDate: due,
      expiresAt,
      daysLeft: daysUntil(due),
      autoRenew: b.autoRenew,
      state: b.state,
      monthToDate: b.monthToDate,
      note,
      dashboardUrl,
    });
  }

  for (const m of listManual()) {
    const d = daysUntil(m.next_due);
    const state: BillingState = d === undefined ? 'unknown' : d < 0 ? 'overdue' : d <= config.renewWarnDays ? 'due_soon' : 'paid';
    const category = classifyManual(m.category, m.name, m.provider);
    const cleanDomain = (m.domain ?? '').trim() || undefined;
    out.push({
      key: `manual:${m.id}`,
      source: 'manual',
      manualId: m.id,
      provider: m.provider,
      category,
      name: cleanDomain ? `${m.name} (${cleanDomain})` : m.name,
      service: m.name,
      domain: cleanDomain,
      amount: m.amount,
      currency: m.currency,
      period: m.period,
      dueDate: m.next_due,
      daysLeft: d,
      autoRenew: m.auto_renew,
      state,
      note: m.notes || undefined,
    });
  }

  const order: Record<BillingState, number> = { overdue: 0, due_soon: 1, unknown: 2, paid: 3, free: 4 };
  return out.sort((a, b) =>
    order[a.state] - order[b.state] || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
}

/** Total mensual estimado por moneda (pagos recurrentes conocidos). */
export function monthlyEstimate(items: PaymentItem[]) {
  const totals: Record<string, number> = {};
  for (const p of items) {
    if (!p.amount || !p.currency || p.state === 'free') continue;
    const per = (p.period ?? '').toLowerCase();
    let monthly = p.amount;
    const m = per.match(/(\d+)\s*(month|year|mes|año)/);
    if (per === 'yearly' || per.includes('year')) monthly = p.amount / 12 / (m ? Number(m[1]) : 1);
    else if (m) monthly = p.amount / Number(m[1]);
    else if (per === 'once') continue;
    totals[p.currency] = Math.round(((totals[p.currency] ?? 0) + monthly) * 100) / 100;
  }
  return totals;
}
