import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { db, kvGet, kvSet } from './db.js';

export type UserRole = 'admin' | 'member';

export interface UserPermissions {
  view_domain_payments: boolean; // Ver fechas de pago / vencimiento de dominios
  view_all_payments: boolean;    // Ver todos los pagos, suscripciones y montos
  manage_payments: boolean;      // Crear/editar/marcar pagados pagos manuales
  view_domains: boolean;         // Ver monitoreo en línea de dominios
  view_services: boolean;        // Ver servicios e infraestructura
  view_github: boolean;          // Ver repositorios y actividad de GitHub
  trigger_refresh: boolean;      // Forzar actualización de proveedores/dominios
}

export interface PublicUser {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  permissions: UserPermissions;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

interface UserRow {
  id: number;
  name: string;
  email: string;
  password_hash: string;
  role: string;
  permissions: string;
  active: number;
  created_at: string;
  last_login_at: string | null;
}

export const ADMIN_PERMISSIONS: UserPermissions = {
  view_domain_payments: true,
  view_all_payments: true,
  manage_payments: true,
  view_domains: true,
  view_services: true,
  view_github: true,
  trigger_refresh: true,
};

export const DEFAULT_MEMBER_PERMISSIONS: UserPermissions = {
  view_domain_payments: false,
  view_all_payments: false,
  manage_payments: false,
  view_domains: true,
  view_services: true,
  view_github: true,
  trigger_refresh: false,
};

const SESSION_DAYS = 30;

export function normalizePermissions(raw?: Partial<UserPermissions> | null, role: UserRole = 'member'): UserPermissions {
  if (role === 'admin') return { ...ADMIN_PERMISSIONS };
  const base = { ...DEFAULT_MEMBER_PERMISSIONS };
  if (!raw) return base;
  const viewAll = !!raw.view_all_payments;
  return {
    view_domain_payments: viewAll || !!raw.view_domain_payments,
    view_all_payments: viewAll,
    manage_payments: !!raw.manage_payments,
    view_domains: raw.view_domains !== undefined ? !!raw.view_domains : base.view_domains,
    view_services: raw.view_services !== undefined ? !!raw.view_services : base.view_services,
    view_github: raw.view_github !== undefined ? !!raw.view_github : base.view_github,
    trigger_refresh: !!raw.trigger_refresh,
  };
}

function toPublicUser(row: UserRow): PublicUser {
  const role: UserRole = row.role === 'admin' ? 'admin' : 'member';
  let parsed: Partial<UserPermissions> = {};
  try { parsed = JSON.parse(row.permissions || '{}'); } catch { /* noop */ }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role,
    permissions: normalizePermissions(parsed, role),
    active: !!row.active,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hex] = stored.split(':');
  if (!salt || !hex) return false;
  const got = scryptSync(password, salt, 64);
  const want = Buffer.from(hex, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function countUsers(): number {
  const row = db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
  return Number(row?.c ?? 0);
}

export function listUsers(): PublicUser[] {
  const rows = db.prepare('SELECT * FROM users ORDER BY CASE WHEN role = \'admin\' THEN 0 ELSE 1 END, id ASC').all() as unknown as UserRow[];
  return rows.map(toPublicUser);
}

export function getUserById(id: number): PublicUser | undefined {
  const row = db.prepare('SELECT * FROM users WHERE id=?').get(id) as UserRow | undefined;
  return row ? toPublicUser(row) : undefined;
}

export function createUser(input: {
  name: string;
  email: string;
  password: string;
  role?: UserRole;
  permissions?: Partial<UserPermissions>;
  active?: boolean;
}): PublicUser {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  if (!name || name.length < 2) throw new Error('Ingresa un nombre válido (mínimo 2 caracteres)');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Ingresa un correo electrónico válido');
  if (!input.password || input.password.length < 6) throw new Error('La contraseña debe tener al menos 6 caracteres');

  const existing = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  if (existing) throw new Error('Ya existe una cuenta registrada con ese correo');

  const isFirst = countUsers() === 0;
  const role: UserRole = isFirst ? 'admin' : (input.role === 'admin' ? 'admin' : 'member');
  const perms = normalizePermissions(input.permissions, role);
  const now = new Date().toISOString();
  const active = input.active === false ? 0 : 1;

  const res = db.prepare(
    'INSERT INTO users(name,email,password_hash,role,permissions,active,created_at) VALUES(?,?,?,?,?,?,?)',
  ).run(name, email, hashPassword(input.password), role, JSON.stringify(perms), active, now);

  return getUserById(Number(res.lastInsertRowid))!;
}

export function authenticateUser(emailRaw: string, password: string): PublicUser | null {
  const email = emailRaw.trim().toLowerCase();
  const row = db.prepare('SELECT * FROM users WHERE email=?').get(email) as UserRow | undefined;
  if (!row || !row.active) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET last_login_at=? WHERE id=?').run(now, row.id);
  return toPublicUser({ ...row, last_login_at: now });
}

export function createSession(userId: number): string {
  const token = randomBytes(32).toString('hex');
  const now = new Date();
  const exp = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)')
    .run(sha256(token), userId, now.toISOString(), exp.toISOString());
  // Limpieza oportunista de sesiones expiradas
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());
  return token;
}

