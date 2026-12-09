# Infra Monitor

Panel web y app iOS que vigilan **Hostinger, Vercel, Supabase, Neon y Render** en un solo lugar:
estatus de pago, estado del servicio, capacidad y rendimiento, con alertas por Telegram y push al iPhone.

```
server/   Backend Node.js (recolector + API + alertas) y dashboard web en /public
ios/      App SwiftUI para iPhone/iPad (iOS 17+)
```

## Qué revisa de cada proveedor

| | Pago | Estado | Capacidad | Rendimiento |
|---|---|---|---|---|
| **Hostinger** | Suscripciones (precio de renovación, fecha, auto-renovación, pausadas), métodos de pago vencidos, vencimiento de dominios | VPS (running/stopped/suspended…), sitios habilitados, dominios | Disco del VPS, tráfico del mes vs. ancho de banda del plan | CPU, RAM, uptime |
| **Vercel** | Plan, bloqueos por factura sin pagar o tope de gasto, **gasto del mes por servicio**, dominios comprados en Vercel | Último deploy de producción de cada proyecto (READY / ERROR…) | Gasto acumulado | Duración del build, % de deploys exitosos |
| **Supabase** | Plan por organización, costo de add-ons ⚠️ sin facturas por API | Estado del proyecto (activo, **pausado**…), salud de auth/db/pooler/realtime/rest/storage | Tamaño de la BD vs. lo incluido en el plan | Conexiones vs. máximo, solicitudes 24 h |
| **Neon** | Estado de la cuenta de facturación, **vencimiento de tarjeta**, plan | Cómputo activo/idle/deshabilitado | Almacenamiento por rama vs. límite, horas de cómputo del mes (planes de pago) | Tiempo activo, CPU usada |
| **Render** | Servicios suspendidos por facturación, **expiración de Postgres gratuito** ⚠️ sin facturas por API | Servicios suspendidos, último deploy (live / build_failed…), Postgres y Key Value | Disco de Postgres | CPU y RAM vs. límite de la instancia (planes de pago) |
| **HTTP propio** | Vencimiento del certificado SSL | Código de respuesta | — | Latencia real |

⚠️ **Render y Supabase no publican facturas en su API.** Para ellos (o cualquier otro cobro) usa la sección
**Pagos → Agregar pago manual**: guardas monto, periodo y fecha; el sistema te recuerda antes del cobro y con
"Pagado" avanza la fecha al siguiente periodo.

### Cómo se calcula el semáforo
- **Crítico**: servicio caído, deploy fallido, pago vencido, tarjeta vencida, uso ≥ 95 %, o vencimiento en ≤ 3 días sin renovación automática.
- **Atención**: uso ≥ 80 %, proyecto pausado, vencimiento en ≤ 14 días sin renovación automática, latencia alta.
- Todo es configurable en `.env` (`WARN_PCT`, `CRIT_PCT`, `RENEW_WARN_DAYS`, …).

Cada cambio de estado abre o cierra un **incidente** y manda alerta. Además, todos los días a las 9:00
(`DIGEST_HOUR`) llega un resumen con los pagos de los próximos 7 días.

---

## 1. Probar en tu computadora (5 minutos)

Requiere Node.js 22.13 o superior.

```bash
cd server
npm install
npm run demo          # datos de ejemplo, sin tokens
# abre http://localhost:8080  (en modo demo cualquier token funciona si API_TOKEN está vacío)
```

Con tus cuentas reales:

```bash
cp .env.example .env  # llena API_TOKEN y los tokens de cada proveedor
npm run build
npm run collect-once  # consulta una vez y muestra errores de permisos si los hay
npm start
```

## 2. Obtener los tokens

