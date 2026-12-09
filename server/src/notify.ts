import http2 from 'node:http2';
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import type webpushTypes from 'web-push';
import { config } from './config.js';
const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof webpushTypes;
import {
  countPendingIncidents, kvGet, kvSet, listDevices, listPushSubscriptions,
  removeDevice, removePushSubscription, touchPushSubscription, type PushSubRow,
} from './db.js';
import { errMsg } from './lib/http.js';

export interface Notice { title: string; body: string; level: 'info' | 'warning' | 'critical' | 'resolved'; resourceId?: string }

const icon = { info: 'ℹ️', warning: '🟡', critical: '🔴', resolved: '🟢' } as const;

// ---------- Web Push (VAPID · iOS 16.4+, iPadOS, Android, escritorio) ----------
let vapidReady: { publicKey: string; privateKey: string } | null = null;

function ensureVapid() {
  if (vapidReady) return vapidReady;
  let publicKey = process.env.VAPID_PUBLIC_KEY?.trim() || kvGet('vapid_public') || '';
  let privateKey = process.env.VAPID_PRIVATE_KEY?.trim() || kvGet('vapid_private') || '';
  if (!publicKey || !privateKey) {
    const keys = webpush.generateVAPIDKeys();
    publicKey = keys.publicKey;
    privateKey = keys.privateKey;
    kvSet('vapid_public', publicKey);
    kvSet('vapid_private', privateKey);
    console.log('[webpush] Claves VAPID generadas y guardadas en SQLite');
  }
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:altusmarketingdigital@gmail.com';
  webpush.setVapidDetails(subject, publicKey, privateKey);
  vapidReady = { publicKey, privateKey };
  return vapidReady;
}

export function getVapidPublicKey(): string {
  return ensureVapid().publicKey;
}

export async function sendWebPushToSub(sub: PushSubRow, n: Notice): Promise<boolean> {
  ensureVapid();
  const payload = JSON.stringify({
    title: `${icon[n.level]} ${n.title}`,
    body: n.body,
    level: n.level,
    resourceId: n.resourceId ?? '',
    url: n.resourceId ? `/?open=${encodeURIComponent(n.resourceId)}` : '/',
    badgeCount: countPendingIncidents(),
  });
  try {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      payload,
      { TTL: 3600, urgency: n.level === 'critical' ? 'high' : 'normal' },
    );
    touchPushSubscription(sub.endpoint);
    return true;
  } catch (e: any) {
    const code = e?.statusCode;
    if (code === 404 || code === 410) {
      removePushSubscription(sub.endpoint);
    } else {
      console.error('[webpush]', code ?? '', errMsg(e));
    }
    return false;
  }
}

async function webPushAll(n: Notice) {
  const subs = listPushSubscriptions();
  if (!subs.length) return;
  await Promise.all(subs.map((s) => sendWebPushToSub(s, n)));
}

// ---------- Telegram ----------
async function telegram(n: Notice) {
  const { botToken, chatId } = config.telegram;
  if (!botToken || !chatId) return;
  await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: `${icon[n.level]} *${n.title}*\n${n.body}`, parse_mode: 'Markdown', disable_web_page_preview: true }),
  }).catch((e) => console.error('[telegram]', errMsg(e)));
}

// ---------- Apple Push (APNs, token-based .p8 para app nativa opcional) ----------
let jwtCache: { token: string; at: number } | undefined;
function apnsJwt(): string | undefined {
  const { keyId, teamId, keyPath } = config.apns;
  if (!keyId || !teamId || !keyPath || !existsSync(keyPath)) return undefined;
  if (jwtCache && Date.now() - jwtCache.at < 50 * 60_000) return jwtCache.token;
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${b64({ alg: 'ES256', kid: keyId })}.${b64({ iss: teamId, iat: Math.floor(Date.now() / 1000) })}`;
  const key = createPrivateKey(readFileSync(keyPath));
  const sig = sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  jwtCache = { token: `${data}.${sig}`, at: Date.now() };
  return jwtCache.token;
}

async function apns(n: Notice) {
  const jwt = apnsJwt();
  const devices = listDevices();
  if (!jwt || !devices.length || !config.apns.bundleId) return;
  const host = config.apns.production ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com';
  const client = http2.connect(host);
  client.on('error', (e) => console.error('[apns]', errMsg(e)));
  const payload = JSON.stringify({
    aps: {
      alert: { title: `${icon[n.level]} ${n.title}`, body: n.body },
      sound: n.level === 'critical' ? 'default' : undefined,
      'interruption-level': n.level === 'critical' ? 'time-sensitive' : 'active',
      'thread-id': n.resourceId ?? 'general',
    },
    resourceId: n.resourceId,
  });
  await Promise.all(devices.map(({ token }) => new Promise<void>((resolve) => {
    const req = client.request({
      ':method': 'POST', ':path': `/3/device/${token}`,
      authorization: `bearer ${jwt}`, 'apns-topic': config.apns.bundleId,
      'apns-push-type': 'alert', 'apns-priority': n.level === 'critical' ? '10' : '5',
    });
    let status = 0; let body = '';
    req.on('response', (h) => { status = Number(h[':status']); });
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (status === 410 || (status === 400 && body.includes('BadDeviceToken'))) removeDevice(token);
      else if (status !== 200) console.error('[apns]', status, body);
      resolve();
    });
    req.on('error', () => resolve());
    req.end(payload);
  })));
  client.close();
}

export async function notify(n: Notice) {
  console.log(`[aviso] ${n.level} · ${n.title} · ${n.body}`);
  await Promise.all([webPushAll(n), telegram(n), apns(n)]);
}
