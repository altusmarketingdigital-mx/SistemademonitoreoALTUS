import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import fstatic from '@fastify/static';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { config } from './config.js';
import {
  ackAllDownDomains, addDevice, countPendingIncidents, countUnreadGithubEvents, deleteManual, getDomainCheck,
  getGithubSettings, getResource, history, listGithubEvents, listIncidents, listManual, listPushSubscriptions,
  listResources, listRuns, markAllGithubEventsRead, markAllIncidentsRead, markGithubEventRead, markIncidentRead,
  markManualPaid, removeDevice, removePushSubscription, saveGithubSettings, saveManual, savePushSubscription,
  setDomainAck, type ManualPayment,
} from './db.js';
import {
  authenticateUser, countUsers, createSession, createUser, deleteUser, getWidgetToken, listUsers,
  resolveAuth, revokeSession, rotateWidgetToken, updateUser, verifyWidgetToken,
  type PublicUser, type UserPermissions, type UserRole,
} from './auth.js';
import { isRefreshing, providers, runAll, runProvider } from './collector.js';
import { github, handleGithubWebhook } from './providers/github.js';
import { checkAllDomains, checkSingleDomain, getDomainsOverview } from './domainMonitor.js';
import { allPayments, monthlyEstimate, type PaymentItem } from './payments.js';
import { worst } from './lib/evaluate.js';
import { getVapidPublicKey, notify, sendWebPushToSub } from './notify.js';
import type { Resource, Status } from './types.js';

const here = dirname(fileURLToPath(import.meta.url));
const reqUsers = new WeakMap<FastifyRequest, PublicUser>();

const isAdmin = (u: PublicUser) => u.role === 'admin';
const canViewAllPayments = (u: PublicUser) => isAdmin(u) || u.permissions.view_all_payments;
const canViewDomainPayments = (u: PublicUser) => isAdmin(u) || u.permissions.view_all_payments || u.permissions.view_domain_payments;
const canManagePayments = (u: PublicUser) => isAdmin(u) || u.permissions.manage_payments;
const canViewDomains = (u: PublicUser) => isAdmin(u) || u.permissions.view_domains || u.permissions.view_domain_payments;
const canViewServices = (u: PublicUser) => isAdmin(u) || u.permissions.view_services;
const canViewGithub = (u: PublicUser) => isAdmin(u) || u.permissions.view_github;
const canRefresh = (u: PublicUser) => isAdmin(u) || u.permissions.trigger_refresh;

function filterPayments(u: PublicUser, items: PaymentItem[]): PaymentItem[] {
  if (canViewAllPayments(u)) return items;
  if (canViewDomainPayments(u)) return items.filter((p) => p.category === 'domain');
  return [];
}

function filterResources(u: PublicUser, list: Resource[]): Resource[] {
  const allPay = canViewAllPayments(u);
  const domPay = canViewDomainPayments(u);
  const services = canViewServices(u);
  const gh = canViewGithub(u);
  const out: Resource[] = [];
  for (const r of list) {
    if (r.provider === 'github' && !gh) continue;
    if (r.provider !== 'github' && !services && r.kind !== 'domain') continue;
    if (!allPay && (r.kind === 'payment_method' || r.kind === 'subscription')) continue;
    if (allPay || (domPay && r.kind === 'domain')) {
      out.push(r);
    } else {
      const { billing: _b, ...rest } = r;
      out.push(rest);
    }
  }
  return out;
}

function buildDomainPaymentMap(payments: PaymentItem[]) {
  const map = new Map<string, PaymentItem>();
  for (const p of payments) {
    if (p.category !== 'domain' || !p.domain) continue;
    const key = p.domain.toLowerCase().replace(/^www\./, '');
    if (!map.has(key)) map.set(key, p);
  }
  return map;
}

function attachDomainPayment(d: any, payMap: Map<string, PaymentItem> | null) {
  if (!payMap) return d;
  const p = payMap.get(d.host.toLowerCase());
  if (!p) return { ...d, payment: null };
  return {
    ...d,
    payment: {
      dueDate: p.dueDate ?? null,
      expiresAt: p.expiresAt ?? null,
      daysLeft: p.daysLeft ?? null,
      state: p.state,
      autoRenew: p.autoRenew ?? null,
      amount: p.amount ?? null,
      currency: p.currency ?? null,
      service: p.service,
      note: p.note ?? null,
    },
  };
}

