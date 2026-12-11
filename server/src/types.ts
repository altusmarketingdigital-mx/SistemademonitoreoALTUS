// Modelo normalizado: todos los proveedores se convierten a esta forma.

export type ProviderId = 'hostinger' | 'vercel' | 'supabase' | 'neon' | 'render' | 'github' | 'http';

export type Status = 'ok' | 'warning' | 'critical' | 'unknown';

export type ResourceKind =
  | 'account'      // cuenta / organización / equipo (plan, estado de facturación)
  | 'subscription' // suscripción con fecha de renovación
  | 'payment_method'
  | 'vps'
  | 'website'
  | 'domain'
  | 'project'
  | 'service'
  | 'database'
  | 'repo'         // repositorio de GitHub
  | 'endpoint';    // chequeo HTTP propio

/** Un valor medible. Si trae `limit`, se calcula el % de uso. */
export interface Metric {
  key: string;          // ej. "cpu", "ram", "disk", "storage", "latency"
  label: string;        // texto para la UI
  value: number;
  limit?: number;
  unit: string;         // "%", "GB", "MB", "ms", "h", "USD"...
  /** % de uso calculado (0-100) cuando hay limit */
  pct?: number;
}

export type BillingState = 'paid' | 'due_soon' | 'overdue' | 'free' | 'unknown';

export interface BillingInfo {
  state: BillingState;
  plan?: string;
  amount?: number;          // costo del periodo o de la renovación
  currency?: string;
  period?: string;          // "1 month", "12 month"...
  renewsAt?: string;        // ISO
  expiresAt?: string;       // ISO
  autoRenew?: boolean;
  monthToDate?: number;     // gasto acumulado del mes (Vercel/Neon)
  note?: string;
}

export interface Resource {
  id: string;               // `${provider}:${kind}:${externalId}`
  provider: ProviderId;
  kind: ResourceKind;
  name: string;
  status: Status;
  statusText: string;       // valor crudo del proveedor (running, READY, ACTIVE_HEALTHY...)
  reasons: string[];        // por qué no está "ok"
  plan?: string;
  region?: string;
  dashboardUrl?: string;
  publicUrl?: string;
  capacity: Metric[];       // disco, RAM asignada, almacenamiento, ancho de banda
  performance: Metric[];    // CPU %, RAM %, latencia, uptime
  billing?: BillingInfo;
  details: Record<string, unknown>;
  checkedAt: string;
}

export interface CollectResult {
  provider: ProviderId;
  resources: Resource[];
  errors: string[];
}

export interface Provider {
  id: ProviderId;
  label: string;
  enabled(): boolean;
  collect(): Promise<CollectResult>;
}

export interface DomainSource {
  provider: 'hostinger' | 'vercel';
  kind: ResourceKind;
  resourceId: string;
  resourceName: string;
  providerStatus: Status;
  providerStatusText: string;
  providerReasons: string[];
  dashboardUrl?: string;
}

export interface DomainCheck {
  host: string;
  url: string;
  finalUrl?: string;
  providers: ('hostinger' | 'vercel')[];
  sources: DomainSource[];
  isCustomDomain: boolean;
  online: boolean;
  status: Status;
  httpStatus?: number;
  latencyMs?: number;
  sslExpiresAt?: string;
  sslDays?: number;
  sslIssuer?: string;
  errorCode?: string;
  diagnosis: string;
  reasons: string[];
  checkedAt: string;
  acknowledgedAt?: string | null;
  acknowledgedBy?: string | null;
}