export function revokeSession(token: string) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha256(token));
}

export function revokeUserSessions(userId: number) {
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
}

/** Resuelve el usuario autenticado a partir del header Authorization: Bearer <token>. */
export function resolveAuth(header?: string): PublicUser | null {
  const raw = (header ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!raw) return null;

  // Compatibilidad con API_TOKEN estático (app iOS / automatizaciones)
  if (config.apiToken) {
    const got = Buffer.from(raw);
    const want = Buffer.from(config.apiToken);
    if (got.length === want.length && timingSafeEqual(got, want)) {
      return {
        id: 0,
        name: 'API Token',
        email: 'api@altus.local',
        role: 'admin',
        permissions: { ...ADMIN_PERMISSIONS },
        active: true,
        createdAt: new Date(0).toISOString(),
        lastLoginAt: null,
      };
    }
  }

  const sess = db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash=?').get(sha256(raw)) as
    | { user_id: number; expires_at: string }
    | undefined;
  if (!sess) return null;
  if (new Date(sess.expires_at).getTime() < Date.now()) {
    revokeSession(raw);
    return null;
  }
  const user = getUserById(sess.user_id);
  if (!user || !user.active) return null;
  return user;
}

export function updateUser(
  id: number,
  patch: {
    name?: string;
    role?: UserRole;
    permissions?: Partial<UserPermissions>;
    active?: boolean;
    password?: string;
  },
  actorId: number,
): PublicUser {
  const row = db.prepare('SELECT * FROM users WHERE id=?').get(id) as UserRow | undefined;
  if (!row) throw new Error('Usuario no encontrado');

  const current = toPublicUser(row);
  const nextRole: UserRole = patch.role ? (patch.role === 'admin' ? 'admin' : 'member') : current.role;
  const nextActive = patch.active !== undefined ? !!patch.active : current.active;

  // Proteger al último administrador activo
  if (current.role === 'admin' && (nextRole !== 'admin' || !nextActive)) {
    const otherAdmins = db.prepare("SELECT COUNT(*) as c FROM users WHERE role='admin' AND active=1 AND id<>?").get(id) as { c: number };
    if (Number(otherAdmins?.c ?? 0) === 0) {
      throw new Error('Debe permanecer al menos un administrador activo');
    }
    if (id === actorId && !nextActive) {
      throw new Error('No puedes desactivar tu propia cuenta');
    }
  }

  const nextName = patch.name !== undefined ? patch.name.trim() : current.name;
  if (nextName.length < 2) throw new Error('El nombre debe tener al menos 2 caracteres');

  const nextPerms = normalizePermissions(
    patch.permissions ? { ...current.permissions, ...patch.permissions } : current.permissions,
    nextRole,
  );

  let nextHash = row.password_hash;
  if (patch.password !== undefined && patch.password !== '') {
    if (patch.password.length < 6) throw new Error('La contraseña debe tener al menos 6 caracteres');
    nextHash = hashPassword(patch.password);
  }

  db.prepare('UPDATE users SET name=?, role=?, permissions=?, active=?, password_hash=? WHERE id=?')
    .run(nextName, nextRole, JSON.stringify(nextPerms), nextActive ? 1 : 0, nextHash, id);

  if (!nextActive) revokeUserSessions(id);
  return getUserById(id)!;
}

export function deleteUser(id: number, actorId: number) {
  if (id === actorId) throw new Error('No puedes eliminar tu propia cuenta');
  const row = db.prepare('SELECT * FROM users WHERE id=?').get(id) as UserRow | undefined;
  if (!row) throw new Error('Usuario no encontrado');
  if (row.role === 'admin') {
    const otherAdmins = db.prepare("SELECT COUNT(*) as c FROM users WHERE role='admin' AND active=1 AND id<>?").get(id) as { c: number };
    if (Number(otherAdmins?.c ?? 0) === 0) {
      throw new Error('No puedes eliminar al último administrador');
    }
  }
  revokeUserSessions(id);
  db.prepare('DELETE FROM users WHERE id=?').run(id);
}

// ---------- Token de solo lectura para Widgets (Mac / iOS / SwiftBar / Scriptable) ----------
export function getWidgetToken(): string {
  let tok = kvGet('widget_token');
  if (!tok) {
    tok = `altw_${randomBytes(24).toString('hex')}`;
    kvSet('widget_token', tok);
  }
  return tok;
}

export function rotateWidgetToken(): string {
  const tok = `altw_${randomBytes(24).toString('hex')}`;
  kvSet('widget_token', tok);
  return tok;
}

export function verifyWidgetToken(candidate?: string): boolean {
  const raw = (candidate ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!raw) return false;
  const want = getWidgetToken();
  const a = Buffer.from(raw);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}
