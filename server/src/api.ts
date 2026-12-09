import Fastify from 'fastify';
import cors from '@fastify/cors';
import fstatic from '@fastify/static';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { config } from './config.js';
import {
  addDevice, deleteManual, getDomainCheck, getResource, history, listIncidents, listManual, listResources,
  listRuns, markManualPaid, removeDevice, saveManual, type ManualPayment,
} from './db.js';
import { providers, runAll } from './collector.js';
import { checkAllDomains, checkSingleDomain, getDomainsOverview } from './domainMonitor.js';
import { allPayments, monthlyEstimate } from './payments.js';
import { worst } from './lib/evaluate.js';
import { notify } from './notify.js';
import type { Status } from './types.js';

const here = dirname(fileURLToPath(import.meta.url));

function authorized(header?: string) {
  if (!config.apiToken) return true; // sin token configurado (solo para desarrollo local)
  const got = Buffer.from((header ?? '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(config.apiToken);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function buildApi() {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  await app.register(fstatic, { root: join(here, '..', 'public'), prefix: '/' });

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/') || req.url === '/api/health') return;
    if (!authorized(req.headers.authorization)) return reply.code(401).send({ error: 'No autorizado' });
  });

  app.get('/api/health', async () => ({ ok: true, demo: config.demo, time: new Date().toISOString() }));

  // Resumen general para la pantalla principal (web e iOS)
  app.get('/api/summary', async () => {
    const resources = listResources();
    const counts: Record<Status, number> = { ok: 0, warning: 0, critical: 0, unknown: 0 };
    const byProvider: Record<string, { status: Status; counts: Record<Status, number>; total: number }> = {};
    for (const r of resources) {
      counts[r.status]++;
      const p = (byProvider[r.provider] ??= { status: 'ok', counts: { ok: 0, warning: 0, critical: 0, unknown: 0 }, total: 0 });
      p.counts[r.status]++; p.total++; p.status = worst(p.status, r.status);
    }
    const payments = allPayments();
    const attention = resources
      .filter((r) => r.status === 'critical' || r.status === 'warning')
      .sort((a, b) => (a.status === 'critical' ? -1 : 1) - (b.status === 'critical' ? -1 : 1));
    return {
      overall: worst(...resources.map((r) => r.status)),
      counts, total: resources.length, byProvider,
      attention: attention.slice(0, 20),
      upcomingPayments: payments.filter((p) => p.state === 'overdue' || (p.daysLeft !== undefined && p.daysLeft <= 30)).slice(0, 15),
      monthlyEstimate: monthlyEstimate(payments),
      openIncidents: listIncidents(50).filter((i) => !i.resolved_at).length,
      domains: getDomainsOverview().summary,
      runs: listRuns(),
      providersConfigured: providers.filter((p) => p.enabled()).map((p) => p.id),
      generatedAt: new Date().toISOString(),
    };
  });

  app.get<{ Querystring: { provider?: string; kind?: string; status?: string } }>('/api/resources', async (req) => {
    let list = listResources(req.query.provider);
    if (req.query.kind) list = list.filter((r) => r.kind === req.query.kind);
    if (req.query.status) list = list.filter((r) => r.status === req.query.status);
    return list;
  });

  app.get<{ Params: { id: string } }>('/api/resources/:id', async (req, reply) => {
    const r = getResource(decodeURIComponent(req.params.id));
    if (!r) return reply.code(404).send({ error: 'No encontrado' });
    const incidents = listIncidents(500).filter((i) => i.resource_id === r.id).slice(0, 20);
    return { ...r, incidents };
  });

  app.get<{ Params: { id: string }; Querystring: { key: string; hours?: string } }>('/api/resources/:id/history', async (req) =>
    history(decodeURIComponent(req.params.id), req.query.key, Number(req.query.hours ?? 24)));

  app.get('/api/incidents', async () => listIncidents(200));
  app.get('/api/payments', async () => {
    const items = allPayments();
    return { items, monthlyEstimate: monthlyEstimate(items) };
  });

  // Monitoreo de dominios (Hostinger y Vercel)
  app.get<{ Querystring: { provider?: string; status?: string; custom?: string } }>('/api/domains', async (req) => {
    const overview = getDomainsOverview();
    let items = overview.items;
    if (req.query.provider === 'both') items = items.filter((d) => d.providers.includes('hostinger') && d.providers.includes('vercel'));
    else if (req.query.provider === 'hostinger' || req.query.provider === 'vercel') items = items.filter((d) => d.providers.includes(req.query.provider as 'hostinger' | 'vercel'));
    if (req.query.status) items = items.filter((d) => d.status === req.query.status);
    if (req.query.custom === '1') items = items.filter((d) => d.isCustomDomain);
    return { summary: overview.summary, items };
  });

  app.get<{ Params: { host: string }; Querystring: { hours?: string } }>('/api/domains/:host', async (req, reply) => {
    const host = decodeURIComponent(req.params.host).toLowerCase();
    const item = getDomainCheck(host);
    if (!item) return reply.code(404).send({ error: 'Dominio no encontrado' });
    const hours = Number(req.query.hours ?? 24);
    const latencyHistory = history(`domain:${host}`, 'latency', hours);
    const incidents = listIncidents(500).filter((i) => i.resource_id === `domain:${host}`).slice(0, 20);
    return { ...item, latencyHistory, incidents };
  });

  app.post('/api/domains/check', async () => {
    checkAllDomains().catch(() => {});
    return { ok: true, message: 'Verificación de dominios iniciada' };
  });

  app.post<{ Params: { host: string } }>('/api/domains/:host/check', async (req, reply) => {
    const host = decodeURIComponent(req.params.host);
    const res = await checkSingleDomain(host);
    if (!res) return reply.code(404).send({ error: 'Dominio no encontrado' });
    return res;
  });

  app.get('/api/manual-payments', async () => listManual());
  app.post<{ Body: ManualPayment }>('/api/manual-payments', async (req, reply) => {
    const b = req.body;
    if (!b?.name || !b?.next_due) return reply.code(400).send({ error: 'name y next_due son obligatorios' });
    const id = saveManual({ ...b, amount: Number(b.amount) || 0, currency: b.currency || 'USD', period: b.period || 'monthly' });
    return { id };
  });
  app.put<{ Params: { id: string }; Body: ManualPayment }>('/api/manual-payments/:id', async (req) => {
    saveManual({ ...req.body, id: Number(req.params.id) });
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/manual-payments/:id/paid', async (req) => {
    markManualPaid(Number(req.params.id));
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/manual-payments/:id', async (req) => {
    deleteManual(Number(req.params.id));
    return { ok: true };
  });

  app.post('/api/refresh', async () => {
    runAll();
    return { ok: true, message: 'Actualización iniciada' };
  });

  // Registro de iPhone para notificaciones push
  app.post<{ Body: { token: string } }>('/api/devices', async (req, reply) => {
    if (!req.body?.token) return reply.code(400).send({ error: 'token requerido' });
    addDevice(req.body.token, 'ios');
    return { ok: true };
  });
  app.delete<{ Params: { token: string } }>('/api/devices/:token', async (req) => {
    removeDevice(req.params.token);
    return { ok: true };
  });
  app.post('/api/test-notification', async () => {
    await notify({ level: 'info', title: 'Prueba de notificación', body: 'Si ves esto, las alertas funcionan ✅' });
    return { ok: true };
  });

  return app;
}