const PUBLIC_API_PREFIXES = ['/api/health', '/api/auth/status', '/api/auth/login', '/api/auth/register', '/api/auth/logout', '/api/widget', '/api/webhooks/github'];

export async function buildApi() {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  await app.register(fstatic, { root: join(here, '..', 'public'), prefix: '/' });

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (!path.startsWith('/api/')) return;
    const user = resolveAuth(req.headers.authorization);
    if (user) reqUsers.set(req, user);
    if (PUBLIC_API_PREFIXES.includes(path)) return;
    if (!user) return reply.code(401).send({ error: 'Inicia sesión para continuar' });
  });

  const currentUser = (req: FastifyRequest): PublicUser => reqUsers.get(req)!;

  app.get('/api/health', async () => ({ ok: true, demo: config.demo, time: new Date().toISOString() }));

  // ---------- Widget compacto (Mac / Scriptable / SwiftBar / WidgetKit / /widget.html) ----------
  app.get<{ Querystring: { token?: string } }>('/api/widget', async (req, reply) => {
    const user = reqUsers.get(req);
    const widgetOk = verifyWidgetToken(req.query.token || req.headers.authorization);
    if (!user && !widgetOk) {
      return reply.code(401).send({ error: 'Token de widget inválido' });
    }

    const allRes = user ? filterResources(user, listResources()) : listResources();
    const counts: Record<Status, number> = { ok: 0, warning: 0, critical: 0, unknown: 0 };
    const byProvider: Record<string, { status: Status; total: number; critical: number; warning: number }> = {};
    for (const r of allRes) {
      counts[r.status]++;
      const p = (byProvider[r.provider] ??= { status: 'ok', total: 0, critical: 0, warning: 0 });
      p.total++;
      if (r.status === 'critical') p.critical++;
      if (r.status === 'warning') p.warning++;
      p.status = worst(p.status, r.status);
    }

    const domOverview = getDomainsOverview();
    const pendingDown = domOverview.items.filter((d) => d.status === 'critical' && !d.acknowledgedAt);
    const pendingInc = countPendingIncidents();

    const canPay = !user || canViewDomainPayments(user);
    const rawPay = canPay ? (user ? filterPayments(user, allPayments()) : allPayments()) : [];
    const nextPayments = rawPay
      .filter((p) => p.dueDate && (p.state === 'overdue' || (p.daysLeft !== undefined && p.daysLeft <= 30)))
      .slice(0, 5)
      .map((p) => ({
        dueDate: p.dueDate,
        daysLeft: p.daysLeft ?? null,
        category: p.category,
        provider: p.provider,
        service: p.service,
        domain: p.domain ?? null,
        amount: p.amount ?? null,
        currency: p.currency ?? null,
        state: p.state,
        autoRenew: p.autoRenew ?? null,
      }));

    const topAlerts = [
      ...pendingDown.slice(0, 4).map((d) => ({
        kind: 'domain',
        name: d.host,
        provider: d.providers.join('+'),
        status: 'critical' as Status,
        message: d.diagnosis,
        resourceId: `domain:${d.host}`,
      })),
      ...allRes
        .filter((r) => r.status === 'critical' || r.status === 'warning')
        .sort((a, b) => (a.status === 'critical' ? -1 : 1) - (b.status === 'critical' ? -1 : 1))
        .slice(0, 4)
        .map((r) => ({
          kind: r.kind,
          name: r.name,
          provider: r.provider,
          status: r.status,
          message: r.reasons[0] || r.statusText,
          resourceId: r.id,
        })),
    ].slice(0, 5);

    const overall: Status = pendingDown.length > 0 || counts.critical > 0
      ? 'critical'
      : domOverview.summary.warning > 0 || counts.warning > 0
        ? 'warning'
        : 'ok';

    return {
      brand: 'ALTUS Monitor',
      overall,
      statusLabel: overall === 'ok' ? 'Todo en línea' : overall === 'warning' ? 'Atención' : 'Alertas críticas',
      resources: { total: allRes.length, ...counts },
      domains: {
        total: domOverview.summary.total,
        online: domOverview.summary.online,
        warning: domOverview.summary.warning,
        downPending: domOverview.summary.downPending,
        downAck: domOverview.summary.downAck,
      },
      pendingIncidents: pendingInc,
      github: {
        totalRepos: listResources('github').length,
        unreadEvents: countUnreadGithubEvents(),
      },
      byProvider,
      topAlerts,
      nextPayments,
      updatedAt: new Date().toISOString(),
    };
  });

  app.get('/api/widget/token', async (req, reply) => {
    const u = currentUser(req);
    if (!canViewDomains(u) && !canViewServices(u)) return reply.code(403).send({ error: 'Sin permiso' });
    return { token: getWidgetToken(), canRotate: isAdmin(u) };
  });

  app.post('/api/widget/token/rotate', async (req, reply) => {
    if (!isAdmin(currentUser(req))) return reply.code(403).send({ error: 'Solo administradores' });
    return { token: rotateWidgetToken() };
  });

  // ---------- Autenticación ----------
  app.get('/api/auth/status', async (req) => {
    const user = reqUsers.get(req) ?? null;
    return {
      hasUsers: countUsers() > 0,
      allowRegistration: true,
      authenticated: !!user,
      user,
    };
  });

  app.post<{ Body: { name?: string; email?: string; password?: string } }>('/api/auth/register', async (req, reply) => {
    try {
      const b = req.body ?? {};
      const user = createUser({ name: b.name ?? '', email: b.email ?? '', password: b.password ?? '' });
      const token = createSession(user.id);
      return { token, user };
    } catch (e: any) {
      return reply.code(400).send({ error: e?.message || 'No se pudo crear la cuenta' });
    }
  });

  app.post<{ Body: { email?: string; password?: string; token?: string } }>('/api/auth/login', async (req, reply) => {
    const b = req.body ?? {};
    if (b.token && config.apiToken) {
      const apiUser = resolveAuth(`Bearer ${b.token}`);
      if (apiUser) return { token: b.token, user: apiUser };
    }
    if (!b.email || !b.password) {
      return reply.code(400).send({ error: 'Ingresa tu correo y contraseña' });
    }
    const user = authenticateUser(b.email, b.password);
    if (!user) return reply.code(401).send({ error: 'Correo o contraseña incorrectos, o cuenta desactivada' });
    const token = createSession(user.id);
    return { token, user };
  });

  app.post('/api/auth/logout', async (req) => {
    const raw = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
    if (raw) revokeSession(raw);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => ({ user: currentUser(req) }));

  // ---------- Gestión de usuarios y permisos (solo admin) ----------
  app.get('/api/users', async (req, reply) => {
    if (!isAdmin(currentUser(req))) return reply.code(403).send({ error: 'Solo administradores' });
    return listUsers();
  });

  app.post<{ Body: { name: string; email: string; password: string; role?: UserRole; permissions?: Partial<UserPermissions>; active?: boolean } }>(
    '/api/users',
    async (req, reply) => {
      if (!isAdmin(currentUser(req))) return reply.code(403).send({ error: 'Solo administradores' });
      try {
        return createUser(req.body);
      } catch (e: any) {
        return reply.code(400).send({ error: e?.message || 'No se pudo crear el usuario' });
      }
    },
  );

  app.patch<{ Params: { id: string }; Body: { name?: string; role?: UserRole; permissions?: Partial<UserPermissions>; active?: boolean; password?: string } }>(
    '/api/users/:id',
    async (req, reply) => {
      const actor = currentUser(req);
      if (!isAdmin(actor)) return reply.code(403).send({ error: 'Solo administradores' });
      try {
        return updateUser(Number(req.params.id), req.body ?? {}, actor.id);
      } catch (e: any) {
        return reply.code(400).send({ error: e?.message || 'No se pudo actualizar el usuario' });
      }
    },
  );

  app.delete<{ Params: { id: string } }>('/api/users/:id', async (req, reply) => {
    const actor = currentUser(req);
    if (!isAdmin(actor)) return reply.code(403).send({ error: 'Solo administradores' });
    try {
      deleteUser(Number(req.params.id), actor.id);
      return { ok: true };
    } catch (e: any) {
      return reply.code(400).send({ error: e?.message || 'No se pudo eliminar el usuario' });
    }
  });

  // ---------- Resumen general ----------
  app.get('/api/summary', async (req) => {
    const u = currentUser(req);
    const resources = filterResources(u, listResources());
    const counts: Record<Status, number> = { ok: 0, warning: 0, critical: 0, unknown: 0 };
    const byProvider: Record<string, { status: Status; counts: Record<Status, number>; total: number }> = {};
    for (const r of resources) {
      counts[r.status]++;
      const p = (byProvider[r.provider] ??= { status: 'ok', counts: { ok: 0, warning: 0, critical: 0, unknown: 0 }, total: 0 });
      p.counts[r.status]++; p.total++; p.status = worst(p.status, r.status);
    }
    const payments = filterPayments(u, allPayments());
    const attention = resources
      .filter((r) => r.status === 'critical' || r.status === 'warning')
      .sort((a, b) => (a.status === 'critical' ? -1 : 1) - (b.status === 'critical' ? -1 : 1));
    return {
      overall: worst(...resources.map((r) => r.status)),
      counts, total: resources.length, byProvider,
      attention: attention.slice(0, 20),
      upcomingPayments: payments.filter((p) => p.state === 'overdue' || (p.daysLeft !== undefined && p.daysLeft <= 30)).slice(0, 15),
      monthlyEstimate: monthlyEstimate(payments),
      canViewPayments: canViewDomainPayments(u),
      paymentsScope: canViewAllPayments(u) ? 'all' : canViewDomainPayments(u) ? 'domains' : 'none',
      openIncidents: countPendingIncidents(),
      domains: canViewDomains(u) ? getDomainsOverview().summary : null,
      github: canViewGithub(u) ? { totalRepos: listResources('github').length, unreadEvents: countUnreadGithubEvents() } : null,
      refreshing: isRefreshing(),
      runs: listRuns(),
      providersConfigured: providers.filter((p) => p.enabled()).map((p) => p.id),
      generatedAt: new Date().toISOString(),
    };
  });

  app.get<{ Querystring: { provider?: string; kind?: string; status?: string } }>('/api/resources', async (req) => {
    const u = currentUser(req);
    let list = filterResources(u, listResources(req.query.provider));
    if (req.query.kind) list = list.filter((r) => r.kind === req.query.kind);
    if (req.query.status) list = list.filter((r) => r.status === req.query.status);
    return list;
  });

  app.get<{ Params: { id: string } }>('/api/resources/:id', async (req, reply) => {
    const u = currentUser(req);
    const raw = getResource(decodeURIComponent(req.params.id));
    if (!raw) return reply.code(404).send({ error: 'No encontrado' });
    const filtered = filterResources(u, [raw])[0];
    if (!filtered) return reply.code(403).send({ error: 'No tienes permiso para ver este recurso' });
    const incidents = listIncidents(500).filter((i) => i.resource_id === filtered.id).slice(0, 20);
    return { ...filtered, incidents };
  });

  app.get<{ Params: { id: string }; Querystring: { key: string; hours?: string } }>('/api/resources/:id/history', async (req) =>
    history(decodeURIComponent(req.params.id), req.query.key, Number(req.query.hours ?? 24)));

  app.get('/api/incidents', async () => listIncidents(300));
  app.post<{ Params: { id: string }; Body?: { read?: boolean } }>('/api/incidents/:id/read', async (req) => {
    const u = currentUser(req);
    const read = req.body?.read !== false;
    markIncidentRead(Number(req.params.id), read, u.name);
    return { ok: true };
  });
  app.post('/api/incidents/read-all', async (req) => {
    const u = currentUser(req);
    const updated = markAllIncidentsRead(u.name);
    return { ok: true, updated };
  });

  app.get('/api/payments', async (req, reply) => {
    const u = currentUser(req);
    if (!canViewDomainPayments(u)) {
      return reply.code(403).send({ error: 'No tienes permiso para ver fechas de pago' });
    }
    const items = filterPayments(u, allPayments());
    return {
      items,
      monthlyEstimate: monthlyEstimate(items),
      scope: canViewAllPayments(u) ? 'all' : 'domains',
    };
  });

  // ---------- Monitoreo de dominios (Hostinger y Vercel) ----------
  app.get<{ Querystring: { provider?: string; status?: string; custom?: string } }>('/api/domains', async (req, reply) => {
    const u = currentUser(req);
    if (!canViewDomains(u)) return reply.code(403).send({ error: 'No tienes permiso para ver dominios' });
    const overview = getDomainsOverview();
    let items = overview.items;
    if (req.query.provider === 'both') items = items.filter((d) => d.providers.includes('hostinger') && d.providers.includes('vercel'));
    else if (req.query.provider === 'hostinger' || req.query.provider === 'vercel') items = items.filter((d) => d.providers.includes(req.query.provider as 'hostinger' | 'vercel'));
    if (req.query.status) items = items.filter((d) => d.status === req.query.status);
    if (req.query.custom === '1') items = items.filter((d) => d.isCustomDomain);
    const payMap = canViewDomainPayments(u) ? buildDomainPaymentMap(allPayments()) : null;
    return {
      summary: overview.summary,
      canViewDomainPayments: !!payMap,
      items: items.map((d) => attachDomainPayment(d, payMap)),
    };
  });

  app.get<{ Params: { host: string }; Querystring: { hours?: string } }>('/api/domains/:host', async (req, reply) => {
    const u = currentUser(req);
    if (!canViewDomains(u)) return reply.code(403).send({ error: 'No tienes permiso para ver dominios' });
    const host = decodeURIComponent(req.params.host).toLowerCase();
    const item = getDomainCheck(host);
    if (!item) return reply.code(404).send({ error: 'Dominio no encontrado' });
    const hours = Number(req.query.hours ?? 24);
    const latencyHistory = history(`domain:${host}`, 'latency', hours);
    const incidents = listIncidents(500).filter((i) => i.resource_id === `domain:${host}`).slice(0, 20);
    const payMap = canViewDomainPayments(u) ? buildDomainPaymentMap(allPayments()) : null;
    return { ...attachDomainPayment(item, payMap), canViewDomainPayments: !!payMap, latencyHistory, incidents };
  });

  app.post('/api/domains/check', async (req, reply) => {
    if (!canRefresh(currentUser(req))) return reply.code(403).send({ error: 'No tienes permiso para actualizar dominios' });
    checkAllDomains().catch(() => {});
    return { ok: true, message: 'Verificación de dominios iniciada' };
  });

  app.post<{ Params: { host: string } }>('/api/domains/:host/check', async (req, reply) => {
    const u = currentUser(req);
    if (!canRefresh(u)) return reply.code(403).send({ error: 'No tienes permiso para actualizar dominios' });
    const host = decodeURIComponent(req.params.host);
    const res = await checkSingleDomain(host);
    if (!res) return reply.code(404).send({ error: 'Dominio no encontrado' });
    const payMap = canViewDomainPayments(u) ? buildDomainPaymentMap(allPayments()) : null;
    return attachDomainPayment(res, payMap);
  });

  app.post<{ Params: { host: string }; Body?: { read?: boolean } }>('/api/domains/:host/ack', async (req, reply) => {
    const u = currentUser(req);
    if (!canViewDomains(u)) return reply.code(403).send({ error: 'No tienes permiso' });
    const host = decodeURIComponent(req.params.host);
    const read = req.body?.read !== false;
    setDomainAck(host, read, u.name);
    return { ok: true };
  });

  app.post('/api/domains/ack-down', async (req, reply) => {
    const u = currentUser(req);
    if (!canViewDomains(u)) return reply.code(403).send({ error: 'No tienes permiso' });
    const updated = ackAllDownDomains(u.name);
    return { ok: true, updated };
  });

  // ---------- Pagos manuales ----------
  app.get('/api/manual-payments', async (req, reply) => {
    const u = currentUser(req);
    if (!canManagePayments(u) && !canViewAllPayments(u)) return reply.code(403).send({ error: 'Sin permiso' });
    return listManual();
  });
  app.post<{ Body: ManualPayment }>('/api/manual-payments', async (req, reply) => {
    if (!canManagePayments(currentUser(req))) return reply.code(403).send({ error: 'No tienes permiso para gestionar pagos' });
    const b = req.body;
    if (!b?.name || !b?.next_due) return reply.code(400).send({ error: 'name y next_due son obligatorios' });
    const id = saveManual({ ...b, amount: Number(b.amount) || 0, currency: b.currency || 'USD', period: b.period || 'monthly' });
    return { id };
  });
  app.put<{ Params: { id: string }; Body: ManualPayment }>('/api/manual-payments/:id', async (req, reply) => {
    if (!canManagePayments(currentUser(req))) return reply.code(403).send({ error: 'No tienes permiso para gestionar pagos' });
    saveManual({ ...req.body, id: Number(req.params.id) });
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/manual-payments/:id/paid', async (req, reply) => {
    if (!canManagePayments(currentUser(req))) return reply.code(403).send({ error: 'No tienes permiso para gestionar pagos' });
    markManualPaid(Number(req.params.id));
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/manual-payments/:id', async (req, reply) => {
    if (!canManagePayments(currentUser(req))) return reply.code(403).send({ error: 'No tienes permiso para gestionar pagos' });
    deleteManual(Number(req.params.id));
    return { ok: true };
  });

  app.post('/api/refresh', async (req, reply) => {
    if (!canRefresh(currentUser(req))) return reply.code(403).send({ error: 'No tienes permiso para actualizar proveedores' });
    runAll();
    return { ok: true, message: 'Actualización iniciada' };
  });

  // ---------- GitHub (cambios, repositorios y Webhook en tiempo real) ----------
  await app.register(async (wh) => {
    wh.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => {
      done(null, body);
    });
    wh.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'buffer' }, (_req, body, done) => {
      done(null, body);
    });

    wh.post('/api/webhooks/github', async (req, reply) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
      const { webhookSecret } = getGithubSettings();
      const sigHeader = String(req.headers['x-hub-signature-256'] ?? '');
      const expected = 'sha256=' + createHmac('sha256', webhookSecret).update(raw).digest('hex');
      const a = Buffer.from(sigHeader);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        return reply.code(401).send({ error: 'Firma HMAC inválida' });
      }

      let payload: any = {};
      const ct = String(req.headers['content-type'] ?? '');
      try {
        if (ct.includes('application/x-www-form-urlencoded')) {
          const params = new URLSearchParams(raw.toString('utf8'));
          payload = JSON.parse(params.get('payload') || '{}');
        } else {
          payload = JSON.parse(raw.toString('utf8') || '{}');
        }
      } catch {
        return reply.code(400).send({ error: 'Payload inválido' });
      }

      const evType = String(req.headers['x-github-event'] ?? 'push');
      const deliveryId = String(req.headers['x-github-delivery'] ?? '');
      return handleGithubWebhook(evType, payload, deliveryId);
    });
  });

  app.get('/api/github', async (req, reply) => {
    const u = currentUser(req);
    if (!canViewGithub(u)) return reply.code(403).send({ error: 'No tienes permiso para ver GitHub' });
    const settings = getGithubSettings();
    const repos = listResources('github');
    const events = listGithubEvents(250);
    const unreadEvents = countUnreadGithubEvents();
    const dayAgo = Date.now() - 86_400_000;
    const todayEvents = events.filter((e) => new Date(e.createdAt).getTime() >= dayAgo).length;

    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https');
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'monitor.systemaltus.store');

    return {
      configured: !!settings.token,
      repos,
      events,
      summary: {
        totalRepos: repos.length,
        unreadEvents,
        todayEvents,
        lastEventAt: events[0]?.createdAt ?? null,
        lastEventRepo: events[0]?.repo ?? null,
      },
      config: isAdmin(u)
        ? {
            tokenSet: !!settings.token,
            tokenFromEnv: settings.tokenFromEnv,
            orgs: settings.orgs.join(', '),
            webhookUrl: `${proto}://${host}/api/webhooks/github`,
            webhookSecret: settings.webhookSecret,
            secretFromEnv: settings.secretFromEnv,
          }
        : null,
    };
  });

  app.post('/api/github/sync', async (req, reply) => {
    const u = currentUser(req);
    if (!canRefresh(u)) return reply.code(403).send({ error: 'No tienes permiso para sincronizar' });
    if (!getGithubSettings().token) {
      return reply.code(400).send({ error: 'Configura primero tu GITHUB_TOKEN en Configurar GitHub' });
    }
    await runProvider(github);
    return { ok: true };
  });

  app.post<{ Body: { token?: string; orgs?: string; webhookSecret?: string } }>('/api/github/config', async (req, reply) => {
    const u = currentUser(req);
    if (!isAdmin(u)) return reply.code(403).send({ error: 'Solo administradores' });
    const b = req.body ?? {};
    saveGithubSettings({
      token: b.token !== undefined && b.token !== '__KEEP__' ? b.token : undefined,
      orgs: b.orgs,
      webhookSecret: b.webhookSecret,
    });
    const next = getGithubSettings();
    if (next.token) runProvider(github).catch(() => {});
    return { ok: true, configured: !!next.token };
  });

  app.post<{ Params: { id: string }; Body?: { read?: boolean } }>('/api/github/events/:id/read', async (req, reply) => {
    const u = currentUser(req);
    if (!canViewGithub(u)) return reply.code(403).send({ error: 'Sin permiso' });
    const read = req.body?.read !== false;
    markGithubEventRead(Number(req.params.id), read, u.name);
    return { ok: true };
  });

  app.post('/api/github/events/read-all', async (req, reply) => {
    const u = currentUser(req);
    if (!canViewGithub(u)) return reply.code(403).send({ error: 'Sin permiso' });
    const updated = markAllGithubEventsRead(u.name);
    return { ok: true, updated };
  });

  // ---------- Web Push (PWA iPhone / iPad / escritorio) ----------
  app.get('/api/push/public-key', async (req) => {
    const u = currentUser(req);
    const mine = listPushSubscriptions(u.id);
    return {
      publicKey: getVapidPublicKey(),
      devices: mine.map((d) => ({
        endpoint: d.endpoint,
        deviceLabel: d.device_label,
        createdAt: d.created_at,
        lastUsedAt: d.last_used_at,
      })),
    };
  });

  app.post<{ Body: { endpoint?: string; keys?: { p256dh?: string; auth?: string }; deviceLabel?: string } }>(
    '/api/push/subscribe',
    async (req, reply) => {
      const u = currentUser(req);
      const b = req.body;
      if (!b?.endpoint || !b?.keys?.p256dh || !b?.keys?.auth) {
        return reply.code(400).send({ error: 'Suscripción Push inválida' });
      }
      savePushSubscription({
        endpoint: b.endpoint,
        userId: u.id,
        p256dh: b.keys.p256dh,
        auth: b.keys.auth,
        deviceLabel: b.deviceLabel || 'Dispositivo',
      });
      return { ok: true };
    },
  );

  app.post<{ Body: { endpoint?: string } }>('/api/push/unsubscribe', async (req) => {
    if (req.body?.endpoint) removePushSubscription(req.body.endpoint);
    return { ok: true };
  });

  app.post<{ Body?: { endpoint?: string } }>('/api/push/test', async (req, reply) => {
    const u = currentUser(req);
    const all = listPushSubscriptions(u.id);
    const targets = req.body?.endpoint ? all.filter((s) => s.endpoint === req.body?.endpoint) : all;
    if (!targets.length) return reply.code(400).send({ error: 'Primero activa las notificaciones en este dispositivo' });
    const results = await Promise.all(
      targets.map((s) =>
        sendWebPushToSub(s, {
          level: 'info',
          title: 'ALTUS Monitor · Prueba exitosa',
          body: 'Las alertas en tiempo real ya están activas en este dispositivo ✅',
        }),
      ),
    );
    const sent = results.filter(Boolean).length;
    if (!sent) return reply.code(502).send({ error: 'No se pudo entregar la notificación push' });
    return { ok: true, sent };
  });

  // Registro de iPhone para notificaciones push (app nativa opcional)
  app.post<{ Body: { token: string } }>('/api/devices', async (req, reply) => {
    if (!req.body?.token) return reply.code(400).send({ error: 'token requerido' });
    addDevice(req.body.token, 'ios');
    return { ok: true };
  });
  app.delete<{ Params: { token: string } }>('/api/devices/:token', async (req) => {
    removeDevice(req.params.token);
    return { ok: true };
  });
  app.post('/api/test-notification', async (req, reply) => {
    if (!isAdmin(currentUser(req))) return reply.code(403).send({ error: 'Solo administradores' });
    await notify({ level: 'info', title: 'Prueba de notificación', body: 'Si ves esto, las alertas funcionan ✅' });
    return { ok: true };
  });

  return app;
}
