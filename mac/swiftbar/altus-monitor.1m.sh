#!/usr/bin/env bash
# <xbar.title>ALTUS Monitor</xbar.title>
# <xbar.version>v1.0</xbar.version>
# <xbar.author>ALTUS Marketing Digital</xbar.author>
# <xbar.desc>Estado en vivo de servidores, dominios y pagos en la barra de menú de Mac</xbar.desc>
# <swiftbar.hideAbout>true</swiftbar.hideAbout>
# <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>

# Tip: puedes descargar este archivo ya pre-configurado con tu token desde:
# https://monitor.systemaltus.store -> Menú lateral -> "Widget Mac"
BASE_URL="${ALTUS_URL:-https://monitor.systemaltus.store}"
TOKEN="${ALTUS_WIDGET_TOKEN:-PEGA_AQUI_TU_WIDGET_TOKEN}"

JSON=$(curl -fsS --max-time 10 "${BASE_URL}/api/widget?token=${TOKEN}" 2>/dev/null)
if [ -z "$JSON" ]; then
  echo "ALTUS ! | color=#f87171"
  echo "---"
  echo "Sin conexión con ${BASE_URL} | color=#f87171"
  echo "Abrir ALTUS Monitor | href=${BASE_URL}"
  exit 0
fi

python3 - "$BASE_URL" <<'PY' "$JSON"
import json, sys
base = sys.argv[1]
d = json.loads(sys.argv[2])
overall = d.get("overall", "ok")
dom = d.get("domains", {})
down = dom.get("downPending", 0)
inc = d.get("pendingIncidents", 0)

color = "#34d399" if overall == "ok" else "#fbbf24" if overall == "warning" else "#f87171"
badge = f" {down}↓" if down else (f" {inc}!" if inc else "")
print(f"● ALTUS{badge} | color={color}")
print("---")
print(f"Estado: {d.get('statusLabel')} ({d.get('resources',{}).get('total',0)} recursos) | color={color}")
print(f"Dominios: {dom.get('online',0)} en línea · {dom.get('warning',0)} atención · {down} caídos pendientes")
print(f"Incidentes pendientes: {inc}")

alerts = d.get("topAlerts") or []
if alerts:
    print("---")
    print("Alertas prioritarias")
    for a in alerts[:5]:
        ac = "#f87171" if a.get("status") == "critical" else "#fbbf24"
        msg = (a.get("message") or "")[:55]
        print(f"• {a.get('name')} ({a.get('provider')}) — {msg} | color={ac} href={base}/?open={a.get('resourceId','')}")

pays = d.get("nextPayments") or []
if pays:
    print("---")
    print("Próximos pagos (30 días)")
    for p in pays[:5]:
        lbl = p.get("domain") or p.get("service")
        dl = p.get("daysLeft")
        when = "hoy" if dl == 0 else (f"venc. {-dl}d" if (dl is not None and dl < 0) else f"en {dl}d")
        amt = f" · {p['amount']} {p.get('currency','')}" if p.get("amount") else ""
        print(f"• {lbl} ({when}{amt}) | href={base}")

print("---")
print(f"Abrir ALTUS Monitor | href={base}")
print("Actualizar ahora | refresh=true")
PY
