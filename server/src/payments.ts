import { config } from './config.js';
import { listManual, listResources } from './db.js';
import { daysUntil } from './lib/evaluate.js';
import type { BillingState, ProviderId } from './types.js';

export interface PaymentItem {
  key: string;
  source: 'api' | 'manual';
  manualId?: number;
  resourceId?: string;
  provider: ProviderId | string;
  name: string;
  plan?: string;
  amount?: number;
  currency?: string;
  period?: string;
  dueDate?: string;
  daysLeft?: number;
  autoRenew?: boolean;
  state: BillingState;
  monthToDate?: number;
  note?: string;
  dashboardUrl?: string;
}

/** Une lo que reportan las APIs con los pagos capturados a mano, ordenado por fecha. */
export function allPayments(): PaymentItem[] {
  const out: PaymentItem[] = [];
  for (const r of listResources()) {
    if (!r.billing) continue;
    // El VPS de Hostinger repite la suscripción que ya aparece por separado
    if (r.provider === 'hostinger' && r.kind === 'vps') continue;
    const b = r.billing;
    const due = b.renewsAt ?? b.expiresAt;
    out.push({
      key: r.id, source: 'api', resourceId: r.id, provider: r.provider, name: r.name,
      plan: b.plan ?? r.plan, amount: b.amount, currency: b.currency, period: b.period,
      dueDate: due, daysLeft: daysUntil(due), autoRenew: b.autoRenew, state: b.state,
      monthToDate: b.monthToDate, note: b.note, dashboardUrl: r.dashboardUrl,
    });
  }
  for (const m of listManual()) {
    const d = daysUntil(m.next_due);
    const state: BillingState = d === undefined ? 'unknown' : d < 0 ? 'overdue' : d <= config.renewWarnDays ? 'due_soon' : 'paid';
    out.push({
      key: `manual:${m.id}`, source: 'manual', manualId: m.id, provider: m.provider, name: m.name,
      amount: m.amount, currency: m.currency, period: m.period, dueDate: m.next_due, daysLeft: d,
      autoRenew: m.auto_renew, state, note: m.notes || undefined,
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
