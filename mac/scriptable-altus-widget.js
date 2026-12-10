// ALTUS Monitor · Widget para Mac, iPhone y iPad (Scriptable)
// Obtén tu versión pre-configurada con tu token directamente en:
// https://monitor.systemaltus.store -> Menú lateral -> "Widget Mac"
const BASE_URL = "https://monitor.systemaltus.store";
const TOKEN = "PEGA_AQUI_TU_WIDGET_TOKEN";

async function loadData() {
  const req = new Request(`${BASE_URL}/api/widget?token=${encodeURIComponent(TOKEN)}`);
  req.timeoutInterval = 12;
  return await req.loadJSON();
}

function statusColor(s) {
  if (s === "critical" || s === "overdue") return new Color("#f87171");
  if (s === "warning" || s === "due_soon") return new Color("#fbbf24");
  return new Color("#34d399");
}

function daysTxt(d) {
  if (d == null) return "";
  if (d < 0) return `venc. ${-d}d`;
  if (d === 0) return "hoy";
  if (d === 1) return "mañana";
  return `en ${d}d`;
}

const w = new ListWidget();
w.url = BASE_URL;
w.setPadding(14, 15, 14, 15);
const bg = new LinearGradient();
bg.colors = [new Color("#0a1020"), new Color("#0f1c3f")];
bg.locations = [0, 1];
w.backgroundGradient = bg;

try {
  const d = await loadData();
  const fam = config.widgetFamily || "medium";

  const head = w.addStack();
  head.centerAlignContent();
  const title = head.addText("ALTUS");
  title.font = Font.heavySystemFont(13);
  title.textColor = Color.white();
  head.addSpacer(6);
  const dot = head.addText("● " + d.statusLabel);
  dot.font = Font.semiboldSystemFont(11);
  dot.textColor = statusColor(d.overall);
  head.addSpacer();
  const upd = head.addText(new Date(d.updatedAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" }));
  upd.font = Font.systemFont(10);
  upd.textColor = new Color("#94a3b8");

  w.addSpacer(8);

  const row = w.addStack();
  row.spacing = 8;
  const addKpi = (val, label, color) => {
    const box = row.addStack();
    box.layoutVertically();
    box.backgroundColor = new Color("#182235", 0.9);
    box.cornerRadius = 10;
    box.setPadding(6, 8, 6, 8);
    const v = box.addText(String(val));
    v.font = Font.boldSystemFont(fam === "small" ? 16 : 18);
    v.textColor = color;
    const l = box.addText(label);
    l.font = Font.mediumSystemFont(9);
    l.textColor = new Color("#94a3b8");
  };
  addKpi(d.domains.online, "En línea", new Color("#34d399"));
  addKpi(d.domains.downPending, "Caídos", d.domains.downPending > 0 ? new Color("#f87171") : new Color("#94a3b8"));
  if (fam !== "small") {
    addKpi(d.pendingIncidents, "Pendientes", d.pendingIncidents > 0 ? new Color("#fbbf24") : new Color("#94a3b8"));
  }

  if (fam !== "small") {
    w.addSpacer(8);
    const maxItems = fam === "large" ? 4 : 2;
    if (d.topAlerts && d.topAlerts.length) {
      const h = w.addText("ALERTAS PRIORITARIAS");
      h.font = Font.boldSystemFont(9);
      h.textColor = new Color("#22d3ee");
      w.addSpacer(3);
      for (const a of d.topAlerts.slice(0, maxItems)) {
        const line = w.addStack();
        line.centerAlignContent();
        const t = line.addText(`● ${a.name}`);
        t.font = Font.mediumSystemFont(11);
        t.textColor = statusColor(a.status);
        t.lineLimit = 1;
        line.addSpacer();
        const p = line.addText(a.provider);
        p.font = Font.systemFont(10);
        p.textColor = new Color("#94a3b8");
      }
    }
    if (fam === "large" && d.nextPayments && d.nextPayments.length) {
      w.addSpacer(8);
      const hp = w.addText("PRÓXIMOS PAGOS");
      hp.font = Font.boldSystemFont(9);
      hp.textColor = new Color("#22d3ee");
      w.addSpacer(3);
      for (const p of d.nextPayments.slice(0, 4)) {
        const line = w.addStack();
        line.centerAlignContent();
        const t = line.addText(`● ${p.domain || p.service}`);
        t.font = Font.mediumSystemFont(11);
        t.textColor = Color.white();
        t.lineLimit = 1;
        line.addSpacer();
        const m = line.addText(`${daysTxt(p.daysLeft)}${p.amount ? ` · $${Math.round(p.amount)}` : ""}`);
        m.font = Font.systemFont(10);
        m.textColor = statusColor(p.state);
      }
    }
  }
} catch (err) {
  const e = w.addText("ALTUS · Sin conexión");
  e.textColor = new Color("#f87171");
  e.font = Font.semiboldSystemFont(12);
}

if (config.runsInWidget) {
  Script.setWidget(w);
} else {
  await w.presentMedium();
}
Script.complete();