| Proveedor | Dónde | Notas |
|---|---|---|
| Hostinger | hPanel → Perfil → **API** → Generar token | Pon fecha de expiración y recuerda renovarlo |
| Vercel | vercel.com/account/settings/tokens | Si tus proyectos están en un equipo, define `VERCEL_TEAM_ID` y limita el token a ese equipo |
| Supabase | supabase.com/dashboard/account/tokens | Para ver el tamaño de la BD el token necesita poder ejecutar consultas de solo lectura |
| Neon | Account settings → API keys | Con una API key de organización define también `NEON_ORG_ID` |
| Render | Account Settings → API Keys | |

Los tokens viven **solo en el servidor**; la web y la app únicamente conocen `API_TOKEN`.

## 3. Desplegar (recomendado: tu VPS de Hostinger)

No alojes el monitor en Vercel ni Render: si ellos fallan, también fallaría quien te avisa.

```bash
# en el VPS, con Docker instalado
git clone <tu-repo> infra-monitor && cd infra-monitor
cp server/.env.example server/.env && nano server/.env
nano Caddyfile                       # cambia monitor.tudominio.com
docker compose up -d --build
```

Caddy obtiene el certificado HTTPS automáticamente. Para vigilar al propio monitor, agrega
`https://monitor.tudominio.com/api/health` a un servicio externo gratuito (UptimeRobot, Better Stack, etc.).

## 4. Alertas

- **Telegram** (lo más rápido): crea un bot con @BotFather, escríbele un mensaje y pon `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_ID`.
- **Push al iPhone**: en Apple Developer → Certificates, IDs & Profiles → **Keys** → crea una clave con *Apple Push Notifications service*.
  Descarga el `.p8`, guárdalo en `server/secrets/AuthKey.p8` y llena `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`.
  Usa `APNS_PRODUCTION=0` mientras instalas desde Xcode y `1` para TestFlight/App Store.

Prueba con el botón *Enviar notificación de prueba* en Ajustes de la app.

## 5. App iOS

Requiere una Mac con Xcode 15+ y una cuenta de Apple Developer (para push).

```bash
brew install xcodegen
cd ios
# edita project.yml: DEVELOPMENT_TEAM y PRODUCT_BUNDLE_IDENTIFIER (igual que APNS_BUNDLE_ID)
xcodegen
open InfraMonitor.xcodeproj
```

En Xcode: Signing & Capabilities → verifica que esté *Push Notifications* y corre en tu iPhone.
Al abrir la app, ingresa `https://monitor.tudominio.com` y tu `API_TOKEN`.

Pantallas: **Resumen** (semáforo general, proveedores, pendientes, próximos pagos y gasto mensual estimado),
**Servicios** (filtro por proveedor y búsqueda, barras de capacidad), **Detalle** (gráficas de 24 h / 7 / 30 días,
facturación, incidentes, enlace al panel del proveedor), **Pagos** (desliza para marcar pagado), **Incidentes** y **Ajustes**.

## API

Todas las rutas (excepto `/api/health`) piden `Authorization: Bearer <API_TOKEN>`.

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/summary` | Resumen para la pantalla principal |
| GET | `/api/resources?provider=&kind=&status=` | Lista normalizada |
| GET | `/api/resources/:id` | Detalle + incidentes |
| GET | `/api/resources/:id/history?key=cpu&hours=24` | Serie histórica de una métrica |
| GET | `/api/payments` | Pagos de API + manuales, ordenados por urgencia |
| GET/POST/PUT/DELETE | `/api/manual-payments[/:id]` | Pagos manuales |
| POST | `/api/manual-payments/:id/paid` | Avanza al siguiente periodo |
| GET | `/api/incidents` | Historial de incidentes |
| POST | `/api/refresh` | Consultar proveedores ahora |
| POST | `/api/devices` | Registrar token push del iPhone |

## Agregar otro proveedor

Crea `server/src/providers/<nombre>.ts` que implemente `Provider` (ver `types.ts`), devuelve recursos con
`status`, `capacity`, `performance` y `billing`, y agrégalo a la lista en `collector.ts`. El semáforo,
historial, incidentes, alertas, web y app lo toman automáticamente.
