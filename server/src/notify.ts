import http2 from 'node:http2';
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { config } from './config.js';
import { listDevices, removeDevice } from './db.js';
import { errMsg } from './lib/http.js';

export interface Notice { title: string; body: string; level: 'info' | 'warning' | 'critical' | 'resolved'; resourceId?: string }

const icon = { info: 'ℹ️', warning: '🟡', critical: '🔴', resolved: '🟢' } as const;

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

// ---------- Apple Push (APNs, token-based .p8) ----------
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
  await Promise.all([telegram(n), apns(n)]);
}
