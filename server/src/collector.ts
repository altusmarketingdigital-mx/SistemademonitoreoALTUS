import { config } from './config.js';
import {
  createIncident, getResource, kvGet, kvSet, markMissing, openIncident, pruneSamples,
  resolveIncident, saveRun, updateIncident, upsertResource,
} from './db.js';
import { finalize } from './lib/evaluate.js';
import { errMsg } from './lib/http.js';
import { notify } from './notify.js';
import { allPayments } from './payments.js';
import { hostinger } from './providers/hostinger.js';
import { vercel } from './providers/vercel.js';
import { supabase } from './providers/supabase.js';
import { neon } from './providers/neon.js';
import { render } from './providers/render.js';
import { github } from './providers/github.js';
import { httpChecks } from './providers/http.js';
import { demo } from './providers/demo.js';
import { checkAllDomains, isDomainCheckRunning } from './domainMonitor.js';
import type { Provider, Resource } from './types.js';

export const providers: Provider[] = config.demo
  ? [demo]
  : [hostinger, vercel, supabase, neon, render, github, httpChecks];

const running = new Set<string>();
export const isRefreshing = () => running.size > 0 || isDomainCheckRunning();

async function handleTransition(r: Resource) {
  const prev = getResource(r.id);
  const inc = openIncident(r.id);
  const bad = r.status === 'warning' || r.status === 'critical';

  if (bad && !inc) {
    createIncident(r);
    // No avisar en el primer descubrimiento de recursos en "warning" de facturación lejana
    await notify({
      level: r.status === 'critical' ? 'critical' : 'warning',
      title: `${r.name} (${r.provider})`,
      body: r.reasons.join(' · ') || r.statusText,
      resourceId: r.id,
    });
  } else if (bad && inc) {
    if (inc.severity !== r.status) {
      updateIncident(inc.id, r);
      if (r.status === 'critical') {
        await notify({ level: 'critical', title: `${r.name} empeoró`, body: r.reasons.join(' · '), resourceId: r.id });
      }
    }
  } else if (!bad && inc && r.status === 'ok') {
    resolveIncident(inc.id);
    await notify({ level: 'resolved', title: `${r.name} se recuperó`, body: `Estado: ${r.statusText}`, resourceId: r.id });
  }
  void prev;
}

export async function runProvider(p: Provider) {
  if (!p.enabled() || running.has(p.id)) return;
  running.add(p.id);
  const t0 = Date.now();
  try {
    const res = await p.collect();
    const ids: string[] = [];
    for (const raw of res.resources) {
      const r = finalize(raw);
      await handleTransition(r);
      upsertResource(r);
      ids.push(r.id);
    }
    // Si hubo errores totales, no marcar nada como desaparecido
    if (!res.errors.length) markMissing(p.id, ids);
    saveRun(p.id, res.errors.length === 0, res.errors, ids.length);
    console.log(`[${p.id}] ${ids.length} recursos en ${Date.now() - t0} ms${res.errors.length ? ` · errores: ${res.errors.join(' | ')}` : ''}`);
  } catch (e) {
    saveRun(p.id, false, [errMsg(e)], 0);
    console.error(`[${p.id}] falló:`, errMsg(e));
  } finally {
    running.delete(p.id);
  }
}

export const runAll = async () => {
  await Promise.all(providers.map(runProvider));
  if (!config.demo) await checkAllDomains().catch((e) => console.error('[domains] falló:', errMsg(e)));
};

/** Resumen diario de pagos próximos (una vez al día a DIGEST_HOUR, zona TZ). */
async function dailyDigest() {
  const now = new Date();
  const local = new Date(now.toLocaleString('en-US', { timeZone: config.timezone }));
  const today = local.toISOString().slice(0, 10);
  if (local.getHours() < config.digestHour || kvGet('digest') === today) return;
  kvSet('digest', today);
  const upcoming = allPayments().filter((p) => p.state === 'overdue' || (p.daysLeft !== undefined && p.daysLeft >= 0 && p.daysLeft <= 7));
  if (!upcoming.length) return;
  const lines = upcoming.map((p) => {
    const when = p.daysLeft === undefined ? '' : p.daysLeft < 0 ? 'VENCIDO' : p.daysLeft === 0 ? 'hoy' : `en ${p.daysLeft} d`;
    const amt = p.amount ? ` · ${p.amount} ${p.currency ?? ''}` : '';
    return `• ${p.name} (${p.provider}) ${when}${amt}${p.autoRenew ? ' · auto' : ''}`;
  });
  await notify({ level: 'info', title: `Pagos de los próximos 7 días (${upcoming.length})`, body: lines.join('\n') });
}

export function startScheduler() {
  const every = config.statusEveryMin * 60_000;
  runAll();
  setInterval(runAll, every);
  setInterval(() => { dailyDigest().catch(() => {}); }, 10 * 60_000);
  setInterval(() => pruneSamples(30), 6 * 3600_000);
}
