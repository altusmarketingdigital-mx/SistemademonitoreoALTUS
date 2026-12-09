export class HttpError extends Error {
  constructor(public status: number, public url: string, public body: string) {
    super(`HTTP ${status} en ${url}: ${body.slice(0, 200)}`);
  }
}

export interface ReqOpts {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  retries?: number;
  raw?: boolean; // devuelve texto sin parsear
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch con timeout, reintentos en 429/5xx y parseo JSON. */
export async function request<T = any>(url: string, o: ReqOpts = {}): Promise<T> {
  const retries = o.retries ?? 2;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 20_000);
    try {
      const res = await fetch(url, {
        method: o.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          ...(o.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...o.headers,
        },
        body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const err = new HttpError(res.status, url, text);
        if ((res.status === 429 || res.status >= 500) && attempt < retries) {
          const ra = Number(res.headers.get('retry-after'));
          await sleep(ra > 0 ? ra * 1000 : 1000 * 2 ** attempt);
          lastErr = err;
          continue;
        }
        throw err;
      }
      if (o.raw) return text as T;
      return (text ? JSON.parse(text) : null) as T;
    } catch (err) {
      lastErr = err;
      if (err instanceof HttpError) throw err;
      if (attempt < retries) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr;
}

/** Ejecuta en serie con límite de concurrencia. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
