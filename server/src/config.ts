import { readFileSync, existsSync } from 'node:fs';

// Carga .env simple (sin dependencias)
const envPath = process.env.ENV_FILE ?? '.env';
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const e = (k: string, d = '') => (process.env[k] ?? d).trim();
const n = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);

export const config = {
  port: n('PORT', 8080),
  apiToken: e('API_TOKEN'),
  dbPath: e('DB_PATH', './data/monitor.db'),
  demo: e('DEMO') === '1',
  timezone: e('TZ', 'America/Mexico_City'),

  // Intervalos (minutos)
  statusEveryMin: n('STATUS_EVERY_MIN', 5),
  billingEveryMin: n('BILLING_EVERY_MIN', 360),

  // Umbrales
  warnPct: n('WARN_PCT', 80),
  critPct: n('CRIT_PCT', 95),
  renewWarnDays: n('RENEW_WARN_DAYS', 14),
  renewCritDays: n('RENEW_CRIT_DAYS', 3),
  latencyWarnMs: n('LATENCY_WARN_MS', 1500),

  hostinger: { token: e('HOSTINGER_API_TOKEN') },
  vercel: { token: e('VERCEL_TOKEN'), teamId: e('VERCEL_TEAM_ID') },
  supabase: { token: e('SUPABASE_ACCESS_TOKEN') },
  neon: { apiKey: e('NEON_API_KEY'), orgId: e('NEON_ORG_ID') },
  render: { apiKey: e('RENDER_API_KEY') },
  github: {
    token: e('GITHUB_TOKEN'),
    orgs: e('GITHUB_ORGS').split(',').map((s) => s.trim()).filter(Boolean),
    webhookSecret: e('GITHUB_WEBHOOK_SECRET'),
  },

  // Chequeos HTTP propios: "Nombre|https://url,Otro|https://otra"
  httpChecks: e('HTTP_CHECKS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [name, url] = s.includes('|') ? s.split('|') : [s, s];
      return { name: name.trim(), url: url.trim() };
    }),

  telegram: { botToken: e('TELEGRAM_BOT_TOKEN'), chatId: e('TELEGRAM_CHAT_ID') },
  apns: {
    keyId: e('APNS_KEY_ID'),
    teamId: e('APNS_TEAM_ID'),
    keyPath: e('APNS_KEY_PATH'),
    bundleId: e('APNS_BUNDLE_ID'),
    production: e('APNS_PRODUCTION') === '1',
  },
  digestHour: n('DIGEST_HOUR', 9),
};
