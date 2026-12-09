import { config } from '../config.js';
import type { BillingInfo, Metric, Resource, Status } from '../types.js';

const rank: Record<Status, number> = { ok: 0, unknown: 1, warning: 2, critical: 3 };
export const worst = (...s: Status[]): Status => s.reduce((a, b) => (rank[b] > rank[a] ? b : a), 'ok' as Status);

export const daysUntil = (iso?: string | null) =>
  iso ? Math.floor((new Date(iso).getTime() - Date.now()) / 86_400_000) : undefined;

export const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

export function metric(key: string, label: string, value: number, unit: string, limit?: number): Metric {
  const m: Metric = { key, label, value: round(value, 2), unit };
  if (limit !== undefined && limit > 0) {
    m.limit = round(limit, 2);
    m.pct = round((value / limit) * 100);
  } else if (unit === '%') {
    m.pct = round(value);
  }
  return m;
}

export const GB = 1024 ** 3;
export const MB = 1024 ** 2;

/** Convierte un valor con unidad a bytes (Hostinger y Render reportan en distintas unidades). */
export function toBytes(v: number, unit?: string): number {
  switch ((unit ?? '').toLowerCase()) {
    case 'kb': case 'kib': return v * 1024;
    case 'mb': case 'mib': return v * MB;
    case 'gb': case 'gib': return v * GB;
    case 'tb': case 'tib': return v * GB * 1024;
    default: return v; // bytes
  }
}

/** Estado de pago a partir de fechas. */
export function billingFromDates(b: BillingInfo): BillingInfo {
  const date = b.renewsAt ?? b.expiresAt;
  const d = daysUntil(date);
  if (b.state === 'overdue' || b.state === 'free') return b;
  if (d === undefined) return b;
  if (d < 0) return { ...b, state: 'overdue' };
  if (d <= config.renewWarnDays) return { ...b, state: 'due_soon' };
  return { ...b, state: b.state === 'unknown' ? 'paid' : b.state };
}

/**
 * Calcula status final y razones combinando:
 *  - estado del proveedor (base)
 *  - capacidad / rendimiento vs umbrales
 *  - facturación (vencimientos, auto-renovación, adeudos)
 */
export function finalize(r: Resource): Resource {
  const reasons = [...r.reasons];
  let s: Status = r.status;

  for (const m of [...r.capacity, ...r.performance]) {
    if (m.pct === undefined) continue;
    if (m.pct >= config.critPct) {
      s = worst(s, 'critical');
      reasons.push(`${m.label} al ${m.pct}%`);
    } else if (m.pct >= config.warnPct) {
      s = worst(s, 'warning');
      reasons.push(`${m.label} al ${m.pct}%`);
    }
  }
  const lat = r.performance.find((m) => m.key === 'latency');
  if (lat && lat.value > config.latencyWarnMs) {
    s = worst(s, 'warning');
    reasons.push(`Latencia alta (${Math.round(lat.value)} ms)`);
  }

  if (r.billing) {
    const b = r.billing;
    const date = b.renewsAt ?? b.expiresAt;
    const d = daysUntil(date);
    if (b.state === 'overdue') {
      s = worst(s, 'critical');
      reasons.push(b.note ?? 'Pago vencido');
    } else if (d !== undefined && d >= 0) {
      if (d <= config.renewCritDays && !b.autoRenew) {
        s = worst(s, 'critical');
        reasons.push(`Vence en ${d} día(s) sin renovación automática`);
      } else if (d <= config.renewWarnDays) {
        s = worst(s, b.autoRenew ? s : 'warning');
        reasons.push(
          b.autoRenew ? `Se cobra en ${d} día(s) (renovación automática)` : `Vence en ${d} día(s), renovación manual`,
        );
      }
    }
  }
  return { ...r, status: s, reasons: [...new Set(reasons)] };
}

export function base(
  partial: Omit<Resource, 'reasons' | 'capacity' | 'performance' | 'details' | 'checkedAt'> &
    Partial<Pick<Resource, 'reasons' | 'capacity' | 'performance' | 'details'>>,
): Resource {
  return {
    reasons: [],
    capacity: [],
    performance: [],
    details: {},
    ...partial,
    checkedAt: new Date().toISOString(),
  };
}
