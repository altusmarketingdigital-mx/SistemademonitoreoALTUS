import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';
import type { DomainCheck, Resource } from './types.js';

mkdirSync(dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);

db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS resources (
  id TEXT PRIMARY KEY, provider TEXT, kind TEXT, name TEXT, status TEXT,
  json TEXT NOT NULL, updated_at TEXT, missing_since TEXT
);
CREATE TABLE IF NOT EXISTS samples (
  resource_id TEXT, key TEXT, value REAL, ts INTEGER
);
CREATE INDEX IF NOT EXISTS samples_idx ON samples(resource_id, key, ts);
CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, resource_id TEXT, provider TEXT, name TEXT,
  severity TEXT, message TEXT, opened_at TEXT, resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS incidents_open ON incidents(resource_id, resolved_at);
CREATE TABLE IF NOT EXISTS manual_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT, name TEXT, amount REAL, currency TEXT,
  period TEXT, next_due TEXT, auto_renew INTEGER, notes TEXT, created_at TEXT,
  category TEXT, domain TEXT
);
CREATE TABLE IF NOT EXISTS devices (token TEXT PRIMARY KEY, platform TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS provider_runs (provider TEXT PRIMARY KEY, last_run TEXT, ok INTEGER, errors TEXT, count INTEGER);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS domain_checks (
  host TEXT PRIMARY KEY,
  status TEXT,
  online INTEGER,
  json TEXT NOT NULL,
  checked_at TEXT
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  permissions TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL DEFAULT 0,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'Dispositivo',
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE TABLE IF NOT EXISTS github_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_uid TEXT UNIQUE NOT NULL,
  repo TEXT NOT NULL,
  branch TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL DEFAULT 'push',
  actor TEXT NOT NULL DEFAULT '',
  actor_avatar TEXT,
  commit_sha TEXT,
  commit_count INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  commits_json TEXT NOT NULL DEFAULT '[]',
  url TEXT,
  source TEXT NOT NULL DEFAULT 'api',
  status TEXT NOT NULL DEFAULT 'ok',
  created_at TEXT NOT NULL,
  read_at TEXT,
  read_by TEXT
);
CREATE INDEX IF NOT EXISTS github_events_repo_idx ON github_events(repo, created_at DESC);
`);

// Migración segura para columnas nuevas en manual_payments e incidents
{
  const cols = new Set((db.prepare('PRAGMA table_info(manual_payments)').all() as { name: string }[]).map((c) => c.name));
  if (!cols.has('category')) db.exec('ALTER TABLE manual_payments ADD COLUMN category TEXT');
  if (!cols.has('domain')) db.exec('ALTER TABLE manual_payments ADD COLUMN domain TEXT');
  const incCols = new Set((db.prepare('PRAGMA table_info(incidents)').all() as { name: string }[]).map((c) => c.name));
  if (!incCols.has('read_at')) db.exec('ALTER TABLE incidents ADD COLUMN read_at TEXT');
  if (!incCols.has('read_by')) db.exec('ALTER TABLE incidents ADD COLUMN read_by TEXT');
  const domCols = new Set((db.prepare('PRAGMA table_info(domain_checks)').all() as { name: string }[]).map((c) => c.name));
  if (!domCols.has('ack_at')) db.exec('ALTER TABLE domain_checks ADD COLUMN ack_at TEXT');
  if (!domCols.has('ack_by')) db.exec('ALTER TABLE domain_checks ADD COLUMN ack_by TEXT');
}

// ---------- recursos ----------
export function upsertResource(r: Resource) {
  db.prepare(`INSERT INTO resources(id,provider,kind,name,status,json,updated_at,missing_since)
    VALUES(?,?,?,?,?,?,?,NULL)
    ON CONFLICT(id) DO UPDATE SET provider=excluded.provider, kind=excluded.kind, name=excluded.name,
      status=excluded.status, json=excluded.json, updated_at=excluded.updated_at, missing_since=NULL`)
    .run(r.id, r.provider, r.kind, r.name, r.status, JSON.stringify(r), r.checkedAt);
  const ts = Date.now();
  const ins = db.prepare('INSERT INTO samples(resource_id,key,value,ts) VALUES(?,?,?,?)');
  for (const m of [...r.capacity, ...r.performance]) ins.run(r.id, m.key, m.pct ?? m.value, ts);
}

/** Marca como desaparecidos los recursos que el proveedor ya no devolvió. */
export function markMissing(provider: string, seenIds: string[]) {
  const rows = db.prepare('SELECT id FROM resources WHERE provider=? AND missing_since IS NULL').all(provider) as { id: string }[];
  const seen = new Set(seenIds);
  const now = new Date().toISOString();
  for (const { id } of rows) if (!seen.has(id)) db.prepare('UPDATE resources SET missing_since=? WHERE id=?').run(now, id);
  // limpieza: borrar recursos desaparecidos hace más de 7 días
  db.prepare(`DELETE FROM resources WHERE missing_since IS NOT NULL AND missing_since < ?`).run(new Date(Date.now() - 7 * 86400_000).toISOString());
}

export function getResource(id: string): Resource | undefined {
  const row = db.prepare('SELECT json FROM resources WHERE id=?').get(id) as { json: string } | undefined;
  return row ? JSON.parse(row.json) : undefined;
}

export function listResources(provider?: string): Resource[] {
  const rows = (provider
    ? db.prepare('SELECT json FROM resources WHERE provider=? AND missing_since IS NULL ORDER BY name').all(provider)
    : db.prepare('SELECT json FROM resources WHERE missing_since IS NULL ORDER BY provider, name').all()) as { json: string }[];
  return rows.map((r) => JSON.parse(r.json));
}

export function history(resourceId: string, key: string, hours: number) {
  const since = Date.now() - hours * 3600_000;
  return db.prepare('SELECT ts, value FROM samples WHERE resource_id=? AND key=? AND ts>=? ORDER BY ts')
    .all(resourceId, key, since) as { ts: number; value: number }[];
}

export function pruneSamples(days = 30) {
  db.prepare('DELETE FROM samples WHERE ts < ?').run(Date.now() - days * 86400_000);
}

// ---------- incidentes ----------
export interface Incident {
  id: number; resource_id: string; provider: string; name: string;
  severity: string; message: string; opened_at: string; resolved_at: string | null;
  read_at: string | null; read_by: string | null;
}
export const openIncident = (resourceId: string) =>
  db.prepare('SELECT * FROM incidents WHERE resource_id=? AND resolved_at IS NULL').get(resourceId) as Incident | undefined;

export function createIncident(r: Resource) {
  db.prepare('INSERT INTO incidents(resource_id,provider,name,severity,message,opened_at) VALUES(?,?,?,?,?,?)')
    .run(r.id, r.provider, r.name, r.status, r.reasons.join(' · ') || r.statusText, new Date().toISOString());
}
export function updateIncident(id: number, r: Resource) {
  // Si empeora a crítico, volver a marcarlo como pendiente (no leído)
  const resetRead = r.status === 'critical' ? ', read_at=NULL, read_by=NULL' : '';
  db.prepare(`UPDATE incidents SET severity=?, message=?${resetRead} WHERE id=?`)
    .run(r.status, r.reasons.join(' · ') || r.statusText, id);
}
export function resolveIncident(id: number) {
  db.prepare('UPDATE incidents SET resolved_at=? WHERE id=?').run(new Date().toISOString(), id);
}
export function markIncidentRead(id: number, read: boolean, actorName?: string) {
  if (read) {
    db.prepare('UPDATE incidents SET read_at=?, read_by=? WHERE id=?')
      .run(new Date().toISOString(), actorName ?? '', id);
  } else {
    db.prepare('UPDATE incidents SET read_at=NULL, read_by=NULL WHERE id=?').run(id);
  }
}
export function markAllIncidentsRead(actorName?: string) {
  const res = db.prepare('UPDATE incidents SET read_at=?, read_by=? WHERE read_at IS NULL AND resolved_at IS NULL')
    .run(new Date().toISOString(), actorName ?? '');
  return Number(res.changes ?? 0);
}
export function countPendingIncidents() {
  const row = db.prepare('SELECT COUNT(*) as c FROM incidents WHERE resolved_at IS NULL AND read_at IS NULL').get() as { c: number };
  return Number(row?.c ?? 0);
}
export const listIncidents = (limit = 200) =>
  db.prepare('SELECT * FROM incidents ORDER BY resolved_at IS NOT NULL, read_at IS NOT NULL, opened_at DESC LIMIT ?').all(limit) as unknown as Incident[];

// ---------- pagos manuales ----------
export interface ManualPayment {
  id?: number; provider: string; name: string; amount: number; currency: string;
  period: 'monthly' | 'yearly' | 'once'; next_due: string; auto_renew: boolean; notes?: string;
  category?: string; domain?: string;
}
const rowToPayment = (r: any): ManualPayment => ({ ...r, auto_renew: !!r.auto_renew });
export const listManual = () => (db.prepare('SELECT * FROM manual_payments ORDER BY next_due').all() as any[]).map(rowToPayment);
export function saveManual(p: ManualPayment) {
  if (p.id) {
    db.prepare('UPDATE manual_payments SET provider=?,name=?,amount=?,currency=?,period=?,next_due=?,auto_renew=?,notes=?,category=?,domain=? WHERE id=?')
      .run(p.provider, p.name, p.amount, p.currency, p.period, p.next_due, p.auto_renew ? 1 : 0, p.notes ?? '', p.category ?? '', p.domain ?? '', p.id);
    return p.id;
  }
  const res = db.prepare('INSERT INTO manual_payments(provider,name,amount,currency,period,next_due,auto_renew,notes,created_at,category,domain) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(p.provider, p.name, p.amount, p.currency, p.period, p.next_due, p.auto_renew ? 1 : 0, p.notes ?? '', new Date().toISOString(), p.category ?? '', p.domain ?? '');
  return Number(res.lastInsertRowid);
}
export const deleteManual = (id: number) => db.prepare('DELETE FROM manual_payments WHERE id=?').run(id);

/** Avanza la fecha de pagos recurrentes ya pasados (marcados como pagados). */
export function markManualPaid(id: number) {
  const p = db.prepare('SELECT * FROM manual_payments WHERE id=?').get(id) as any;
  if (!p) return;
  const d = new Date(p.next_due);
  if (p.period === 'monthly') d.setMonth(d.getMonth() + 1);
  else if (p.period === 'yearly') d.setFullYear(d.getFullYear() + 1);
  else { deleteManual(id); return; }
  db.prepare('UPDATE manual_payments SET next_due=? WHERE id=?').run(d.toISOString().slice(0, 10), id);
}

// ---------- dispositivos / runs / kv ----------
export const addDevice = (token: string, platform = 'ios') =>
  db.prepare('INSERT OR REPLACE INTO devices(token,platform,created_at) VALUES(?,?,?)').run(token, platform, new Date().toISOString());
export const removeDevice = (token: string) => db.prepare('DELETE FROM devices WHERE token=?').run(token);
export const listDevices = () => db.prepare('SELECT token FROM devices').all() as { token: string }[];

export const saveRun = (provider: string, ok: boolean, errors: string[], count: number) =>
  db.prepare('INSERT OR REPLACE INTO provider_runs(provider,last_run,ok,errors,count) VALUES(?,?,?,?,?)')
    .run(provider, new Date().toISOString(), ok ? 1 : 0, JSON.stringify(errors), count);
export const listRuns = () =>
  (db.prepare('SELECT * FROM provider_runs').all() as any[]).map((r) => ({ ...r, ok: !!r.ok, errors: JSON.parse(r.errors) }));

export const kvGet = (k: string) => (db.prepare('SELECT value FROM kv WHERE key=?').get(k) as { value: string } | undefined)?.value;
export const kvSet = (k: string, v: string) => db.prepare('INSERT OR REPLACE INTO kv(key,value) VALUES(?,?)').run(k, v);

// ---------- suscripciones Web Push (iPhone / iPad / PWA) ----------
export interface PushSubRow {
  endpoint: string;
  user_id: number;
  p256dh: string;
  auth: string;
  device_label: string;
  created_at: string;
  last_used_at: string | null;
}

export function savePushSubscription(sub: {
  endpoint: string;
  userId: number;
  p256dh: string;
  auth: string;
  deviceLabel: string;
}) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT OR REPLACE INTO push_subscriptions(endpoint,user_id,p256dh,auth,device_label,created_at,last_used_at) VALUES(?,?,?,?,?,?,?)',
  ).run(sub.endpoint, sub.userId, sub.p256dh, sub.auth, sub.deviceLabel || 'Dispositivo', now, now);
}

export function removePushSubscription(endpoint: string) {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint=?').run(endpoint);
}

export function touchPushSubscription(endpoint: string) {
  db.prepare('UPDATE push_subscriptions SET last_used_at=? WHERE endpoint=?').run(new Date().toISOString(), endpoint);
}

export function listPushSubscriptions(userId?: number): PushSubRow[] {
  return (userId !== undefined
    ? db.prepare('SELECT * FROM push_subscriptions WHERE user_id=? ORDER BY created_at DESC').all(userId)
    : db.prepare('SELECT * FROM push_subscriptions ORDER BY created_at DESC').all()) as unknown as PushSubRow[];
}

// ---------- monitoreo de dominios ----------
export function upsertDomainCheck(d: DomainCheck) {
  const prev = db.prepare('SELECT ack_at, ack_by FROM domain_checks WHERE host=?').get(d.host) as
    | { ack_at: string | null; ack_by: string | null }
    | undefined;
  // Si el dominio se recuperó (ok), limpiar "leído" para alertar de nuevo si vuelve a caerse en el futuro
  const keepAck = d.status !== 'ok';
  const ackAt = keepAck ? (prev?.ack_at ?? null) : null;
  const ackBy = keepAck ? (prev?.ack_by ?? null) : null;
  db.prepare('INSERT OR REPLACE INTO domain_checks(host,status,online,json,checked_at,ack_at,ack_by) VALUES(?,?,?,?,?,?,?)')
    .run(d.host, d.status, d.online ? 1 : 0, JSON.stringify(d), d.checkedAt, ackAt, ackBy);
  if (d.latencyMs != null) {
    db.prepare('INSERT INTO samples(resource_id,key,value,ts) VALUES(?,?,?,?)')
      .run(`domain:${d.host}`, 'latency', d.latencyMs, Date.now());
  }
}

export function getDomainCheck(host: string): DomainCheck | undefined {
  const row = db.prepare('SELECT json, ack_at, ack_by FROM domain_checks WHERE host=?').get(host) as
    | { json: string; ack_at: string | null; ack_by: string | null }
    | undefined;
  return row ? { ...JSON.parse(row.json), acknowledgedAt: row.ack_at ?? null, acknowledgedBy: row.ack_by ?? null } : undefined;
}

export function listDomainChecks(): DomainCheck[] {
  const rows = db.prepare('SELECT json, ack_at, ack_by FROM domain_checks ORDER BY host').all() as
    | { json: string; ack_at: string | null; ack_by: string | null }[];
  return rows.map((r) => ({ ...JSON.parse(r.json), acknowledgedAt: r.ack_at ?? null, acknowledgedBy: r.ack_by ?? null }));
}

export function setDomainAck(host: string, read: boolean, actorName?: string) {
  const key = host.trim().toLowerCase().replace(/^www\./, '');
  const now = new Date().toISOString();
  if (read) {
    db.prepare('UPDATE domain_checks SET ack_at=?, ack_by=? WHERE host=?').run(now, actorName ?? '', key);
    db.prepare('UPDATE incidents SET read_at=?, read_by=? WHERE resource_id=? AND resolved_at IS NULL')
      .run(now, actorName ?? '', `domain:${key}`);
  } else {
    db.prepare('UPDATE domain_checks SET ack_at=NULL, ack_by=NULL WHERE host=?').run(key);
    db.prepare('UPDATE incidents SET read_at=NULL, read_by=NULL WHERE resource_id=? AND resolved_at IS NULL')
      .run(`domain:${key}`);
  }
}

export function ackAllDownDomains(actorName?: string) {
  const now = new Date().toISOString();
  const rows = db.prepare("SELECT host FROM domain_checks WHERE status='critical' AND ack_at IS NULL").all() as { host: string }[];
  const updDom = db.prepare('UPDATE domain_checks SET ack_at=?, ack_by=? WHERE host=?');
  const updInc = db.prepare('UPDATE incidents SET read_at=?, read_by=? WHERE resource_id=? AND resolved_at IS NULL');
  for (const { host } of rows) {
    updDom.run(now, actorName ?? '', host);
    updInc.run(now, actorName ?? '', `domain:${host}`);
  }
  return rows.length;
}

export function pruneDomainChecks(activeHosts: string[]) {
  const keep = new Set(activeHosts);
  const existing = db.prepare('SELECT host FROM domain_checks').all() as { host: string }[];
  const del = db.prepare('DELETE FROM domain_checks WHERE host=?');
  for (const { host } of existing) {
    if (!keep.has(host)) del.run(host);
  }
}

// ---------- GitHub (eventos, cambios y configuración) ----------
export interface GithubCommitItem {
  sha: string;
  message: string;
  author?: string;
  url?: string;
  timestamp?: string;
}

export interface GithubEventItem {
  id: number;
  eventUid: string;
  repo: string;
  branch: string;
  eventType: 'push' | 'workflow' | 'pull_request' | string;
  actor: string;
  actorAvatar?: string | null;
  commitSha?: string | null;
  commitCount: number;
  title: string;
  commits: GithubCommitItem[];
  url?: string | null;
  source: 'webhook' | 'api' | string;
  status: 'ok' | 'warning' | 'critical' | string;
  createdAt: string;
  readAt: string | null;
  readBy: string | null;
}

function rowToGithubEvent(r: any): GithubEventItem {
  let commits: GithubCommitItem[] = [];
  try { commits = JSON.parse(r.commits_json || '[]'); } catch { /* noop */ }
  return {
    id: r.id,
    eventUid: r.event_uid,
    repo: r.repo,
    branch: r.branch,
    eventType: r.event_type,
    actor: r.actor,
    actorAvatar: r.actor_avatar ?? null,
    commitSha: r.commit_sha ?? null,
    commitCount: Number(r.commit_count ?? 1),
    title: r.title,
    commits,
    url: r.url ?? null,
    source: r.source,
    status: r.status,
    createdAt: r.created_at,
    readAt: r.read_at ?? null,
    readBy: r.read_by ?? null,
  };
}

export function hasGithubEvent(eventUid: string): boolean {
  const row = db.prepare('SELECT 1 as ok FROM github_events WHERE event_uid=?').get(eventUid);
  return !!row;
}

export function insertGithubEvent(input: {
  eventUid: string;
  repo: string;
  branch?: string;
  eventType?: string;
  actor?: string;
  actorAvatar?: string;
  commitSha?: string;
  commitCount?: number;
  title: string;
  commits?: GithubCommitItem[];
  url?: string;
  source: 'webhook' | 'api';
  status?: 'ok' | 'warning' | 'critical';
  createdAt?: string;
  markReadBy?: string;
}): { inserted: boolean; item?: GithubEventItem } {
  if (hasGithubEvent(input.eventUid)) return { inserted: false };
  const now = input.createdAt || new Date().toISOString();
  const readAt = input.markReadBy ? now : null;
  const readBy = input.markReadBy ?? null;
  const res = db.prepare(`
    INSERT OR IGNORE INTO github_events(
      event_uid,repo,branch,event_type,actor,actor_avatar,commit_sha,commit_count,
      title,commits_json,url,source,status,created_at,read_at,read_by
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    input.eventUid,
    input.repo,
    input.branch ?? '',
    input.eventType ?? 'push',
    input.actor ?? 'GitHub',
    input.actorAvatar ?? null,
    input.commitSha ?? null,
    input.commitCount ?? Math.max(1, input.commits?.length ?? 1),
    input.title,
    JSON.stringify(input.commits ?? []),
    input.url ?? null,
    input.source,
    input.status ?? 'ok',
    now,
    readAt,
    readBy,
  );
  if (!res.changes) return { inserted: false };
  const row = db.prepare('SELECT * FROM github_events WHERE id=?').get(Number(res.lastInsertRowid));
  return { inserted: true, item: row ? rowToGithubEvent(row) : undefined };
}

