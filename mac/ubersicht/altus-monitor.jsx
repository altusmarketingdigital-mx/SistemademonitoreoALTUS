// ALTUS Monitor · Widget de Escritorio para macOS (Übersicht)
// Descarga la versión ya preconfigurada con tu token desde:
// https://monitor.systemaltus.store -> Menú lateral -> "Widget Mac"
const BASE_URL = "https://monitor.systemaltus.store";
const TOKEN = "PEGA_AQUI_TU_WIDGET_TOKEN";

export const refreshFrequency = 60000; // cada 60 segundos

export const command = `curl -fsS --max-time 10 "${BASE_URL}/api/widget?token=${TOKEN}" || echo '{"error":"Sin conexión"}'`;

export const className = `
  top: 28px;
  right: 28px;
  width: 310px;
  color: #f1f5f9;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  user-select: none;
  z-index: 1;
`;

const statusColor = (s) =>
  s === "critical" || s === "overdue" ? "#f87171" : s === "warning" || s === "due_soon" ? "#fbbf24" : "#34d399";

const daysTxt = (d) =>
  d == null ? "" : d < 0 ? `venc. ${-d}d` : d === 0 ? "hoy" : d === 1 ? "mañana" : `en ${d}d`;

export const render = ({ output, error }) => {
  let d = null;
  try { d = JSON.parse(output || "{}"); } catch { d = { error: "Sin datos" }; }

  const boxStyle = {
    background: "linear-gradient(150deg, rgba(10,16,32,0.88), rgba(15,28,63,0.86))",
    backdropFilter: "blur(18px)",
    WebkitBackdropFilter: "blur(18px)",
    border: "1px solid rgba(148,163,184,0.22)",
    borderRadius: "18px",
    padding: "14px 16px",
    boxShadow: "0 16px 40px rgba(2,6,23,0.45)",
  };

  if (error || !d || d.error) {
    return (
      <div style={boxStyle}>
        <div style={{ fontWeight: 800, letterSpacing: "2px", fontSize: "13px" }}>ALTUS</div>
        <div style={{ color: "#f87171", fontSize: "12px", marginTop: "6px" }}>
          {d?.error || "Sin conexión con el servidor"}
        </div>
      </div>
    );
  }

  const col = statusColor(d.overall);
  const kpiStyle = {
    flex: 1,
    background: "rgba(24,34,53,0.85)",
    border: "1px solid rgba(148,163,184,0.14)",
    borderRadius: "10px",
    padding: "7px 8px",
  };

  return (
    <div style={boxStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
          <span style={{ fontWeight: 800, letterSpacing: "2.2px", fontSize: "13px" }}>ALTUS</span>
          <span style={{ color: col, fontSize: "11px", fontWeight: 600 }}>● {d.statusLabel}</span>
        </div>
        <span style={{ fontSize: "10px", color: "#94a3b8" }}>
          {new Date(d.updatedAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}
        </span>
      </div>

      <div style={{ display: "flex", gap: "7px", marginBottom: "10px" }}>
        <div style={kpiStyle}>
          <div style={{ fontSize: "18px", fontWeight: 700, color: "#34d399" }}>{d.domains?.online ?? 0}</div>
          <div style={{ fontSize: "9.5px", color: "#94a3b8" }}>En línea</div>
        </div>
        <div style={kpiStyle}>
          <div style={{ fontSize: "18px", fontWeight: 700, color: d.domains?.downPending > 0 ? "#f87171" : "#94a3b8" }}>
            {d.domains?.downPending ?? 0}
          </div>
          <div style={{ fontSize: "9.5px", color: "#94a3b8" }}>Caídos</div>
        </div>
        <div style={kpiStyle}>
          <div style={{ fontSize: "18px", fontWeight: 700, color: d.pendingIncidents > 0 ? "#fbbf24" : "#94a3b8" }}>
            {d.pendingIncidents ?? 0}
          </div>
          <div style={{ fontSize: "9.5px", color: "#94a3b8" }}>Pendientes</div>
        </div>
      </div>

      {d.topAlerts?.length > 0 && (
        <div style={{ marginBottom: "9px" }}>
          <div style={{ fontSize: "9.5px", fontWeight: 700, letterSpacing: "0.08em", color: "#22d3ee", marginBottom: "4px" }}>
            ALERTAS PRIORITARIAS
          </div>
          {d.topAlerts.slice(0, 3).map((a, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px", marginBottom: "3px", gap: "8px" }}>
              <span style={{ color: statusColor(a.status), overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                ● {a.name}
              </span>
              <span style={{ color: "#94a3b8", fontSize: "10px", flexShrink: 0 }}>{a.provider}</span>
            </div>
          ))}
        </div>
      )}

      {d.nextPayments?.length > 0 && (
        <div>
          <div style={{ fontSize: "9.5px", fontWeight: 700, letterSpacing: "0.08em", color: "#22d3ee", marginBottom: "4px" }}>
            PRÓXIMOS PAGOS
          </div>
          {d.nextPayments.slice(0, 3).map((p, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px", marginBottom: "3px", gap: "8px" }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                ● {p.domain || p.service}
              </span>
              <span style={{ color: statusColor(p.state), fontSize: "10.5px", flexShrink: 0 }}>
                {daysTxt(p.daysLeft)}{p.amount ? ` · $${Math.round(p.amount)}` : ""}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