export function listGithubEvents(limit = 200): GithubEventItem[] {
  const rows = db.prepare('SELECT * FROM github_events ORDER BY created_at DESC, id DESC LIMIT ?').all(limit) as any[];
  return rows.map(rowToGithubEvent);
}

export function countUnreadGithubEvents(): number {
  const row = db.prepare('SELECT COUNT(*) as c FROM github_events WHERE read_at IS NULL').get() as { c: number };
  return Number(row?.c ?? 0);
}

export function markGithubEventRead(id: number, read: boolean, actorName?: string) {
  if (read) {
    db.prepare('UPDATE github_events SET read_at=?, read_by=? WHERE id=?').run(new Date().toISOString(), actorName ?? '', id);
  } else {
    db.prepare('UPDATE github_events SET read_at=NULL, read_by=NULL WHERE id=?').run(id);
  }
}

export function markAllGithubEventsRead(actorName?: string) {
  const res = db.prepare('UPDATE github_events SET read_at=?, read_by=? WHERE read_at IS NULL')
    .run(new Date().toISOString(), actorName ?? '');
  return Number(res.changes ?? 0);
}

export function pruneGithubEvents(keep = 500) {
  db.prepare(`DELETE FROM github_events WHERE id NOT IN (SELECT id FROM github_events ORDER BY created_at DESC, id DESC LIMIT ?)`).run(keep);
}

export function getGithubSettings() {
  const token = config.github.token || kvGet('github_token') || '';
  const orgsRaw = config.github.orgs.length ? config.github.orgs.join(',') : (kvGet('github_orgs') || '');
  const orgs = orgsRaw.split(',').map((s) => s.trim()).filter(Boolean);
  let webhookSecret = config.github.webhookSecret || kvGet('github_webhook_secret') || '';
  if (!webhookSecret) {
    webhookSecret = `altgh_${randomBytes(20).toString('hex')}`;
    kvSet('github_webhook_secret', webhookSecret);
  }
  return {
    token,
    orgs,
    webhookSecret,
    tokenFromEnv: !!config.github.token,
    secretFromEnv: !!config.github.webhookSecret,
  };
}

export function saveGithubSettings(input: { token?: string; orgs?: string; webhookSecret?: string }) {
  if (input.token !== undefined) kvSet('github_token', input.token.trim());
  if (input.orgs !== undefined) kvSet('github_orgs', input.orgs.trim());
  if (input.webhookSecret !== undefined && input.webhookSecret.trim()) {
    kvSet('github_webhook_secret', input.webhookSecret.trim());
  }
}
